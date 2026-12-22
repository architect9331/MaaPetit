"""Bounded camera turn to a fish plus the turn-then-reach safe-idle gate.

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

from maapetit.agent.cast_aim_forward_reach import (
    CalibrationAuditSink,
    DEFAULT_PLAYER_CENTER,
    REACH_DIRECTION_LABELS,
    ForwardReachStore,
    direction_for_point,
)
from maapetit.agent.cast_aim_user_guard import CastAimUserInputGuard, guarded_relative_move
from maapetit.agent.coastal_vision import FishShadow, match_fish_shadow
from maapetit.agent.fishing_vision import is_cast_line_active, is_idle_hud
from maapetit.agent.navigation.controller import relative_camera
from maapetit.agent.task_control import TaskStopped, task_time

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
PENDING_TARGET_TTL_S = 6.0
PENDING_MATCH_RADIUS_PX = 140.0
REACH_FILTER_MARGIN_PX = 16.0


@dataclass(frozen=True)
class TurnScan:
    """One fresh capture/view used only for the turn loop or pending match."""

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


@dataclass(frozen=True)
class PendingTurnTarget:
    """Fresh post-turn target awaiting reach judgment on the next scan."""

    direction: str
    target: FishShadow
    created_at: float

    def expired(self, now: float) -> bool:
        return float(now) - float(self.created_at) > PENDING_TARGET_TTL_S

    def match(self, fishes: list[FishShadow]) -> FishShadow | None:
        return match_fish_shadow(
            fishes,
            (float(self.target.cx), float(self.target.cy)),
            max_distance=PENDING_MATCH_RADIUS_PX,
            is_gold=self.target.is_gold,
        )


def idle_hud_checkable(fishing_vision: Any) -> bool:
    """Return whether vision can tell the idle HUD state apart."""
    return bool(
        getattr(fishing_vision, "tool_tab_ready", False)
        or getattr(fishing_vision, "rod_action_ready", False)
    )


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


def make_forward_reach_store(
    runtime: Any,
    *,
    mode: str = "pond",
    audit: CalibrationAuditSink | None = None,
) -> ForwardReachStore | None:
    """Create and load the persistent forward-reach store for the current viewport."""
    viewport = getattr(runtime, "frame_viewport", None)
    content_size = getattr(viewport, "content_size", None)
    if not isinstance(content_size, (tuple, list)) or len(content_size) != 2:
        return None
    try:
        width, height = int(content_size[0]), int(content_size[1])
        if width <= 0 or height <= 0:
            return None
        store = ForwardReachStore(mode, (width, height), audit=audit)
    except (TypeError, ValueError):
        return None
    store.load()
    return store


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


def match_pending_target(
    pending: PendingTurnTarget,
    fishes: list[FishShadow] | tuple[FishShadow, ...],
    *,
    now: float,
) -> tuple[FishShadow | None, str]:
    """Reacquire the pending target in a fresh scan or report why it is gone."""
    if pending.expired(now):
        return None, "pending_expired"
    matched = pending.match(list(fishes))
    if matched is None:
        return None, "target_lost_after_turn"
    return matched, ""


def reacquire_pending_target(
    pending: PendingTurnTarget,
    detected: list[FishShadow] | tuple[FishShadow, ...],
    *,
    now: float,
    scanned: bool = True,
) -> tuple[FishShadow | None, str]:
    """Match the post-turn target in raw detections, not the cast-filtered list.

    Skip zones and reach-envelope filters avoid repeating bad casts, but they
    must not hide the fish whose fresh reach is about to be judged.  Reach
    judgment runs after this identity match and owns the skip-zone decision.

    A tick whose fish scan was intentionally gated (stall/skip interval or a
    missing plan) passes ``scanned=False``: an absent detection list is then
    not evidence that the target left, and the caller keeps waiting instead of
    dropping the pending target.
    """
    if not scanned:
        return None, "scan_skipped"
    return match_pending_target(pending, detected, now=now)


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

    The measured forward-reach band is radial and was calibrated with the fish
    straight ahead.  A water-edge approach strafes the character sideways, so
    a confirmed fish can sit far left/right while its radius still fits the
    band; aiming at that off-axis fish makes the reticle clamp against the
    middle of the screen and ends in ``out_of_range``.  Turn the camera yaw
    back toward the fish instead of guessing a different radial reach.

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


SIDE_POSTURE_PULSE_S = 0.10
SIDE_POSTURE_SETTLE_S = 0.12


@dataclass(frozen=True)
class SidePostureResult:
    """Outcome of the explicit left/right stance pulse before reach judgment."""

    status: str
    reason: str
    side: str
    target: FishShadow | None = None
    frame: Any = None
    seg_res: Any = None
    water_mask: Any = None


def side_posture_key(direction: str) -> str:
    """Return the WASD side-stance key for a fish seen left/right, else ``""``."""
    return direction if direction in ("left", "right") else ""


def apply_side_posture(
    runtime: Any,
    fishing_vision: Any,
    target: FishShadow,
    frame: Any,
    *,
    side: str,
    guard_status: str,
    pulse_fn: Callable[[tuple[str, ...], float], None],
    scan_view: Callable[[], TurnScan | None],
    pulse_s: float = SIDE_POSTURE_PULSE_S,
    settle_s: float = SIDE_POSTURE_SETTLE_S,
    match_radius_px: float = PENDING_MATCH_RADIUS_PX,
    guard_factory: Callable[[], Any] | None = None,
    accept_target: Callable[[Any], bool] | None = None,
) -> SidePostureResult:
    """Hold A/D briefly so the character faces the fish's original side.

    The camera stays fixed.  Every result is checked with a fresh capture and
    detection; a lost target, an unsafe state after moving, or user input
    interference abandons the fish instead of casting.
    """
    normalized = side_posture_key(side)
    if not normalized:
        return SidePostureResult("skipped", "no_side_posture", normalized, target, frame)
    if not safe_idle_for_turn(runtime, fishing_vision, frame, guard_status):
        return SidePostureResult("deferred", "not_safe_idle", normalized, target, frame)
    label = "左侧" if normalized == "left" else "右侧"
    guard: Any = None
    try:
        guard = guard_factory() if guard_factory is not None else CastAimUserInputGuard()
        # Our key-release tick can arrive after the pulse; cover the settle wait so
        # Windows' shared last-input clock cannot flag our own A/D tap as a user.
        guard.begin_own_input(
            duration_s=float(pulse_s) + float(settle_s) + 0.15
        )
        try:
            pulse_fn((normalized,), float(pulse_s))
        except TaskStopped:
            raise
        except Exception as exc:  # noqa: BLE001 - a failed posture pulse abandons only this fish
            runtime.log(
                f"{label}姿态转向执行失败（{type(exc).__name__}），放弃当前鱼影并继续巡逻。",
                detail=True,
            )
            return SidePostureResult(
                "abandoned", "posture_pulse_failed", normalized, target, frame
            )
        finally:
            guard.end_own_input()
        runtime.sleep(float(settle_s))
        if getattr(runtime, "stopped", False):
            return SidePostureResult("deferred", "stopped", normalized, target, frame)
        if guard.interfered:
            runtime.log(f"{label}姿态调整时检测到用户输入，放弃当前鱼影并继续巡逻。", detail=True)
            return SidePostureResult("abandoned", "user_input", normalized, target, frame)
        scan = scan_view()
        if scan is None:
            return SidePostureResult("abandoned", "capture_failed", normalized, target, frame)
        if guard.interfered:
            runtime.log(f"{label}姿态复核时检测到用户输入，放弃当前鱼影并继续巡逻。", detail=True)
            return SidePostureResult("abandoned", "user_input", normalized, target, scan.frame)
        if not safe_idle_for_turn(runtime, fishing_vision, scan.frame, guard_status):
            runtime.log(f"{label}姿态调整后不再处于安全空闲，放弃当前鱼影并继续巡逻。", detail=True)
            return SidePostureResult(
                "abandoned", "not_safe_idle_after_posture", normalized, target, scan.frame
            )
        matched = match_fish_shadow(
            scan.fishes,
            (float(target.cx), float(target.cy)),
            max_distance=match_radius_px,
            is_gold=target.is_gold,
        )
        if matched is None:
            runtime.log(f"{label}姿态调整后未重新识别到目标，放弃当前鱼影并继续巡逻。", detail=True)
            return SidePostureResult(
                "abandoned", "target_lost", normalized, target, scan.frame
            )
        if accept_target is not None and not accept_target(matched):
            runtime.log(
                f"{label}姿态复核鱼影已超出当前方向前向可达范围，放弃当前鱼影并继续巡逻。",
                detail=True,
            )
            return SidePostureResult(
                "abandoned", "target_out_of_reach", normalized, matched, scan.frame
            )
        runtime.log(
            f"已按{label}姿态完成短按并重新确认鱼影（{matched.cx:.0f},{matched.cy:.0f}）。",
            detail=True,
        )
        return SidePostureResult(
            "applied",
            "applied",
            normalized,
            matched,
            scan.frame,
            scan.seg_res,
            scan.water_mask,
        )
    except TaskStopped:
        raise
    except Exception as exc:  # noqa: BLE001 - posture must never break the patrol loop
        try:
            runtime.log(f"{label}姿态调整异常（{type(exc).__name__}），放弃当前鱼影并继续巡逻。", detail=True)
        except Exception:
            pass
        return SidePostureResult(
            "abandoned", "posture_exception", normalized, target, frame
        )
    finally:
        if guard is not None:
            guard.close()


class InlandTurnReachGate:
    """Turn-to-fish target persistence, forward reach judgment and calibration."""

    def __init__(
        self,
        runtime: Any,
        fishing_vision: Any,
        store: ForwardReachStore,
        *,
        audit: CalibrationAuditSink | None = None,
        calibrate_fn: Callable[[], Any] | None = None,
    ) -> None:
        self.runtime = runtime
        self.fishing_vision = fishing_vision
        self.store = store
        self.audit = audit
        self._calibrate_fn = calibrate_fn

    def _emit(self, event: str, **fields: object) -> None:
        if self.audit is not None:
            self.audit.emit(event, **fields)

    def safe_idle(self, frame: Any, guard_status: str) -> bool:
        return safe_idle_for_turn(self.runtime, self.fishing_vision, frame, guard_status)

    def judge(self, direction: str, fish: FishShadow, *, motion_lead: bool = False) -> bool | None:
        # Use the measured band exactly.  The old +16 px exploration margin let a
        # fish beyond the measured outer edge pass the turn gate, then fail
        # confirmation (legacy envelope) or clamp out in aim, wasting turns.
        return self.store.judge(direction, fish.cx, fish.cy, margin_px=0.0)

    def accepts_switched_target(self, fish: FishShadow, *, motion_lead: bool = False) -> bool:
        """Guard mid-session target switches against fish beyond measured reach.

        The full turn-time judge also rejects points inside the inner hole; an
        approach step moves the character toward the water, so a fish that got
        closer must remain castable.  Only the measured outer edge is enforced
        here, with the same strict band edge as :meth:`judge`.  Directions
        without measurements pass, matching the gate's no-data policy.
        """
        direction = direction_for_point(fish.cx, fish.cy)
        beyond = self.store.is_beyond_reach(direction, fish.cx, fish.cy, margin_px=0.0)
        return not beyond

    def can_attempt(self, direction: str) -> bool:
        return self.store.can_attempt(direction)

    def attempt_calibration(self, direction: str) -> str:
        """Run one real forward calibration if the direction still has attempts."""
        if not self.store.can_attempt(direction):
            return "disabled"
        if self._calibrate_fn is None:
            return "unavailable"
        label = REACH_DIRECTION_LABELS.get(direction, direction)
        try:
            result = self._calibrate_fn()
        except TaskStopped:
            raise
        except Exception as exc:  # noqa: BLE001 - failed calibration must not abort fishing
            count = self.store.mark_failure(direction, reason="exception")
            self.runtime.log(
                f"{label}方向前向可达标定失败（第{count}次）：{type(exc).__name__}",
                detail=True,
            )
            self._emit("turn_reach_calibration", ok=False, direction=direction, reason="exception", attempts=count)
            return "failed"
        succeeded = bool(getattr(result, "succeeded", False))
        anchor = getattr(result, "anchor", None)
        endpoint = getattr(result, "endpoint", None)
        if succeeded and anchor is not None and endpoint is not None:
            try:
                self.store.mark_measured(direction, anchor=anchor, endpoint=endpoint)
            except (ValueError, OSError) as exc:
                count = self.store.mark_failure(direction, reason="invalid_measurement")
                attempt_text = f"第{count}次" if count > 0 else "未能持久化"
                self.runtime.log(
                    f"{label}方向前向实测数据无效（{attempt_text}）：{exc}",
                    detail=True,
                )
                self._emit(
                    "turn_reach_calibration",
                    ok=False,
                    direction=direction,
                    reason="invalid_measurement",
                    attempts=count,
                )
                return "invalid"
            self._emit(
                "turn_reach_calibration",
                ok=True,
                direction=direction,
                anchor=anchor,
                endpoint=endpoint,
                attempts=self.store.failure_count(direction),
            )
            self.runtime.log(
                f"{label}方向前向可达标定成功并已持久化：锚点({anchor[0]:.0f},{anchor[1]:.0f})，"
                f"边界({endpoint[0]:.0f},{endpoint[1]:.0f})。",
                detail=True,
            )
            return "measured"
        reason = str(getattr(result, "reason", "") or "failed")
        count = self.store.mark_failure(direction, reason=reason)
        attempt_text = f"第{count}次" if count > 0 else "未能持久化"
        self.runtime.log(
            f"{label}方向前向可达标定失败（{attempt_text}）：{reason}",
            detail=True,
        )
        self._emit("turn_reach_calibration", ok=False, direction=direction, reason=reason, attempts=count)
        return "failed"

    def assess(self, pending: "PendingTurnTarget", fish: FishShadow, *, motion_lead: bool = False) -> tuple[str, bool | None]:
        """Classify a freshly reacquired target using the measured forward reach.

        Returns ``(action, verdict)`` where action is one of ``reachable``,
        ``unreachable``, ``needs_calibration`` or ``unfiltered_no_data``.
        """
        verdict = self.judge(pending.direction, fish, motion_lead=motion_lead)
        if verdict is not None:
            self.note_judgment(pending.direction, verdict)
            return ("reachable" if verdict else "unreachable"), verdict
        if self.store.can_attempt(pending.direction):
            self._emit(
                "turn_reach_decision",
                direction=pending.direction,
                verdict=None,
                needs_calibration=True,
                attempts=self.store.failure_count(pending.direction),
            )
            return "needs_calibration", None
        count = self.store.failure_count(pending.direction)
        self.note_judgment(pending.direction, None, attempts_after=count)
        return "unfiltered_no_data", None

    def note_turn(self, result: TurnResult) -> None:
        label = REACH_DIRECTION_LABELS.get(result.direction, result.direction)
        if result.status == "aligned" and result.target is not None:
            self.runtime.log(
                f"已转向{label}方向鱼影并重新确认：目标({result.target.cx:.0f},{result.target.cy:.0f})，"
                f"耗时{result.elapsed_s:.2f}s。",
                detail=True,
            )
        elif result.status == "abandoned":
            self.runtime.log(
                f"转向确认放弃{label}方向目标（{result.reason}），继续巡逻。",
                detail=True,
            )
        self._emit(
            "turn_to_fish",
            ok=result.status == "aligned",
            status=result.status,
            reason=result.reason,
            direction=result.direction,
            elapsed_s=round(result.elapsed_s, 2),
            px_per_deg=round(result.px_per_deg, 2),
            target=result.target,
        )

    def note_judgment(self, direction: str, verdict: bool | None, *, attempts_after: int = 0) -> None:
        label = REACH_DIRECTION_LABELS.get(direction, direction)
        if verdict is False:
            self.runtime.log(
                f"{label}方向前向实测判定不可达，跳过该鱼影并继续巡逻。",
                detail=True,
            )
        elif verdict is None and attempts_after >= 2:
            self.runtime.log(
                f"{label}方向前向标定两次均无数据，本次按无数据不筛放行。",
                detail=True,
            )
        self._emit(
            "turn_reach_decision",
            direction=direction,
            verdict=verdict,
            attempts=attempts_after,
        )

    def note_skip_lost(self, reason: str) -> None:
        self.runtime.log(f"转向后复核未通过（{reason}），放弃该鱼影并继续巡逻。", detail=True)
        self._emit("turn_reach_pending", ok=False, reason=reason)
