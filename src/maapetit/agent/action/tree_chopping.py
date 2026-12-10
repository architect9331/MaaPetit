"""Top-down road-following auto tree-chopping pipeline for 《星布谷地》(Petit Planet).

Layout: a 1-tile-wide continuous main road laid 1 tile away from tree trunks, with a task-spot (chop) tile
placed right against each trunk between the road and the tree (either side of the road).

1. Auto-equips the axe via the `Tab` radial tool wheel, disables sprint, locks maximum top-down pitch,
   self-calibrates the live CIE Lab tile colors, and rotates the camera so the main road runs UP the
   screen (`W` = forward along the road).
2. Walks `W` along the road; whenever an unchopped chop spur sits beside the current row, aligns the row,
   steps `A` (left) / `D` (right) onto it (the trunk behind it stops any overshoot), swings `chop_hits`
   times, holds `F` to pick up, and steps back onto the road.
3. Every chopped tile is tracked on screen (and re-mapped across corner camera turns) so it is never
   chopped twice.
4. At a 90-deg road corner, rotates the camera ±90 deg so the new leg runs up again; stops at the road's
   dead end or when the bag is full.
"""
from __future__ import annotations

from dataclasses import dataclass
import math
import time
from typing import Any, Mapping

import cv2
import numpy as np

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent import diagnostics
from maapetit.agent.daily.exploration import DialogueDetector, PickupDetector
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_vision import (
    BAG_FULL_KEYWORDS,
    CENTER_TOAST_ROI,
    MAX_EAT_ATTEMPTS,
    NO_STAMINA_KEYWORDS,
    dismiss_fishing_blocking_popup,
    make_pre_eat_ready_fn,
)
from maapetit.agent.food_vision import FoodVision, perform_safe_eat
from maapetit.agent.game_keys import Binding
from maapetit.agent.game_view import display_profile
from maapetit.agent.navigation.beacon_nav import VK_LSHIFT, _is_sprinting
from maapetit.agent.navigation.controller import ForegroundInput, relative_camera
from maapetit.agent.network_recovery import NetworkReconnectGuard
from maapetit.agent.registration import agent_action
from maapetit.agent.task_control import TaskStopped
from maapetit.agent.tree_chopping_vision import (
    CANOPY_OCCLUSION_MIN_RATIO,
    CARDINAL_DIRS,
    CENTER_PATH_MIN_RATIO,
    DEFAULT_TILE_PRESET_NAME,
    DIR_TO_KEY_NAME,
    ForwardChopTile,
    PLAYER_TILE_CENTER_XY,
    TileGridSnapshot,
    TileLabCalibration,
    TilePreset,
    TreeChoppingVision,
    analyze_tile_grid,
    any_tile_near_player,
    build_tile_preset,
    calibrate_path_lab_anchor,
    choose_forward_quarter_turns,
    detect_cardinal_tree_direction,
    ensure_axe_equipped,
    estimate_grid_skew_deg,
    evaluate_view_visibility,
    observe_forward_view,
    path_ratio_under_feet,
    preferred_quarter_turn_for_open_foreground,
    resolve_tile_preset,
    rotate_cardinal_dir,
)


_LSHIFT_BINDING = Binding("key", VK_LSHIFT)

DEFAULT_CHOP_HITS: int = 3
DEFAULT_CHOP_INTERVAL_S: float = 1.0
DEFAULT_PICKUP_HOLD_S: float = 1.0
DEFAULT_WALK_STEP_S: float = 0.22
DEFAULT_MAX_GRID_STEPS: int = 600
DEFAULT_MAX_TREES: int = 0  # 0 = unlimited until end of tile route

YAW_ALIGN_TOL_DEG: float = 2.5
YAW_DRIFT_RETRIM_DEG: float = 6.5
YAW_PX_PER_DEG: float = 17.2
YAW_DAMPED_PX_PER_DEG: float = 12.2
YAW_CAMERA_SETTLE_S: float = 0.18

CALIBRATION_COLUMN_HALF_WIDTH_PX: int = 60
CALIBRATION_MAX_JUMP_A: int = 9
CALIBRATION_MAX_JUMP_B: int = 13
CALIBRATION_MAX_JUMP_L: int = 45

CHOP_CENTER_TOL_X: float = 18.0
CHOP_CENTER_TOL_Y: float = 15.0
RIBBON_LATERAL_TOL_X: float = 17.0
RIBBON_LATERAL_TOL_Y: float = 15.0
STALL_MOTION_MAD_MIN: float = 1.2


@dataclass(frozen=True)
class TreeChoppingResult:
    succeeded: bool
    trees_chopped: int
    grid_steps: int
    food_eaten: int
    stop_reason: str


def _frame_ground_mad(prev_bgr: np.ndarray | None, curr_bgr: np.ndarray | None) -> float:
    """Measure mean absolute pixel difference in the central ground region to detect movement stall."""
    if (
        prev_bgr is None
        or curr_bgr is None
        or prev_bgr.shape != curr_bgr.shape
        or prev_bgr.ndim != 3
    ):
        return 999.0
    h, w = prev_bgr.shape[:2]
    y0, y1 = int(h * 0.28), max(int(h * 0.28) + 1, int(h * 0.78))
    x0, x1 = int(w * 0.18), max(int(w * 0.18) + 1, int(w * 0.82))
    pg = cv2.cvtColor(prev_bgr[y0:y1, x0:x1], cv2.COLOR_BGR2GRAY)
    cg = cv2.cvtColor(curr_bgr[y0:y1, x0:x1], cv2.COLOR_BGR2GRAY)
    return float(np.mean(cv2.absdiff(pg, cg))) if pg.size > 0 else 0.0


def _hold_binding_timed(adapter: ForegroundInput, binding_name: str, seconds: float) -> None:
    """Hold a single logical `GameKeys` key or mouse button safely for `seconds`."""
    dur = float(seconds)
    if dur <= 0.0:
        return
    adapter.check()
    binding = adapter.bindings.get(binding_name)
    if binding.kind == "mouse":
        adapter.click_mouse(binding.code, seconds=dur)
        return
    adapter._down(binding)
    try:
        adapter.wait(dur, restore=False)
    finally:
        adapter._up(binding)


def _walk_forward_with_trim(
    adapter: ForegroundInput,
    seconds: float,
    lateral_binding: str | None,
    lateral_s: float,
) -> None:
    """Hold `forward` for `seconds`, also holding `lateral_binding` (`left`/`right`) for the first `lateral_s`.

    A separate `A`/`D` tap from standstill barely moves the character in game (live 21:00 run: four
    0.12 s taps left a 40-50 px offset from the road column unchanged, while costing a stop + an extra
    capture each step); steering while already walking moves it sideways right away.
    """
    dur = float(seconds)
    lat = float(lateral_s) if lateral_binding else 0.0
    if lat < LATERAL_TRIM_MIN_S * 0.5 or dur <= 0.0:
        _hold_binding_timed(adapter, "forward", dur)
        return
    lat = max(LATERAL_TRIM_MIN_S, min(lat, dur))
    if dur - lat < LATERAL_TRIM_MIN_S:
        lat = dur
    adapter.check()
    fwd = adapter.bindings.get("forward")
    side = adapter.bindings.get(lateral_binding)
    adapter._down(fwd)
    try:
        adapter._down(side)
        try:
            adapter.wait(lat, restore=False)
        finally:
            adapter._up(side)
        if dur - lat > 0.0:
            adapter.wait(dur - lat, restore=False)
    finally:
        adapter._up(fwd)


def _tap_primary_action(runtime: Runtime, adapter: ForegroundInput, seconds: float = 0.06) -> bool:
    """Trigger one tool swing via logical `primary_action` (default `MouseLeft`)."""
    adapter.check()
    binding = adapter.bindings.get("primary_action")
    if binding.kind == "mouse":
        return bool(adapter.click_mouse(binding.code, seconds=seconds))
    return bool(runtime.controller.post_click_key(binding.code).wait().succeeded)


def _pitch_to_top_down(
    runtime: Runtime,
    adapter: ForegroundInput,
    *,
    steps: int = 7,
    dy_step: int = 200,
) -> None:
    """Push third-person camera pitch smoothly to the maximum top-down angle."""
    adapter.check()
    for _ in range(max(1, int(steps))):
        if runtime.stopped:
            return
        relative_camera(runtime.controller, 0, int(dy_step))
        runtime.sleep(0.03)
    runtime.sleep(0.08)


def _ensure_walk_mode(runtime: Runtime, adapter: ForegroundInput, frame: np.ndarray | None) -> None:
    """Disable sprint if active so grid-cell micro-steps never overshoot corners."""
    if frame is None or not _is_sprinting(frame):
        return
    adapter.check()
    adapter._down(_LSHIFT_BINDING)
    try:
        adapter.wait(0.04, restore=False)
    finally:
        adapter._up(_LSHIFT_BINDING)
    runtime.sleep(0.08)


def _save_trace_snapshot(tag: str, frame: np.ndarray | None) -> None:
    """Save a UID-masked overwrite-in-place diagnostic frame under `debug/chop_tree_trace/`."""
    if frame is None or not getattr(frame, "size", 0):
        return
    try:
        trace_dir = diagnostics.ROOT / "debug" / "chop_tree_trace"
        trace_dir.mkdir(parents=True, exist_ok=True)
        diagnostics.save_image(trace_dir / f"{tag}.jpg", frame, full_frame=True)
    except Exception:
        pass


TRACE_SEQ_DIR_NAME = "seq"
TRACE_SEQ_KEEP = 80


def _reset_trace_sequence() -> None:
    """Clear the rolling per-step frames of the previous run."""
    try:
        seq_dir = diagnostics.ROOT / "debug" / "chop_tree_trace" / TRACE_SEQ_DIR_NAME
        if seq_dir.is_dir():
            for old in seq_dir.glob("*.jpg"):
                old.unlink(missing_ok=True)
    except Exception:
        pass


def _save_trace_step(step_idx: int, frame: np.ndarray | None) -> None:
    """Keep the last `TRACE_SEQ_KEEP` loop frames as `seq/NNN.jpg` (index matches the `#NNN` detail log)."""
    if frame is None or not getattr(frame, "size", 0):
        return
    try:
        seq_dir = diagnostics.ROOT / "debug" / "chop_tree_trace" / TRACE_SEQ_DIR_NAME
        seq_dir.mkdir(parents=True, exist_ok=True)
        stale = seq_dir / f"{step_idx - TRACE_SEQ_KEEP:03d}.jpg"
        if step_idx >= TRACE_SEQ_KEEP and stale.exists():
            stale.unlink(missing_ok=True)
        diagnostics.save_image(seq_dir / f"{step_idx:03d}.jpg", frame, full_frame=True)
    except Exception:
        pass


def _align_camera_grid_yaw(
    runtime: Runtime,
    adapter: ForegroundInput,
    preset: TilePreset,
    *,
    max_iters: int = 7,
    tol_deg: float = YAW_ALIGN_TOL_DEG,
    calibration: TileLabCalibration | None = None,
) -> float | None:
    """Damped closed-loop horizontal camera alignment using 4-fold polygon-edge tile datum."""
    prev_skew: float | None = None

    for _ in range(max(1, int(max_iters))):
        if runtime.stopped:
            return prev_skew
        frame = runtime.capture()
        if frame is None:
            return prev_skew
        skew = estimate_grid_skew_deg(frame, preset=preset, calibration=calibration)
        if skew is None:
            return prev_skew
        prev_skew = skew
        if abs(skew) <= tol_deg:
            return skew

        raw_dx = int(round(skew * YAW_DAMPED_PX_PER_DEG))
        dx = max(-220, min(220, raw_dx))
        if abs(dx) < 16:
            dx = 16 if skew >= 0.0 else -16
        adapter.check()
        relative_camera(runtime.controller, dx, 0)
        runtime.sleep(YAW_CAMERA_SETTLE_S)

    _pitch_to_top_down(runtime, adapter, steps=2, dy_step=160)
    runtime.sleep(0.08)
    final_frame = runtime.capture()
    return (
        estimate_grid_skew_deg(final_frame, preset=preset, calibration=calibration)
        if final_frame is not None
        else prev_skew
    )


def _rotate_camera_quarter_turn(
    runtime: Runtime,
    adapter: ForegroundInput,
    preset: TilePreset,
    quarter_turns: int,
    *,
    calibration: TileLabCalibration | None = None,
) -> float | None:
    """Rotate horizontal camera by `k * 90 deg` (`+1` CCW ground, `-1` CW ground, `2` = 180 deg) and snap datum."""
    k = int(quarter_turns)
    if k == 0:
        return _align_camera_grid_yaw(runtime, adapter, preset, max_iters=4, calibration=calibration)
    turns = 2 if abs(k) >= 2 else 1
    sign = 1 if k > 0 else -1
    rem_dx = int(round(sign * turns * 90.0 * YAW_PX_PER_DEG))
    adapter.check()
    while rem_dx != 0 and not runtime.stopped:
        chunk = max(-260, min(260, rem_dx))
        relative_camera(runtime.controller, chunk, 0)
        rem_dx -= chunk
        runtime.sleep(0.055)
    if runtime.stopped:
        return None
    runtime.sleep(YAW_CAMERA_SETTLE_S)
    _pitch_to_top_down(runtime, adapter, steps=2, dy_step=160)
    return _align_camera_grid_yaw(runtime, adapter, preset, max_iters=6, calibration=calibration)


def _ensure_unoccluded_cardinal_view(
    runtime: Runtime,
    adapter: ForegroundInput,
    preset: TilePreset,
    frame: np.ndarray,
    *,
    max_quarter_turns: int = 2,
) -> tuple[np.ndarray, int]:
    """If foreground/overhead tree canopies block the current 4-way camera angle, rotate `±90 deg` to open ground.

    Returns `(latest_frame, total_quarter_turns_cw)`.
    """
    curr = frame
    total_q = 0
    vis = evaluate_view_visibility(curr, preset=preset)
    if not vis.is_occluded:
        return (curr, 0)

    q_step = preferred_quarter_turn_for_open_foreground(vis)
    for _ in range(max(1, int(max_quarter_turns))):
        if runtime.stopped:
            break
        _rotate_camera_quarter_turn(runtime, adapter, preset, q_step)
        nxt = runtime.capture()
        if nxt is None:
            break
        total_q += q_step
        curr = nxt
        vis_now = evaluate_view_visibility(curr, preset=preset)
        if not vis_now.is_occluded:
            break
    return (curr, total_q)


def _refresh_calibration(
    frame: np.ndarray | None,
    preset: TilePreset,
    current: TileLabCalibration | None,
    *,
    rail_x: float | None = None,
    road_column: bool = True,
) -> TileLabCalibration | None:
    """Re-sample the road Lab anchor, rejecting jumps that mean we sampled something other than the road.

    Lighting drifts slowly, so a real road re-sample stays close to the last accepted anchor; look-alike
    ground (lavender beach sand matches the night fan-stone rule) differs by ~30 in Lab `b`. Accepting such
    a jump would turn the whole beach into "road", so the previous anchor is kept instead. While walking,
    only the road column (`rail_x`) is sampled.

    Nothing is re-sampled unless the feet stand on road pixels under the current anchor: off the road,
    small accepted steps toward grass / cliff stone would otherwise creep the anchor away from the road.
    """
    if frame is None:
        return current
    if current is not None and path_ratio_under_feet(frame, preset, calibration=current) < CENTER_PATH_MIN_RATIO:
        return current
    ox, oy = PLAYER_TILE_CENTER_XY
    if road_column:
        cx = int(round(rail_x)) if rail_x is not None else int(ox)
        cand = calibrate_path_lab_anchor(
            frame,
            preset=preset,
            origin_xy=(cx, int(oy)),
            column_half_width=CALIBRATION_COLUMN_HALF_WIDTH_PX,
        )
    else:
        cand = calibrate_path_lab_anchor(frame, preset=preset)
    if cand is None:
        return current
    if current is None:
        return cand
    if (
        abs(cand.a_ref - current.a_ref) > CALIBRATION_MAX_JUMP_A
        or abs(cand.b_ref - current.b_ref) > CALIBRATION_MAX_JUMP_B
        or abs(cand.l_ref - current.l_ref) > CALIBRATION_MAX_JUMP_L
    ):
        return current
    return cand


def _has_bag_full_toast(runtime: Runtime, frame: np.ndarray | None) -> bool:
    if frame is None or not callable(getattr(runtime, "find_text", None)):
        return False
    return runtime.find_text(BAG_FULL_KEYWORDS, roi=CENTER_TOAST_ROI, frame=frame) is not None


def _has_low_stamina_signal(
    runtime: Runtime,
    food_vision: FoodVision,
    frame: np.ndarray | None,
) -> bool:
    if frame is None:
        return False
    if food_vision.ready or food_vision.toast_ready:
        st = food_vision.inspect(frame)
        if st.low_stamina_toast or (st.hud_visible and st.hunger_zero):
            return True
    if callable(getattr(runtime, "find_text", None)):
        if runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=frame) is not None:
            return True
    return False


def _make_axe_idle_ready_fn(
    runtime: Runtime,
    vision: TreeChoppingVision,
    dialogue_detector: DialogueDetector | None = None,
):
    """Build the single-argument `ready(frame)` callback expected by `perform_safe_eat`.

    Reuses the shared fishing pre-eat guard (dialogue / map overlay / incoming-call popups) and adds the
    axe HUD check: the bottom-right `Tab` tool badge must be visible (idle, not mid-swing or in a menu).
    """
    shared_guard = make_pre_eat_ready_fn(None, dialogue_detector=dialogue_detector)

    def _ready(frame: np.ndarray | None) -> bool:
        if frame is None:
            return False
        if shared_guard is not None and not shared_guard(frame):
            return False
        if vision.tool_tab_ready and not vision.is_tool_visible(frame, runtime=runtime):
            return False
        return True

    return _ready


def _ensure_stamina(
    runtime: Runtime,
    adapter: ForegroundInput,
    vision: TreeChoppingVision,
    food_vision: FoodVision,
    frame: np.ndarray | None,
    *,
    auto_eat: bool,
    force_eat: bool = False,
    dialogue_detector: DialogueDetector | None = None,
) -> tuple[bool, int, np.ndarray | None]:
    """Check zero-hunger HUD (or forced low-stamina toast) and safely press `Z` to eat if enabled."""
    if frame is None:
        return (True, 0, frame)
    need_eat = force_eat
    food_st = food_vision.inspect(frame) if food_vision.ready else None
    if not need_eat:
        if food_st is None or not (food_st.hud_visible and food_st.hunger_zero):
            return (True, 0, frame)

    adapter.release()
    if not auto_eat:
        runtime.log("检测到角色没有力气且未开启自动吃食物，自动砍树安全停止。")
        return (False, 0, frame)
    if food_st is not None and food_st.hud_visible and not food_st.food_configured:
        runtime.log("检测到角色没有力气，但快捷栏未配置便携食物，自动砍树安全停止。")
        return (False, 0, frame)

    ready_fn = _make_axe_idle_ready_fn(runtime, vision, dialogue_detector=dialogue_detector)
    ate_ok, eaten_now, latest = perform_safe_eat(
        runtime,
        food_vision,
        frame,
        max_attempts=MAX_EAT_ATTEMPTS,
        idle_hud_ready_fn=ready_fn,
        pre_eat_ready_fn=ready_fn,
        pre_eat_settle_s=0.12,
    )
    if ate_ok:
        if eaten_now > 0:
            runtime.log("检测到体力不足，已自动按 Z 补充食物。", detail=True)
        return (True, eaten_now, latest)

    runtime.log("连续按 Z 后仍未能恢复体力（便携食物已耗尽或处于冷却），自动砍树安全停止。")
    return (False, 0, latest)


def _nudge_offset_xy(
    adapter: ForegroundInput,
    dx_px: float,
    dy_px: float,
    *,
    tol_x: float,
    tol_y: float,
    gain_s_per_px: float = 0.0022,
    min_pulse_s: float = 0.045,
    max_pulse_s: float = 0.14,
) -> bool:
    """Apply pure single-axis cardinal `W/A/S/D` micro-pulses to center `(dx_px, dy_px)`."""
    acted = False
    if abs(dx_px) > tol_x:
        key_x = "right" if dx_px > 0.0 else "left"
        dur_x = max(min_pulse_s, min(max_pulse_s, abs(dx_px) * gain_s_per_px))
        _hold_binding_timed(adapter, key_x, dur_x)
        acted = True
    if abs(dy_px) > tol_y:
        key_y = "backward" if dy_px > 0.0 else "forward"
        dur_y = max(min_pulse_s, min(max_pulse_s, abs(dy_px) * (gain_s_per_px * 1.15)))
        _hold_binding_timed(adapter, key_y, dur_y)
        acted = True
    return acted


def _fine_center_on_chop_tile(
    runtime: Runtime,
    adapter: ForegroundInput,
    preset: TilePreset,
    initial_grid: TileGridSnapshot,
    *,
    max_adjusts: int = 3,
) -> tuple[TileGridSnapshot, np.ndarray | None]:
    """Fine-center the player onto the current chop tile `(640, 450)` using pure 4-way pulses."""
    ox, oy = PLAYER_TILE_CENTER_XY
    grid = initial_grid
    latest_frame: np.ndarray | None = None
    for _ in range(max(0, int(max_adjusts))):
        if runtime.stopped:
            break
        target_xy = grid.center.centroid_xy or grid.nearest_chop_xy
        if target_xy is None:
            break
        dx = target_xy[0] - float(ox)
        dy = target_xy[1] - float(oy)
        if abs(dx) <= CHOP_CENTER_TOL_X and abs(dy) <= CHOP_CENTER_TOL_Y:
            break
        if not _nudge_offset_xy(
            adapter,
            dx,
            dy,
            tol_x=CHOP_CENTER_TOL_X,
            tol_y=CHOP_CENTER_TOL_Y,
            max_pulse_s=0.11,
        ):
            break
        runtime.sleep(0.06)
        latest_frame = runtime.capture()
        if latest_frame is None:
            break
        grid = analyze_tile_grid(latest_frame, preset=preset)
        if grid.center.kind != "chop":
            break
    return (grid, latest_frame)


def _servo_onto_neighbor_chop_tile(
    runtime: Runtime,
    adapter: ForegroundInput,
    preset: TilePreset,
    move_dir: str,
    initial_grid: TileGridSnapshot,
    *,
    walk_step_s: float = DEFAULT_WALK_STEP_S,
    max_pulses: int = 7,
) -> tuple[bool, TileGridSnapshot | None]:
    """Pure 4-way cardinal visual homing from the current tile onto the adjacent chop tile in `move_dir`."""
    ox, oy = PLAYER_TILE_CENTER_XY
    grid = initial_grid
    key_main = DIR_TO_KEY_NAME[move_dir]

    for _ in range(max(1, int(max_pulses))):
        if runtime.stopped:
            return (False, grid)

        nb = grid.neighbors[move_dir]
        target_xy: tuple[float, float] | None = None
        if nb.kind == "chop" and nb.centroid_xy is not None:
            target_xy = nb.centroid_xy
        elif grid.center.kind == "chop":
            target_xy = grid.center.centroid_xy or grid.nearest_chop_xy
            if target_xy is not None:
                dx = target_xy[0] - float(ox)
                dy = target_xy[1] - float(oy)
                if abs(dx) <= CHOP_CENTER_TOL_X and abs(dy) <= CHOP_CENTER_TOL_Y:
                    return (True, grid)

        if target_xy is not None:
            dx = target_xy[0] - float(ox)
            dy = target_xy[1] - float(oy)
            if grid.center.kind == "chop" and abs(dx) <= CHOP_CENTER_TOL_X and abs(dy) <= CHOP_CENTER_TOL_Y:
                return (True, grid)
            dist = math.hypot(dx, dy)
            if dist <= 36.0:
                _nudge_offset_xy(
                    adapter,
                    dx,
                    dy,
                    tol_x=CHOP_CENTER_TOL_X * 0.75,
                    tol_y=CHOP_CENTER_TOL_Y * 0.75,
                    max_pulse_s=0.12,
                )
            else:
                primary_err = abs(dx) if move_dir in ("east", "west") else abs(dy)
                dur = max(0.08, min(float(walk_step_s), primary_err * 0.0023))
                _hold_binding_timed(adapter, key_main, dur)
                if move_dir in ("east", "west") and abs(dy) > RIBBON_LATERAL_TOL_Y:
                    _nudge_offset_xy(adapter, 0.0, dy, tol_x=999.0, tol_y=RIBBON_LATERAL_TOL_Y, max_pulse_s=0.07)
                elif move_dir in ("north", "south") and abs(dx) > RIBBON_LATERAL_TOL_X:
                    _nudge_offset_xy(adapter, dx, 0.0, tol_x=RIBBON_LATERAL_TOL_X, tol_y=999.0, max_pulse_s=0.07)
        else:
            _hold_binding_timed(adapter, key_main, min(0.16, float(walk_step_s)))

        runtime.sleep(0.06)
        frame = runtime.capture()
        if frame is None:
            return (False, None)
        grid = analyze_tile_grid(frame, preset=preset)
        if grid.center.kind == "chop":
            cxy = grid.center.centroid_xy or grid.nearest_chop_xy
            if cxy is None or (
                abs(cxy[0] - ox) <= CHOP_CENTER_TOL_X + 6.0
                and abs(cxy[1] - oy) <= CHOP_CENTER_TOL_Y + 6.0
            ):
                return (True, grid)

    return (grid.center.kind == "chop", grid)


def _execute_chop_and_pickup(
    runtime: Runtime,
    adapter: ForegroundInput,
    vision: TreeChoppingVision,
    food_vision: FoodVision,
    pickup_detector: PickupDetector | None,
    dialogue_detector: DialogueDetector | None,
    *,
    ref_frame: np.ndarray | None,
    grid: TileGridSnapshot,
    preset: TilePreset | None = None,
    forced_tree_dir: str | None = None,
    already_facing_tree: bool = False,
    chop_hits: int,
    chop_interval_s: float,
    pickup_hold_s: float,
    auto_eat: bool,
) -> tuple[str, int, str]:
    """Face the adjacent cardinal tree direction (`W` by default on North spurs), chop `chop_hits`x, and hold `F`.

    Returns `(outcome, food_eaten_delta, tree_cardinal_dir)` where `outcome` is `"ok"`,
    `"no_stamina"`, `"bag_full"`, `"stopped"`, or `"axe_lost"`.
    """
    eaten_total = 0

    pre_frame = runtime.capture() if ref_frame is None else ref_frame
    if pre_frame is not None and vision.axe_action_ready and not vision.is_axe_equipped(pre_frame, runtime=runtime):
        if not ensure_axe_equipped(runtime, adapter, vision, frame=pre_frame):
            return ("axe_lost", eaten_total, "north")
        pre_frame = runtime.capture()

    ok_stam, eaten_now, pre_frame = _ensure_stamina(
        runtime,
        adapter,
        vision,
        food_vision,
        pre_frame,
        auto_eat=auto_eat,
        dialogue_detector=dialogue_detector,
    )
    eaten_total += eaten_now
    if not ok_stam:
        return ("no_stamina", eaten_total, "north")

    if forced_tree_dir in CARDINAL_DIRS:
        tree_dir = str(forced_tree_dir)
    else:
        tree_dir = (
            detect_cardinal_tree_direction(pre_frame, grid=grid, preset=preset)
            if pre_frame is not None
            else "north"
        )
    face_key = DIR_TO_KEY_NAME[tree_dir]
    if not already_facing_tree:
        _hold_binding_timed(adapter, face_key, 0.06 if forced_tree_dir else 0.075)
        runtime.sleep(0.12)
    else:
        runtime.sleep(0.06)

    swings_done = 0
    stamina_retries = 0
    total_hits = max(1, int(chop_hits))
    interval = max(0.20, float(chop_interval_s))

    while swings_done < total_hits and not runtime.stopped:
        _tap_primary_action(runtime, adapter, seconds=0.06)

        first_wait = min(0.45, interval * 0.5)
        rest_wait = max(0.0, interval - first_wait)
        runtime.sleep(first_wait)
        mid_frame = runtime.capture()
        if _has_low_stamina_signal(runtime, food_vision, mid_frame):
            if stamina_retries >= MAX_EAT_ATTEMPTS:
                runtime.log("挥斧时检测到体力耗尽且无法继续恢复，自动砍树安全停止。")
                return ("no_stamina", eaten_total, tree_dir)
            stamina_retries += 1
            ok_rec, eaten_rec, after_eat = _ensure_stamina(
                runtime,
                adapter,
                vision,
                food_vision,
                mid_frame,
                auto_eat=auto_eat,
                force_eat=True,
                dialogue_detector=dialogue_detector,
            )
            eaten_total += eaten_rec
            if not ok_rec:
                return ("no_stamina", eaten_total, tree_dir)
            if after_eat is not None and vision.axe_action_ready and not vision.is_axe_equipped(after_eat, runtime=runtime):
                if not ensure_axe_equipped(runtime, adapter, vision, frame=after_eat):
                    return ("axe_lost", eaten_total, tree_dir)
            _hold_binding_timed(adapter, face_key, 0.075)
            runtime.sleep(0.14)
            continue

        if rest_wait > 0.0:
            runtime.sleep(rest_wait)
        swings_done += 1

    if runtime.stopped:
        return ("stopped", eaten_total, tree_dir)

    runtime.sleep(0.22)
    _hold_binding_timed(adapter, "interact", max(0.20, float(pickup_hold_s)))
    runtime.sleep(0.14)

    post_frame = runtime.capture()
    if _has_bag_full_toast(runtime, post_frame):
        runtime.log("检测到背包已满提示，自动砍树已完成并安全停止。")
        return ("bag_full", eaten_total, tree_dir)

    if (
        post_frame is not None
        and pickup_detector is not None
        and pickup_detector.ready
        and pickup_detector.detect(post_frame, runtime=runtime) is not None
    ):
        _hold_binding_timed(adapter, "interact", 0.50)
        runtime.sleep(0.12)
        post_frame2 = runtime.capture()
        if _has_bag_full_toast(runtime, post_frame2):
            runtime.log("检测到背包已满提示，自动砍树已完成并安全停止。")
            return ("bag_full", eaten_total, tree_dir)

    return ("ok", eaten_total, tree_dir)


FORWARD_PX_PER_S: float = 160.0  # On-screen vertical ground speed while walking (75 px/cell * ~2.15 cell/s).
LATERAL_S_PER_PX: float = 0.0047  # Horizontal walking speed ~213 px/s.
SIDE_READY_DY_PX: float = 24.0
SIDE_READY_BEHIND_DY_PX: float = 70.0
RAIL_CENTER_TOL_X: float = 10.0
RAIL_OFF_ROAD_PX: float = 34.0  # Standing on the road reads |rail_dx| <= ~26 px; on a spur ~40-100 px.
SIDE_APPROACH_DY_PX: float = 170.0
CRUISE_STEP_S: float = 0.45
# Steering trim while walking: `A`/`D` held together with `W` moves sideways at ~150-210 px/s right away.
LATERAL_STEER_PX_PER_S: float = 160.0
LATERAL_TRIM_GAIN: float = 0.8
LATERAL_TRIM_MAX_S: float = 0.26
LATERAL_TRIM_MIN_S: float = 0.08
GROUND_FORESHORTEN: float = 0.75
CHOP_MEMORY_MATCH_PX: float = 55.0
CHOP_MEMORY_ANCHOR_PX: float = 80.0
CHOP_MEMORY_FORGET_DY: float = 195.0
MEMORY_RAIL_SHIFT_MIN_PX: float = 12.0
MEMORY_RAIL_SHIFT_MAX_PX: float = 150.0
OFF_ROAD_MAX_RECOVERIES: int = 3


@dataclass
class _ChopMemory:
    """A chopped tile tracked by its on-screen offset from the feet (`pred_dx`, `pred_dy`).

    Tracking the full 2D position (not just road side) keeps a chopped spur remembered even if the
    character drifts sideways onto it, so it is never chopped twice as a "tile under the feet".
    """

    pred_dx: float
    pred_dy: float


def _track_chop_memories(
    memories: list[_ChopMemory],
    tiles: list[ForwardChopTile],
    progress_px: float,
) -> list[ForwardChopTile]:
    """Re-anchor every chopped-tile memory onto its live tile and return only never-chopped tiles.

    Each memory predicts its tile's new position from estimated forward progress and absorbs the nearest
    tile within `CHOP_MEMORY_MATCH_PX`; distinct chop tiles are always >= ~100 px apart.
    """
    absorbed: set[int] = set()
    kept: list[_ChopMemory] = []
    for mem in memories:
        expect_dx = mem.pred_dx
        expect_dy = mem.pred_dy + float(progress_px)
        best_idx: int | None = None
        best_err = CHOP_MEMORY_MATCH_PX
        for idx, tile in enumerate(tiles):
            if idx in absorbed:
                continue
            err = math.hypot(tile.dx - expect_dx, tile.dy - expect_dy)
            if err <= best_err:
                best_idx, best_err = idx, err
        if best_idx is not None:
            mem.pred_dx = tiles[best_idx].dx
            mem.pred_dy = tiles[best_idx].dy
            absorbed.add(best_idx)
        else:
            mem.pred_dy = expect_dy
        if -220.0 <= mem.pred_dy <= CHOP_MEMORY_FORGET_DY:
            kept.append(mem)
    memories[:] = kept
    return [tile for idx, tile in enumerate(tiles) if idx not in absorbed]


def _rotate_chop_memories(memories: list[_ChopMemory], quarter_turns: int) -> None:
    """Re-map chopped-tile memories into the new screen frame after a `k * 90 deg` camera turn at a corner.

    `+1` rotates the ground counter-clockwise on screen (`East -> North`), `-1` clockwise (`West -> North`).
    This keeps the inside-corner tile (adjacent to both legs) from being chopped again on the new leg.
    """
    k = int(quarter_turns)
    out: list[_ChopMemory] = []
    for mem in memories:
        gx = mem.pred_dx
        gy = mem.pred_dy / GROUND_FORESHORTEN
        for _ in range(abs(k)):
            gx, gy = (gy, -gx) if k > 0 else (-gy, gx)
        pred_dy = gy * GROUND_FORESHORTEN
        if abs(gx) <= 260.0 and -220.0 <= pred_dy <= CHOP_MEMORY_FORGET_DY:
            out.append(_ChopMemory(pred_dx=gx, pred_dy=pred_dy))
    memories[:] = out


def _recenter_on_rail(
    runtime: Runtime,
    adapter: ForegroundInput,
    preset: TilePreset,
    calibration: TileLabCalibration | None,
    *,
    tol_px: float = RAIL_CENTER_TOL_X,
    max_pulses: int = 4,
) -> float | None:
    """Closed-loop `A`/`D` pulses until the feet sit on the road column (`rail_x`).

    Returns the last measured `rail_x` (`None` if the road column was never seen), so callers can measure
    how far the ground moved on screen and keep chopped-tile memories aligned.
    """
    ox, _ = PLAYER_TILE_CENTER_XY
    last_rail: float | None = None
    prev_err: float | None = None
    pulses = max(1, int(max_pulses))
    for idx in range(pulses + 1):
        if runtime.stopped:
            break
        latest = runtime.capture()
        if latest is None:
            break
        view = observe_forward_view(latest, preset=preset, calibration=calibration)
        if view.rail_x is None:
            break
        last_rail = view.rail_x
        rdx = view.rail_x - float(ox)
        if abs(rdx) <= tol_px or idx >= pulses:
            break
        # Walking toward a real road column always closes the gap; if it does not, the "road" is a mirage.
        if prev_err is not None and abs(rdx) > prev_err * 0.8:
            break
        prev_err = abs(rdx)
        turn_s = 0.05 if idx == 0 else 0.0
        _hold_binding_timed(
            adapter,
            "right" if rdx > 0.0 else "left",
            max(0.04, min(0.30, turn_s + abs(rdx) * LATERAL_S_PER_PX)),
        )
        runtime.sleep(0.05)
    return last_rail


def _shift_chop_memories(memories: list[_ChopMemory], shift_dx: float, shift_dy: float = 0.0) -> None:
    """Move every chopped-tile memory by a measured on-screen ground shift (`px`)."""
    for mem in memories:
        mem.pred_dx += float(shift_dx)
        mem.pred_dy += float(shift_dy)


def _memory_match_score(
    memories: list[_ChopMemory],
    tiles: list[ForwardChopTile],
    progress_px: float,
    shift_dx: float,
) -> tuple[int, float]:
    """`(matched memories, -total error)` if every memory moved by `shift_dx` (higher is better)."""
    matched, total_err = 0, 0.0
    for mem in memories:
        ex, ey = mem.pred_dx + shift_dx, mem.pred_dy + float(progress_px)
        errs = [math.hypot(t.dx - ex, t.dy - ey) for t in tiles]
        best = min(errs) if errs else math.inf
        if best <= CHOP_MEMORY_MATCH_PX:
            matched += 1
            total_err += best
    return matched, -total_err


def _follow_road_shift(
    memories: list[_ChopMemory],
    tiles: list[ForwardChopTile],
    progress_px: float,
    rail_shift_dx: float,
) -> bool:
    """Move memories with the road column when the character slid sideways between two loop frames.

    Live 21:00 run: at the road tip `W` pushed into a trunk and the game slid the character ~80 px
    sideways; the chopped spur no longer matched its memory and was chopped a second time. The road
    column (`rail_x`) moves on screen exactly as far as the ground does, so the memories follow it,
    unless the visible chop tiles fit the unshifted memories better (a misread rail).
    """
    if not memories or abs(rail_shift_dx) < MEMORY_RAIL_SHIFT_MIN_PX or abs(rail_shift_dx) > MEMORY_RAIL_SHIFT_MAX_PX:
        return False
    if tiles and _memory_match_score(memories, tiles, progress_px, rail_shift_dx) <= _memory_match_score(
        memories, tiles, progress_px, 0.0
    ):
        return False
    _shift_chop_memories(memories, rail_shift_dx)
    return True


def _locate_chopped_tile(
    runtime: Runtime,
    preset: TilePreset,
    calibration: TileLabCalibration | None,
    expect_dx: float,
    expect_dy: float,
) -> ForwardChopTile | None:
    """Find the just-chopped tile live on screen, after the character is back on the road.

    Swinging and the `F` pickup can auto-walk the character toward the tree / dropped log, so the offset
    measured before chopping may be stale by most of a tile. The nearest chop tile within
    `CHOP_MEMORY_ANCHOR_PX` of the expected offset is the one just chopped (distinct tiles are >= ~100 px
    apart). Returns `None` when it is not visible (canopy / sprite).
    """
    frame = runtime.capture()
    if frame is None:
        return None
    view = observe_forward_view(frame, preset=preset, calibration=calibration)
    best: ForwardChopTile | None = None
    best_err = CHOP_MEMORY_ANCHOR_PX
    for tile in view.tiles:
        err = math.hypot(tile.dx - expect_dx, tile.dy - expect_dy)
        if err <= best_err:
            best, best_err = tile, err
    return best


def _select_ready_side_tile(
    tiles: list[ForwardChopTile],
) -> tuple[ForwardChopTile | None, float | None]:
    """Return `(ready_side_tile, nearest_approaching_dy)` among never-chopped side spurs (`A` / `D`).

    A tile is ready on the current row (`-24 <= dy <= +70`; slightly-passed tiles get a short `S` fix-up).
    """
    ready: ForwardChopTile | None = None
    approach_dy: float | None = None
    for tile in tiles:
        if tile.side not in ("west", "east"):
            continue
        if -SIDE_READY_DY_PX <= tile.dy <= SIDE_READY_BEHIND_DY_PX:
            if ready is None or abs(tile.dy) < abs(ready.dy):
                ready = tile
        elif -SIDE_APPROACH_DY_PX <= tile.dy < -SIDE_READY_DY_PX:
            if approach_dy is None or tile.dy > approach_dy:
                approach_dy = tile.dy
    return (ready, approach_dy)


def _execute_side_spur_chop_transaction(
    runtime: Runtime,
    adapter: ForegroundInput,
    vision: TreeChoppingVision,
    food_vision: FoodVision,
    pickup_detector: PickupDetector | None,
    dialogue_detector: DialogueDetector | None,
    *,
    preset: TilePreset,
    calibration: TileLabCalibration | None,
    initial_tile: ForwardChopTile,
    initial_frame: np.ndarray,
    chop_hits: int,
    chop_interval_s: float,
    pickup_hold_s: float,
    auto_eat: bool,
) -> tuple[str, int, float, float]:
    """Side-spur transaction: align the row (`y`) -> tap `A`/`D` to face the tree -> chop + hold `F`.

    The character starts on the road, but the game may auto-walk it onto the spur while swinging / picking
    up; the caller snaps it back onto the road column afterwards.

    Returns `(outcome, food_eaten_delta, chopped_tile_dx, chopped_tile_dy)` measured before chopping.
    """
    ox, oy = PLAYER_TILE_CENTER_XY
    side = initial_tile.side
    tile = initial_tile
    curr = initial_frame

    # 1. Align the row (`y`) with the side spur using short `W` (or `S` if slightly past it) pulses.
    for _ in range(3):
        if runtime.stopped:
            return ("stopped", 0, tile.dx, tile.dy)
        if abs(tile.dy) <= 10.0:
            break
        if tile.dy < 0.0:
            dur = max(0.08, min(0.16, abs(tile.dy) / FORWARD_PX_PER_S))
            _hold_binding_timed(adapter, "forward", dur)
            expect_dy = tile.dy + dur * FORWARD_PX_PER_S
        else:
            dur = max(0.05, min(0.36, abs(tile.dy) / FORWARD_PX_PER_S))
            _hold_binding_timed(adapter, "backward", dur)
            expect_dy = tile.dy - dur * FORWARD_PX_PER_S
        runtime.sleep(0.06)
        nxt = runtime.capture()
        if nxt is None:
            break
        curr = nxt
        view = observe_forward_view(curr, preset=preset, calibration=calibration)
        cands = [t for t in view.side_tiles() if t.side == side and abs(t.dy - expect_dy) <= 60.0]
        if not cands:
            break
        tile = min(cands, key=lambda t: abs(t.dy - expect_dy))

    chopped_dx, chopped_dy = tile.dx, tile.dy
    _save_trace_snapshot("02_last_chop", curr)

    # 2. Stay on the road: one short `A` / `D` tap turns the character toward the tree, which is already
    #    within axe reach from the road. Then swing + hold `F`.
    on_grid = analyze_tile_grid(curr, preset=preset, calibration=calibration)
    outcome, eaten_delta, _ = _execute_chop_and_pickup(
        runtime,
        adapter,
        vision,
        food_vision,
        pickup_detector,
        dialogue_detector,
        ref_frame=curr,
        grid=on_grid,
        preset=preset,
        forced_tree_dir=side,
        already_facing_tree=False,
        chop_hits=chop_hits,
        chop_interval_s=chop_interval_s,
        pickup_hold_s=pickup_hold_s,
        auto_eat=auto_eat,
    )
    return (outcome, eaten_delta, chopped_dx, chopped_dy)


def run_tree_chopping_loop(
    runtime: Runtime,
    adapter: ForegroundInput,
    vision: TreeChoppingVision,
    *,
    tile_preset: str | TilePreset | Mapping[str, Any] | None = DEFAULT_TILE_PRESET_NAME,
    chop_hits: int = DEFAULT_CHOP_HITS,
    chop_interval_s: float = DEFAULT_CHOP_INTERVAL_S,
    pickup_hold_s: float = DEFAULT_PICKUP_HOLD_S,
    walk_step_s: float = DEFAULT_WALK_STEP_S,
    auto_eat: bool = True,
    align_camera: bool = True,
    max_trees: int = DEFAULT_MAX_TREES,
    max_grid_steps: int = DEFAULT_MAX_GRID_STEPS,
    food_vision: FoodVision | None = None,
    pickup_detector: PickupDetector | None = None,
    dialogue_detector: DialogueDetector | None = None,
    reconnect_guard: NetworkReconnectGuard | None = None,
) -> TreeChoppingResult:
    """Road-vertical (`W` = forward) state machine with `A`/`D` side-spur chopping and corner camera sync."""
    preset = resolve_tile_preset(tile_preset)
    f_vision = FoodVision() if food_vision is None else food_vision
    p_detector = PickupDetector() if pickup_detector is None else pickup_detector
    d_detector = DialogueDetector() if dialogue_detector is None else dialogue_detector
    net_guard = NetworkReconnectGuard() if reconnect_guard is None else reconnect_guard

    trees_chopped = 0
    grid_steps = 0
    food_eaten = 0

    try:
        # 1. Auto-equip axe via Tab radial wheel if needed.
        if not ensure_axe_equipped(runtime, adapter, vision):
            return TreeChoppingResult(False, 0, 0, 0, "axe_equip_failed")

        # 2. Switch to calm walking mode and push camera pitch to maximum top-down.
        init_frame = runtime.capture()
        _ensure_walk_mode(runtime, adapter, init_frame)
        if align_camera:
            _pitch_to_top_down(runtime, adapter, steps=7, dy_step=200)

        pre_align_frame = runtime.capture()
        if pre_align_frame is None:
            runtime.log("未获取到游戏画面，自动砍树停止。")
            return TreeChoppingResult(False, 0, 0, 0, "empty_frame")
        _save_trace_snapshot("00_start", pre_align_frame)

        calibration = calibrate_path_lab_anchor(pre_align_frame, preset=preset)

        # 3. If hidden under a foreground tree canopy at startup, swing ±90 deg first.
        if not any_tile_near_player(pre_align_frame, preset=preset, calibration=calibration):
            init_vis = evaluate_view_visibility(pre_align_frame, preset=preset, calibration=calibration)
            if align_camera and (
                init_vis.foreground_canopy_ratio >= 0.16 or init_vis.center_canopy_ratio >= 0.20
            ):
                q_try = preferred_quarter_turn_for_open_foreground(init_vis)
                _rotate_camera_quarter_turn(runtime, adapter, preset, q_try, calibration=calibration)
                retry_f = runtime.capture()
                if retry_f is not None:
                    pre_align_frame = retry_f
                    calibration = calibrate_path_lab_anchor(pre_align_frame, preset=preset) or calibration

        if not any_tile_near_player(pre_align_frame, preset=preset, calibration=calibration):
            runtime.log(
                f"未在角色脚下或周围检测到地砖（当前配色：{preset.label_zh}），"
                "请站在路线起点地砖上启动。"
            )
            return TreeChoppingResult(False, 0, 0, 0, "no_start_tile")

        # 4. Snap camera yaw to the tile grid and orient so the main road runs UP the screen (`W` = forward).
        if align_camera:
            skew = _align_camera_grid_yaw(runtime, adapter, preset, max_iters=7, calibration=calibration)
            aligned_f = runtime.capture()
            if aligned_f is not None:
                calibration = _refresh_calibration(aligned_f, preset, calibration, road_column=False)
                q_orient = choose_forward_quarter_turns(
                    analyze_tile_grid(aligned_f, preset=preset, calibration=calibration),
                    observe_forward_view(aligned_f, preset=preset, calibration=calibration),
                )
                if q_orient != 0:
                    skew = _rotate_camera_quarter_turn(
                        runtime,
                        adapter,
                        preset,
                        q_orient,
                        calibration=calibration,
                    )
                    re_f = runtime.capture()
                    if re_f is not None:
                        aligned_f = re_f
                        calibration = _refresh_calibration(aligned_f, preset, calibration)
                    runtime.log("已自动将镜头旋转至『主路竖直朝前（W 沿路前进）、砍树点位于左右两侧』方位。", detail=True)
                _save_trace_snapshot("01_aligned", aligned_f)
            if skew is not None:
                runtime.log(f"已锁定俯视视角并按主路地砖基准自动回正镜头（残余倾角 {skew:+.1f}°）。", detail=True)

        runtime.log(
            f"自动砍树已启动（地砖方案：{preset.label_zh}，每棵挥斧 {max(1, int(chop_hits))} 次，"
            f"间隔 {float(chop_interval_s):.1f}s，长按拾取 {float(pickup_hold_s):.1f}s）。"
        )

        memories: list[_ChopMemory] = []
        loop_idx = 0
        _reset_trace_sequence()
        ahead_target_dy: float | None = None
        pending_progress_px = 0.0
        progress_since_corner = 999.0
        back_dir = "south"
        inline_done = False
        inline_progress = 0.0
        end_confirm_streak = 0
        canopy_probe_count = 0
        stall_streak = 0
        off_road_recoveries = 0
        prev_rail_x: float | None = None
        prev_walk_frame: np.ndarray | None = None
        ox, oy = PLAYER_TILE_CENTER_XY
        step_cap = max(1, int(max_grid_steps))
        tree_cap = max(0, int(max_trees))

        def _finish_tree(outcome: str) -> TreeChoppingResult | None:
            if outcome == "bag_full":
                return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "bag_full")
            if tree_cap > 0 and trees_chopped >= tree_cap:
                runtime.log(f"已达到设定砍树上限（{trees_chopped} 处），自动砍树完成。")
                return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "max_trees_reached")
            return None

        while grid_steps < step_cap and not runtime.stopped:
            t_loop = time.perf_counter()
            frame = runtime.capture()
            if frame is None:
                return TreeChoppingResult(False, trees_chopped, grid_steps, food_eaten, "empty_frame")

            rec_res = net_guard.check_and_recover(
                runtime,
                frame,
                adapter=adapter,
                require_visual_hint=True,
            )
            if rec_res.status == "recovered":
                if align_camera:
                    _pitch_to_top_down(runtime, adapter, steps=4, dy_step=180)
                    _align_camera_grid_yaw(runtime, adapter, preset, max_iters=4, calibration=calibration)
                prev_walk_frame = None
                prev_rail_x = None
                continue
            if rec_res.status not in ("none", "recovered"):
                return TreeChoppingResult(False, trees_chopped, grid_steps, food_eaten, "network_disconnected")

            if (
                vision.tool_tab_ready
                and not vision.is_tool_visible(frame, runtime=runtime)
                and callable(getattr(runtime, "ocr", None))
            ):
                cleared, refreshed = dismiss_fishing_blocking_popup(runtime, frame)
                if cleared and refreshed is not None:
                    frame = refreshed

            if _has_bag_full_toast(runtime, frame):
                runtime.log(f"检测到背包已满，自动砍树停止（共完成 {trees_chopped} 处砍树点）。")
                return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "bag_full")

            ok_stam, eaten_now, frame = _ensure_stamina(
                runtime,
                adapter,
                vision,
                f_vision,
                frame,
                auto_eat=auto_eat,
                dialogue_detector=d_detector,
            )
            food_eaten += eaten_now
            if not ok_stam:
                return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "no_stamina")
            if frame is None:
                continue

            # Stalled walk step -> no real forward progress happened.
            if prev_walk_frame is not None:
                if _frame_ground_mad(prev_walk_frame, frame) < STALL_MOTION_MAD_MIN:
                    pending_progress_px = 0.0
                    stall_streak += 1
                else:
                    stall_streak = 0
            prev_walk_frame = None

            if grid_steps > 0 and grid_steps % 6 == 0:
                cal_rail = observe_forward_view(frame, preset=preset, calibration=calibration).rail_x
                # Only re-sample while standing on the road column, never off it.
                if cal_rail is not None and abs(cal_rail - float(ox)) <= RAIL_OFF_ROAD_PX:
                    calibration = _refresh_calibration(frame, preset, calibration, rail_x=cal_rail)

            if align_camera and grid_steps > 0 and grid_steps % 5 == 0:
                drift = estimate_grid_skew_deg(frame, preset=preset, calibration=calibration)
                if drift is not None and abs(drift) > YAW_DRIFT_RETRIM_DEG:
                    _align_camera_grid_yaw(runtime, adapter, preset, max_iters=3, calibration=calibration)
                    prev_rail_x = None
                    refreshed = runtime.capture()
                    if refreshed is not None:
                        frame = refreshed

            grid = analyze_tile_grid(frame, preset=preset, calibration=calibration)
            view = observe_forward_view(frame, preset=preset, calibration=calibration)
            # The road column moves on screen exactly as far as the character slid sideways since the last
            # loop frame (trim, trunk collision slide, ...): carry the chopped-tile memories along with it.
            rail_reliable = view.rail_x is not None and progress_since_corner >= 40.0
            rail_followed = 0.0
            if rail_reliable and prev_rail_x is not None:
                d_rail = float(view.rail_x) - prev_rail_x
                if _follow_road_shift(memories, list(view.tiles), pending_progress_px, d_rail):
                    rail_followed = d_rail
            prev_rail_x = float(view.rail_x) if rail_reliable else None
            fresh_tiles = _track_chop_memories(memories, list(view.tiles), pending_progress_px)
            step_progress_px = pending_progress_px
            inline_progress += pending_progress_px
            progress_since_corner += pending_progress_px
            pending_progress_px = 0.0

            # Step trace: one hidden detail line per loop + the matching rolling frame `seq/NNN.jpg`.
            loop_idx += 1
            _save_trace_step(loop_idx, frame)
            nb = grid.neighbors
            runtime.log(
                f"#{loop_idx:03d} 步{grid_steps} 脚下={grid.center.kind}/{path_ratio_under_feet(frame, preset, calibration=calibration):.2f} "
                f"N={nb['north'].kind} W={nb['west'].kind} E={nb['east'].kind} S={nb['south'].kind} "
                f"rail={'-' if view.rail_x is None else f'{view.rail_x - float(ox):+.0f}'} "
                f"ahead={view.ahead_path_px} far={view.far_ahead_path_px} 转角后={progress_since_corner:.0f} "
                f"新砖={[(t.side, round(t.dx), round(t.dy)) for t in fresh_tiles]} 记忆={len(memories)} "
                f"cal={'-' if calibration is None else (calibration.l_ref, calibration.a_ref, calibration.b_ref)}"
                f"{f' 记忆随路平移={rail_followed:+.0f}' if rail_followed else ''} "
                f"感知={(time.perf_counter() - t_loop) * 1000.0:.0f}ms",
                detail=True,
            )

            # Keep walking onto an inline chop tile seen ahead even after the character sprite hides it.
            ahead_fresh = [t for t in fresh_tiles if t.side == "ahead"]
            if ahead_fresh:
                ahead_target_dy = max(t.dy for t in ahead_fresh)
            elif ahead_target_dy is not None:
                ahead_target_dy += step_progress_px
            if ahead_target_dy is not None and ahead_target_dy > 20.0:
                ahead_target_dy = None

            if inline_done and grid.center.kind != "chop" and inline_progress >= 40.0:
                inline_done = False

            # 0. Off the road (e.g. the game auto-walked us onto a spur / toward a dropped log): get back on
            #    the road column before deciding anything. Otherwise the road beside us reads as a 90-deg
            #    corner, the camera turns the wrong way, and `W` walks off the route.
            off_road = (
                view.rail_x is not None
                and progress_since_corner >= 40.0  # Right after a turn `rail_x` comes from the far band only.
                and abs(view.rail_x - float(ox)) > RAIL_OFF_ROAD_PX
                # Feet still on road pixels -> never pull sideways on `rail_x` alone (branch C fine-trims it),
                # unless they stand on a chop tile beside the road column: that is a side spur (never an
                # inline tile, which continues the road column), so get back on the road before branch A.
                and (
                    path_ratio_under_feet(frame, preset, calibration=calibration) < CENTER_PATH_MIN_RATIO
                    or grid.center.kind == "chop"
                )
            )
            if not off_road:
                off_road_recoveries = 0
            elif off_road_recoveries < OFF_ROAD_MAX_RECOVERIES:
                off_road_recoveries += 1
                runtime.log(
                    f"检测到角色偏离主路 {view.rail_x - float(ox):+.0f}px，先横移回到主路再继续。",
                    detail=True,
                )
                final_rail = _recenter_on_rail(runtime, adapter, preset, calibration)
                if final_rail is not None:
                    _shift_chop_memories(memories, final_rail - view.rail_x)
                prev_rail_x = final_rail
                prev_walk_frame = None
                continue

            # A. Inline chop tile under the feet (route start / route tip) that was never chopped before.
            remembered_under_feet = any(math.hypot(m.pred_dx, m.pred_dy) <= 60.0 for m in memories)
            if grid.center.kind == "chop" and not inline_done and not remembered_under_feet:
                end_confirm_streak = 0
                grid, centered_frame = _fine_center_on_chop_tile(runtime, adapter, preset, grid)
                active_frame = centered_frame if centered_frame is not None else frame
                _save_trace_snapshot("02_last_chop", active_frame)
                outcome, eaten_chop, tree_dir = _execute_chop_and_pickup(
                    runtime,
                    adapter,
                    vision,
                    f_vision,
                    p_detector,
                    d_detector,
                    ref_frame=active_frame,
                    grid=grid,
                    preset=preset,
                    chop_hits=chop_hits,
                    chop_interval_s=chop_interval_s,
                    pickup_hold_s=pickup_hold_s,
                    auto_eat=auto_eat,
                )
                food_eaten += eaten_chop
                if outcome == "no_stamina":
                    return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "no_stamina")
                if outcome == "axe_lost":
                    return TreeChoppingResult(False, trees_chopped, grid_steps, food_eaten, "axe_equip_failed")
                if outcome == "stopped":
                    break
                trees_chopped += 1
                inline_done = True
                inline_progress = 0.0
                ahead_target_dy = None
                prev_walk_frame = None
                prev_rail_x = None  # The new memory is anchored on a post-pickup capture already.
                # Remember the inline tile too, so after a corner turn it is not re-chopped as a side spur.
                # It was centered under the feet before the swing; re-anchor in case the pickup moved us.
                live_inline = _locate_chopped_tile(runtime, preset, calibration, 0.0, 0.0)
                memories.append(
                    _ChopMemory(pred_dx=live_inline.dx, pred_dy=live_inline.dy)
                    if live_inline is not None
                    else _ChopMemory(pred_dx=0.0, pred_dy=0.0)
                )
                runtime.log(f"已完成第 {trees_chopped} 处砍树点（朝向 {tree_dir} 挥斧 {max(1, int(chop_hits))} 次 + 长按拾取）。")
                finished = _finish_tree(outcome)
                if finished is not None:
                    return finished
                continue

            # B. Never-chopped side spur on the current row -> tap `A`/`D` to face it and chop from the road.
            ready_tile, approach_dy = _select_ready_side_tile(fresh_tiles)
            approaching = approach_dy is not None
            if ready_tile is not None:
                end_confirm_streak = 0
                canopy_probe_count = 0
                outcome, eaten_spur, chopped_dx, chopped_dy = _execute_side_spur_chop_transaction(
                    runtime,
                    adapter,
                    vision,
                    f_vision,
                    p_detector,
                    d_detector,
                    preset=preset,
                    calibration=calibration,
                    initial_tile=ready_tile,
                    initial_frame=frame,
                    chop_hits=chop_hits,
                    chop_interval_s=chop_interval_s,
                    pickup_hold_s=pickup_hold_s,
                    auto_eat=auto_eat,
                )
                food_eaten += eaten_spur
                if outcome == "no_stamina":
                    return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "no_stamina")
                if outcome == "axe_lost":
                    return TreeChoppingResult(False, trees_chopped, grid_steps, food_eaten, "axe_equip_failed")
                if outcome == "stopped":
                    break
                trees_chopped += 1
                # Swinging / `F` pickup can auto-walk the character onto the spur: snap back onto the road
                # column first, then remember the spur at its live offset so it is never chopped again.
                final_rail = _recenter_on_rail(runtime, adapter, preset, calibration)
                rail_shift = (
                    final_rail - view.rail_x if final_rail is not None and view.rail_x is not None else 0.0
                )
                live_tile = _locate_chopped_tile(
                    runtime, preset, calibration, chopped_dx + rail_shift, chopped_dy
                )
                if live_tile is not None:
                    # Net ground shift since this iteration's frame (row alignment + drift + recenter).
                    _shift_chop_memories(memories, live_tile.dx - ready_tile.dx, live_tile.dy - ready_tile.dy)
                    memories.append(_ChopMemory(pred_dx=live_tile.dx, pred_dy=live_tile.dy))
                else:
                    _shift_chop_memories(memories, rail_shift, chopped_dy - ready_tile.dy)
                    memories.append(_ChopMemory(pred_dx=chopped_dx + rail_shift, pred_dy=chopped_dy))
                prev_rail_x = final_rail
                prev_walk_frame = None
                grid_steps += 1
                side_zh = "左侧 A" if ready_tile.side == "west" else "右侧 D"
                runtime.log(
                    f"已完成第 {trees_chopped} 处砍树点（{side_zh} 转向挥斧 {max(1, int(chop_hits))} 次 + 长按拾取）。"
                )
                finished = _finish_tree(outcome)
                if finished is not None:
                    return finished
                continue

            # C. Road continues ahead (or an inline chop tile sits ahead) -> walk `W`.
            north_nb = grid.neighbors["north"]
            side_branch_here = any(grid.neighbors[d].kind == "path" for d in ("west", "east"))
            forward_ok = (
                view.ahead_path_px >= 200
                or view.far_ahead_path_px >= 400
                or north_nb.kind == "path"
                # A never-chopped spur ahead sits beside a road tile (unless we stand on a corner branch).
                or (approaching and not side_branch_here)
            )
            ahead_inline = ahead_target_dy is not None and ahead_target_dy < -8.0
            if not forward_ok and north_nb.kind == "chop" and not inline_done:
                end_confirm_streak = 0
                _servo_onto_neighbor_chop_tile(
                    runtime,
                    adapter,
                    preset,
                    "north",
                    grid,
                    walk_step_s=walk_step_s,
                )
                pending_progress_px += 75.0
                grid_steps += 1
                continue

            if forward_ok or ahead_inline:
                end_confirm_streak = 0
                canopy_probe_count = 0
                # Lateral trim onto the road column, steered while walking (see `_walk_forward_with_trim`).
                trim_key: str | None = None
                trim_s = 0.0
                if (
                    view.rail_x is not None
                    and progress_since_corner >= 40.0
                    and abs(view.rail_x - float(ox)) > 9.0
                ):
                    rail_dx = view.rail_x - float(ox)
                    trim_key = "right" if rail_dx > 0.0 else "left"
                    trim_s = min(LATERAL_TRIM_MAX_S, LATERAL_TRIM_GAIN * abs(rail_dx) / LATERAL_STEER_PX_PER_S)

                # Step sizing: land exactly on the next spur's row, otherwise cruise ~1 cell per step.
                if approach_dy is not None:
                    travel = (-approach_dy - 40.0) if approach_dy < -90.0 else (-approach_dy - 6.0)
                    step_dur = max(0.08, min(CRUISE_STEP_S, travel / FORWARD_PX_PER_S))
                elif ahead_inline and ahead_target_dy is not None:
                    step_dur = max(0.08, min(0.30, (-ahead_target_dy - 4.0) / FORWARD_PX_PER_S))
                elif view.far_ahead_path_px >= 400:
                    step_dur = max(float(walk_step_s), CRUISE_STEP_S)
                else:
                    step_dur = float(walk_step_s)

                if stall_streak >= 3 and view.rail_x is not None:
                    rail_dx = view.rail_x - float(ox)
                    if abs(rail_dx) > 6.0:
                        _hold_binding_timed(
                            adapter,
                            "right" if rail_dx > 0.0 else "left",
                            max(0.07, min(0.13, abs(rail_dx) * LATERAL_S_PER_PX)),
                        )
                    stall_streak = 0

                prev_walk_frame = frame
                _walk_forward_with_trim(adapter, step_dur, trim_key, trim_s)
                runtime.sleep(0.05)
                pending_progress_px += step_dur * FORWARD_PX_PER_S
                grid_steps += 1
                if align_camera and grid_steps % 10 == 0:
                    _pitch_to_top_down(runtime, adapter, steps=1, dy_step=140)
                continue

            # D. 90-deg corner: road turns left/right at this row -> rotate camera so the new leg runs UP.
            turn_cands = [
                d for d in ("west", "east")
                if grid.neighbors[d].kind == "path"
                and not (d == back_dir and progress_since_corner < 75.0)
            ]
            if turn_cands:
                end_confirm_streak = 0
                canopy_probe_count = 0
                reach = grid.branch_reach_px or {}
                turn_dir = max(turn_cands, key=lambda d: int(reach.get(d, 0)))
                # Center on the corner row first.
                for _ in range(2):
                    cxy = grid.neighbors[turn_dir].centroid_xy
                    if cxy is None or abs(cxy[1] - float(oy)) <= 12.0:
                        break
                    dy_c = cxy[1] - float(oy)
                    if dy_c < 0.0:
                        _hold_binding_timed(adapter, "forward", max(0.08, min(0.14, abs(dy_c) / FORWARD_PX_PER_S)))
                    else:
                        _hold_binding_timed(adapter, "backward", max(0.05, min(0.12, abs(dy_c) / FORWARD_PX_PER_S)))
                    runtime.sleep(0.05)
                    c_frame = runtime.capture()
                    if c_frame is None:
                        break
                    grid = analyze_tile_grid(c_frame, preset=preset, calibration=calibration)

                q_corner = 1 if turn_dir == "east" else -1
                _rotate_camera_quarter_turn(runtime, adapter, preset, q_corner, calibration=calibration)
                _rotate_chop_memories(memories, q_corner)
                ahead_target_dy = None
                back_dir = rotate_cardinal_dir("south", q_corner) or "south"
                progress_since_corner = 0.0
                prev_rail_x = None
                post_turn_f = runtime.capture()
                calibration = _refresh_calibration(post_turn_f, preset, calibration)
                grid_steps += 1
                runtime.log(
                    f"主路到达 90° 转角（向{'右' if turn_dir == 'east' else '左'}转），已同步旋转镜头保持主路竖直朝前。",
                    detail=True,
                )
                continue

            # E. Canopy hiding the next road tile ahead -> probe forward a few times.
            if canopy_probe_count < 3 and north_nb.canopy_ratio >= CANOPY_OCCLUSION_MIN_RATIO:
                canopy_probe_count += 1
                prev_walk_frame = frame
                _hold_binding_timed(adapter, "forward", float(walk_step_s))
                runtime.sleep(0.06)
                pending_progress_px += float(walk_step_s) * FORWARD_PX_PER_S
                grid_steps += 1
                continue

            # F. Confirm true dead-end across 2 consecutive checks.
            end_confirm_streak += 1
            if end_confirm_streak < 2:
                if align_camera:
                    _pitch_to_top_down(runtime, adapter, steps=2, dy_step=150)
                runtime.sleep(0.16)
                continue

            _save_trace_snapshot("03_route_end", frame)
            nb_summary = ", ".join(
                f"{k}={v.kind}(p={v.path_ratio:.2f},c={v.chop_ratio:.2f},f={v.canopy_ratio:.2f})"
                for k, v in grid.neighbors.items()
            )
            runtime.log(
                f"终点判定：center={grid.center.kind}, ahead_px={view.ahead_path_px}, {nb_summary}",
                detail=True,
            )
            runtime.log(f"已沿地砖走到路线终点，自动砍树完成（共完成 {trees_chopped} 处砍树点）。")
            return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "route_end")

        runtime.log(f"已达到单趟最大步数保护上限（{step_cap} 步），自动砍树停止（共完成 {trees_chopped} 处砍树点）。")
        return TreeChoppingResult(True, trees_chopped, grid_steps, food_eaten, "max_steps_reached")
    except TaskStopped:
        raise
    finally:
        adapter.release()


@agent_action("maapetit.tree_chopping")
class TreeChoppingAction(CustomAction):
    """CustomAction entry point for top-down tile-guided auto tree chopping."""

    def run(self, context, argv) -> bool:
        params = parse_custom_param(argv.custom_action_param)
        runtime = Runtime(context)
        try:
            resolved_preset = build_tile_preset(
                path_tile=params.get("path_tile"),
                chop_tile=params.get("chop_tile"),
                custom_path_hsv=params.get("custom_path_hsv"),
                custom_chop_hsv=params.get("custom_chop_hsv"),
                fallback_preset=params.get("tile_preset", DEFAULT_TILE_PRESET_NAME),
            )
        except ValueError as err:
            runtime.log(f"地砖色域配置错误：{err}")
            return False
        chop_hits = max(1, int(params.get("chop_hits", DEFAULT_CHOP_HITS)))
        chop_interval_s = max(0.20, float(params.get("chop_interval_s", DEFAULT_CHOP_INTERVAL_S)))
        pickup_hold_s = max(0.20, float(params.get("pickup_hold_s", DEFAULT_PICKUP_HOLD_S)))
        walk_step_s = max(0.08, float(params.get("walk_step_s", DEFAULT_WALK_STEP_S)))
        auto_eat = bool(params.get("auto_eat", True))
        align_camera = bool(params.get("align_camera", True))
        max_trees = max(0, int(params.get("max_trees", DEFAULT_MAX_TREES)))
        max_grid_steps = max(10, int(params.get("max_grid_steps", DEFAULT_MAX_GRID_STEPS)))

        adapter = runtime._foreground_input()
        vision = TreeChoppingVision(profile=display_profile(context))
        dialogue_detector = DialogueDetector(vertical_scale_fn=lambda: runtime.capture_vertical_scale)
        reconnect_guard = NetworkReconnectGuard.from_context(
            getattr(runtime, "context", context),
            params=params,
        )

        result = run_tree_chopping_loop(
            runtime,
            adapter,
            vision,
            tile_preset=resolved_preset,
            chop_hits=chop_hits,
            chop_interval_s=chop_interval_s,
            pickup_hold_s=pickup_hold_s,
            walk_step_s=walk_step_s,
            auto_eat=auto_eat,
            align_camera=align_camera,
            max_trees=max_trees,
            max_grid_steps=max_grid_steps,
            dialogue_detector=dialogue_detector,
            reconnect_guard=reconnect_guard,
        )
        return result.succeeded
