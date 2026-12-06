"""Composable serpentine-grid auto-farming action for 《星布谷地》(Petit Planet).

Phase 2 V1 Draft (refs #35; stacked on Phase 1 #37):
- Reuses `farming_grid` (`build_serpentine_plan`, `trigger_tool_action`, `try_eat_for_stamina`),
  `tool_vision` (`SHOVEL_SPEC`, `WATERING_CAN_SPEC`, `ensure_tool_equipped`), `FoodVision`
  dual-track stamina detection, and `PickupDetector` for safe harvest prompts.
- Chains enabled stages seamlessly in canonical order (**Harvest -> Till -> Sow -> Water**),
  starting each subsequent stage directly at the ending corner of the previous stage to
  eliminate deadheading and cumulative movement drift.
- Honest uncalibrated behavior: never fabricates shovel/watering-can wheel coordinates or
  seed-bar UI clicks. When chaining multiple uncalibrated tool/seed stages, pauses briefly
  (`stage_switch_wait_s`, interruptible by `runtime.stopped`) with a clear log prompt so the
  player can switch tools/seeds manually. Single-stage runs incur zero pause overhead.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from maa.custom_action import CustomAction

from client_config import parse_custom_param
from daily.exploration import DialogueDetector, PickupDetector
from daily.runtime import Runtime
from farming_grid import (
    BAG_FULL_KEYWORDS,
    CENTER_TOAST_ROI,
    MAX_CONSECUTIVE_EAT_FAILURES,
    NO_STAMINA_KEYWORDS,
    STEP_SETTLE_DELAY_S,
    build_serpentine_plan,
    clamp_float,
    clamp_int,
    clear_tile_blockers,
    trigger_tool_action,
    try_eat_for_stamina,
)
from food_vision import FoodVision, perform_safe_eat
from registration import agent_action
from tool_vision import SHOVEL_SPEC, WATERING_CAN_SPEC, ToolVision, ensure_tool_equipped


StageName = Literal["harvest", "till", "sow", "water"]
HarvestMode = Literal["smart_interact", "always_interact"]
SowInputMode = Literal["mouse_left", "interact"]

STAGE_LABELS: dict[StageName, str] = {
    "harvest": "收获",
    "till": "翻土",
    "sow": "播种",
    "water": "浇水",
}
HARVEST_EXTRA_WHITELIST: tuple[str, ...] = ("收获", "采摘", "拔起", "收割")
FARMING_TOOL_STOP_KEYWORDS: tuple[str, ...] = (
    *BAG_FULL_KEYWORDS,
    "水壶损坏",
    "水量不足",
    "没有水",
    "请先装水",
    "铲子损坏",
    "锄头损坏",
)
SEED_EMPTY_KEYWORDS: tuple[str, ...] = (
    "种子不足",
    "没有种子",
    "缺少种子",
    "请先选择种子",
)
MAX_HARVEST_TAPS_PER_TILE = 2


@dataclass(frozen=True)
class FarmingParams:
    rows: int = 5
    cols: int = 5
    first_direction: Literal["right", "left"] = "right"
    row_direction: Literal["forward", "backward"] = "forward"
    step_hold_s: float = 0.32
    row_step_s: float = 0.32
    harvest: bool = True
    till: bool = False
    sow: bool = False
    water: bool = False
    harvest_mode: HarvestMode = "smart_interact"
    till_hold_s: float = 0.10
    sow_hold_s: float = 0.10
    sow_input: SowInputMode = "mouse_left"
    water_hold_s: float = 0.08
    post_action_delay_s: float = 0.45
    animation_timeout_s: float = 2.6
    stage_switch_wait_s: float = 4.0
    auto_eat: bool = True


def parse_farming_params(raw: dict | None) -> FarmingParams:
    """Parse and clamp `custom_action_param` values for `maapetit.auto_farming`."""
    data = raw if isinstance(raw, dict) else {}
    rows = clamp_int(data.get("rows", 5), 5, 1, 12)
    cols = clamp_int(data.get("cols", 5), 5, 1, 12)

    raw_first = str(data.get("first_direction", "right")).strip().lower()
    first_direction: Literal["right", "left"] = "left" if raw_first == "left" else "right"

    raw_row_dir = str(data.get("row_direction", "forward")).strip().lower()
    row_direction: Literal["forward", "backward"] = (
        "backward" if raw_row_dir == "backward" else "forward"
    )

    step_hold_s = clamp_float(data.get("step_hold_s", 0.32), 0.32, 0.08, 2.0)
    parsed_row_step = clamp_float(data.get("row_step_s", 0.0), 0.0, 0.0, 2.0)
    row_step_s = step_hold_s if parsed_row_step <= 0.0 else max(0.08, parsed_row_step)

    raw_hmode = str(data.get("harvest_mode", "smart_interact")).strip().lower()
    harvest_mode: HarvestMode = (
        "always_interact" if raw_hmode == "always_interact" else "smart_interact"
    )

    raw_sow_in = str(data.get("sow_input", "mouse_left")).strip().lower()
    sow_input: SowInputMode = "interact" if raw_sow_in == "interact" else "mouse_left"

    return FarmingParams(
        rows=rows,
        cols=cols,
        first_direction=first_direction,
        row_direction=row_direction,
        step_hold_s=step_hold_s,
        row_step_s=row_step_s,
        harvest=bool(data.get("harvest", True)),
        till=bool(data.get("till", False)),
        sow=bool(data.get("sow", False)),
        water=bool(data.get("water", False)),
        harvest_mode=harvest_mode,
        till_hold_s=clamp_float(data.get("till_hold_s", 0.10), 0.10, 0.05, 2.0),
        sow_hold_s=clamp_float(data.get("sow_hold_s", 0.10), 0.10, 0.05, 2.0),
        sow_input=sow_input,
        water_hold_s=clamp_float(data.get("water_hold_s", 0.08), 0.08, 0.05, 2.0),
        post_action_delay_s=clamp_float(data.get("post_action_delay_s", 0.45), 0.45, 0.10, 3.0),
        animation_timeout_s=clamp_float(data.get("animation_timeout_s", 2.6), 2.6, 0.5, 6.0),
        stage_switch_wait_s=clamp_float(data.get("stage_switch_wait_s", 4.0), 4.0, 0.0, 15.0),
        auto_eat=bool(data.get("auto_eat", True)),
    )


def enabled_stages(params: FarmingParams) -> list[StageName]:
    """Return enabled farming stages in canonical execution order."""
    out: list[StageName] = []
    if params.harvest:
        out.append("harvest")
    if params.till:
        out.append("till")
    if params.sow:
        out.append("sow")
    if params.water:
        out.append("water")
    return out


def _interruptible_sleep(runtime, total_s: float, *, chunk_s: float = 0.25) -> bool:
    """Sleep up to `total_s` in small slices; return False immediately if `runtime.stopped`."""
    remaining = max(0.0, float(total_s))
    while remaining > 0.0:
        if getattr(runtime, "stopped", False):
            return False
        dt = min(chunk_s, remaining)
        runtime.sleep(dt)
        remaining -= dt
    return not getattr(runtime, "stopped", False)


@agent_action("maapetit.auto_farming")
class AutoFarmingAction(CustomAction):
    """Composable Harvest -> Till -> Sow -> Water serpentine farming action."""

    def run(self, context, argv):
        runtime = Runtime(context)
        params = parse_farming_params(parse_custom_param(argv.custom_action_param))
        stages = enabled_stages(params)
        if not stages:
            runtime.log("未启用任何种菜阶段（收获 / 翻土 / 播种 / 浇水），请至少开启一项后重试。")
            return False

        shovel_vision = ToolVision(SHOVEL_SPEC)
        water_vision = ToolVision(WATERING_CAN_SPEC)
        food_vision = FoodVision()
        dialogue_detector = DialogueDetector()
        pickup_detector = PickupDetector(extra_whitelist=HARVEST_EXTRA_WHITELIST)
        adapter = runtime._foreground_input()

        stage_counts: dict[str, int] = {name: 0 for name in stages}
        eats = 0
        retries = 0
        consecutive_eat_failures = 0
        stop_reason = "completed"
        manual_wait_stages = 0

        cur_r, cur_c = 0, 0
        stage_names_zh = " → ".join(STAGE_LABELS[s] for s in stages)

        try:
            if runtime.stopped:
                stop_reason = "stopped"
                return False

            adapter.check()
            dir_label = "先向右 (D)" if params.first_direction == "right" else "先向左 (A)"
            runtime.log(
                f"开始自动种菜（{params.rows}×{params.cols} 蛇形网格，阶段：{stage_names_zh}，"
                f"{dir_label}，步长 {params.step_hold_s:.2f}s）……"
            )

            for stage_idx, stage in enumerate(stages):
                if runtime.stopped:
                    stop_reason = "stopped"
                    return False

                adapter.check()
                active_tv = shovel_vision if stage == "till" else water_vision
                init_frame = clear_tile_blockers(runtime, active_tv, dialogue_detector, runtime.capture())

                # Stage preparation: auto-switch tool if calibrated, or pause briefly between manual stages.
                if stage == "till":
                    eq = ensure_tool_equipped(
                        runtime, adapter, shovel_vision, frame=init_frame, allow_uncalibrated_manual=True
                    )
                    if not eq.ok:
                        stop_reason = "equip_shovel_failed"
                        return False
                    if eq.status == "manual_uncalibrated" and stage_idx > 0 and params.stage_switch_wait_s > 0:
                        manual_wait_stages += 1
                        runtime.log(
                            f"即将进入「翻土」阶段（未内置铲子图标模板），请在 {params.stage_switch_wait_s:g}s 内手动切出铲子……"
                        )
                        if not _interruptible_sleep(runtime, params.stage_switch_wait_s):
                            stop_reason = "stopped"
                            return False
                elif stage == "water":
                    eq = ensure_tool_equipped(
                        runtime, adapter, water_vision, frame=init_frame, allow_uncalibrated_manual=True
                    )
                    if not eq.ok:
                        stop_reason = "equip_water_failed"
                        return False
                    if eq.status == "manual_uncalibrated" and stage_idx > 0 and params.stage_switch_wait_s > 0:
                        manual_wait_stages += 1
                        runtime.log(
                            f"即将进入「浇水」阶段（未内置水壶图标模板），请在 {params.stage_switch_wait_s:g}s 内手动切出水壶……"
                        )
                        if not _interruptible_sleep(runtime, params.stage_switch_wait_s):
                            stop_reason = "stopped"
                            return False
                elif stage == "sow":
                    if stage_idx > 0 and params.stage_switch_wait_s > 0:
                        manual_wait_stages += 1
                        runtime.log(
                            f"即将进入「播种」阶段（V1 不自动选种），请在 {params.stage_switch_wait_s:g}s 内手动选中目标种子……"
                        )
                        if not _interruptible_sleep(runtime, params.stage_switch_wait_s):
                            stop_reason = "stopped"
                            return False
                    else:
                        runtime.log("「播种」阶段（V1）将使用当前已选中的种子沿网格连播，请确认已手持/选中目标种子。")

                plan = build_serpentine_plan(
                    params.rows,
                    params.cols,
                    first_direction=params.first_direction,
                    row_direction=params.row_direction,
                    passes=1,
                    start_row=cur_r,
                    start_col=cur_c,
                )
                runtime.log(
                    f"执行阶段 [{stage_idx + 1}/{len(stages)}]：{STAGE_LABELS[stage]}"
                    f"（起点 ({cur_r + 1},{cur_c + 1})，共 {len(plan)} 格）……",
                    detail=True,
                )

                for step in plan:
                    if runtime.stopped:
                        stop_reason = "stopped"
                        return False

                    adapter.check()
                    if step.move_key is not None:
                        move_s = params.row_step_s if step.move_kind == "row" else params.step_hold_s
                        adapter.hold(step.move_key, move_s)
                        runtime.sleep(STEP_SETTLE_DELAY_S)
                        if runtime.stopped:
                            stop_reason = "stopped"
                            return False
                    cur_r, cur_c = step.row, step.col

                    if stage == "harvest":
                        did_harvest, h_stop = self._run_harvest_tile(
                            runtime, active_tv, dialogue_detector, pickup_detector, params.harvest_mode
                        )
                        if h_stop == "stopped":
                            stop_reason = "stopped"
                            return False
                        if h_stop is not None:
                            stop_reason = h_stop
                            return True
                        if did_harvest:
                            stage_counts["harvest"] += 1
                        continue

                    # Tool / seed stages: till, sow, water (dual-track stamina + 1 retry on low stamina).
                    tile_retried = False
                    while True:
                        if runtime.stopped:
                            stop_reason = "stopped"
                            return False

                        pre_frame = clear_tile_blockers(
                            runtime, active_tv, dialogue_detector, runtime.capture()
                        )
                        if stage in ("till", "water") and food_vision.ready and pre_frame is not None:
                            fst = food_vision.inspect(pre_frame)
                            if fst.hud_visible and (fst.hunger_zero or fst.low_stamina_toast):
                                ok_eat, added, pre_frame, eat_reason = try_eat_for_stamina(
                                    runtime,
                                    food_vision,
                                    pre_frame,
                                    auto_eat=params.auto_eat,
                                    from_toast=bool(fst.low_stamina_toast),
                                    task_label="自动种菜",
                                    eat_fn=perform_safe_eat,
                                )
                                eats += added
                                if not ok_eat:
                                    consecutive_eat_failures += 1
                                    stop_reason = eat_reason
                                    return False if eat_reason == "stopped" else True
                                consecutive_eat_failures = 0

                        if stage == "till":
                            trigger_tool_action(adapter, params.till_hold_s)
                        elif stage == "water":
                            trigger_tool_action(adapter, params.water_hold_s)
                        elif params.sow_input == "interact":
                            runtime.press_key("interact", post_delay=0.0)
                        else:
                            trigger_tool_action(adapter, params.sow_hold_s)

                        _, saw_hidden, post_frame = active_tv.wait_for_tool_idle(
                            runtime,
                            timeout_s=params.animation_timeout_s,
                            fallback_wait_s=params.post_action_delay_s,
                        )
                        if runtime.stopped:
                            stop_reason = "stopped"
                            return False

                        post_toast_tpl = False
                        if food_vision.ready and post_frame is not None:
                            pst = food_vision.inspect(post_frame)
                            post_toast_tpl = bool(pst.hud_visible and pst.low_stamina_toast)

                        need_ocr = post_frame is not None and (
                            post_toast_tpl or (active_tv.tool_tab_ready and not saw_hidden)
                        )
                        ocr_low_stamina = False
                        if need_ocr and callable(getattr(runtime, "find_text", None)):
                            if stage == "sow" and (
                                runtime.find_text(SEED_EMPTY_KEYWORDS, roi=CENTER_TOAST_ROI, frame=post_frame)
                                is not None
                            ):
                                runtime.log("检测到种子不足提示，自动种菜安全停止。")
                                stop_reason = "seed_empty"
                                return True
                            if (
                                runtime.find_text(
                                    FARMING_TOOL_STOP_KEYWORDS, roi=CENTER_TOAST_ROI, frame=post_frame
                                )
                                is not None
                            ):
                                runtime.log("检测到工具异常或背包已满提示，自动种菜安全停止。")
                                stop_reason = "tool_or_bag_toast"
                                return True
                            ocr_low_stamina = (
                                runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=post_frame)
                                is not None
                            )

                        if post_toast_tpl or ocr_low_stamina:
                            if tile_retried or consecutive_eat_failures >= MAX_CONSECUTIVE_EAT_FAILURES:
                                runtime.log(
                                    f"「{STAGE_LABELS[stage]}」同一地块补充体力后仍提示力气不足，自动种菜安全停止。"
                                )
                                stop_reason = "stamina_retry_limit"
                                return True
                            ok_eat, added, _, eat_reason = try_eat_for_stamina(
                                runtime,
                                food_vision,
                                post_frame,
                                auto_eat=params.auto_eat,
                                from_toast=True,
                                task_label="自动种菜",
                                eat_fn=perform_safe_eat,
                            )
                            eats += added
                            if not ok_eat:
                                consecutive_eat_failures += 1
                                stop_reason = eat_reason
                                return False if eat_reason == "stopped" else True
                            consecutive_eat_failures = 0
                            tile_retried = True
                            retries += 1
                            continue

                        consecutive_eat_failures = 0
                        stage_counts[stage] += 1
                        break

                runtime.log(
                    f"阶段「{STAGE_LABELS[stage]}」完成：操作 {stage_counts[stage]} 次，停在 ({cur_r + 1},{cur_c + 1})。",
                    detail=True,
                )
        finally:
            from telemetry import record_task_metrics

            record_task_metrics(
                mode="auto_farming",
                rows=params.rows,
                cols=params.cols,
                stages=",".join(stages),
                harvested=stage_counts.get("harvest", 0),
                tilled=stage_counts.get("till", 0),
                sowed=stage_counts.get("sow", 0),
                watered=stage_counts.get("water", 0),
                eats=eats,
                retries=retries,
                manual_wait_stages=manual_wait_stages,
                stop_reason=stop_reason,
            )
            adapter.release()

        summary = "，".join(f"{STAGE_LABELS[s]} {stage_counts[s]}" for s in stages)
        eat_note = f"，自动进食 {eats} 次" if eats > 0 else ""
        runtime.log(f"自动种菜完成：{summary}{eat_note}。")
        return True

    @staticmethod
    def _run_harvest_tile(
        runtime,
        tool_vision: ToolVision,
        dialogue_detector: DialogueDetector,
        pickup_detector: PickupDetector,
        mode: HarvestMode,
    ) -> tuple[bool, str | None]:
        """Harvest/pick up ripe crops on the current tile; return `(acted, stop_reason)`."""
        acted = False
        max_taps = MAX_HARVEST_TAPS_PER_TILE if mode == "smart_interact" else 1
        for _ in range(max_taps):
            if getattr(runtime, "stopped", False):
                return (acted, "stopped")
            frame = clear_tile_blockers(runtime, tool_vision, dialogue_detector, runtime.capture())
            if frame is None:
                break
            if mode == "smart_interact":
                if pickup_detector.detect(frame, runtime=runtime) is None:
                    break
            runtime.press_key("interact", post_delay=0.28)
            acted = True
            if getattr(runtime, "stopped", False):
                return (acted, "stopped")
        if acted and callable(getattr(runtime, "find_text", None)):
            chk = runtime.capture()
            if chk is not None and runtime.find_text(BAG_FULL_KEYWORDS, roi=CENTER_TOAST_ROI, frame=chk) is not None:
                runtime.log("收获期间检测到背包已满提示，自动种菜安全停止。")
                return (acted, "bag_full")
        return (acted, None)
