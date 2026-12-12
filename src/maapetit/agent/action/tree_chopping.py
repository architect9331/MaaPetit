"""Condition-driven row tree-chopping task for 《星布谷地》(Petit Planet).

This task is the MaaPetit counterpart of the open-loop G HUB macro
``GPW1_Forest_v11.lua``.  The Lua script blindly performs a fixed number of
left clicks and movement taps; this implementation keeps the same proven
timings but adds explicit *conditions* between every step:

1. **Drop condition** — in the default ``until_drop`` mode the task keeps
   chopping the current tree until the game shows the ``[F] 拾取`` drop prompt
   (calibrated :class:`PickupDetector`), then stops chopping immediately.  If
   no drop appears within ``max_chops`` swings, the row has ended (or the tree
   is not mature) and the task stops cleanly instead of marching through empty
   slots.  ``fixed`` mode reproduces the Lua script's exact chop count.
2. **Stamina condition** — ``FoodVision`` checks the hunger HUD before every
   swing; zero hunger/low-stamina toast triggers the existing safe ``Z`` eat
   flow, and the task stops if eating cannot recover.
3. **Hazard condition** — the central toast is scanned for axe durability,
   bag-full and "cannot chop" messages; any hit stops the task safely.
4. **Pickup condition** — ``[F] 拾取`` is pressed only when the calibrated
   pickup prompt is actually visible, never on empty ground.
5. **Route condition** — between trees the task replays the Lua macro's
   ``A × step_count`` + short ``W`` face tap.  Empty slots terminate the run;
   a configured tree cap is only a safety bound.

The task deliberately does not guess new pixel coordinates for trees: a row of
player-planted trees is a fixed layout, so the action sequence only needs
already calibrated HUD/input helpers.  This keeps the first version pure
foreground input and independent of a tree-detection model.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.daily.exploration import DialogueDetector, PickupDetector
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_vision import CENTER_TOAST_ROI, NO_STAMINA_KEYWORDS
from maapetit.agent.food_vision import FoodVision, perform_safe_eat
from maapetit.agent.registration import agent_action
from maapetit.agent.task_control import TaskStopped, task_time
from maapetit.agent.telemetry import record_task_metrics

ChopMode = Literal["until_drop", "fixed"]
MoveDirection = Literal["left", "right", "forward", "backward"]

MOVEMENT_KEYS: dict[str, str] = {
    "left": "left",
    "right": "right",
    "forward": "forward",
    "backward": "backward",
}

# Tree-specific toasts.  Keep bag-full terms local so this action does not
# depend on fishing-only constants that may be reorganized independently.
TREE_BAG_FULL_KEYWORDS: tuple[str, ...] = (
    "背包已满",
    "背包空间不足",
    "背包满了",
    "backpack is full",
    "inventory is full",
    "bag is full",
    "not enough space in your backpack",
)
TREE_STOP_KEYWORDS: tuple[str, ...] = (
    *TREE_BAG_FULL_KEYWORDS,
    "斧头损坏",
    "伐木斧损坏",
    "工具耐久",
    "无法砍伐",
    "不能砍伐",
    "无法使用工具",
    "已经砍完",
    "今日次数已达上限",
    "axe is broken",
    "axe broke",
    "cannot chop",
)

# Drop prompts that belong to tree harvesting.  The default `[F] 拾取` is
# already whitelisted by PickupDetector; extra terms cover fruit/wood variants
# without ever matching neighbor names or furniture interactions.
TREE_PICKUP_EXTRA_WHITELIST: tuple[str, ...] = (
    "木材",
    "树枝",
    "原木",
    "碎木",
    "树胶",
    "果实",
    "水果",
)

STAMINA_TOAST_KEYWORDS: tuple[str, ...] = NO_STAMINA_KEYWORDS

DEFAULT_STEP_TAP_S = 0.12
DEFAULT_STEP_GAP_S = 0.65
DEFAULT_FACE_TAP_S = 0.10
DEFAULT_FACE_WAIT_S = 0.35


@dataclass(frozen=True)
class TreeChopParams:
    """Validated task parameters, mapped from the Lua macro constants."""

    tree_count: int = 10
    chop_mode: ChopMode = "until_drop"
    chop_count: int = 3
    max_chops: int = 6
    click_hold_s: float = 0.20
    chop_period_s: float = 3.0
    pickup_hold_s: float = 3.0
    pickup_timeout_s: float = 1.2
    pickup_sweeps: int = 3
    direction: MoveDirection = "left"
    step_count: int = 4
    step_tap_s: float = DEFAULT_STEP_TAP_S
    step_gap_s: float = DEFAULT_STEP_GAP_S
    face_tap_s: float = DEFAULT_FACE_TAP_S
    face_wait_s: float = DEFAULT_FACE_WAIT_S
    auto_eat: bool = True
    auto_pickup: bool = True
    stop_without_drop: bool = True


def _clamp_int(value, default: int, low: int, high: int) -> int:
    try:
        return max(low, min(high, int(value)))
    except (TypeError, ValueError):
        return default


def _clamp_float(value, default: float, low: float, high: float) -> float:
    try:
        return max(low, min(high, float(value)))
    except (TypeError, ValueError):
        return default


def _as_bool(value, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        text = value.strip().lower()
        if text in {"0", "false", "no", "off", "关闭", "否"}:
            return False
        if text in {"1", "true", "yes", "on", "开启", "是"}:
            return True
    if value is None:
        return default
    return bool(value)


def parse_tree_chop_params(raw: dict | None) -> TreeChopParams:
    """Parse and clamp the user-facing custom action parameters."""
    data = raw if isinstance(raw, dict) else {}
    raw_mode = str(data.get("chop_mode", "until_drop")).strip().lower()
    chop_mode: ChopMode = "fixed" if raw_mode == "fixed" else "until_drop"
    raw_direction = str(data.get("direction", "left")).strip().lower()
    direction: MoveDirection = (
        raw_direction if raw_direction in MOVEMENT_KEYS else "left"  # type: ignore[assignment]
    )
    click_hold_s = _clamp_float(data.get("click_hold_s", 0.20), 0.20, 0.05, 1.0)
    chop_period_s = _clamp_float(data.get("chop_period_s", 3.0), 3.0, 0.5, 10.0)
    if chop_period_s < click_hold_s + 0.05:
        chop_period_s = click_hold_s + 0.05
    return TreeChopParams(
        tree_count=_clamp_int(data.get("tree_count", 10), 10, 1, 100),
        chop_mode=chop_mode,
        chop_count=_clamp_int(data.get("chop_count", 3), 3, 1, 30),
        max_chops=_clamp_int(data.get("max_chops", 6), 6, 1, 30),
        click_hold_s=click_hold_s,
        chop_period_s=chop_period_s,
        pickup_hold_s=_clamp_float(data.get("pickup_hold_s", 3.0), 3.0, 0.5, 8.0),
        pickup_timeout_s=_clamp_float(data.get("pickup_timeout_s", 1.2), 1.2, 0.2, 5.0),
        pickup_sweeps=_clamp_int(data.get("pickup_sweeps", 3), 3, 1, 10),
        direction=direction,
        step_count=_clamp_int(data.get("step_count", 4), 4, 0, 20),
        step_tap_s=_clamp_float(data.get("step_tap_s", DEFAULT_STEP_TAP_S), DEFAULT_STEP_TAP_S, 0.05, 0.5),
        step_gap_s=_clamp_float(data.get("step_gap_s", DEFAULT_STEP_GAP_S), DEFAULT_STEP_GAP_S, 0.1, 2.0),
        face_tap_s=_clamp_float(data.get("face_tap_s", DEFAULT_FACE_TAP_S), DEFAULT_FACE_TAP_S, 0.05, 0.5),
        face_wait_s=_clamp_float(data.get("face_wait_s", DEFAULT_FACE_WAIT_S), DEFAULT_FACE_WAIT_S, 0.1, 2.0),
        auto_eat=_as_bool(data.get("auto_eat"), True),
        auto_pickup=_as_bool(data.get("auto_pickup"), True),
        stop_without_drop=_as_bool(data.get("stop_without_drop"), True),
    )


def _check_stamina(
    runtime: Runtime,
    food_vision: FoodVision,
    frame,
    *,
    auto_eat: bool,
    task_label: str,
) -> tuple[object, str | None, int]:
    """Return ``(latest_frame, stop_reason, eats_added)``."""
    if frame is None or not food_vision.ready:
        return frame, None, 0
    status = food_vision.inspect(frame)
    if not status.should_eat:
        return frame, None, 0
    if not auto_eat:
        runtime.log(f"检测到体力不足且未开启自动吃食物，{task_label}安全停止。")
        return frame, "stamina", 0
    toast_check = None
    if callable(getattr(runtime, "find_text", None)):
        toast_check = lambda image: runtime.find_text(  # noqa: E731
            STAMINA_TOAST_KEYWORDS, roi=CENTER_TOAST_ROI, frame=image, ignore_case=True
        ) is not None
    ok, added, latest = perform_safe_eat(
        runtime,
        food_vision,
        frame,
        stamina_toast_active_fn=toast_check,
    )
    if not ok:
        runtime.log(f"自动按 Z 进食后体力仍未恢复，{task_label}安全停止。")
        return latest if latest is not None else frame, "stamina", added
    if added:
        runtime.log("检测到体力不足，已自动按 Z 吃食物补充体力。", detail=True)
    return latest if latest is not None else frame, None, added


def _raise_if_stopped(runtime: Runtime) -> None:
    if runtime.stopped:
        raise TaskStopped("任务已停止。")


def _pickup_templates_ready(pickup_detector: PickupDetector) -> bool:
    """Require both the `[F]` badge and the `拾取` pill templates."""
    return (
        getattr(pickup_detector, "_f_tpl", None) is not None
        and getattr(pickup_detector, "_pickup_tpl", None) is not None
    )


def _guard_frame(
    runtime: Runtime,
    food_vision: FoodVision,
    dialogue_detector: DialogueDetector,
    frame,
    *,
    auto_eat: bool,
    task_label: str,
) -> tuple[object, str | None, int]:
    """Dismiss dialogue and toast blockers, then enforce the stamina condition."""
    _raise_if_stopped(runtime)
    current = frame if frame is not None else runtime.capture()
    if current is not None and dialogue_detector.detect(current) is not None:
        runtime.press_key("skip", post_delay=0.45)
        current = runtime.capture()
    current, stamina_reason, eats = _check_stamina(
        runtime,
        food_vision,
        current,
        auto_eat=auto_eat,
        task_label=task_label,
    )
    if stamina_reason is not None:
        return current, stamina_reason, eats
    if current is not None and callable(getattr(runtime, "find_text", None)):
        hit = runtime.find_text(
            TREE_STOP_KEYWORDS,
            roi=CENTER_TOAST_ROI,
            frame=current,
            ignore_case=True,
        )
        if hit is not None:
            runtime.log(f"检测到工具/背包/目标异常提示「{hit.text}」，{task_label}安全停止。")
            return current, "toast", eats
    return current, None, eats


def _wait_for_pickup_prompt(
    runtime: Runtime,
    pickup_detector: PickupDetector,
    frame,
    *,
    timeout_s: float,
    poll_s: float = 0.20,
):
    """Poll until the calibrated `[F] 拾取` prompt appears, else return the latest frame."""
    if frame is not None and pickup_detector.detect(frame, runtime=runtime) is not None:
        return frame, True
    deadline = task_time.monotonic() + max(0.0, float(timeout_s))
    latest = frame
    while not runtime.stopped:
        remaining = deadline - task_time.monotonic()
        if remaining <= 0:
            break
        runtime.sleep(min(poll_s, remaining))
        latest = runtime.capture()
        if pickup_detector.detect(latest, runtime=runtime) is not None:
            return latest, True
    _raise_if_stopped(runtime)
    return latest, False


def _pickup_visible(
    runtime: Runtime,
    pickup_detector: PickupDetector,
    frame,
    params: TreeChopParams,
    *,
    task_label: str,
) -> tuple[int, str | None]:
    """Press `[F]` only while the calibrated pickup prompt is visible."""
    picked = 0
    current = frame
    for _ in range(params.pickup_sweeps):
        _raise_if_stopped(runtime)
        if current is None or pickup_detector.detect(current, runtime=runtime) is None:
            break
        if not params.auto_pickup:
            runtime.log(f"检测到掉落物但未开启自动拾取，{task_label}在拾取前安全停止。")
            return picked, "pickup_disabled"
        runtime.hold_key("interact", params.pickup_hold_s)
        picked += 1
        runtime.sleep(0.20)
        current = runtime.capture()
    return picked, None


def _move_to_next_tree(runtime: Runtime, params: TreeChopParams) -> None:
    """Replay the Lua macro's row step: A/D taps, then a short W face tap."""
    move_key = MOVEMENT_KEYS[params.direction]
    for _ in range(params.step_count):
        _raise_if_stopped(runtime)
        runtime.hold_key(move_key, params.step_tap_s)
        runtime.sleep(params.step_gap_s)
    _raise_if_stopped(runtime)
    runtime.hold_key("forward", params.face_tap_s)
    runtime.sleep(params.face_wait_s)


def _chop_until_drop(
    runtime: Runtime,
    food_vision: FoodVision,
    dialogue_detector: DialogueDetector,
    pickup_detector: PickupDetector,
    params: TreeChopParams,
    *,
    task_label: str,
) -> tuple[int, object, str | None, int]:
    """Chop until the drop prompt appears or ``max_chops`` safety bound."""
    chops = 0
    eats = 0
    frame = runtime.capture()
    for _ in range(params.max_chops):
        frame, stop_reason, ate = _guard_frame(
            runtime,
            food_vision,
            dialogue_detector,
            frame,
            auto_eat=params.auto_eat,
            task_label=task_label,
        )
        eats += ate
        if stop_reason is not None:
            return chops, frame, stop_reason, eats

        runtime.hold_key("primary_action", params.click_hold_s)
        chops += 1

        # Poll the calibrated pickup prompt while the chop animation settles.
        # This both detects the drop early and avoids the Lua macro's fixed
        # 3-second waits when the tree falls sooner.  The click hold counts
        # toward the Lua macro's CHOP_PERIOD, not on top of it.
        deadline = task_time.monotonic() + max(0.05, params.chop_period_s - params.click_hold_s)
        while not runtime.stopped:
            frame = runtime.capture()
            if pickup_detector.detect(frame, runtime=runtime) is not None:
                return chops, frame, None, eats
            remaining = deadline - task_time.monotonic()
            if remaining <= 0:
                break
            runtime.sleep(min(0.20, remaining))
        _raise_if_stopped(runtime)
    return chops, frame, "no_drop", eats


def _chop_fixed_count(
    runtime: Runtime,
    food_vision: FoodVision,
    dialogue_detector: DialogueDetector,
    params: TreeChopParams,
    *,
    task_label: str,
) -> tuple[int, object, str | None, int]:
    """Reproduce the Lua macro's exact chop count, then wait for the drop."""
    chops = 0
    eats = 0
    frame = runtime.capture()
    for _ in range(params.chop_count):
        frame, stop_reason, ate = _guard_frame(
            runtime,
            food_vision,
            dialogue_detector,
            frame,
            auto_eat=params.auto_eat,
            task_label=task_label,
        )
        eats += ate
        if stop_reason is not None:
            return chops, frame, stop_reason, eats
        runtime.hold_key("primary_action", params.click_hold_s)
        chops += 1
        runtime.sleep(max(0.05, params.chop_period_s - params.click_hold_s))
        frame = runtime.capture()
    _raise_if_stopped(runtime)
    return chops, frame, None, eats


def run_tree_chop_row(context, argv) -> bool:
    """Execute the conditional row tree-chopping task on an active Runtime."""
    runtime = Runtime(context)
    params = parse_tree_chop_params(parse_custom_param(getattr(argv, "custom_action_param", None)))
    food_vision = FoodVision()
    pickup_detector = PickupDetector(extra_whitelist=TREE_PICKUP_EXTRA_WHITELIST)
    dialogue_detector = DialogueDetector(vertical_scale_fn=lambda: runtime.capture_vertical_scale)
    adapter = runtime._foreground_input()

    trees_done = 0
    chops_done = 0
    pickups_done = 0
    eats_done = 0
    stop_reason = "tree_limit"
    task_label = "条件自动砍树"
    try:
        _raise_if_stopped(runtime)
        if not _pickup_templates_ready(pickup_detector):
            runtime.log(
                "缺少完整的交互/拾取识别模板（需同时提供 resource/image/exploration/interact_f.png "
                "与 pickup_text.png），无法可靠执行条件自动砍树。"
            )
            stop_reason = "missing_templates"
            return False

        mode_label = "按掉落条件连砍" if params.chop_mode == "until_drop" else f"固定 {params.chop_count} 次"
        eat_label = " + 体力不足自动吃食物" if params.auto_eat and food_vision.ready else ""
        pickup_label = " + 自动拾取" if params.auto_pickup else ""
        runtime.log(
            f"开始{task_label}（{mode_label}，最多 {params.tree_count} 棵，"
            f"每次 {params.click_hold_s:.2f}s、间隔 {params.chop_period_s:.2f}s，"
            f"向{params.direction}移动 {params.step_count} 步{eat_label}{pickup_label}）……"
        )

        frame = runtime.capture()
        frame, stop_reason, ate = _guard_frame(
            runtime,
            food_vision,
            dialogue_detector,
            frame,
            auto_eat=params.auto_eat,
            task_label=task_label,
        )
        eats_done += ate
        if stop_reason is not None:
            return False

        for tree_index in range(1, params.tree_count + 1):
            _raise_if_stopped(runtime)
            if params.chop_mode == "fixed":
                chops, frame, chop_stop, ate = _chop_fixed_count(
                    runtime,
                    food_vision,
                    dialogue_detector,
                    params,
                    task_label=task_label,
                )
            else:
                chops, frame, chop_stop, ate = _chop_until_drop(
                    runtime,
                    food_vision,
                    dialogue_detector,
                    pickup_detector,
                    params,
                    task_label=task_label,
                )
            chops_done += chops
            eats_done += ate
            if chop_stop is not None:
                stop_reason = chop_stop
                if chop_stop == "no_drop":
                    if params.stop_without_drop:
                        runtime.log(
                            f"第 {tree_index} 棵未检测到掉落物（按条件结束：可能已到行尾或树未成熟），"
                            f"共完成 {trees_done} 棵。"
                        )
                        break
                    runtime.log(f"第 {tree_index} 棵未检测到掉落物，已按设置继续下一棵。", detail=True)
                    if tree_index < params.tree_count:
                        _move_to_next_tree(runtime, params)
                    continue
                return False

            if params.chop_mode == "fixed":
                frame, has_drop = _wait_for_pickup_prompt(
                    runtime,
                    pickup_detector,
                    frame,
                    timeout_s=params.pickup_timeout_s,
                )
                if not has_drop:
                    if params.stop_without_drop:
                        runtime.log(
                            f"第 {tree_index} 棵固定挥斧 {chops} 次后仍未出现掉落物，按条件结束。"
                        )
                        stop_reason = "no_drop"
                        break
                    runtime.log(f"第 {tree_index} 棵未检测到掉落物，已按设置继续下一棵。", detail=True)
                    if tree_index < params.tree_count:
                        _move_to_next_tree(runtime, params)
                    continue

            picked, pickup_stop = _pickup_visible(
                runtime,
                pickup_detector,
                frame,
                params,
                task_label=task_label,
            )
            pickups_done += picked
            if pickup_stop is not None:
                stop_reason = pickup_stop
                return False
            frame, stop_reason, ate = _guard_frame(
                runtime,
                food_vision,
                dialogue_detector,
                frame,
                auto_eat=params.auto_eat,
                task_label=task_label,
            )
            eats_done += ate
            if stop_reason is not None:
                return False
            if picked == 0 and params.stop_without_drop:
                runtime.log(f"第 {tree_index} 棵已挥斧但拾取提示消失，按条件结束。")
                stop_reason = "no_pickup"
                break

            trees_done += 1
            if tree_index >= params.tree_count:
                stop_reason = "tree_limit"
                break
            _move_to_next_tree(runtime, params)

        summary = (
            f"{task_label}结束：完成 {trees_done} 棵，挥斧 {chops_done} 次，"
            f"拾取 {pickups_done} 次"
        )
        if eats_done:
            summary += f"，自动进食 {eats_done} 次"
        summary += f"（{stop_reason}）。"
        runtime.log(summary)
        return True
    finally:
        try:
            record_task_metrics(
                mode="auto_chop_tree",
                chop_mode=params.chop_mode,
                direction=params.direction,
                trees=trees_done,
                chops=chops_done,
                pickups=pickups_done,
                eats=eats_done,
                stop_reason=stop_reason,
            )
        finally:
            adapter.release()


@agent_action("maapetit.auto_chop_tree")
class AutoChopTreeAction(CustomAction):
    """Condition-driven row tree-chopping foreground task."""

    def run(self, context, argv):
        return run_tree_chop_row(context, argv)
