"""Low-angle backward-walk auto tree-chopping pipeline for 《星布谷地》(Petit Planet).

Uses a fixed low-angle chase camera (calibrated from the top-down mechanical stop + upward
`pitch_up_dy` lift, or kept at the player's manual pitch when `pitch_up_dy == 0`) while walking
backwards (`S` = toward screen bottom):
  - Tree canopies sit overhead, leaving the ground corridor completely unobstructed.
  - Inference-time under-feet ROI masking restricts white-line decoding strictly to the bottom
    ground band below/around the player's feet (`y in [500, 720]` at 1280x720).
  - Side chop tiles (`原始沙土路`) enter from the bottom edge, approach the feet row (`y ~ 598`),
    and recede upward as the player walks backwards (`S`).
  - At 90-deg corners visible right below the feet, rotates camera CCW (`-90 deg`) for a right-going
    branch or CW (`+90 deg`) for a left-going branch so the new leg aligns with Screen-DOWN (`S`).
"""
from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

from maapetit.agent.chop_viewgen_ai import get_chop_viewgen_segmenter
from maapetit.agent.daily.exploration import DialogueDetector, PickupDetector
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_vision import (
    CENTER_TOAST_ROI,
    MULTIPLAYER_VITALITY_EXHAUSTED_KEYWORDS,
    NO_STAMINA_KEYWORDS,
    dismiss_fishing_blocking_popup,
)
from maapetit.agent.food_vision import FoodVision
from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.controller import ForegroundInput, relative_camera
from maapetit.agent.navigation.models import NavigationError
from maapetit.agent.network_recovery import (
    NetworkFatal,
    NetworkOk,
    NetworkReconnectGuard,
    NetworkRecovered,
    NetworkStopped,
)
from maapetit.agent.tree_chopping_low_angle import (
    CHOP_READY_Y_MAX,
    CHOP_READY_Y_MIN,
    CHOP_TARGET_Y,
    LOWANGLE_FEET_X,
    BranchSide,
    LowAngleChopTile,
    LowAngleRouteView,
    ViewGenSegmenterProtocol,
    backward_camera_turn_sign,
    observe_low_angle_route,
)
from maapetit.agent.tree_chopping_vision import TreeChoppingVision, ensure_axe_equipped

from . import tree_chopping as tc
from .tree_chopping import TreeChoppingResult
from .tree_chopping_controls import (
    ensure_stamina as _ensure_stamina,
    ensure_walk_mode as _ensure_walk_mode,
    hold_binding_timed as _hold_binding_timed,
)

# Default upward camera lift from the top-down mechanical stop (matches calibrated stage-2 horizon lift).
# Users can tune `pitch_up_dy` in task options or set `0` to keep their current manual camera pitch.
DEFAULT_LOWANGLE_PITCH_UP_DY: int = 1120
MIN_LOWANGLE_PITCH_UP_DY: int = 0
MAX_LOWANGLE_PITCH_UP_DY: int = 2400

_TOP_DOWN_STOP_STEPS: int = 8
_TOP_DOWN_STOP_DY: int = 200
_PITCH_UP_CHUNK_DY: int = 240

# Backward-walk & alignment tuning (1280x720 normalized coordinates):
# Under low-angle perspective (`pitch_up_dy=1120`), vertical foreshortening inflates screen-space
# line angle by ~3x relative to world yaw (~4.4 mouse dx per screen-degree empirically). Keep
# proportional gain under-damped (`2.6 dx/deg`, ~0.6x plant gain) with a ±7 deg screen deadband
# (~±2.2 deg world yaw) so yaw trim converges monotonically without oscillation.
_RAIL_LATERAL_TOL_PX: float = 28.0
_YAW_ALIGN_TOL_DEG: float = 7.0
_YAW_PX_PER_DEG: float = 2.6
_YAW_TRIM_MAX_DX: int = 90
_YAW_TRIM_MIN_DX: int = 12
_MAX_CONSECUTIVE_YAW_TRIMS: int = 2
_QUARTER_TURN_TOTAL_DX: int = 1360  # ~90 deg camera yaw in 6 chunks
_QUARTER_TURN_STEPS: int = 6

_CHOP_ROW_TOL_Y: float = 26.0
_CHOP_MEM_MATCH_PX: float = 82.0
_STEP_BACKWARD_PROGRESS_PX: float = 52.0  # Approximate upward pixel shift per `walk_step_s` of `S`
_MAX_CONSECUTIVE_LOST_FRAMES: int = 4


@dataclass
class _BackwardChopMemory:
    side: BranchSide
    pred_dx: float
    pred_dy: float


def parse_low_angle_pitch_up_dy(raw: object) -> int:
    """Parse `pitch_up_dy` option (`0` = keep manual pitch, `1..2400` = lift from top-down stop)."""
    if raw is None or raw == "":
        return DEFAULT_LOWANGLE_PITCH_UP_DY
    try:
        val = int(round(float(str(raw).strip())))
    except (TypeError, ValueError):
        return DEFAULT_LOWANGLE_PITCH_UP_DY
    return max(MIN_LOWANGLE_PITCH_UP_DY, min(MAX_LOWANGLE_PITCH_UP_DY, val))


def lock_low_angle_pitch(
    runtime: Runtime,
    adapter: ForegroundInput,
    *,
    pitch_up_dy: int = DEFAULT_LOWANGLE_PITCH_UP_DY,
) -> None:
    """Calibrate camera pitch deterministically: push to top-down stop, then lift up by `pitch_up_dy`.

    Passing `pitch_up_dy <= 0` leaves the player's current camera pitch unchanged for manual testing.
    """
    if pitch_up_dy <= 0 or runtime.stopped:
        return
    adapter.check()
    # 1. Establish reproducible mechanical zero at maximum top-down pitch.
    for _ in range(_TOP_DOWN_STOP_STEPS):
        if runtime.stopped:
            return
        relative_camera(runtime.controller, 0, _TOP_DOWN_STOP_DY, humanize=False)
        runtime.sleep(0.03)
    runtime.sleep(0.08)

    # 2. Lift camera upward smoothly by `pitch_up_dy` to reach the fixed low-angle chase pitch.
    rem = int(pitch_up_dy)
    while rem > 0 and not runtime.stopped:
        chunk = min(_PITCH_UP_CHUNK_DY, rem)
        relative_camera(runtime.controller, 0, -chunk, humanize=False)
        rem -= chunk
        runtime.sleep(0.045)
    runtime.sleep(0.14)


def _rotate_camera_dx(runtime: Runtime, adapter: ForegroundInput, total_dx: int, *, steps: int = 1) -> None:
    if total_dx == 0 or runtime.stopped:
        return
    adapter.check()
    n = max(1, int(steps))
    rem = int(total_dx)
    for idx in range(n):
        if runtime.stopped:
            return
        chunk = int(round(rem / float(n - idx)))
        if chunk != 0:
            relative_camera(runtime.controller, chunk, 0, humanize=False)
            rem -= chunk
        runtime.sleep(0.06)
    runtime.sleep(0.14)


def _trim_backward_yaw(
    runtime: Runtime,
    adapter: ForegroundInput,
    view: LowAngleRouteView,
    *,
    gain_scale: float = 1.0,
) -> int:
    """Trim camera yaw so the under-feet backward white line runs vertically down the screen.

    Returns the signed `dx` sent (`0` if already within tolerance).
    """
    if view.rail_x is None or abs(view.rail_angle_deg) <= _YAW_ALIGN_TOL_DEG:
        return 0
    # `rail_angle_deg > 0` means bottom drifts screen-right -> rotate CCW (`dx < 0`).
    dx = int(round(-view.rail_angle_deg * _YAW_PX_PER_DEG * max(0.25, float(gain_scale))))
    dx = max(-_YAW_TRIM_MAX_DX, min(_YAW_TRIM_MAX_DX, dx))
    if abs(dx) < _YAW_TRIM_MIN_DX:
        return 0
    _rotate_camera_dx(runtime, adapter, dx, steps=1)
    return dx


def _recenter_on_rail(
    runtime: Runtime,
    adapter: ForegroundInput,
    view: LowAngleRouteView,
) -> bool:
    """Nudge laterally (`A`/`D`) so the player's feet stay centered on `rail_x`."""
    if view.rail_x is None:
        return False
    err_x = float(view.rail_x) - LOWANGLE_FEET_X
    if abs(err_x) <= _RAIL_LATERAL_TOL_PX:
        return False
    # White line sits to screen-right (`err_x > 0`) -> step right (`right`); screen-left -> step left (`left`).
    key = "right" if err_x > 0.0 else "left"
    dur = max(0.06, min(0.24, abs(err_x) / 480.0))
    _hold_binding_timed(adapter, key, dur)
    runtime.sleep(0.08)
    return True


def _shift_memories_backward(memories: list[_BackwardChopMemory], progress_px: float) -> None:
    """When walking backwards (`S`), ground tiles move UPWARD (`y` decreases) on screen."""
    kept: list[_BackwardChopMemory] = []
    for mem in memories:
        mem.pred_dy -= float(progress_px)
        if mem.pred_dy >= -180.0:
            kept.append(mem)
    memories[:] = kept


def _is_already_chopped(tile: LowAngleChopTile, memories: list[_BackwardChopMemory]) -> bool:
    return any(
        m.side == tile.side and math.hypot(m.pred_dx - tile.dx, m.pred_dy - tile.dy) <= _CHOP_MEM_MATCH_PX
        for m in memories
    )


def _pick_ready_tile(
    view: LowAngleRouteView,
    memories: list[_BackwardChopMemory],
) -> LowAngleChopTile | None:
    for tile in view.tiles:
        cy = tile.center_xy[1]
        if CHOP_READY_Y_MIN <= cy <= CHOP_READY_Y_MAX and not _is_already_chopped(tile, memories):
            return tile
    return None


def _check_center_toast(runtime: Runtime, frame: Frame | None) -> str | None:
    if frame is None or not callable(getattr(runtime, "find_text", None)):
        return None
    if runtime.find_text(MULTIPLAYER_VITALITY_EXHAUSTED_KEYWORDS, roi=CENTER_TOAST_ROI, frame=frame) is not None:
        return "vitality_exhausted"
    if runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=frame) is not None:
        return "low_stamina"
    return None


def _execute_side_chop(
    runtime: Runtime,
    adapter: ForegroundInput,
    vision: TreeChoppingVision,
    food_vision: FoodVision,
    tile: LowAngleChopTile,
    *,
    chop_hold_s: float,
    pickup_hold_s: float,
    auto_eat: bool,
    dialogue_detector: DialogueDetector | None,
) -> tuple[str, int]:
    """Step sideways onto `tile`, swing the axe, hold `F` to collect wood, and return to the road."""
    food_added = 0
    step_out = "left" if tile.side == "left" else "right"
    step_back = "right" if tile.side == "left" else "left"

    # Fine vertical alignment toward `CHOP_TARGET_Y` before stepping sideways:
    # `dy > 0` means tile is closer to bottom (walk `S` slightly); `dy < 0` means slightly behind (tap `W`).
    if abs(tile.dy) > _CHOP_ROW_TOL_Y:
        v_key = "backward" if tile.dy > 0.0 else "forward"
        v_dur = max(0.06, min(0.18, abs(tile.dy) / 360.0))
        _hold_binding_timed(adapter, v_key, v_dur)
        runtime.sleep(0.08)

    # Step sideways onto the chop spot (trunk behind the tile stops overshoot).
    _hold_binding_timed(adapter, step_out, 0.36)
    runtime.sleep(0.10)

    # Hold primary action to swing axe continuously, checking stamina/vitality mid-hold.
    hold_total = max(1.0, float(chop_hold_s) if chop_hold_s > 0.0 else tc.DEFAULT_CHOP_HOLD_S)
    outcome = "ok"
    elapsed = 0.0
    adapter.check()
    with adapter.pressed("primary_action"):
        while elapsed < hold_total and not runtime.stopped:
            tick = min(0.45, hold_total - elapsed)
            adapter.wait(tick, restore=False)
            elapsed += tick
            frame = runtime.capture()
            toast = _check_center_toast(runtime, frame)
            if toast == "vitality_exhausted":
                outcome = "vitality_exhausted"
                break
            if toast == "low_stamina":
                outcome = "low_stamina"
                break

    if outcome == "low_stamina":
        ok_eat, eaten_now, _ = _ensure_stamina(
            runtime,
            adapter,
            vision,
            food_vision,
            runtime.capture(),
            auto_eat=auto_eat,
            force_eat=True,
            dialogue_detector=dialogue_detector,
        )
        food_added += eaten_now
        if not ok_eat:
            _hold_binding_timed(adapter, step_back, 0.36)
            return ("stamina_exhausted", food_added)
        outcome = "ok"

    # Collect dropped logs with `F` hold before returning to the white line.
    if outcome == "ok" and not runtime.stopped:
        runtime.sleep(0.15)
        _hold_binding_timed(adapter, "interact", max(0.3, float(pickup_hold_s)))
        runtime.sleep(0.08)

    # Return to the road center line.
    if not runtime.stopped:
        _hold_binding_timed(adapter, step_back, 0.36)
        runtime.sleep(0.10)
    return (outcome, food_added)


def run_low_angle_backward_route(
    runtime: Runtime,
    adapter: ForegroundInput,
    vision: TreeChoppingVision,
    *,
    pitch_up_dy: int = DEFAULT_LOWANGLE_PITCH_UP_DY,
    chop_hold_s: float = tc.DEFAULT_CHOP_HOLD_S,
    pickup_hold_s: float = tc.DEFAULT_PICKUP_HOLD_S,
    walk_step_s: float = tc.DEFAULT_WALK_STEP_S,
    auto_eat: bool = True,
    max_trees: int = tc.DEFAULT_MAX_TREES,
    max_grid_steps: int = tc.DEFAULT_MAX_GRID_STEPS,
    food_vision: FoodVision | None = None,
    dialogue_detector: DialogueDetector | None = None,
    reconnect_guard: NetworkReconnectGuard | None = None,
    segmenter: ViewGenSegmenterProtocol | None = None,
) -> TreeChoppingResult:
    """Run fixed low-angle backward-walk tree chopping along a white-line route."""
    seg = get_chop_viewgen_segmenter() if segmenter is None else segmenter
    if seg is None or not seg.ready:
        runtime.log("未加载低俯角 5 类视角泛化模型（resource/model/tree/chop_viewgen_seg.onnx），无法启动低俯角倒走砍树。")
        return TreeChoppingResult(False, 0, 0, 0, "model_unavailable")

    f_vision = (
        FoodVision(horizontal_scale_fn=lambda: getattr(runtime, "capture_horizontal_scale", 1.0))
        if food_vision is None
        else food_vision
    )
    net_guard = NetworkReconnectGuard() if reconnect_guard is None else reconnect_guard
    trees_chopped = 0
    grid_steps = 0
    food_eaten = 0
    memories: list[_BackwardChopMemory] = []

    try:
        if not ensure_axe_equipped(runtime, adapter, vision):
            return TreeChoppingResult(False, 0, 0, 0, "axe_equip_failed")

        init_frame = runtime.capture()
        _ensure_walk_mode(runtime, adapter, init_frame)

        # Calibrate fixed low-angle chase pitch (or keep current manual pitch if `pitch_up_dy == 0`).
        if pitch_up_dy > 0:
            runtime.log(f"正在按俯仰角标定锁定低俯角镜头（先压至最俯视限位，再上抬 dy={pitch_up_dy}）...")
            lock_low_angle_pitch(runtime, adapter, pitch_up_dy=pitch_up_dy)
        else:
            runtime.log("低俯角俯仰角偏移设为 0：保持当前手动视角运行。")

        # Brief `S` nudge so the character turns to face the camera in backward-walk stance.
        _hold_binding_timed(adapter, "backward", 0.12)
        runtime.sleep(0.12)

        start_frame = runtime.capture()
        if start_frame is None:
            runtime.log("未获取到游戏画面，低俯角倒走砍树停止。")
            return TreeChoppingResult(False, 0, 0, 0, "empty_frame")
        tc._save_trace_snapshot("00_lowangle_start", start_frame)

        start_view = observe_low_angle_route(start_frame, segmenter=seg)
        if start_view is None or not start_view.has_line:
            runtime.log(
                "未在角色脚下 ROI 区域检测到白线：请站在耕种土路白线上，将镜头调整至白线从脚下向屏幕底边延伸后再启动"
                "（如角度偏高/偏低，可调整「低俯角抬头量 pitch_up_dy」参数）。"
            )
            return TreeChoppingResult(False, 0, 0, 0, "no_start_line")

        runtime.log(
            f"低俯角倒走砍树已启动（pitch_up_dy={pitch_up_dy}，脚下白线 x={start_view.rail_x}，"
            f"y范围={start_view.line_y_bounds}，白线像素={start_view.under_feet_line_px}，"
            f"长按砍树 {chop_hold_s:.1f}s，长按拾取 {pickup_hold_s:.1f}s）。"
        )

        # Startup yaw trim & lateral centering
        if _trim_backward_yaw(runtime, adapter, start_view):
            f_after = runtime.capture()
            if f_after is not None:
                v_after = observe_low_angle_route(f_after, segmenter=seg)
                if v_after is not None:
                    _recenter_on_rail(runtime, adapter, v_after)
        else:
            _recenter_on_rail(runtime, adapter, start_view)

        lost_streak = 0
        dead_end_streak = 0
        yaw_trim_streak = 0
        last_yaw_sign = 0
        step_cap = max(1, int(max_grid_steps))
        tree_cap = max(0, int(max_trees))

        while grid_steps < step_cap and not runtime.stopped:
            frame = runtime.capture()
            if frame is None:
                return TreeChoppingResult(False, trees_chopped, grid_steps, food_eaten, "empty_frame")

            rec_res = net_guard.check_and_recover(runtime, frame, adapter=adapter, require_visual_hint=True)
            if isinstance(rec_res, NetworkStopped):
                return TreeChoppingResult(False, trees_chopped, grid_steps, food_eaten, "stopped")
            if isinstance(rec_res, NetworkFatal):
                return TreeChoppingResult(False, trees_chopped, grid_steps, food_eaten, "network_fatal")
            if isinstance(rec_res, NetworkRecovered):
                lock_low_angle_pitch(runtime, adapter, pitch_up_dy=pitch_up_dy)
                memories.clear()
                continue

            dismissed, frame = dismiss_fishing_blocking_popup(runtime, frame)
            if dismissed:
                runtime.sleep(0.20)
                continue

            ok_eat, eaten_now, frame_after = _ensure_stamina(
                runtime,
                adapter,
                vision,
                f_vision,
                frame,
                auto_eat=auto_eat,
                dialogue_detector=dialogue_detector,
            )
            food_eaten += eaten_now
            if not ok_eat:
                return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "stamina_exhausted")
            if frame_after is not None:
                frame = frame_after

            view = observe_low_angle_route(frame, segmenter=seg)
            if view is None or not view.has_line:
                lost_streak += 1
                if lost_streak <= 2:
                    # Brief foreground obstruction (canopy / vending machine passing camera): cautious `S` step.
                    runtime.log(f"脚下白线暂时被前景遮挡（第 {lost_streak} 次），小步倒走越过遮挡。", detail=True)
                    _hold_binding_timed(adapter, "backward", max(0.14, float(walk_step_s)))
                    grid_steps += 1
                    _shift_memories_backward(memories, _STEP_BACKWARD_PROGRESS_PX)
                    runtime.sleep(0.10)
                    continue
                if lost_streak >= _MAX_CONSECUTIVE_LOST_FRAMES:
                    tc._save_trace_snapshot("99_lowangle_lost", frame)
                    runtime.log(f"连续 {lost_streak} 帧未在脚下 ROI 检测到白线，低俯角倒走砍树安全停止（共完成 {trees_chopped} 处）。")
                    return TreeChoppingResult(False, trees_chopped, grid_steps, food_eaten, "line_lost")
                runtime.sleep(0.12)
                continue

            lost_streak = 0

            # 1. Check ready-to-chop side tiles right beside feet BEFORE walking past them.
            ready_tile = _pick_ready_tile(view, memories)
            if ready_tile is not None:
                outcome, eaten_now = _execute_side_chop(
                    runtime,
                    adapter,
                    vision,
                    f_vision,
                    ready_tile,
                    chop_hold_s=chop_hold_s,
                    pickup_hold_s=pickup_hold_s,
                    auto_eat=auto_eat,
                    dialogue_detector=dialogue_detector,
                )
                food_eaten += eaten_now
                memories.append(_BackwardChopMemory(ready_tile.side, ready_tile.dx, ready_tile.dy))
                if outcome == "vitality_exhausted":
                    runtime.log(f"检测到「联机生机值已耗尽」提示，自动砍树安全停止（共完成 {trees_chopped} 处）。")
                    return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "vitality_exhausted")
                if outcome == "stamina_exhausted":
                    return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "stamina_exhausted")
                trees_chopped += 1
                if tree_cap > 0 and trees_chopped >= tree_cap:
                    runtime.log(f"已达到设定砍树上限（{trees_chopped} 处），自动砍树完成。")
                    return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "max_trees_reached")
                continue

            # 2. Check 90-deg corner visible inside under-feet ROI (`y in [520, 720]`).
            if view.branch_side is not None and not view.bottom_continues:
                turn_sign = backward_camera_turn_sign(view.branch_side)
                side_zh = "右侧" if view.branch_side == "right" else "左侧"
                dir_zh = "逆时针" if turn_sign < 0 else "顺时针"
                runtime.log(
                    f"脚下检测到向{side_zh}拐弯（branch_px={view.branch_px}, y={view.branch_y}），"
                    f"倒走视角{dir_zh}旋转 90° 对齐新路段。"
                )
                # Step slightly onto the corner pivot if the corner bar is still near the bottom edge.
                if view.branch_y is not None and view.branch_y > 635.0:
                    _hold_binding_timed(adapter, "backward", 0.16)
                    runtime.sleep(0.08)
                _rotate_camera_dx(
                    runtime,
                    adapter,
                    turn_sign * _QUARTER_TURN_TOTAL_DX,
                    steps=_QUARTER_TURN_STEPS,
                )
                memories.clear()
                dead_end_streak = 0
                # Re-trim yaw & recenter on the new straight leg after turning.
                f_post = runtime.capture()
                if f_post is not None:
                    v_post = observe_low_angle_route(f_post, segmenter=seg)
                    if v_post is not None:
                        _trim_backward_yaw(runtime, adapter, v_post)
                        _recenter_on_rail(runtime, adapter, v_post)
                continue

            # 3. Confirm route dead-end across 2 consecutive frames.
            if view.dead_end_likely:
                dead_end_streak += 1
                if dead_end_streak >= 2:
                    tc._save_trace_snapshot("03_lowangle_end", frame)
                    runtime.log(f"已倒走至白线路线终点，自动砍树完成（共完成 {trees_chopped} 处砍树点）。")
                    return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "route_end")
                runtime.sleep(0.14)
                continue
            dead_end_streak = 0

            # 4. Keep yaw aligned and feet centered on the under-feet white line.
            if yaw_trim_streak < _MAX_CONSECUTIVE_YAW_TRIMS:
                want_sign = -1 if view.rail_angle_deg > 0.0 else 1
                scale = 0.5 if (last_yaw_sign != 0 and want_sign != last_yaw_sign) else 1.0
                dx_sent = _trim_backward_yaw(runtime, adapter, view, gain_scale=scale)
                if dx_sent != 0:
                    yaw_trim_streak += 1
                    last_yaw_sign = 1 if dx_sent > 0 else -1
                    continue
            yaw_trim_streak = 0
            last_yaw_sign = 0
            if _recenter_on_rail(runtime, adapter, view):
                continue

            # 5. Advance one step backwards (`S` = toward screen bottom).
            _hold_binding_timed(adapter, "backward", float(walk_step_s))
            grid_steps += 1
            _shift_memories_backward(memories, _STEP_BACKWARD_PROGRESS_PX)
            runtime.sleep(0.08)

        if runtime.stopped:
            return TreeChoppingResult(False, trees_chopped, grid_steps, food_eaten, "stopped")
        runtime.log(f"已达到单趟最大步数上限（{step_cap} 步），自动砍树停止（共完成 {trees_chopped} 处）。")
        return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "max_steps_reached")
    except NavigationError:
        if runtime.stopped:
            runtime.log(f"自动砍树已手动停止（共完成 {trees_chopped} 处砍树点）。")
        raise
    finally:
        adapter.release()
