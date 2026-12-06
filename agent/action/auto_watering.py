"""Serpentine (S-shaped) grid auto-watering action for 《星布谷地》(Petit Planet).

Phase 1 V1 (refs #31, #35):
- Pure foreground execution (`ForegroundInput` semantic `forward`/`backward`/`left`/`right`
  keys with locked camera heading — avoids cumulative yaw drift from 90-degree turns).
- Reuses `ToolVision(WATERING_CAN_SPEC)` for automatic `Tab` tool-wheel switching once
  live `1280x720` watering-can templates are added, gracefully prompting the user to hold
  the watering can manually when templates are not yet bundled.
- Reuses `FoodVision` dual-track stamina detection (`hunger_zero` + `low_stamina_toast`)
  and `perform_safe_eat()` with overeat-dialog cancellation, retry-on-low-stamina for the
  current tile, and a strict consecutive failure cap to prevent infinite eat loops.
- Zero per-tile OCR overhead during normal watering: `CENTER_TOAST_ROI` OCR runs only when
  a low-stamina cue appears or a watering action produced no `Tab` HUD animation dip.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from maa.custom_action import CustomAction

from client_config import parse_custom_param
from daily.exploration import DialogueDetector
from daily.runtime import Runtime
from fishing_vision import (
    BAG_FULL_KEYWORDS,
    CENTER_TOAST_ROI,
    MAX_EAT_ATTEMPTS,
    NO_STAMINA_KEYWORDS,
    dismiss_fishing_blocking_popup,
)
from food_vision import FoodVision, dismiss_overeat_confirm, perform_safe_eat
from registration import agent_action
from task_control import task_time
from tool_vision import WATERING_CAN_SPEC, ToolVision, ensure_tool_equipped


WATER_MODE_HOLD_S: dict[str, float] = {
    "tap": 0.08,
    "charge_short": 0.55,
    "charge_long": 0.95,
}
TOOL_STOP_KEYWORDS: tuple[str, ...] = (
    *BAG_FULL_KEYWORDS,
    "水壶损坏",
    "水量不足",
    "没有水",
    "请先装水",
)
MAX_CONSECUTIVE_EAT_FAILURES = 2
TOAST_SETTLE_TIMEOUT_S = 2.4
TOAST_SETTLE_POLL_S = 0.25
STEP_SETTLE_DELAY_S = 0.10


@dataclass(frozen=True)
class GridStep:
    """Single tile visit inside a serpentine (S-shaped) flowerbed/crop traversal."""

    pass_index: int  # 1-based
    row: int         # 0-based (0 = starting edge)
    col: int         # 0-based (0 = starting column)
    move_key: str | None
    move_kind: Literal["start", "col", "row"]


@dataclass(frozen=True)
class WateringParams:
    rows: int = 5
    cols: int = 5
    first_direction: Literal["right", "left"] = "right"
    row_direction: Literal["forward", "backward"] = "forward"
    water_mode: str = "tap"
    water_hold_s: float = 0.08
    step_hold_s: float = 0.32
    row_step_s: float = 0.32
    post_water_delay_s: float = 0.45
    animation_timeout_s: float = 2.6
    passes: int = 1
    auto_eat: bool = True


def _clamp_int(val, default: int, lo: int, hi: int) -> int:
    try:
        return max(lo, min(hi, int(val)))
    except (TypeError, ValueError):
        return default


def _clamp_float(val, default: float, lo: float, hi: float) -> float:
    try:
        return max(lo, min(hi, float(val)))
    except (TypeError, ValueError):
        return default


def parse_watering_params(raw: dict | None) -> WateringParams:
    """Parse and clamp `custom_action_param` values for `maapetit.auto_watering`."""
    data = raw if isinstance(raw, dict) else {}
    rows = _clamp_int(data.get("rows", 5), 5, 1, 12)
    cols = _clamp_int(data.get("cols", 5), 5, 1, 12)

    raw_first = str(data.get("first_direction", "right")).strip().lower()
    first_direction: Literal["right", "left"] = "left" if raw_first == "left" else "right"

    raw_row_dir = str(data.get("row_direction", "forward")).strip().lower()
    row_direction: Literal["forward", "backward"] = (
        "backward" if raw_row_dir == "backward" else "forward"
    )

    raw_mode = str(data.get("water_mode", "tap")).strip().lower()
    water_mode = raw_mode if raw_mode in WATER_MODE_HOLD_S else "tap"
    mode_default_hold = WATER_MODE_HOLD_S[water_mode]
    if "water_hold_s" in data and data["water_hold_s"] is not None:
        water_hold_s = _clamp_float(data["water_hold_s"], mode_default_hold, 0.05, 2.0)
    else:
        water_hold_s = mode_default_hold

    step_hold_s = _clamp_float(data.get("step_hold_s", 0.32), 0.32, 0.08, 2.0)
    raw_row_step = data.get("row_step_s", 0.0)
    parsed_row_step = _clamp_float(raw_row_step, 0.0, 0.0, 2.0)
    row_step_s = step_hold_s if parsed_row_step <= 0.0 else max(0.08, parsed_row_step)

    post_water_delay_s = _clamp_float(data.get("post_water_delay_s", 0.45), 0.45, 0.10, 3.0)
    animation_timeout_s = _clamp_float(data.get("animation_timeout_s", 2.6), 2.6, 0.5, 6.0)
    passes = _clamp_int(data.get("passes", 1), 1, 1, 5)
    auto_eat = bool(data.get("auto_eat", True))

    return WateringParams(
        rows=rows,
        cols=cols,
        first_direction=first_direction,
        row_direction=row_direction,
        water_mode=water_mode,
        water_hold_s=water_hold_s,
        step_hold_s=step_hold_s,
        row_step_s=row_step_s,
        post_water_delay_s=post_water_delay_s,
        animation_timeout_s=animation_timeout_s,
        passes=passes,
        auto_eat=auto_eat,
    )


def build_serpentine_plan(
    rows: int,
    cols: int,
    *,
    first_direction: Literal["right", "left"] = "right",
    row_direction: Literal["forward", "backward"] = "forward",
    passes: int = 1,
) -> list[GridStep]:
    """Generate a drift-minimizing S-shaped traversal using fixed-camera `W/A/S/D` steps.

    For `passes >= 2`, each subsequent pass reverses seamlessly from the previous pass's
    ending tile (so even passes walk directly back to `(0, 0)` with zero deadheading).
    """
    r_cnt = max(1, min(12, int(rows)))
    c_cnt = max(1, min(12, int(cols)))
    p_cnt = max(1, min(5, int(passes)))

    opp_col: dict[str, str] = {"right": "left", "left": "right"}
    opp_row: dict[str, str] = {"forward": "backward", "backward": "forward"}
    pos_col_key = "right" if first_direction == "right" else "left"
    neg_col_key = opp_col[pos_col_key]
    pos_row_key = "forward" if row_direction == "forward" else "backward"
    neg_row_key = opp_row[pos_row_key]

    steps: list[GridStep] = []
    cur_r, cur_c = 0, 0
    for p in range(1, p_cnt + 1):
        row_seq = range(r_cnt) if cur_r == 0 else range(r_cnt - 1, -1, -1)
        for row_idx, r in enumerate(row_seq):
            if row_idx > 0:
                r_key = pos_row_key if r > cur_r else neg_row_key
                steps.append(GridStep(pass_index=p, row=r, col=cur_c, move_key=r_key, move_kind="row"))
                cur_r = r
            else:
                steps.append(GridStep(pass_index=p, row=cur_r, col=cur_c, move_key=None, move_kind="start"))

            col_seq = range(1, c_cnt) if cur_c == 0 else range(c_cnt - 2, -1, -1)
            for c in col_seq:
                c_key = pos_col_key if c > cur_c else neg_col_key
                steps.append(GridStep(pass_index=p, row=cur_r, col=c, move_key=c_key, move_kind="col"))
                cur_c = c

    return steps


def _trigger_water_action(adapter, hold_s: float) -> None:
    """Press/hold Left Mouse Button for a single-tile tap or multi-tile charge."""
    dur = max(0.05, min(2.0, float(hold_s)))
    if dur <= 0.15:
        adapter.click_mouse(0, seconds=dur)
        return
    adapter.check()
    adapter.mouse_down(0)
    try:
        adapter.wait(dur, restore=False)
        adapter.check()
    finally:
        adapter.release_mouse(0)


def _wait_low_stamina_toast_clear(
    runtime,
    food_vision: FoodVision,
    latest_frame,
    *,
    timeout_s: float = TOAST_SETTLE_TIMEOUT_S,
) -> tuple[bool, object]:
    """Wait briefly after eating for partial-stamina tool toast / eat animation to settle.

    `perform_safe_eat` returns immediately when `not hunger_zero` (e.g. 3 stamina left
    triggering a multi-tile watering toast). Waiting here prevents retrying the watering
    action mid-eating animation.
    """
    curr = latest_frame
    deadline = task_time.monotonic() + max(0.3, float(timeout_s))
    while task_time.monotonic() < deadline and not getattr(runtime, "stopped", False):
        if curr is not None:
            st = food_vision.inspect(curr)
            if not st.hud_visible:
                dismiss_overeat_confirm(runtime, curr)
            elif not st.hunger_zero and not st.low_stamina_toast:
                if (
                    not callable(getattr(runtime, "find_text", None))
                    or runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=curr) is None
                ):
                    return (True, curr)
        runtime.sleep(TOAST_SETTLE_POLL_S)
        if getattr(runtime, "stopped", False):
            return (False, curr)
        curr = runtime.capture()
    if curr is not None:
        st_end = food_vision.inspect(curr)
        return (st_end.hud_visible and not st_end.hunger_zero and not st_end.low_stamina_toast, curr)
    return (False, curr)


def _try_eat_for_stamina(
    runtime,
    food_vision: FoodVision,
    ref_frame,
    *,
    auto_eat: bool,
    from_toast: bool,
    max_attempts: int = MAX_EAT_ATTEMPTS,
) -> tuple[bool, int, object, str]:
    """Handle zero-hunger or partial-stamina tool toast safely.

    Returns `(can_continue, eats_added, latest_frame, reason)`.
    """
    if not auto_eat:
        runtime.log("检测到体力不足且未开启自动吃食物，自动浇花安全停止。")
        return (False, 0, ref_frame, "no_auto_eat")

    st_now = food_vision.inspect(ref_frame) if (food_vision.ready and ref_frame is not None) else None
    if st_now is not None and st_now.hud_visible and not st_now.food_configured:
        runtime.log("检测到体力不足，但快捷栏（Z）未配置食物，自动浇花安全停止。")
        return (False, 0, ref_frame, "food_unconfigured")

    if not food_vision.ready:
        runtime.log("检测到体力不足提示，但食物 HUD 模板未就绪，自动浇花安全停止。")
        return (False, 0, ref_frame, "food_vision_unavailable")

    was_partial_stamina = bool(from_toast and (st_now is None or not st_now.hunger_zero))
    attempts = 1 if was_partial_stamina else max(1, int(max_attempts))
    ate_ok, added, latest = perform_safe_eat(runtime, food_vision, ref_frame, max_attempts=attempts)
    if getattr(runtime, "stopped", False):
        return (False, added, latest, "stopped")

    if ate_ok and was_partial_stamina and added > 0:
        # Allow eating animation & fading low-stamina toast to finish before retrying the tile.
        runtime.sleep(0.95)
        if getattr(runtime, "stopped", False):
            return (False, added, latest, "stopped")
        latest = runtime.capture()
        settled, latest = _wait_low_stamina_toast_clear(runtime, food_vision, latest)
        if not settled:
            return (False, added, latest, "toast_persisted")

    if ate_ok:
        if added > 0:
            runtime.log("检测到体力不足，已自动按 Z 吃食物补充体力。", detail=True)
        return (True, added, latest, "ok")

    runtime.log("自动按 Z 进食后体力仍未恢复（可能餐食已耗尽或处于冷却），自动浇花安全停止。")
    return (False, added, latest, "eat_failed")


@agent_action("maapetit.auto_watering")
class AutoWateringAction(CustomAction):
    """Serpentine grid auto-watering loop for flowerbeds in 《星布谷地》."""

    def run(self, context, argv):
        runtime = Runtime(context)
        tool_vision = ToolVision(WATERING_CAN_SPEC)
        food_vision = FoodVision()
        dialogue_detector = DialogueDetector()
        adapter = runtime._foreground_input()

        params = parse_watering_params(parse_custom_param(argv.custom_action_param))
        plan = build_serpentine_plan(
            params.rows,
            params.cols,
            first_direction=params.first_direction,
            row_direction=params.row_direction,
            passes=params.passes,
        )
        total_tiles = len(plan)

        watered_tiles = 0
        eats = 0
        retries = 0
        consecutive_eat_failures = 0
        stop_reason = "completed"
        manual_tool_mode = False

        try:
            if runtime.stopped:
                stop_reason = "stopped"
                return False

            adapter.check()
            init_frame = runtime.capture()
            if init_frame is not None and dialogue_detector.detect(init_frame) is not None:
                runtime.press_key("skip", post_delay=0.45)
                init_frame = runtime.capture()

            if (
                init_frame is not None
                and tool_vision.tool_tab_ready
                and not tool_vision.is_tool_visible(init_frame)
                and callable(getattr(runtime, "ocr", None))
            ):
                cleared, refreshed = dismiss_fishing_blocking_popup(runtime, init_frame)
                if cleared and refreshed is not None:
                    init_frame = refreshed

            equip_res = ensure_tool_equipped(
                runtime,
                adapter,
                tool_vision,
                frame=init_frame,
                allow_uncalibrated_manual=True,
            )
            if not equip_res.ok:
                stop_reason = "equip_failed"
                return False
            manual_tool_mode = equip_res.status == "manual_uncalibrated"

            dir_label = "先向右 (D)" if params.first_direction == "right" else "先向左 (A)"
            row_label = "向前换行 (W)" if params.row_direction == "forward" else "向后换行 (S)"
            eat_note = " + 双轨自动吃食物" if (params.auto_eat and food_vision.ready) else ""
            runtime.log(
                f"开始自动浇花（{params.rows}×{params.cols} 蛇形网格，共 {params.passes} 轮 / {total_tiles} 格，"
                f"{dir_label} / {row_label}，步长 {params.step_hold_s:.2f}s，浇水按住 {params.water_hold_s:.2f}s{eat_note}）……"
            )

            for idx, step in enumerate(plan, start=1):
                if runtime.stopped:
                    stop_reason = "stopped"
                    return False

                adapter.check()
                if step.move_key is not None:
                    hold_s = params.row_step_s if step.move_kind == "row" else params.step_hold_s
                    adapter.hold(step.move_key, hold_s)
                    runtime.sleep(STEP_SETTLE_DELAY_S)
                    if runtime.stopped:
                        stop_reason = "stopped"
                        return False

                tile_retried = False
                while True:
                    if runtime.stopped:
                        stop_reason = "stopped"
                        return False

                    pre_frame = runtime.capture()
                    if pre_frame is not None and dialogue_detector.detect(pre_frame) is not None:
                        runtime.press_key("skip", post_delay=0.45)
                        pre_frame = runtime.capture()

                    if (
                        pre_frame is not None
                        and tool_vision.tool_tab_ready
                        and not tool_vision.is_tool_visible(pre_frame)
                        and callable(getattr(runtime, "ocr", None))
                    ):
                        cleared, refreshed = dismiss_fishing_blocking_popup(runtime, pre_frame)
                        if cleared and refreshed is not None:
                            pre_frame = refreshed

                    # Zero-OCR fast dual-track stamina check before watering.
                    if food_vision.ready and pre_frame is not None:
                        fst = food_vision.inspect(pre_frame)
                        if fst.hud_visible and (fst.hunger_zero or fst.low_stamina_toast):
                            ok_eat, added, pre_frame, eat_reason = _try_eat_for_stamina(
                                runtime,
                                food_vision,
                                pre_frame,
                                auto_eat=params.auto_eat,
                                from_toast=bool(fst.low_stamina_toast),
                            )
                            eats += added
                            if not ok_eat:
                                stop_reason = eat_reason
                                if eat_reason == "stopped":
                                    return False
                                consecutive_eat_failures += 1
                                return True
                            consecutive_eat_failures = 0

                    _trigger_water_action(adapter, params.water_hold_s)
                    _, saw_hidden, post_frame = tool_vision.wait_for_tool_idle(
                        runtime,
                        timeout_s=params.animation_timeout_s,
                        fallback_wait_s=params.post_water_delay_s,
                    )
                    if runtime.stopped:
                        stop_reason = "stopped"
                        return False

                    # Post-water anomaly guard: run CENTER_TOAST_ROI OCR only when a stamina cue
                    # fires or the watering action produced no Tab HUD animation dip.
                    post_toast_tpl = False
                    if food_vision.ready and post_frame is not None:
                        pst = food_vision.inspect(post_frame)
                        post_toast_tpl = bool(pst.hud_visible and pst.low_stamina_toast)

                    need_ocr = post_frame is not None and (
                        post_toast_tpl or (tool_vision.tool_tab_ready and not saw_hidden)
                    )
                    ocr_low_stamina = False
                    if need_ocr and callable(getattr(runtime, "find_text", None)):
                        if runtime.find_text(TOOL_STOP_KEYWORDS, roi=CENTER_TOAST_ROI, frame=post_frame) is not None:
                            runtime.log("检测到水壶/工具异常或背包已满提示，自动浇花安全停止。")
                            stop_reason = "tool_or_bag_toast"
                            return True
                        ocr_low_stamina = (
                            runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=post_frame)
                            is not None
                        )

                    if post_toast_tpl or ocr_low_stamina:
                        if tile_retried or consecutive_eat_failures >= MAX_CONSECUTIVE_EAT_FAILURES:
                            runtime.log("同一地块补充体力后仍提示力气不足，自动浇花安全停止。")
                            stop_reason = "stamina_retry_limit"
                            return True
                        ok_eat, added, _, eat_reason = _try_eat_for_stamina(
                            runtime,
                            food_vision,
                            post_frame,
                            auto_eat=params.auto_eat,
                            from_toast=True,
                        )
                        eats += added
                        if not ok_eat:
                            consecutive_eat_failures += 1
                            stop_reason = eat_reason
                            return False if eat_reason == "stopped" else True
                        consecutive_eat_failures = 0
                        tile_retried = True
                        retries += 1
                        runtime.log(
                            f"第 {step.pass_index} 轮 ({step.row + 1},{step.col + 1}) 补体完成，重新浇水该格。",
                            detail=True,
                        )
                        continue

                    consecutive_eat_failures = 0
                    watered_tiles += 1
                    break

                if idx % params.cols == 0 or idx == total_tiles:
                    runtime.log(
                        f"自动浇花进度：{idx}/{total_tiles} 格（第 {step.pass_index}/{params.passes} 轮，第 {step.row + 1} 行完成）。",
                        detail=True,
                    )
        finally:
            from telemetry import record_task_metrics

            record_task_metrics(
                mode="auto_watering",
                rows=params.rows,
                cols=params.cols,
                passes=params.passes,
                planned_tiles=total_tiles,
                watered_tiles=watered_tiles,
                eats=eats,
                retries=retries,
                water_mode=params.water_mode,
                manual_tool_mode=manual_tool_mode,
                stop_reason=stop_reason,
            )
            adapter.release()

        eat_summary = f"，自动进食 {eats} 次" if eats > 0 else ""
        retry_summary = f"，补体重试 {retries} 格" if retries > 0 else ""
        runtime.log(
            f"自动浇花完成：已浇 {watered_tiles}/{total_tiles} 格（{params.passes} 轮{eat_summary}{retry_summary}）。"
        )
        return True
