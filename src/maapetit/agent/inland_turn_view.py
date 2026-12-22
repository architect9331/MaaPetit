"""Bounded camera turn to a fish and pre-aim recenter.

The camera yaw primitive is the existing ``relative_camera`` action.  This
module only orchestrates a closed visual loop around fresh captures: it never
uses WASD, never reuses pre-turn fish pixels for the final decision and stops
on loss, movement, timeout or user interruption.  ``TaskStopped`` always
propagates.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
import math
import statistics
from typing import Any

from maapetit.agent.cast_aim_user_guard import CastAimUserInputGuard, guarded_relative_move
from maapetit.agent.coastal_vision import FishShadow, match_fish_shadow
from maapetit.agent.fishing_vision import is_cast_line_active, is_idle_hud
from maapetit.agent.navigation.controller import relative_camera
from maapetit.agent.task_control import TaskStopped, task_time

DEFAULT_PLAYER_CENTER = (640.0, 420.0)

TURN_MAX_STEPS = 24
TURN_MAX_ELAPSED_S = 6.0
TURN_ALIGN_TOLERANCE_DEG = 10.0
TURN_GAIN_FRACTION = 0.85
TURN_MAX_STEP_PX = 300
TURN_SETTLE_S = 0.075
TURN_DEFAULT_PX_PER_DEG = 8.2
TURN_MIN_PX_PER_DEG = 1.5
TURN_MAX_PX_PER_DEG = 60.0
TURN_REACQUIRE_RADIUS_PX = 110.0
TURN_MATCH_MIN_RADIUS_PX = 110.0
TURN_MATCH_RADIUS_FRACTION = 0.65


@dataclass(frozen=True)
class TurnScan:
    """One fresh capture/view used by the camera-turn loop."""

    frame: Any
    seg_res: Any
    water_mask: Any
    fishes: tuple[FishShadow, ...]


@dataclass(frozen=True)
class TurnResult:
    status: str
    reason: str
    direction: str
    target: FishShadow | None = None
    frame: Any = None
    seg_res: Any = None
    water_mask: Any = None
    elapsed_s: float = 0.0
    px_per_deg: float = TURN_DEFAULT_PX_PER_DEG


def safe_idle_for_turn(
    runtime: Any,
    fishing_vision: Any,
    frame: Any,
    guard_status: str,
) -> bool:
    """Return True only in a safe idle state where a camera turn is allowed."""
    if guard_status != "ok" or frame is None or getattr(runtime, "stopped", False):
        return False
    try:
        if not is_idle_hud(fishing_vision, frame):
            return False
        if is_cast_line_active(fishing_vision, frame):
            return False
        if getattr(fishing_vision, "rod_action_ready", False) and fishing_vision.is_fishing_rod_active(frame):
            return False
    except TaskStopped:
        raise
    except Exception:
        return False
    return True


def fresh_turn_scan(
    runtime: Any,
    *,
    segment_water_only: Callable[[Any], Any],
    detect_patrol_fish: Callable[[Any, Any], list[FishShadow]],
    min_water_px: int = 2000,
) -> TurnScan | None:
    """Capture and re-detect the fresh view used by the camera-turn loop."""
    frame = runtime.capture()
    if frame is None:
        return None
    seg_res = segment_water_only(frame)
    water_mask = (
        seg_res.water_mask
        if seg_res is not None and int(getattr(seg_res, "water_px", 0) or 0) >= min_water_px
        else None
    )
    fishes = tuple(detect_patrol_fish(frame, water_mask))
    return TurnScan(frame=frame, seg_res=seg_res, water_mask=water_mask, fishes=fishes)


def direction_for_point(
    x: float,
    y: float,
    *,
    center: tuple[float, float] = DEFAULT_PLAYER_CENTER,
) -> str:
    """Return the screen-relative cardinal direction from the player."""
    dx = float(x) - float(center[0])
    dy = float(y) - float(center[1])
    if abs(dx) >= abs(dy):
        return "right" if dx > 0.0 else "left"
    return "down" if dy > 0.0 else "up"


def bearing_from_up_deg(
    x: float,
    y: float,
    *,
    center: tuple[float, float] = DEFAULT_PLAYER_CENTER,
) -> float:
    """Clockwise angle from screen-up to ``(x, y)`` around the player centre."""
    dx = float(x) - float(center[0])
    dy = float(y) - float(center[1])
    if abs(dx) < 1e-9 and abs(dy) < 1e-9:
        return 0.0
    # atan2(x, -y): up=0, right=+90, down=180, left=-90 (clockwise on screen).
    return math.degrees(math.atan2(dx, -dy))


def _radius_from_center(
    x: float,
    y: float,
    center: tuple[float, float] = DEFAULT_PLAYER_CENTER,
) -> float:
    return math.hypot(float(x) - float(center[0]), float(y) - float(center[1]))


def _predicted_position(
    fish: FishShadow,
    camera_turn_deg: float,
    *,
    center: tuple[float, float] = DEFAULT_PLAYER_CENTER,
) -> tuple[float, float]:
    radius = _radius_from_center(fish.cx, fish.cy, center)
    bearing = bearing_from_up_deg(fish.cx, fish.cy, center=center) - float(camera_turn_deg)
    rad = math.radians(bearing)
    return (
        float(center[0]) + radius * math.sin(rad),
        float(center[1]) - radius * math.cos(rad),
    )


def _find_rotated_target(
    fishes: tuple[FishShadow, ...] | list[FishShadow],
    *,
    predicted: tuple[float, float],
    radius: float,
    is_gold: bool,
    center: tuple[float, float] = DEFAULT_PLAYER_CENTER,
) -> FishShadow | None:
    best: FishShadow | None = None
    best_distance = float("inf")
    max_radius_delta = max(70.0, radius * 0.45)
    max_distance = max(TURN_MATCH_MIN_RADIUS_PX, radius * TURN_MATCH_RADIUS_FRACTION)
    for fish in fishes:
        if fish.is_gold != is_gold:
            continue
        fish_radius = _radius_from_center(fish.cx, fish.cy, center)
        if abs(fish_radius - radius) > max_radius_delta:
            continue
        distance = math.hypot(fish.cx - predicted[0], fish.cy - predicted[1])
        if distance <= max_distance and distance < best_distance:
            best = fish
            best_distance = distance
    return best


def _clamp_ppd(value: float) -> float:
    return max(TURN_MIN_PX_PER_DEG, min(TURN_MAX_PX_PER_DEG, float(value)))


def turn_to_forward_view(
    runtime: Any,
    fishing_vision: Any,
    target: FishShadow,
    frame: Any,
    *,
    guard_status: str,
    scan_view: Callable[[], TurnScan | None],
    px_per_deg: float | None = None,
    center: tuple[float, float] = DEFAULT_PLAYER_CENTER,
    move_fn: Callable[[int], bool] | None = None,
    clock_fn: Callable[[], float] | None = None,
    max_steps: int = TURN_MAX_STEPS,
    max_elapsed_s: float = TURN_MAX_ELAPSED_S,
    tolerance_deg: float = TURN_ALIGN_TOLERANCE_DEG,
) -> TurnResult:
    """Turn the camera until the target sits forward (screen up) and re-detect it."""
    direction = direction_for_point(target.cx, target.cy, center=center)
    if not safe_idle_for_turn(runtime, fishing_vision, frame, guard_status):
        return TurnResult("deferred", "not_safe_idle", direction, target, frame)

    clock = clock_fn or task_time.monotonic
    started = float(clock())
    ppd = _clamp_ppd(px_per_deg if px_per_deg is not None else TURN_DEFAULT_PX_PER_DEG)
    ppd_samples = [ppd]
    guard: CastAimUserInputGuard | None = None
    if move_fn is None:
        guard = CastAimUserInputGuard()

        def _move(dx: int) -> bool:
            return guarded_relative_move(
                guard, relative_camera, runtime.controller, int(dx), 0, humanize=False
            )
    else:
        def _move(dx: int) -> bool:
            return bool(move_fn(int(dx)))

    def _finish(
        status: str,
        reason: str,
        *,
        current: FishShadow | None,
        scan: TurnScan | None,
    ) -> TurnResult:
        elapsed = max(0.0, float(clock()) - started)
        if scan is None:
            return TurnResult(
                status, reason, direction, current, None, None, None, elapsed, ppd
            )
        return TurnResult(
            status,
            reason,
            direction,
            current,
            scan.frame,
            scan.seg_res,
            scan.water_mask,
            elapsed,
            ppd,
        )

    try:
        scan = scan_view()
        if scan is None:
            return _finish("abandoned", "capture_failed", current=target, scan=None)
        current = match_fish_shadow(
            scan.fishes,
            (float(target.cx), float(target.cy)),
            max_distance=TURN_REACQUIRE_RADIUS_PX,
            is_gold=target.is_gold,
        )
        if current is None:
            return _finish("abandoned", "target_lost", current=target, scan=scan)
        if not safe_idle_for_turn(runtime, fishing_vision, scan.frame, guard_status):
            return _finish("deferred", "not_safe_idle", current=current, scan=scan)

        for _step in range(max(0, int(max_steps))):
            if getattr(runtime, "stopped", False):
                return _finish("deferred", "stopped", current=current, scan=scan)
            elapsed = float(clock()) - started
            if elapsed >= max_elapsed_s:
                return _finish("abandoned", "turn_timeout", current=current, scan=scan)
            bearing = bearing_from_up_deg(current.cx, current.cy, center=center)
            if abs(bearing) <= tolerance_deg:
                return _finish("aligned", "aligned", current=current, scan=scan)
            dx = int(round(bearing * ppd * TURN_GAIN_FRACTION))
            if dx == 0:
                dx = 1 if bearing > 0 else -1
            dx = max(-TURN_MAX_STEP_PX, min(TURN_MAX_STEP_PX, dx))
            predicted_turn_deg = dx / ppd
            predicted = _predicted_position(current, predicted_turn_deg, center=center)
            radius = _radius_from_center(current.cx, current.cy, center)
            before_bearing = bearing
            if not _move(dx):
                return _finish("deferred", "camera_move_failed", current=current, scan=scan)
            if guard is not None and guard.interfered:
                return _finish("deferred", "user_mouse", current=current, scan=scan)
            runtime.sleep(TURN_SETTLE_S)
            if guard is not None and guard.interfered:
                return _finish("deferred", "user_mouse", current=current, scan=scan)
            scan = scan_view()
            if scan is None:
                return _finish("abandoned", "capture_failed", current=current, scan=None)
            if not safe_idle_for_turn(runtime, fishing_vision, scan.frame, guard_status):
                return _finish("deferred", "not_safe_idle", current=current, scan=scan)
            fresh = _find_rotated_target(
                scan.fishes,
                predicted=predicted,
                radius=radius,
                is_gold=current.is_gold,
                center=center,
            )
            if fresh is None:
                return _finish("abandoned", "target_lost_or_moved", current=current, scan=scan)
            actual_bearing = bearing_from_up_deg(fresh.cx, fresh.cy, center=center)
            turned_deg = before_bearing - actual_bearing
            if turned_deg > 0.5:
                sample = abs(dx) / turned_deg
                if TURN_MIN_PX_PER_DEG <= sample <= TURN_MAX_PX_PER_DEG:
                    ppd_samples = (ppd_samples + [sample])[-5:]
                    ppd = _clamp_ppd(statistics.median(ppd_samples))
            current = fresh
        return _finish("abandoned", "turn_timeout", current=current, scan=scan)
    finally:
        if guard is not None:
            guard.close()


def recenter_for_aim(
    runtime: Any,
    fishing_vision: Any,
    target: FishShadow,
    frame: Any,
    *,
    guard_status: str,
    scan_view: Callable[[], TurnScan | None],
    px_per_deg: float | None = None,
    center: tuple[float, float] = DEFAULT_PLAYER_CENTER,
    move_fn: Callable[[int], bool] | None = None,
    clock_fn: Callable[[], float] | None = None,
    max_steps: int = TURN_MAX_STEPS,
    max_elapsed_s: float = TURN_MAX_ELAPSED_S,
    tolerance_deg: float = TURN_ALIGN_TOLERANCE_DEG,
    turn_fn: Callable[..., TurnResult] | None = None,
) -> TurnResult | None:
    """Center an off-axis confirmed fish forward again before aiming.

    A water-edge approach can strafe the character sideways, so a confirmed
    fish can sit far left/right of the player.  Aiming at that off-axis fish
    makes the reticle clamp against the middle of the screen and ends in
    ``out_of_range``.  Turn the camera yaw back toward the fish first.

    ``None`` means the target was already within ``tolerance_deg`` of forward
    or the camera must not be moved because the idle HUD cannot be verified:
    no extra capture or camera move was made, and the caller keeps the
    original aiming path instead of losing the cast opportunity.
    """
    if abs(bearing_from_up_deg(target.cx, target.cy, center=center)) <= float(tolerance_deg):
        return None
    if not safe_idle_for_turn(runtime, fishing_vision, frame, guard_status):
        return None
    turn = turn_fn or turn_to_forward_view
    return turn(
        runtime,
        fishing_vision,
        target,
        frame,
        guard_status=guard_status,
        scan_view=scan_view,
        px_per_deg=px_per_deg,
        center=center,
        move_fn=move_fn,
        clock_fn=clock_fn,
        max_steps=max_steps,
        max_elapsed_s=max_elapsed_s,
        tolerance_deg=tolerance_deg,
    )
