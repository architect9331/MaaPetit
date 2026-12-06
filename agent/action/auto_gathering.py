"""Spot auto-chopping (incl. tree shaking) & auto-mining actions for 《星布谷地》(Petit Planet).

Phase 3 V1 Draft (refs #35; stacked on Phase 1 #37 & Phase 2 #38):
- Two standalone foreground tasks (`maapetit.auto_chopping`, `maapetit.auto_mining`) backed
  by one shared safe-loop engine (`run_spot_gathering`).
- Reuses `ToolVision` (`AXE_SPEC` / `PICKAXE_SPEC`, uncalibrated graceful manual-equip
  fallback without fabricating wheel coordinates), `FoodVision` dual-track stamina detection
  and `try_eat_for_stamina` (auto-retrying an interrupted swing once), `PickupDetector`
  (preserving default snowball blacklist and never talking to NPCs), and `clear_tile_blockers`
  for 06:00 monthly-card / reward / overeat overlays.
- Stops safely on: `max_swings` cap, consecutive idle swings with no `Tab` HUD animation
  dip (`max_idle_swings`, indicating target depleted or out of range), bag-full / tool
  durability / depleted node toast inside `CENTER_TOAST_ROI`, empty/exhausted food, or
  manual stop (`runtime.stopped`), always releasing inputs in `finally`.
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
    clamp_float,
    clamp_int,
    clear_tile_blockers,
    trigger_tool_action,
    try_eat_for_stamina,
)
from food_vision import FoodVision, perform_safe_eat
from registration import agent_action
from tool_vision import AXE_SPEC, PICKAXE_SPEC, ToolSpec, ToolVision, ensure_tool_equipped


GatheringActionMode = Literal["chop", "shake", "mine"]
InputMethod = Literal["mouse_left", "interact"]

MAX_PICKUP_TAPS_PER_SWEEP = 6

CHOP_PICKUP_WHITELIST: tuple[str, ...] = ("拾取", "采集", "收获", "摘取", "木材", "树枝", "水果")
MINE_PICKUP_WHITELIST: tuple[str, ...] = ("拾取", "采集", "矿石", "石头", "碎石")

CHOP_STOP_KEYWORDS: tuple[str, ...] = (
    *BAG_FULL_KEYWORDS,
    "斧头损坏",
    "伐木斧损坏",
    "无法砍伐",
    "不能砍伐",
    "已经砍完",
    "无法摇晃",
    "今日次数已达上限",
)
MINE_STOP_KEYWORDS: tuple[str, ...] = (
    *BAG_FULL_KEYWORDS,
    "镐子损坏",
    "矿镐损坏",
    "无法开采",
    "不能开采",
    "无法采矿",
    "已经采完",
    "今日次数已达上限",
)


@dataclass(frozen=True)
class GatheringProfile:
    telemetry_mode: str
    task_label: str
    verb_label: str
    default_mode: GatheringActionMode
    allowed_modes: tuple[GatheringActionMode, ...]
    tool_spec: ToolSpec
    pickup_whitelist: tuple[str, ...]
    stop_keywords: tuple[str, ...]


CHOPPING_PROFILE = GatheringProfile(
    telemetry_mode="auto_chopping",
    task_label="自动砍树",
    verb_label="挥斧",
    default_mode="chop",
    allowed_modes=("chop", "shake"),
    tool_spec=AXE_SPEC,
    pickup_whitelist=CHOP_PICKUP_WHITELIST,
    stop_keywords=CHOP_STOP_KEYWORDS,
)

MINING_PROFILE = GatheringProfile(
    telemetry_mode="auto_mining",
    task_label="自动采矿",
    verb_label="挥镐",
    default_mode="mine",
    allowed_modes=("mine",),
    tool_spec=PICKAXE_SPEC,
    pickup_whitelist=MINE_PICKUP_WHITELIST,
    stop_keywords=MINE_STOP_KEYWORDS,
)


@dataclass(frozen=True)
class GatheringParams:
    mode: GatheringActionMode
    input_method: InputMethod
    max_swings: int = 6
    swing_hold_s: float = 0.10
    swing_interval_s: float = 0.25
    post_swing_delay_s: float = 0.50
    animation_timeout_s: float = 2.6
    max_idle_swings: int = 3
    auto_pickup: bool = True
    pickup_after_each: bool = False
    auto_eat: bool = True


def parse_gathering_params(raw: dict | None, profile: GatheringProfile) -> GatheringParams:
    """Parse and clamp `custom_action_param` for chopping or mining tasks."""
    data = raw if isinstance(raw, dict) else {}
    raw_mode = str(data.get("mode", profile.default_mode)).strip().lower()
    mode: GatheringActionMode = (
        raw_mode if raw_mode in profile.allowed_modes else profile.default_mode  # type: ignore[assignment]
    )

    default_input: InputMethod = "interact" if mode == "shake" else "mouse_left"
    raw_input = str(data.get("input_method", default_input)).strip().lower()
    input_method: InputMethod = "interact" if raw_input == "interact" else "mouse_left"

    return GatheringParams(
        mode=mode,
        input_method=input_method,
        max_swings=clamp_int(data.get("max_swings", 6), 6, 1, 100),
        swing_hold_s=clamp_float(data.get("swing_hold_s", 0.10), 0.10, 0.05, 2.0),
        swing_interval_s=clamp_float(data.get("swing_interval_s", 0.25), 0.25, 0.05, 2.0),
        post_swing_delay_s=clamp_float(data.get("post_swing_delay_s", 0.50), 0.50, 0.10, 3.0),
        animation_timeout_s=clamp_float(data.get("animation_timeout_s", 2.6), 2.6, 0.5, 6.0),
        max_idle_swings=clamp_int(data.get("max_idle_swings", 3), 3, 0, 20),
        auto_pickup=bool(data.get("auto_pickup", True)),
        pickup_after_each=bool(data.get("pickup_after_each", False)),
        auto_eat=bool(data.get("auto_eat", True)),
    )


def _sweep_pickups(
    runtime,
    tool_vision: ToolVision,
    dialogue_detector: DialogueDetector,
    pickup_detector: PickupDetector,
    *,
    max_taps: int = MAX_PICKUP_TAPS_PER_SWEEP,
    task_label: str,
) -> tuple[int, str | None]:
    """Collect visible safe `[F]` drops (never talks to NPCs). Returns `(count, stop_reason)`."""
    picked = 0
    for _ in range(max(1, int(max_taps))):
        if getattr(runtime, "stopped", False):
            return (picked, "stopped")
        frame = clear_tile_blockers(runtime, tool_vision, dialogue_detector, runtime.capture())
        if frame is None:
            break
        if pickup_detector.detect(frame, runtime=runtime) is None:
            break
        runtime.press_key("interact", post_delay=0.28)
        picked += 1
        if getattr(runtime, "stopped", False):
            return (picked, "stopped")
    if picked > 0 and callable(getattr(runtime, "find_text", None)):
        chk = runtime.capture()
        if chk is not None and runtime.find_text(BAG_FULL_KEYWORDS, roi=CENTER_TOAST_ROI, frame=chk) is not None:
            runtime.log(f"拾取掉落物时检测到背包已满提示，{task_label}安全停止。")
            return (picked, "bag_full")
    return (picked, None)


def run_spot_gathering(context, argv, profile: GatheringProfile) -> bool:
    """Shared spot gathering loop for chopping, tree shaking, and mining."""
    runtime = Runtime(context)
    params = parse_gathering_params(parse_custom_param(argv.custom_action_param), profile)
    tool_vision = ToolVision(profile.tool_spec)
    food_vision = FoodVision()
    dialogue_detector = DialogueDetector()
    pickup_detector = PickupDetector(extra_whitelist=profile.pickup_whitelist)
    adapter = runtime._foreground_input()

    swings_done = 0
    pickups_done = 0
    eats = 0
    retries = 0
    consecutive_idle_swings = 0
    consecutive_eat_failures = 0
    stop_reason = "completed"
    manual_tool_mode = False
    need_tool_equip = params.mode in ("chop", "mine")
    action_label = "摇树" if params.mode == "shake" else profile.verb_label
    run_label = "自动摇树" if params.mode == "shake" else profile.task_label

    try:
        if runtime.stopped:
            stop_reason = "stopped"
            return False

        adapter.check()
        init_frame = clear_tile_blockers(runtime, tool_vision, dialogue_detector, runtime.capture())

        if need_tool_equip:
            eq = ensure_tool_equipped(
                runtime, adapter, tool_vision, frame=init_frame, allow_uncalibrated_manual=True
            )
            if not eq.ok:
                stop_reason = "equip_failed"
                return False
            manual_tool_mode = eq.status == "manual_uncalibrated"

        pickup_note = " + 自动拾取掉落" if params.auto_pickup else ""
        eat_note = " + 双轨自动吃食物" if (params.auto_eat and food_vision.ready) else ""
        idle_note = f"，连续无动画 {params.max_idle_swings} 次停手" if params.max_idle_swings > 0 else ""
        runtime.log(
            f"开始{run_label}（最多 {action_label} {params.max_swings} 次，"
            f"按键 {'[F] 交互' if params.input_method == 'interact' else f'左键 {params.swing_hold_s:.2f}s'}"
            f"{idle_note}{pickup_note}{eat_note}）……"
        )

        for idx in range(1, params.max_swings + 1):
            if runtime.stopped:
                stop_reason = "stopped"
                return False

            adapter.check()
            swing_retried = False
            while True:
                if runtime.stopped:
                    stop_reason = "stopped"
                    return False

                pre_frame = clear_tile_blockers(runtime, tool_vision, dialogue_detector, runtime.capture())

                if food_vision.ready and pre_frame is not None:
                    fst = food_vision.inspect(pre_frame)
                    if fst.hud_visible and (fst.hunger_zero or fst.low_stamina_toast):
                        ok_eat, added, pre_frame, eat_reason = try_eat_for_stamina(
                            runtime,
                            food_vision,
                            pre_frame,
                            auto_eat=params.auto_eat,
                            from_toast=bool(fst.low_stamina_toast),
                            task_label=run_label,
                            eat_fn=perform_safe_eat,
                        )
                        eats += added
                        if not ok_eat:
                            consecutive_eat_failures += 1
                            stop_reason = eat_reason
                            return False if eat_reason == "stopped" else True
                        consecutive_eat_failures = 0

                if params.input_method == "interact":
                    runtime.press_key("interact", post_delay=0.0)
                else:
                    trigger_tool_action(adapter, params.swing_hold_s)

                _, saw_hidden, post_frame = tool_vision.wait_for_tool_idle(
                    runtime,
                    timeout_s=params.animation_timeout_s,
                    fallback_wait_s=params.post_swing_delay_s,
                )
                if runtime.stopped:
                    stop_reason = "stopped"
                    return False

                post_toast_tpl = False
                if food_vision.ready and post_frame is not None:
                    pst = food_vision.inspect(post_frame)
                    post_toast_tpl = bool(pst.hud_visible and pst.low_stamina_toast)

                # Anomaly-gated OCR strictly inside CENTER_TOAST_ROI (0 ms overhead on normal swings).
                need_ocr = post_frame is not None and (
                    post_toast_tpl or (tool_vision.tool_tab_ready and not saw_hidden)
                )
                ocr_low_stamina = False
                if need_ocr and callable(getattr(runtime, "find_text", None)):
                    if runtime.find_text(profile.stop_keywords, roi=CENTER_TOAST_ROI, frame=post_frame) is not None:
                        runtime.log(f"检测到工具/目标完成或背包已满提示，{run_label}安全停止。")
                        stop_reason = "target_or_tool_toast"
                        if params.auto_pickup:
                            p_cnt, p_stop = _sweep_pickups(
                                runtime, tool_vision, dialogue_detector, pickup_detector, task_label=run_label
                            )
                            pickups_done += p_cnt
                            if p_stop == "stopped":
                                stop_reason = "stopped"
                                return False
                        return True
                    ocr_low_stamina = (
                        runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=post_frame)
                        is not None
                    )

                if post_toast_tpl or ocr_low_stamina:
                    if swing_retried or consecutive_eat_failures >= MAX_CONSECUTIVE_EAT_FAILURES:
                        runtime.log(f"补充体力后仍提示力气不足，{run_label}安全停止。")
                        stop_reason = "stamina_retry_limit"
                        return True
                    ok_eat, added, _, eat_reason = try_eat_for_stamina(
                        runtime,
                        food_vision,
                        post_frame,
                        auto_eat=params.auto_eat,
                        from_toast=True,
                        task_label=run_label,
                        eat_fn=perform_safe_eat,
                    )
                    eats += added
                    if not ok_eat:
                        consecutive_eat_failures += 1
                        stop_reason = eat_reason
                        return False if eat_reason == "stopped" else True
                    consecutive_eat_failures = 0
                    swing_retried = True
                    retries += 1
                    continue

                consecutive_eat_failures = 0
                swings_done += 1
                break

            picked_this_step = 0
            if params.auto_pickup and params.pickup_after_each:
                picked_this_step, p_stop = _sweep_pickups(
                    runtime,
                    tool_vision,
                    dialogue_detector,
                    pickup_detector,
                    max_taps=3,
                    task_label=run_label,
                )
                pickups_done += picked_this_step
                if p_stop == "stopped":
                    stop_reason = "stopped"
                    return False
                if p_stop is not None:
                    stop_reason = p_stop
                    return True

            # Detect depleted node / no target in range via repeated zero-animation swings.
            if tool_vision.tool_tab_ready and params.max_idle_swings > 0:
                if saw_hidden or picked_this_step > 0:
                    consecutive_idle_swings = 0
                else:
                    consecutive_idle_swings += 1
                    if consecutive_idle_swings >= params.max_idle_swings:
                        stop_reason = "no_animation_depleted"
                        runtime.log(
                            f"连续 {consecutive_idle_swings} 次{action_label}未检测到工具动作切换（可能已采集完毕或未对准目标），提前停手。",
                            detail=True,
                        )
                        break

            if idx < params.max_swings and params.swing_interval_s > 0:
                runtime.sleep(params.swing_interval_s)

        if params.auto_pickup and not runtime.stopped:
            p_cnt, p_stop = _sweep_pickups(
                runtime,
                tool_vision,
                dialogue_detector,
                pickup_detector,
                task_label=run_label,
            )
            pickups_done += p_cnt
            if p_stop == "stopped":
                stop_reason = "stopped"
                return False
            if p_stop is not None:
                stop_reason = p_stop
                return True
    finally:
        from telemetry import record_task_metrics

        record_task_metrics(
            mode=profile.telemetry_mode,
            sub_mode=params.mode,
            input_method=params.input_method,
            max_swings=params.max_swings,
            swings=swings_done,
            pickups=pickups_done,
            eats=eats,
            retries=retries,
            manual_tool_mode=manual_tool_mode,
            stop_reason=stop_reason,
        )
        adapter.release()

    pick_str = f"，拾取 {pickups_done} 次" if pickups_done > 0 else ""
    eat_str = f"，自动进食 {eats} 次" if eats > 0 else ""
    runtime.log(f"{run_label}结束：共{action_label} {swings_done}/{params.max_swings} 次{pick_str}{eat_str}。")
    return True


@agent_action("maapetit.auto_chopping")
class AutoChoppingAction(CustomAction):
    """Spot auto-chopping / tree-shaking foreground task."""

    def run(self, context, argv):
        return run_spot_gathering(context, argv, CHOPPING_PROFILE)


@agent_action("maapetit.auto_mining")
class AutoMiningAction(CustomAction):
    """Spot auto-mining foreground task."""

    def run(self, context, argv):
        return run_spot_gathering(context, argv, MINING_PROFILE)
