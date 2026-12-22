"""Independent production cast-aim entry.

This module owns its own aim loop, reticle gain state, and cache.  The legacy
``aim_and_cast_reticle`` function and its callers are untouched.  The first
production slice intentionally reuses the existing observation/target helpers
read-only while keeping all mutable aim state new, so the new entry can be
selected explicitly and rolled back at the entry boundary.

The source of truth for the first slice is still the existing reticle detector
(``detect_cast_reticle``).  The independent bobber/reticle motion tracker is
currently used only by the calibration diagnostic as a cross-check; it has not
entered the production control chain.  A future independent observer can replace
it only after recalibrating the input mapping and validating hit/miss/red states.

This module is a deliberate independent fork of the legacy aim loop.  Legacy
fixes do not automatically propagate here; the parity test in
``tests/test_cast_aim_entry.py`` is the required behavior-alignment gate for
changes that affect both entries.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
import json
import math
import time
from typing import Any, Callable, Literal, cast

import numpy as np

from maapetit.agent import debug_hud
from maapetit.agent.cast_aim_calibration import (
    CAST_AIM_GAIN_MAX,
    CAST_AIM_GAIN_MIN,
    AimGainCacheKey,
    CastAimGainStore,
    gain_seed_from_state,
    merge_gain_cache_states,
)
from maapetit.agent.cast_aim_defaults import default_gain as builtin_default_gain
from maapetit.agent.cast_aim_learning import (
    VIEW_SECTOR_LABELS_ZH,
    local_gain_filename,
    view_gain_filename,
    view_sector_for_target,
)
from maapetit.agent.cast_aim_fixed_lead import (
    FIXED_LEAD_DELAY_SOURCE,
    FixedLeadDelaySampler,
    LeadDelaySample,
    fixed_lead_plan,
)
from maapetit.agent.cast_aim_prediction import (
    MovingSpeedRange,
    MovingSpeedStore,
)
from maapetit.agent.cast_aim_local_gain import (
    MIN_LOCAL_POINTS,
    CastAimLocalGainTable,
    LocalGainPoint,
    builtin_local_gain_points,
    query_local_points,
)
from maapetit.agent.cast_aim_reach import (
    CastAimPathPlanner,
    CastAimReachMap,
    CastAimReachStore,
    default_reach,
)
from maapetit.agent.flick_calibration import FlickTrial

from maapetit.agent.coastal_vision import (
    AimResult,
    COASTAL_FISH_MAX_Y,
    CastReticle,
    CoastalAdaptiveTracker,
    FishShadow,
    _AimEvidence,
    _AimPhase,
    _ApproachTarget,
    _AwaitingTarget,
    _CAST_AIM_STEP_SETTLE_S,
    _CAST_CHUNK_GAP_S,
    _CAST_DIRECT_DRIFT_PX,
    _CAST_DIRECT_MAX_SAMPLES,
    _CAST_DIRECT_MAX_TRAVEL_ERROR,
    _CAST_DIRECT_MIN_DISTANCE,
    _CAST_DIRECT_NEAR_PX,
    _CAST_DIRECT_SAMPLE_GAP_S,
    _CAST_DIRECT_SETTLE_S,
    _CAST_RESPONSE_TIMEOUT_S,
    _CAST_TARGET_HIT_RADIUS,
    _CAST_TARGET_SNAP_RADIUS,
    _COASTAL_CAST_VERIFY_RADIUS,
    _CastResponse,
    _DirectHitConfirmed,
    _ExitHitLocked,
    _ExitNeedCancelPull,
    _ExitStaminaExhausted,
    _ExitUserStopped,
    _LoopExit,
    _MICRO_SWEEP_OFFSETS,
    _MicroProbing,
    _NudgeHit,
    _NudgeOutcome,
    _NudgeSlipped,
    _RecheckContinue,
    _ReleaseCancelled,
    _ReleaseCastNow,
    _ReleasePlan,
    _ReleaseStamina,
    _ReleaseStopped,
    _SteeringMove,
    _TrackedFish,
    _accept_any_reticle,
    _compute_steering_step,
    _confirm_direct_hit,
    _confirm_verified_hit,
    _execute_cancel_pull,
    _phase_first_live_snap,
    _phase_target,
    _refresh_phase_from_scan,
    _settle_cancelled_release,
    _split_reticle_move,
    _update_clamp_state,
    detect_fish_shadows,
    detect_runtime_reticle,
    normalize_fish_target_quality,
    segment_open_ocean,
)
from maapetit.agent.img_types import Frame
from maapetit.agent.protocols import (
    CoastalVisionProtocol,
    FishingVisionProtocol,
    ForegroundInputProtocol,
    RuntimeProtocol,
)

_NUDGE_RESPONSE_INITIAL_S = 0.065
_NUDGE_RETRY_DELAY_S = 0.035
_NUDGE_RESPONSE_FRAMES = 4
_NUDGE_MIN_TRAVEL_PX = 2.0
_NUDGE_MIN_TRAVEL_RATIO = 0.30
_NUDGE_MAX_TRAVEL_RATIO = 1.80
_NUDGE_MIN_DIRECTION_COS = 0.75

# Fixed feed-forward lead: apparent target speed x recognition delay x factor.
# The ceiling is a safety cap on the reported offset, not learned state.
_FIXED_LEAD_FRESH_MAX_AGE_S = 0.75
# A target unseen for this long is unlikely to regain a velocity sample in
# time; let the bounded six-way micro-probe verify or reject its old point.
_STALE_TARGET_MICRO_PROBE_AGE_S = 2.5
# A target not re-detected for this long cannot be verified by a release;
# stop aiming before the full timeout is spent chasing an old screen point.
_STALE_TARGET_ABORT_AGE_S = 4.0
# Bounded evidence that an aim cannot converge: if the reticle stays well
# outside the target without making meaningful closing progress, or the target
# remains beyond the measured reach boundary, cancel before the timeout.
_OFFSET_STAGNATION_LIMIT_S = 4.5
_OFFSET_STAGNATION_MIN_PX = 40.0
_OFFSET_STAGNATION_PROGRESS_PX = 10.0
_REACH_OUTSIDE_GAP_PX = 160.0
_REACH_OUTSIDE_HOLD_S = 2.5
# Separated full-response clamp timeouts still prove the same max-range
# condition; count them cumulatively as well as the existing consecutive
# limit, while solid hits and target switches clear the evidence.
_CLAMP_TIMEOUT_EVENT_LIMIT = 2
_CAST_RESPONSE_MAX_RETRIES = 2
_CAST_RESPONSE_MIN_FRESH_SAMPLES = 3
_CAST_CLAMPED_TIMEOUT_LIMIT = 2
_CAST_CLAMPED_MIN_SAMPLES = 3
_AIM_AUDIT_STATE_HEARTBEAT_S = 1.0
_AIM_AUDIT_CAST_SEQ = 0

# Inland missing-reticle recovery: up to three bounded upward camera pushes,
# expressed as on-screen reticle travel and converted through the live
# vertical gain. Mirrors the legacy calibrated reveal instead of raw counts.
_RETICLE_REVEAL_DISTANCES_PX = (35.0, 50.0, 70.0)


def _reach_ellipse_gap_px(reach: CastAimReachMap, x: float, y: float) -> float:
    """Return the Euclidean distance from (x, y) to the reach ellipse."""
    ellipse = reach.ellipse
    if ellipse is None:
        return 0.0
    cx, cy = ellipse.center
    radius_x, radius_y = ellipse.radius_x, ellipse.radius_y
    cos_a, sin_a = math.cos(ellipse.angle), math.sin(ellipse.angle)
    dx, dy = x - cx, y - cy
    u = dx * cos_a + dy * sin_a
    v = -dx * sin_a + dy * cos_a
    if (u / radius_x) ** 2 + (v / radius_y) ** 2 <= 1.0:
        return 0.0
    lo, hi = 0.0, 1.0
    while (
        (radius_x * u / (radius_x * radius_x + hi)) ** 2
        + (radius_y * v / (radius_y * radius_y + hi)) ** 2
        > 1.0
    ) and hi < 1.0e9:
        hi *= 2.0
    for _ in range(32):
        mid = (lo + hi) * 0.5
        if (
            (radius_x * u / (radius_x * radius_x + mid)) ** 2
            + (radius_y * v / (radius_y * radius_y + mid)) ** 2
            > 1.0
        ):
            lo = mid
        else:
            hi = mid
    qx = radius_x * radius_x * u / (radius_x * radius_x + hi)
    qy = radius_y * radius_y * v / (radius_y * radius_y + hi)
    return math.hypot(u - qx, v - qy)


@dataclass
class _AimEarlyStopGuard:
    """Cancel an aim only on bounded evidence that it can no longer converge."""

    reach_map: CastAimReachMap | None = None
    stale_abort_age_s: float = _STALE_TARGET_ABORT_AGE_S
    stagnation_limit_s: float = _OFFSET_STAGNATION_LIMIT_S
    stagnation_min_px: float = _OFFSET_STAGNATION_MIN_PX
    stagnation_progress_px: float = _OFFSET_STAGNATION_PROGRESS_PX
    reach_outside_gap_px: float = _REACH_OUTSIDE_GAP_PX
    reach_outside_hold_s: float = _REACH_OUTSIDE_HOLD_S
    clamp_event_limit: int = _CLAMP_TIMEOUT_EVENT_LIMIT
    _identity: object | None = field(default=None, init=False, repr=False)
    _stagnation_anchor_px: float | None = field(default=None, init=False, repr=False)
    _stagnation_anchor_at: float = field(default=0.0, init=False, repr=False)
    _reach_outside_since: float | None = field(default=None, init=False, repr=False)
    _clamp_timeout_events: int = field(default=0, init=False, repr=False)

    def _reset_progress(self) -> None:
        self._stagnation_anchor_px = None
        self._stagnation_anchor_at = 0.0
        self._reach_outside_since = None

    def _bind(self, target: _TrackedFish | None) -> None:
        identity = target.identity if isinstance(target, _TrackedFish) else None
        if identity is self._identity:
            return
        self._identity = identity
        self._reset_progress()
        self._clamp_timeout_events = 0

    def observe(
        self, phase: _AimPhase, ret: CastReticle, now_t: float
    ) -> _ExitNeedCancelPull | None:
        target = _phase_target(phase)
        if not isinstance(target, _TrackedFish):
            self._bind(None)
            return None
        self._bind(target)
        if ret.state == "hit":
            self._reset_progress()
            self._clamp_timeout_events = 0
            return None
        if isinstance(phase, _MicroProbing):
            # The bounded six-direction sweep owns verification and exits on
            # its own when the stale point is not a fish.
            self._reset_progress()
            return None
        if (
            self.stale_abort_age_s > 0.0
            and now_t - target.last_seen_at > self.stale_abort_age_s
        ):
            return _ExitNeedCancelPull(
                reason="target_lost", abort_triggered=False, target=target
            )
        if (
            self.reach_map is not None
            and self.reach_map.valid
            and self.reach_map.source == "measured"
            and self.reach_map.ellipse is not None
        ):
            if _reach_ellipse_gap_px(self.reach_map, target.x, target.y) > self.reach_outside_gap_px:
                if self._reach_outside_since is None:
                    self._reach_outside_since = now_t
                elif now_t - self._reach_outside_since >= self.reach_outside_hold_s:
                    return _ExitNeedCancelPull(
                        reason="out_of_range", abort_triggered=False, target=target
                    )
            else:
                self._reach_outside_since = None
        else:
            self._reach_outside_since = None
        offset = math.hypot(ret.cx - target.x, ret.cy - target.y)
        if offset <= self.stagnation_min_px:
            self._stagnation_anchor_px = None
            self._stagnation_anchor_at = 0.0
            return None
        anchor = self._stagnation_anchor_px
        if anchor is None or offset <= anchor - self.stagnation_progress_px:
            self._stagnation_anchor_px = offset
            self._stagnation_anchor_at = now_t
            return None
        if now_t - self._stagnation_anchor_at >= self.stagnation_limit_s:
            return _ExitNeedCancelPull(
                reason="out_of_range", abort_triggered=False, target=target
            )
        return None

    def note_clamp_timeout(self, phase: _AimPhase) -> _ExitNeedCancelPull | None:
        target = _phase_target(phase)
        if not isinstance(target, _TrackedFish):
            return None
        self._bind(target)
        self._clamp_timeout_events += 1
        if self._clamp_timeout_events >= self.clamp_event_limit:
            return _ExitNeedCancelPull(
                reason="out_of_range", abort_triggered=False, target=target
            )
        return None


def _aim_audit_is_stopped(exc: BaseException) -> bool:
    # TaskStopped is a NavigationError import that is intentionally kept out of
    # this module's eager import graph; never swallow a task-stop signal here.
    return exc.__class__.__name__ == "TaskStopped"


def _aim_audit_sequence_shape(
    value: object, *, max_depth: int = 4
) -> list[int] | None:
    if not isinstance(value, (list, tuple)):
        return None
    shape: list[int] = []
    current = value
    for _ in range(max_depth):
        if not isinstance(current, (list, tuple)):
            break
        length = len(current)
        shape.append(length)
        if length == 0:
            break
        current = current[0]
    return shape


def _aim_audit_frame_summary(value: object) -> dict[str, object] | None:
    """Return a compact descriptor for a frame instead of its pixel matrix."""
    if value is None:
        return None
    shape = getattr(value, "shape", None)
    dtype = getattr(value, "dtype", None)
    if shape is not None or dtype is not None:
        shape_list: list[int] | None = None
        if shape is not None:
            try:
                shape_list = [int(part) for part in shape]  # type: ignore[union-attr]
            except (TypeError, ValueError):
                shape_list = None
        return {
            "type": type(value).__name__,
            "shape": shape_list,
            "dtype": str(dtype) if dtype is not None else None,
        }
    if isinstance(value, (list, tuple)):
        return {
            "type": type(value).__name__,
            "shape": _aim_audit_sequence_shape(value),
            "dtype": None,
        }
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {
            "type": type(value).__name__,
            "shape": None,
            "dtype": None,
            "bytes": len(value),
        }
    return {
        "type": type(value).__name__,
        "shape": None,
        "dtype": None,
    }


def _aim_audit_clean(value: object) -> object:
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        return round(value, 4) if math.isfinite(value) else None
    if isinstance(value, np.generic):
        return _aim_audit_clean(value.item())
    if isinstance(value, np.ndarray):
        return _aim_audit_frame_summary(value)
    if isinstance(value, dict):
        return {str(key): _aim_audit_clean(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [_aim_audit_clean(item) for item in value]
    return value


def _aim_audit_target(
    target: object | None, *, now_t: float | None = None
) -> dict[str, object] | None:
    if not isinstance(target, _TrackedFish):
        return None
    age_ms: float | None = None
    if now_t is not None:
        age_ms = max(0.0, now_t - target.last_seen_at) * 1000.0
    return {
        "id": id(target.identity),
        "x": target.x,
        "y": target.y,
        "vx": target.vx,
        "vy": target.vy,
        "speed": math.hypot(target.vx, target.vy),
        "vel": target.vel_samples,
        "gold": target.is_gold,
        "source": target.source,
        "area": target.area,
        "live_synced": target.live_synced,
        "turn": target.turn_detected,
        "age_ms": age_ms,
        "lost": False,
    }


def _aim_audit_initial_target(target: FishShadow | None) -> dict[str, object] | None:
    if target is None:
        return None
    return {
        "x": getattr(target, "cx", None),
        "y": getattr(target, "cy", None),
        "gold": getattr(target, "is_gold", None),
        "source": getattr(target, "source", None),
        "area": getattr(target, "area_px", None),
        "id": None,
    }


def _aim_audit_ret(ret: CastReticle | None) -> dict[str, object]:
    if ret is None:
        return {"state": None, "x": None, "y": None}
    return {
        "state": ret.state,
        "x": ret.cx,
        "y": ret.cy,
        "score": ret.score,
        "coverage": ret.coverage,
        "transitions": ret.transitions,
        "inner_bright": ret.inner_bright,
    }


def _aim_audit_gain(gain: object) -> list[float] | None:
    if gain is None:
        return None
    try:
        return [float(value) for value in cast(Any, gain)]
    except (TypeError, ValueError):
        return None


def _aim_audit_samples(tracker: object) -> list[int] | None:
    samples = getattr(tracker, "_reticle_samples", None)
    if samples is None:
        return None
    try:
        return [int(value) for value in samples]  # type: ignore[union-attr]
    except (TypeError, ValueError):
        return None


def _aim_audit_cache_key(tracker: object) -> object:
    key = getattr(tracker, "aim_cache_key", None)
    if isinstance(key, tuple):
        return list(key)
    return key


def _aim_audit_speed_snapshot(speed_range: object) -> dict[str, object]:
    def field(name: str, default: object = 0.0) -> object:
        return getattr(speed_range, name, default)

    return {
        "direct_max": field("direct_max_speed_px_s"),
        "predict_max": field("predict_max_speed_px_s"),
        "direct_accepted": field("direct_accepted", 0),
        "predict_accepted": field("predict_accepted", 0),
        "direct_updates": field("direct_updates", 0),
        "predict_updates": field("predict_updates", 0),
    }


def _aim_audit_handle(
    adaptive_enabled: bool,
    verify_fish_before_release: bool,
    track_coastal_target: bool,
    quality_policy: str,
) -> dict[str, object]:
    return {
        "adaptive": bool(adaptive_enabled),
        "verify": bool(verify_fish_before_release),
        "track": bool(track_coastal_target),
        "quality": quality_policy,
    }


class _AimAudit:
    """Best-effort structured aim-loop audit log; never changes control flow."""

    def __init__(
        self,
        runtime: RuntimeProtocol,
        *,
        mode: str = "",
        content_size: tuple[int, int] | None = None,
        cast: int | None = None,
    ) -> None:
        global _AIM_AUDIT_CAST_SEQ
        self.runtime = runtime
        self.sid = f"s{time.time_ns():x}"
        if cast is None:
            _AIM_AUDIT_CAST_SEQ += 1
            cast = _AIM_AUDIT_CAST_SEQ
        self.cast = cast
        self.mode = mode
        self.content_size = content_size
        self.seq = 0
        self.created_monotonic = time.monotonic()
        self.session_fields: dict[str, object] = {}
        self.summary_fields: dict[str, object] = {}
        self._session_started = False
        self._line_initialized = False
        self._last_line: str | None = None
        self._last_state_sig: object = None
        self._last_state_at: float | None = None
        self._last_decisions: dict[str, object] = {}

    def emit(self, ev: str, **fields: object) -> None:
        try:
            self.seq += 1
            payload: dict[str, object] = {
                "ev": ev,
                "t": round(time.time(), 3),
                "seq": self.seq,
                "sid": self.sid,
                "cast": self.cast,
            }
            payload.update(fields)
            cleaned = _aim_audit_clean(payload)
            text = json.dumps(
                cleaned,
                ensure_ascii=False,
                separators=(",", ":"),
                default=str,
                allow_nan=False,
            )
            runtime = self.runtime
            if runtime is not None:
                runtime.log(f"[audit][aim] {text}", detail=True)
        except Exception as exc:
            if _aim_audit_is_stopped(exc):
                raise

    def start_session(self, fields: dict[str, object]) -> None:
        try:
            self.session_fields.update(fields)
            if self._session_started:
                return
            self._session_started = True
            self.emit("session_start", **self.session_fields)
        except Exception as exc:
            if _aim_audit_is_stopped(exc):
                raise

    def note_summary(self, **fields: object) -> None:
        try:
            self.summary_fields.update(fields)
        except Exception as exc:
            if _aim_audit_is_stopped(exc):
                raise

    def decide(self, action: str, signature: object, **fields: object) -> bool:
        try:
            if self._last_decisions.get(action) == signature:
                return False
            self._last_decisions[action] = signature
            self.emit("decision", action=action, **fields)
            return True
        except Exception as exc:
            if _aim_audit_is_stopped(exc):
                raise
            return False

    def line_changed(
        self,
        ret: CastReticle | None,
        *,
        target: object | None,
        phase: _AimPhase,
        offset_px: float | None,
        elapsed_ms: float,
        remaining_ms: float,
        center_nudges_done: int,
        now_t: float,
    ) -> None:
        try:
            if ret is None:
                line = "unknown"
            else:
                line = {
                    "hit": "solid",
                    "miss": "dashed",
                    "red": "red",
                }.get(ret.state, "unknown")
            if self._line_initialized and line == self._last_line:
                return
            self._line_initialized = True
            self._last_line = line
            self.emit(
                "decision",
                action=f"line_{line}",
                line=line,
                ret=_aim_audit_ret(ret),
                phase=type(phase).__name__,
                target=_aim_audit_target(target, now_t=now_t),
                offset_px=offset_px,
                center_nudges=center_nudges_done,
                elapsed_ms=elapsed_ms,
                remaining_ms=remaining_ms,
            )
        except Exception as exc:
            if _aim_audit_is_stopped(exc):
                raise

    def state_due(self, signature: object, now_t: float) -> bool:
        """Return whether this state needs a state-change or heartbeat line."""
        return not (
            self._last_state_sig == signature
            and self._last_state_at is not None
            and now_t - self._last_state_at < _AIM_AUDIT_STATE_HEARTBEAT_S
        )

    def state(
        self,
        *,
        signature: object,
        now_t: float,
        fields: dict[str, object],
    ) -> None:
        try:
            if (
                self._last_state_sig == signature
                and self._last_state_at is not None
                and now_t - self._last_state_at < _AIM_AUDIT_STATE_HEARTBEAT_S
            ):
                return
            self._last_state_sig = signature
            self._last_state_at = now_t
            self.emit("aim_state", **fields)
        except Exception as exc:
            if _aim_audit_is_stopped(exc):
                raise


class _CastAimReticleHistory:
    prev_ret: CastReticle | None = None
    prev_move: tuple[int, int] | None = None

    def predict_hint(self, gain_x: float, gain_y: float) -> tuple[int, int] | None:
        ret = self.prev_ret
        if ret is None or ret.state not in ("hit", "miss"):
            return None
        move = self.prev_move
        if move is not None:
            return (
                int(round(ret.cx + move[0] / max(gain_x, 1.0))),
                int(round(ret.cy + move[1] / max(gain_y, 1.0))),
            )
        return (ret.cx, ret.cy)

    def motion_sample(self, curr_ret: CastReticle) -> tuple[int, int, int, int] | None:
        if self.prev_ret is None or self.prev_move is None:
            return None
        return (
            self.prev_move[0],
            self.prev_move[1],
            curr_ret.cx - self.prev_ret.cx,
            curr_ret.cy - self.prev_ret.cy,
        )

    def record(self, ret: CastReticle, move: tuple[int, int]) -> None:
        self.prev_ret = ret
        self.prev_move = move

    def clear(self) -> None:
        self.prev_ret = None
        self.prev_move = None


class _CastAimReticleServo:
    """Independent fork of the legacy reticle servo; no shared mutable state.

    The legacy and independent entries intentionally own separate loops.  Any
    safety/gain fix that must apply to both entries needs its own parity test
    in ``tests/test_cast_aim_entry.py``; this class must not inherit the legacy
    servo and silently claim shared behavior.
    """

    def __init__(
        self,
        tracker: CoastalAdaptiveTracker,
        vertical_scale: float,
        *,
        flick: bool = False,
        local_gain: Callable[[float, float], tuple[float, float] | None] | None = None,
        local_observer: Callable[
            [float, float, tuple[float | None, float | None], tuple[str | None, str | None]],
            object,
        ]
        | None = None,
        direct_fraction_cap: float | None = None,
        planner: CastAimPathPlanner | None = None,
        audit: _AimAudit | None = None,
    ) -> None:
        self._audit = audit
        self.flick = flick
        self._local_gain = local_gain
        self._local_observer = local_observer
        self._local_observation_xy: tuple[float, float] | None = None
        # Local gain used for the last local-gain move, in table units.
        self._local_observation_gain: tuple[float, float] | None = None
        self._planner = planner
        # Compatibility surface shared with the legacy camera/trial helpers.
        self.trial: FlickTrial | None = None
        self.move_seq = 0
        self.chunk_budget = 1.0
        self._last_route_detoured = False
        # (start, goal, waypoint, detoured) for logging/audit of the last move.
        self.last_route: tuple[
            tuple[float, float], tuple[float, float], tuple[float, float] | None, bool
        ] | None = None
        self._used_local = False
        self._direct_fraction_cap = direct_fraction_cap
        # A long or short first move alone does not prove that sensitivity changed.
        # Require agreement from the next independent correction in this cast.
        self._gain_candidate: dict[int, tuple[int, float]] = {}
        self._sample_consumed = False
        self._tracker = tracker
        self._vertical_scale = float(vertical_scale)
        self._history = _CastAimReticleHistory()
        # Verified from live SeizeInput telemetry: ~3.5-4.5 mouse counts per 1280x720 reticle px.
        # Start slightly conservative (3.2) on cast #1, self-calibrate on observed displacement,
        # and reuse the learned per-PC ratio across subsequent casts via `tracker`.
        saved_gain = tracker.reticle_gain
        if saved_gain is not None:
            self.gain_x = float(saved_gain[0])
            self.gain_y = float(saved_gain[1]) / self._vertical_scale
            self.calibrated = True
        else:
            self.gain_x = 3.2
            self.gain_y = 3.2 / self._vertical_scale
            self.calibrated = False

    def predict_hint(self) -> tuple[int, int] | None:
        return self._history.predict_hint(self.gain_x, self.gain_y)

    def clear_history(self) -> None:
        self._history.clear()
        self._gain_candidate.clear()

    def calibrate(self, ret: CastReticle, *, direct: bool = False) -> None:
        motion_sample = self._history.motion_sample(ret)
        if motion_sample is None or self._sample_consumed:
            return
        self._sample_consumed = True
        sent_dx, sent_dy, drx, dry = motion_sample
        stage = "direct" if direct else "correction"
        raw_gain = (
            sent_dx / drx if drx else None,
            sent_dy / dry if dry else None,
        )
        gain_before = (self.gain_x, self.gain_y)
        samples_before = _aim_audit_samples(self._tracker)
        cache_key = _aim_audit_cache_key(self._tracker)

        def observe_axis(
            axis: int, sent: int, delta: int, gain: float
        ) -> tuple[float | None, str | None]:
            """Return one validated raw gain or the reason it was skipped."""
            if abs(sent) < 40 or (self.flick and (abs(sent) < 60 or ret.state == "red")):
                return None, "command_too_small"
            if abs(delta) < (12 if self.flick else 6):
                self._gain_candidate.pop(axis, None)
                return None, "delta_too_small"
            observed = sent / delta
            if (
                not math.isfinite(observed)
                or not CAST_AIM_GAIN_MIN <= observed <= CAST_AIM_GAIN_MAX
            ):
                return None, "axis_out_of_range"
            # Reject delayed input and travel clipped at the cast boundary independently
            # per axis. Retain the motion history for clamp detection.
            expected = sent / gain
            tolerance = max(8.0, abs(expected) * _CAST_DIRECT_MAX_TRAVEL_ERROR)
            if (direct or self.flick) and abs(delta - expected) > tolerance:
                if direct and 0.5 * gain <= observed <= 2 * gain:
                    self._gain_candidate[axis] = (sent, observed)
                return None, "travel_out_of_tolerance"
            if self.flick and direct and abs(sent) < 120:
                return None, "short_flick_direct"
            if not direct:
                self._tracker.clear_correction_gain(axis)
            return observed, None

        if self._used_local:
            # Local-gain corrections must not also train the global gain.  Feed
            # the validated observation back to the local table instead.  The
            # move was commanded with the local gain, so validate travel against
            # that same baseline rather than the unrelated global gain.
            position = self._local_observation_xy or (float(ret.cx), float(ret.cy))
            local_gain = self._local_observation_gain
            self._local_observation_xy = None
            self._local_observation_gain = None
            local_x = local_gain[0] if local_gain is not None else self.gain_x
            local_y = (
                local_gain[1] / self._vertical_scale
                if local_gain is not None
                else self.gain_y
            )
            gx, gx_reason = observe_axis(0, sent_dx, drx, local_x)
            gy, gy_reason = observe_axis(1, sent_dy, dry, local_y)
            gains = (
                gx,
                (gy * self._vertical_scale) if gy is not None else None,
            )
            reasons = (gx_reason, gy_reason)
            if self._local_observer is None:
                write_reasons = (
                    "no_local_observer" if gx is not None else gx_reason,
                    "no_local_observer" if gy is not None else gy_reason,
                )
                self._tracker.note_gain_skip(
                    write_reasons,
                    source="servo_local",
                )
                self._audit_gain_observe(
                    stage=stage,
                    path="local",
                    ret=ret,
                    sent=(sent_dx, sent_dy),
                    delta=(drx, dry),
                    raw=raw_gain,
                    observed=(gx, gy),
                    reasons=reasons,
                    gain_before=gain_before,
                    samples_before=samples_before,
                    cache_key=cache_key,
                    local_info=None,
                    extra={
                        "no_local_observer": True,
                        "write_skip_reasons": list(write_reasons),
                    },
                )
                return
            local_info = self._local_observer(position[0], position[1], gains, reasons)
            self._audit_gain_observe(
                stage=stage,
                path="local",
                ret=ret,
                sent=(sent_dx, sent_dy),
                delta=(drx, dry),
                raw=raw_gain,
                observed=(gx, gy),
                reasons=reasons,
                gain_before=gain_before,
                samples_before=samples_before,
                cache_key=cache_key,
                local_info=local_info,
            )
            return

        if self._tracker.guarded_learning_active:
            # Continuous guarded learning: validate the raw observation and
            # take one bounded EMA step per axis in memory; the cache is
            # flushed once at cast end, never between servo frames.  No
            # two-sample agreement, clean-cast or correction-count gate is
            # allowed to hide valid real-fishing evidence.
            gx, gx_reason = observe_axis(0, sent_dx, drx, self.gain_x)
            gy, gy_reason = observe_axis(1, sent_dy, dry, self.gain_y)
            observed = (gx is not None, gy is not None)
            global_before = _aim_audit_gain(self._tracker.reticle_gain)
            self._tracker.record_reticle_gain(
                gx if gx is not None else self.gain_x,
                (gy * self._vertical_scale)
                if gy is not None
                else self.gain_y * self._vertical_scale,
                observed=observed,
                max_gain=CAST_AIM_GAIN_MAX,
                source="servo",
                skip_reasons=(gx_reason, gy_reason),
            )
            updated = self._tracker.reticle_gain
            if updated is not None:
                self.gain_x = float(updated[0])
                self.gain_y = float(updated[1]) / self._vertical_scale
                self.calibrated = True
            self._audit_gain_observe(
                stage=stage,
                path="guarded",
                ret=ret,
                sent=(sent_dx, sent_dy),
                delta=(drx, dry),
                raw=raw_gain,
                observed=(gx, gy),
                reasons=(gx_reason, gy_reason),
                gain_before=gain_before,
                samples_before=samples_before,
                cache_key=cache_key,
                local_info=None,
                extra={
                    "global_gain_before": global_before,
                    "global_gain_after": _aim_audit_gain(updated),
                },
            )
            return

        legacy_reasons: dict[int, str] = {}

        def learn(axis: int, sent: int, delta: int, gain: float) -> float | None:
            """Legacy non-guarded learned-gain path (kept for exact compatibility)."""
            if abs(sent) < 40 or (self.flick and (abs(sent) < 60 or ret.state == "red")):
                legacy_reasons[axis] = "command_too_small"
                return None
            if abs(delta) < (12 if self.flick else 6):
                # A substantial command with no travel may have hit the cast limit.
                # Unlike a tiny adjustment, it invalidates the earlier estimate.
                self._gain_candidate.pop(axis, None)
                legacy_reasons[axis] = "delta_too_small"
                return None
            candidate = self._gain_candidate.pop(axis, None)
            observed = sent / delta
            if not CAST_AIM_GAIN_MIN <= observed <= CAST_AIM_GAIN_MAX:
                legacy_reasons[axis] = "axis_out_of_range"
                return None
            # Reject delayed input and travel clipped at the cast boundary independently
            # per axis. Retain the motion history for clamp detection.
            expected = sent / gain
            tolerance = max(8.0, abs(expected) * _CAST_DIRECT_MAX_TRAVEL_ERROR)
            if (direct or self.flick) and abs(delta - expected) > tolerance:
                if not self.flick or abs(delta) < 20:
                    legacy_reasons[axis] = "travel_out_of_tolerance"
                    return None
                if direct:
                    if 0.5 * gain <= observed <= 2 * gain:
                        self._gain_candidate[axis] = (sent, observed)
                    legacy_reasons[axis] = "travel_out_of_tolerance"
                    return None
                if candidate is not None:
                    first_sent, first_gain = candidate
                    same_direction = first_sent * sent > 0
                    if same_direction == (first_gain > gain) and abs(first_gain - observed) <= first_gain * 0.10:
                        self._tracker.clear_correction_gain(axis)
                        weight = 0.8 if first_gain > gain else 0.95
                        return gain + weight * (min(first_gain, observed) - gain)
                # The camera can still pan on the first move. Learn from two regular
                # corrections instead of requiring either to agree with that move.
                scale = self._vertical_scale if axis else 1.0
                normalized = observed * scale
                if (
                    abs(sent) >= 120
                    and CAST_AIM_GAIN_MIN <= normalized <= CAST_AIM_GAIN_MAX
                ):
                    confirmed = self._tracker.confirm_correction_gain(axis, normalized)
                    if confirmed is not None:
                        # High ratios near the cast boundary can be transient. Once
                        # calibrated, don't let two clipped steps replace a good gain.
                        weight = 0.25 if self._tracker.axis_calibrated(axis) else 0.8
                        return gain + weight * (confirmed / scale - gain)
                legacy_reasons[axis] = "no_confirmation"
                return None
            if self.flick and direct and abs(sent) < 120:
                legacy_reasons[axis] = "short_flick_direct"
                return None
            if not direct:
                self._tracker.clear_correction_gain(axis)
            # Restore the original servo's response on the locked camera. Keep
            # first-move observations conservative during the camera transition.
            weight = 0.20 if self.flick and direct else 0.45
            return (1.0 - weight) * gain + weight * observed

        gx = learn(0, sent_dx, drx, self.gain_x)
        gy = learn(1, sent_dy, dry, self.gain_y)
        if gx is not None or gy is not None:
            self.gain_x = gx if gx is not None else self.gain_x
            self.gain_y = gy if gy is not None else self.gain_y
            self.calibrated = True
            self._tracker.record_reticle_gain(
                self.gain_x,
                self.gain_y * self._vertical_scale,
                observed=(gx is not None, gy is not None),
                max_gain=CAST_AIM_GAIN_MAX,
            )
        self._audit_gain_observe(
            stage=stage,
            path="legacy",
            ret=ret,
            sent=(sent_dx, sent_dy),
            delta=(drx, dry),
            raw=raw_gain,
            observed=(gx, gy),
            reasons=(
                legacy_reasons.get(0, "not_learned") if gx is None else None,
                legacy_reasons.get(1, "not_learned") if gy is None else None,
            ),
            gain_before=gain_before,
            samples_before=samples_before,
            cache_key=cache_key,
            local_info=None,
            extra={"learned_axes": [gx is not None, gy is not None]},
        )

    def _audit_gain_observe(
        self,
        *,
        stage: str,
        path: str,
        ret: CastReticle,
        sent: tuple[int, int],
        delta: tuple[int, int],
        raw: tuple[float | None, float | None],
        observed: tuple[float | None, float | None],
        reasons: tuple[str | None, str | None],
        gain_before: tuple[float, float],
        samples_before: list[int] | None,
        cache_key: object,
        local_info: object = None,
        extra: dict[str, object] | None = None,
    ) -> None:
        audit = self._audit
        if audit is None:
            return
        try:
            candidate = getattr(self, "_gain_candidate", {}) or {}
            fields: dict[str, object] = {
                "stage": stage,
                "path": path,
                "flick": bool(self.flick),
                "line": ret.state,
                "sent": [sent[0], sent[1]],
                "delta": [delta[0], delta[1]],
                "raw_gain": [raw[0], raw[1]],
                "observed_gain": [observed[0], observed[1]],
                "observed_axes": [value is not None for value in observed],
                "skip_reasons": [reasons[0], reasons[1]],
                "gain_before": [gain_before[0], gain_before[1]],
                "gain_after": [self.gain_x, self.gain_y],
                "vertical_scale": self._vertical_scale,
                "samples_before": samples_before,
                "samples_after": _aim_audit_samples(self._tracker),
                "cache_key": cache_key,
                "persist": "deferred_cast_end",
                "candidate": {
                    "x": (
                        [candidate[0][0], candidate[0][1]]
                        if 0 in candidate
                        else None
                    ),
                    "y": (
                        [candidate[1][0], candidate[1][1]]
                        if 1 in candidate
                        else None
                    ),
                },
                "local": local_info if isinstance(local_info, dict) else None,
            }
            if extra:
                fields.update(extra)
            audit.emit("gain_observe", **fields)
        except Exception as exc:
            if _aim_audit_is_stopped(exc):
                raise

    def response(self, ret: CastReticle) -> tuple[float, float, float] | None:
        """Background animation is not evidence of movement along the commanded axis."""
        sample = self._history.motion_sample(ret)
        if sample is None or self._sample_consumed:
            return None
        dx, dy, rx, ry = sample
        ex, ey = dx / self.gain_x, dy / self.gain_y
        travel = math.hypot(ex, ey)
        if travel < 10.0:
            return None
        progress = (rx * ex + ry * ey) / travel
        return travel, math.hypot(rx, ry), progress

    def awaiting_response(self, ret: CastReticle, *, near: bool = False) -> bool:
        sample = self.response(ret)
        if sample is None:
            return False
        travel, _, progress = sample
        threshold = min(4.0, travel * 0.25) if near else min(8.0, travel * 0.35)
        return progress < threshold

    def response_detail(self, ret: CastReticle, count: int) -> str:
        sample = self.response(ret)
        prev = self._history.prev_ret
        if sample is None or prev is None:
            return ""
        travel, actual, progress = sample
        return (
            f"落点 ({prev.cx},{prev.cy}) → ({ret.cx},{ret.cy})，预计 {travel:.1f}px，"
            f"实际 {actual:.1f}px，沿输入方向 {progress:.1f}px，采样 {count} 次，"
            f"疑似移动受限={'是' if self.is_clamped(ret) else '否'}"
        )

    def crossed_target(self, ret: CastReticle, target: _TrackedFish) -> bool:
        if self._last_route_detoured:
            # Going around the unreachable centre can cross the target's x/y
            # axis without overshooting the target itself.
            return False
        prev = self._history.prev_ret
        if prev is None:
            return False
        return any(
            (before - aim) * (after - aim) < 0 and abs(after - aim) > _CAST_DIRECT_DRIFT_PX
            for before, after, aim in ((prev.cx, ret.cx, target.x), (prev.cy, ret.cy, target.y))
        )

    def is_clamped(self, ret: CastReticle, *, bg_shift: tuple[float, float] = (0.0, 0.0)) -> bool:
        motion_sample = self._history.motion_sample(ret)
        if motion_sample is None:
            return False
        sent_dx, sent_dy, drx, dry = motion_sample
        expected = math.hypot(
            sent_dx / max(self.gain_x, 0.1),
            sent_dy / max(self.gain_y, 0.1),
        )
        actual = math.hypot(drx, dry)
        # At high sensitivity a small, legitimate correction can be only 2-5 px.
        # Only call it clamped when this command should have moved much farther
        # and the observed travel is clearly below that expectation.
        return expected >= 6.0 and actual < expected * 0.5

    def has_motion_sample(self, ret: CastReticle) -> bool:
        return self._history.motion_sample(ret) is not None

    def limit_time(self, remaining: float) -> None:
        # The independent entry owns its chunk budget directly; shared camera
        # helpers may call this for legacy servos, but there is no time limit
        # beyond the surrounding aim deadline here.
        return None

    def send_single(
        self,
        controller: object,
        ret: CastReticle,
        dx: int,
        dy: int,
        *,
        move_fn: Callable[..., object],
    ) -> None:
        self._sample_consumed = False
        self.move_seq += 1
        self._history.record(ret, (dx, dy))
        move_fn(controller, dx, dy, humanize=False)

    def send_split(
        self,
        controller: object,
        ret: CastReticle,
        dx: int,
        dy: int,
        *,
        move_fn: Callable[..., object],
        near: bool = False,
        between_chunks: Callable[[], None] | None = None,
    ) -> None:
        self._history.clear()
        self.move_seq += 1
        self._sample_consumed = False
        chunks = _split_reticle_move(dx, dy, max_dx_chunk=460 if between_chunks else None)
        for index, (step_dx, step_dy) in enumerate(chunks):
            if index and between_chunks is not None:
                between_chunks()
            if move_fn(controller, step_dx, step_dy, humanize=False) is False:
                # The requested total no longer describes the cursor displacement.
                self._gain_candidate.clear()
                return
        self._history.record(ret, (dx, dy))

    def approach_move(
        self,
        ret: CastReticle,
        aim_x: float,
        aim_y: float,
        dist: float,
        *,
        direct: bool = False,
        center: bool = False,
    ) -> tuple[int, int]:
        self._last_route_detoured = False
        self.last_route = None
        if self._planner is not None:
            start = (float(ret.cx), float(ret.cy))
            goal = (float(aim_x), float(aim_y))
            waypoint, detoured = self._planner.route(start, goal)
            self._last_route_detoured = detoured
            self.last_route = (start, goal, waypoint if detoured else goal, detoured)
            if detoured:
                aim_x, aim_y = waypoint
                dist = math.hypot(aim_x - ret.cx, aim_y - ret.cy)
                direct = False
        ex = aim_x - ret.cx
        ey = aim_y - ret.cy
        if direct and dist > _CAST_DIRECT_MIN_DISTANCE:
            self._used_local = False
            self._local_observation_xy = None
            self._local_observation_gain = None
            # Use one feedback interval, even if the vertical input needs splitting.
            # Budget more chunks only after observing the relevant axes. Keep the
            # single-input limits separate from the total travel budget.
            dx, dy = ex * self.gain_x, ey * self.gain_y
            fraction = self._tracker.direct_fraction(ex, ey)
            if self._direct_fraction_cap is not None:
                fraction = min(fraction, self._direct_fraction_cap)
            # On high-sensitivity devices retain a margin while reversing overshoot.
            if self._tracker.flick_overran:
                fraction = min(fraction, 0.90)
            budget = self._tracker.direct_budget(ex, ey)
            limit = max(abs(dx) / (budget * 460), abs(dy) / (budget * 260))
            if limit > 1.0:
                fraction = min(fraction, 1.0 / limit)
            return round(dx * fraction), round(dy * fraction)

        # Coarse-to-fine approach: take brisk steps while far (>150 px), then smoothly
        # brake into fine micro-steps as the reticle nears the fish so it settles near
        # center instead of overshooting past the fish onto the seaward side.
        if dist > 150.0:
            scale_boost = 0.92 if ret.state == "red" else 0.85
            max_dx = 460 if ret.state == "red" else 320
            max_dy = 250 if ret.state == "red" else 210
        elif dist > 75.0:
            scale_boost = 0.68
            max_dx = 260
            max_dy = 180
        else:
            scale_boost = 0.85 if center else 0.55
            max_dx = 160
            max_dy = 125
        if not self.calibrated:
            scale_boost = min(scale_boost, 0.78)
            max_dx = min(max_dx, 360)
        local = (
            self._local_gain(ret.cx, ret.cy)
            if self._local_gain is not None and dist <= 220.0
            else None
        )
        self._used_local = local is not None
        self._local_observation_xy = (
            (float(ret.cx), float(ret.cy)) if local is not None else None
        )
        self._local_observation_gain = local
        gain_x = local[0] if local is not None else self.gain_x
        gain_y = (local[1] / self._vertical_scale) if local is not None else self.gain_y
        dx = int(max(-max_dx, min(max_dx, round(ex * gain_x * scale_boost))))
        # Note: relative_camera caps |dy| <= 300; stay safely within +-260.
        dy = int(max(-max_dy, min(max_dy, round(ey * gain_y * scale_boost))))
        if dx == 0 and abs(ex) >= 5.0:
            dx = 24 if ex > 0 else -24
        if dy == 0 and abs(ey) >= 5.0:
            dy = 24 if ey > 0 else -24
        return (dx, dy)

    def probe_move(self, ret: CastReticle, phase: _MicroProbing) -> tuple[int, int]:
        self._used_local = False
        self._local_observation_xy = None
        self._local_observation_gain = None
        self._last_route_detoured = False
        self.last_route = None
        off_x, off_y = _MICRO_SWEEP_OFFSETS[phase.step - 1]
        probe_x = phase.anchor[0] + off_x * phase.scale
        probe_y = phase.anchor[1] + off_y * phase.scale
        if self._planner is not None:
            start = (float(ret.cx), float(ret.cy))
            goal = (float(probe_x), float(probe_y))
            waypoint, detoured = self._planner.route(start, goal)
            self._last_route_detoured = detoured
            self.last_route = (start, goal, waypoint if detoured else goal, detoured)
            if detoured:
                probe_x, probe_y = waypoint
        dx = int(max(-320, min(320, round((probe_x - ret.cx) * self.gain_x))))
        dy = int(max(-220, min(220, round((probe_y - ret.cy) * self.gain_y))))
        return (dx, dy)

    def try_nudge_with_rollback(
        self,
        runtime: RuntimeProtocol,
        ret: CastReticle,
        dx: int,
        dy: int,
        *,
        detect_reticle: Callable[[Frame, tuple[int, int] | None], CastReticle | None],
        move_fn: Callable[..., object],
        accept_post: Callable[[CastReticle], bool] = _accept_any_reticle,
        accept_back: Callable[[CastReticle], bool] = _accept_any_reticle,
    ) -> _NudgeOutcome:
        """Apply a bounded solid-lock nudge and step back immediately if it slips off solid."""
        self._used_local = False
        self._local_observation_xy = None
        self._local_observation_gain = None
        self.send_single(runtime.controller, ret, dx, dy, move_fn=move_fn)
        post_hint = (
            int(round(ret.cx + dx / max(self.gain_x, 1.0))),
            int(round(ret.cy + dy / max(self.gain_y, 1.0))),
        )
        runtime.sleep(_NUDGE_RESPONSE_INITIAL_S)
        moved_ret: CastReticle | None = None
        for attempt in range(_NUDGE_RESPONSE_FRAMES):
            if attempt:
                runtime.sleep(_NUDGE_RETRY_DELAY_S)
            post = runtime.capture()
            post_ret = detect_reticle(post, post_hint)
            if self._nudge_motion_matches(ret, post_ret, dx, dy):
                # A hit at the old coordinate is a stale frame, not proof that
                # the forward input took effect.  Only a physically displaced,
                # direction-consistent detection may serve as the anchor for
                # either a forward release or its inverse rollback.
                assert post_ret is not None
                moved_ret = post_ret
                if post_ret.state == "hit" and accept_post(post_ret):
                    return _NudgeHit(ret=post_ret, frame=post, rolled_back=False)
                break

        move_fn(runtime.controller, -dx, -dy, humanize=False)
        runtime.sleep(_NUDGE_RESPONSE_INITIAL_S)
        if moved_ret is not None:
            for attempt in range(_NUDGE_RESPONSE_FRAMES):
                if attempt:
                    runtime.sleep(_NUDGE_RETRY_DELAY_S)
                back = runtime.capture()
                back_ret = detect_reticle(back, (ret.cx, ret.cy))
                if not self._nudge_motion_matches(moved_ret, back_ret, -dx, -dy):
                    continue
                assert back_ret is not None
                if back_ret.state == "hit" and accept_back(back_ret):
                    return _NudgeHit(ret=back_ret, frame=back, rolled_back=True)
        # The inverse input is not represented by the original nudge sample.
        self.clear_history()
        return _NudgeSlipped(last_frame=runtime.capture())

    def _nudge_motion_matches(
        self,
        base: CastReticle,
        observed: CastReticle | None,
        sent_dx: int,
        sent_dy: int,
    ) -> bool:
        """Whether ``observed`` shows the bounded nudge's expected screen move."""
        if observed is None:
            return False
        expected_x = sent_dx / max(self.gain_x, 0.1)
        expected_y = sent_dy / max(self.gain_y, 0.1)
        expected = math.hypot(expected_x, expected_y)
        if expected < 1.0:
            return False
        actual_x = observed.cx - base.cx
        actual_y = observed.cy - base.cy
        actual = math.hypot(actual_x, actual_y)
        if actual < max(_NUDGE_MIN_TRAVEL_PX, expected * _NUDGE_MIN_TRAVEL_RATIO):
            return False
        if actual > max(expected * _NUDGE_MAX_TRAVEL_RATIO, expected + 8.0):
            return False
        direction_cos = (actual_x * expected_x + actual_y * expected_y) / (actual * expected)
        return direction_cos >= _NUDGE_MIN_DIRECTION_COS


@dataclass
class _ReticleReveal:
    """Bounded, gain-calibrated upward nudges for a reticle hidden by terrain.

    A step is skipped without being consumed while the captured frame is
    byte-identical to the one before the last push: that means the engine is
    frozen on a stale frame, so stacking more input would only overshoot once
    rendering resumes. The budget is per aim cast, matching the legacy reveal.
    """

    steps: int = 0
    previous_frame: Frame | None = None
    last_status: str = "idle"

    def advance(
        self,
        frame: Frame,
        runtime: RuntimeProtocol,
        *,
        gain_y: float,
        move_fn: Callable[..., bool],
    ) -> bool:
        if self.steps >= len(_RETICLE_REVEAL_DISTANCES_PX):
            self.last_status = "exhausted"
            return False
        if self.previous_frame is not None and np.array_equal(self.previous_frame, frame):
            self.last_status = "frame_unchanged"
            return False
        distance_px = _RETICLE_REVEAL_DISTANCES_PX[self.steps]
        total_dy = max(1, int(round(distance_px * max(gain_y, 0.0))))
        self.steps += 1
        self.previous_frame = np.array(frame, copy=True)
        chunks = _split_reticle_move(0, -total_dy, max_dx_chunk=None)
        self.last_status = f"sent={total_dy}"
        for index, (chunk_x, chunk_y) in enumerate(chunks):
            if not move_fn(runtime.controller, chunk_x, chunk_y, humanize=False):
                self.last_status = (
                    f"move_failed sent={total_dy} chunk={index + 1}/{len(chunks)}"
                )
                return False
            if index + 1 < len(chunks):
                runtime.sleep(_CAST_CHUNK_GAP_S)
        return True


@dataclass(frozen=True)
class _MissingReticleOutcome:
    streak: int
    exit_state: _LoopExit | None


def _handle_missing_reticle(
    runtime: RuntimeProtocol,
    frame: Frame,
    *,
    phase: _AimPhase,
    missing_ret_streak: int,
    settling: bool,
    unhide_upward_on_miss: bool,
    reveal: _ReticleReveal,
    gain_y: float,
    now_t: float,
    aim_started_at: float,
    timeout_s: float,
) -> _MissingReticleOutcome:
    """Advance the missing-reticle count and optionally stop or recover."""
    from maapetit.agent.fishing_vision import CENTER_TOAST_ROI, NO_STAMINA_KEYWORDS
    from maapetit.agent.navigation.controller import relative_camera

    missing_ret_streak += 1
    max_missing = 7 if unhide_upward_on_miss else 6
    if debug_hud.is_active():
        debug_hud.update_fishing(
            phase="aiming",
            phase_label="闭环瞄准中",
            detail=f"未识别到抛竿指示器 ({missing_ret_streak}/{max_missing})",
            timer_label="瞄准超时",
            elapsed_s=max(0.0, now_t - aim_started_at),
            timeout_s=timeout_s,
            fish_shadow={
                "state": "aiming",
                "reticle_state": "missing",
            },
        )
    # Only run OCR for zero-stamina toast when reticle failed to appear
    # (keeps the active aiming loop running at ~10-12 FPS instead of ~1.8 FPS).
    if missing_ret_streak == 2:
        if runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=frame, ignore_case=True) is not None:
            return _MissingReticleOutcome(missing_ret_streak, _ExitStaminaExhausted(frame=frame))
    # On sunken inland ponds, the initial reticle can spawn tucked beneath the overhanging
    # grass cliff lip at the bottom edge of the pond; nudging the reticle upward reveals it.
    # Use the live vertical gain and a per-cast budget of three pushes; an unchanged frame
    # means rendering is frozen, so keep the remaining budget for a later frame.
    if (
        unhide_upward_on_miss
        and not settling
        and missing_ret_streak >= 2
        and missing_ret_streak < max_missing
    ):
        if missing_ret_streak == 2:
            runtime.log("未识别到抛竿落点，疑似被岸边草地遮挡，尝试上移落点显露。", detail=True)
        if reveal.advance(frame, runtime, gain_y=gain_y, move_fn=relative_camera):
            runtime.sleep(0.09)
            return _MissingReticleOutcome(missing_ret_streak, None)
        if reveal.last_status == "frame_unchanged" and missing_ret_streak in (2, 3):
            runtime.log("画面与上移前一致，暂缓上移并等待新帧。", detail=True)
        elif reveal.last_status.startswith("move_failed") and missing_ret_streak in (2, 3):
            runtime.log(
                f"上移落点输入未送达（{reveal.last_status}），继续观察指示器。",
                detail=True,
            )
    if missing_ret_streak >= max_missing:
        runtime.log("按住抛竿后未识别到抛竿落点指示器，取消本次瞄准。", detail=True)
        return _MissingReticleOutcome(
            missing_ret_streak,
            _ExitNeedCancelPull(
                reason="no_reticle",
                abort_triggered=False,
                target=_phase_target(phase),
            ),
        )
    runtime.sleep(0.07)
    return _MissingReticleOutcome(missing_ret_streak, None)


@dataclass(frozen=True)
class _VerifiedHitStep:
    action: Literal["break", "continue", "proceed"]
    loop_exit: _LoopExit | None = None
    phase: _AimPhase | None = None
    ret: CastReticle | None = None
    now_t: float = 0.0
    center_nudges_done: int = 0
    response: _CastResponse | None = None
    speed_wait_logged: bool = False
    rechecked: bool = False
    verification_attempted: bool = False
    recheck_edge_px: float | None = None
    recheck_reason: str | None = None
    recheck_extra: str = ""


def _record_speed_release(
    runtime: RuntimeProtocol,
    speed_range: MovingSpeedRange,
    active_tracker: CoastalAdaptiveTracker,
    tracked: _TrackedFish | None,
    adaptive_enabled: bool,
    now: float = 0.0,
    *,
    audit: _AimAudit | None = None,
    lead_delay: LeadDelaySample | None = None,
) -> None:
    """Store a real release observation and explain its measured speed tier.

    A release is scored even when the per-cast quality flag is dirty or the
    observation is only a single genuine displacement.  The tracker's later
    catch/miss confirmation down-weights dirty and unconfirmed outcomes, but no
    sample-count, turn, band or dirty guard discards the measurement here.
    """
    speed_before = _aim_audit_speed_snapshot(speed_range)

    def _emit_speed(
        *,
        reason: str,
        recorded: bool,
        band: str | None,
        speed_px_s: float | None,
        lead_px: float | None = None,
        extra: dict[str, object] | None = None,
    ) -> None:
        if audit is None:
            return
        try:
            fields: dict[str, object] = {
                "kind": "release_sample",
                "reason": reason,
                "recorded": recorded,
                "target": _aim_audit_target(tracked),
                "speed": speed_px_s,
                "band": band,
                "vel_samples": tracked.vel_samples if tracked is not None else None,
                "clean": active_tracker.cast_learning_clean,
                "dirty_reason": active_tracker.cast_learning_reason or "none",
                "lead_px": lead_px,
                "thresholds_before": speed_before,
                "thresholds_after": _aim_audit_speed_snapshot(speed_range),
                "persist": "deferred_cast_end",
            }
            if extra:
                fields.update(extra)
            audit.emit("speed", **fields)
        except Exception as exc:
            if _aim_audit_is_stopped(exc):
                raise

    if tracked is None:
        runtime.log(
            "移动抛竿速度学习：跳过释放样本，reason=missing_tracked_speed。",
            detail=True,
        )
        _emit_speed(
            reason="missing_tracked_speed",
            recorded=False,
            band=None,
            speed_px_s=None,
        )
        return
    speed = math.hypot(tracked.vx, tracked.vy)
    if not math.isfinite(speed) or speed <= 0.0:
        reported = speed if math.isfinite(speed) else 0.0
        runtime.log(
            "移动抛竿速度学习：跳过释放样本，reason=invalid_speed, "
            f"vel_samples={tracked.vel_samples}, "
            f"{active_tracker.speed_learning_diag(reported, 'unknown', updated=False)}。",
            detail=True,
        )
        _emit_speed(
            reason="invalid_speed",
            recorded=False,
            band="unknown",
            speed_px_s=reported,
        )
        return
    if tracked.turn_detected:
        active_tracker.mark_cast_dirty("鱼影掉头")
    recorded_band = speed_range.learning_band(tracked.vx, tracked.vy)
    if recorded_band not in ("direct", "predict"):
        runtime.log(
            "移动抛竿速度学习：跳过释放样本，reason=unknown_band, "
            f"vel_samples={tracked.vel_samples}, "
            f"{active_tracker.speed_learning_diag(speed, recorded_band, updated=False)}。",
            detail=True,
        )
        _emit_speed(
            reason="unknown_band",
            recorded=False,
            band=recorded_band,
            speed_px_s=speed,
        )
        return
    accepted_before = (
        speed_range.direct_accepted,
        speed_range.predict_accepted,
    )
    speed_range.record_solid(
        tracked.vx,
        tracked.vy,
        band=recorded_band,
        lead_enabled=adaptive_enabled,
    )
    accepted_after = (
        speed_range.direct_accepted,
        speed_range.predict_accepted,
    )
    recorded = accepted_after != accepted_before
    lead_note = "；直接抛竿档，不使用提前量"
    lead_px: float | None = None
    lead_audit: dict[str, object] | None = None
    if recorded_band == "predict":
        lvx, lvy, _, lead_valid = _fresh_tracked_velocity(tracked, now)
        band = speed_range.band(
            lvx if lead_valid else 0.0,
            lvy if lead_valid else 0.0,
            lead_enabled=adaptive_enabled,
        )
        plan = fixed_lead_plan(
            lvx if lead_valid else 0.0,
            lvy if lead_valid else 0.0,
            band=band,
            delay=lead_delay,
        )
        lead_px = plan.applied_px
        lead_note = "；" + plan.log_text()
        lead_audit = {
            "lead_px": lead_px,
            "lead_delay_s": plan.delay_s,
            "lead_delay_ms": plan.delay_ms,
            "lead_delay_source": plan.delay_source,
            "lead_delay_raw_s": plan.delay_raw_s,
            "lead_delay_valid": plan.delay_valid,
            "lead_delay_clamped": plan.delay_clamped,
            "lead_factor": plan.factor,
            "lead_raw_px": plan.raw_px,
            "lead_clamped": plan.clamped,
            "lead_band": plan.band,
            "lead_applied_px": plan.applied_px,
            "lead_speed_px_s": plan.speed_px_s,
            "fixed_lead": plan.audit_fields(),
        }
    clean = active_tracker.cast_learning_clean
    dirty_reason = active_tracker.cast_learning_reason or "none"
    active_tracker.note_release_attempt(
        tracked.vx,
        tracked.vy,
        recorded_band,
    )
    runtime.log(
        "移动抛竿速度学习：释放样本已登记，"
        f"reason={'solid_release' if recorded else 'solid_not_recorded'}, "
        f"clean={'true' if clean else 'false'}, dirty_reason={dirty_reason}, "
        f"vel_samples={tracked.vel_samples}, "
        f"{active_tracker.speed_learning_diag(speed, recorded_band, updated=False)}。",
        detail=True,
    )
    if adaptive_enabled:
        cap_text = f"预判档≤{speed_range.predict_ceiling_px_s:.0f}px/s"
    else:
        cap_text = f"预判档≤{speed_range.predict_max_speed_px_s:.0f}px/s"
    runtime.log(
        "移动抛竿测速：鱼影表观速度 "
        f"{speed:.0f}px/s 在已测可放行范围 "
        f"（直接档≤{speed_range.direct_max_speed_px_s:.0f}px/s，{cap_text}）内，复核仍为实线"
        f"{lead_note}。像素速度只用于屏幕落点控制，不代表真实游速或水深。",
        detail=True,
    )
    _emit_speed(
        reason="solid_release" if recorded else "solid_not_recorded",
        recorded=recorded,
        band=recorded_band,
        speed_px_s=speed,
        lead_px=lead_px,
        extra=lead_audit,
    )


def _fresh_tracked_velocity(
    tracked: _TrackedFish | None,
    now_t: float,
) -> tuple[float, float, float, bool]:
    """Return a fresh, identity-scoped tracker velocity or an explicitly invalid one.

    A stopped, turning, stale or under-sampled target must never reuse an older
    velocity for fixed feed-forward lead.  A measured finite zero speed is a
    valid stationary sample (direct tier, zero lead); missing evidence is not.
    """
    if tracked is None or getattr(tracked, "turn_detected", False):
        return 0.0, 0.0, 0.0, False
    try:
        vx = float(tracked.vx)
        vy = float(tracked.vy)
        last_seen = float(getattr(tracked, "last_seen_at", math.nan))
        samples = int(getattr(tracked, "vel_samples", 0) or 0)
    except (TypeError, ValueError):
        return 0.0, 0.0, 0.0, False
    if samples < 2 or not (math.isfinite(vx) and math.isfinite(vy) and math.isfinite(last_seen)):
        return 0.0, 0.0, 0.0, False
    age = now_t - last_seen
    if not (-1e-6 <= age <= _FIXED_LEAD_FRESH_MAX_AGE_S):
        return 0.0, 0.0, 0.0, False
    speed = math.hypot(vx, vy)
    if speed > 2400.0:
        return 0.0, 0.0, 0.0, False
    return vx, vy, speed, True


def _handle_verified_hit(
    *,
    runtime: RuntimeProtocol,
    ret: CastReticle,
    phase: _AimPhase,
    frame: Frame,
    now_t: float,
    aim_deadline: float,
    center_nudges_done: int,
    speed_range: MovingSpeedRange,
    adaptive_enabled: bool,
    speed_wait_logged: bool,
    quality_policy: str,
    track_coastal_target: bool,
    active_tracker: CoastalAdaptiveTracker,
    servo: _CastAimReticleServo,
    evidence: _AimEvidence,
    trial_active: bool,
    trace_approach: bool,
    scan_fish: Callable[[Frame, tuple[float, float] | None, bool], list[FishShadow]],
    detect_reticle: Callable[[Frame, tuple[int, int] | None], CastReticle | None],
    abort_check: Callable[[Frame, CastReticle | None], str | None] | None,
    move_fn: Callable[..., object],
    monotonic_fn: Callable[[], float],
    audit: _AimAudit | None = None,
    lead_delay: LeadDelaySample | None = None,
) -> _VerifiedHitStep:
    """Handle a verified solid hit: wait for speed, recheck, or learn the tier."""
    tracked = _phase_target(phase)
    tracked = tracked if isinstance(tracked, _TrackedFish) else None
    rechecked = False
    if adaptive_enabled and tracked is not None and tracked.turn_detected:
        active_tracker.mark_cast_dirty("鱼影掉头")
    _, _, measured_speed, fresh_velocity = _fresh_tracked_velocity(
        tracked, now_t
    )
    has_velocity_estimate = (
        tracked is not None and tracked.vel_samples >= 2
    )

    def _audit_decision(
        action: str,
        reason: str,
        signature: object | None = None,
        **fields: object,
    ) -> None:
        if audit is None:
            return
        try:
            if signature is None:
                signature = (reason, ret.state, type(phase).__name__)
            payload: dict[str, object] = {
                "reason": reason,
                "ret": ret.state,
                "phase": type(phase).__name__,
                "target": _aim_audit_target(tracked, now_t=now_t),
                "speed": measured_speed,
                "center_nudges_done": center_nudges_done,
                "remaining_ms": max(0.0, aim_deadline - now_t) * 1000.0,
                "clean": active_tracker.cast_learning_clean,
                "dirty_reason": active_tracker.cast_learning_reason or None,
            }
            payload.update(fields)
            audit.decide(action, signature, **payload)
        except Exception as exc:
            if _aim_audit_is_stopped(exc):
                raise

    def _audit_round(value: float, digits: int = 0) -> float | None:
        """Keep audit signatures finite; NaN/Inf measurements are valid input."""
        if not math.isfinite(value):
            return None
        return round(value, digits)

    def _band_for(
        target: _TrackedFish | None, at: float
    ) -> tuple[str, float, bool]:
        """Return the raw-tier band plus fresh measured motion when available.

        Tier classification keeps the historical raw tracker-velocity fallback
        so a single genuine displacement can still release in the direct or
        predict tier.  ``still_measurable`` requires a fresh, sampled, moving
        velocity; stale or under-sampled velocity is never used for lead.
        """
        if target is None:
            return "unknown", 0.0, False
        try:
            raw_vx = float(target.vx)
            raw_vy = float(target.vy)
        except (TypeError, ValueError):
            return "unknown", 0.0, False
        if not (math.isfinite(raw_vx) and math.isfinite(raw_vy)):
            return "unknown", 0.0, False
        band = speed_range.band(
            raw_vx, raw_vy, lead_enabled=adaptive_enabled
        )
        _, _, tspeed, valid = _fresh_tracked_velocity(target, at)
        still_measurable = valid and tspeed > 1e-6
        return band, (tspeed if valid else 0.0), still_measurable

    if adaptive_enabled and fresh_velocity and measured_speed > 1e-6:
        active_tracker.note_adaptive_speed(measured_speed, now_t)
    speed_band, _speed_now, _velocity_now = _band_for(tracked, now_t)
    wait_for_speed = has_velocity_estimate and speed_band in ("follow", "unknown")
    if wait_for_speed:
        # Too fast even for the prediction tier (or invalid speed measurement).
        # Keep LMB held and keep following the fish: never spend a release
        # attempt, and do not skip steering.
        all_fishes = scan_fish(frame, None, _phase_first_live_snap(phase))
        phase = _refresh_phase_from_scan(
            phase,
            ret,
            all_fishes,
            now_t,
            track_coastal_target=track_coastal_target,
            quality_policy=quality_policy,
            runtime=runtime,
        )
        tracked = _phase_target(phase)
        tracked = tracked if isinstance(tracked, _TrackedFish) else None
        if adaptive_enabled and tracked is not None and tracked.turn_detected:
            active_tracker.mark_cast_dirty("鱼影掉头")
        speed_band, measured_speed, still_measurable = _band_for(tracked, now_t)
        if not still_measurable:
            speed_band = "unknown"
        if adaptive_enabled and still_measurable and measured_speed > 1e-6:
            active_tracker.note_adaptive_speed(measured_speed, now_t)
        wait_for_speed = not still_measurable or speed_band in ("follow", "unknown")
        if wait_for_speed:
            if not speed_wait_logged:
                if still_measurable and tracked is not None:
                    cap = (
                        speed_range.predict_max_speed_px_s
                        if adaptive_enabled
                        else speed_range.direct_max_speed_px_s
                    )
                    tier_text = (
                        "可预判上限" if adaptive_enabled else "直接抛竿上限"
                    )
                    unit = "px/s"
                    cap_note = (
                        f"预判档≤{speed_range.predict_max_speed_px_s:.0f}px/s"
                    )
                    runtime.log(
                        "移动抛竿测速：鱼影表观速度 "
                        f"{measured_speed:.0f}px/s 超过当前{tier_text} "
                        f"{cap:.0f}{unit}；保持实线锁定并跟随鱼影，"
                        "等它减速到范围内再抛竿。"
                        f"（直接档≤{speed_range.direct_max_speed_px_s:.0f}px/s，{cap_note}）",
                        detail=True,
                    )
                else:
                    runtime.log(
                        "移动抛竿测速：实线在，但鱼影过快时暂时测不到它的完整速度；"
                        "保持锁定并跟随鱼影，等重新测到范围内速度再抛竿。",
                        detail=True,
                    )
            if audit is not None:
                _audit_decision(
                    "speed_wait",
                    "follow_or_unknown",
                    (speed_band, _audit_round(measured_speed / 25.0), still_measurable),
                    band=speed_band,
                    speed=measured_speed,
                    still_measurable=still_measurable,
                    direct_limit=speed_range.direct_max_speed_px_s,
                    predict_limit=speed_range.predict_max_speed_px_s,
                )
            speed_wait_logged = True
            rechecked = True
        elif speed_wait_logged and tracked is not None:
            reduced_cap = (
                f"≤{speed_range.predict_max_speed_px_s if adaptive_enabled else speed_range.direct_max_speed_px_s:.0f}px/s"
            )
            runtime.log(
                "移动抛竿测速：鱼影已减速到可放行范围 "
                f"（{measured_speed:.0f}px/s，{reduced_cap}），重新复核实线。",
                detail=True,
            )
            if audit is not None:
                _audit_decision(
                    "speed_wait_end",
                    "reduced_to_releasable",
                    (speed_band, _audit_round(measured_speed / 25.0)),
                    band=speed_band,
                    speed=measured_speed,
                )
            speed_wait_logged = False
    else:
        if speed_wait_logged and tracked is not None:
            tier_text = "预判档" if speed_band == "predict" else "直接档"
            runtime.log(
                "移动抛竿测速：鱼影已减速进入"
                f"{tier_text}（{measured_speed:.0f}px/s），重新复核后可放行。",
                detail=True,
            )
            if audit is not None:
                _audit_decision(
                    "speed_wait_end",
                    "tier_releasable",
                    (speed_band, _audit_round(measured_speed / 25.0)),
                    band=speed_band,
                    speed=measured_speed,
                )
        speed_wait_logged = False

    if speed_band not in ("direct", "predict"):
        _audit_decision(
            "speed_skip",
            "band_not_releasable",
            speed_band,
            band=speed_band,
            still_measurable=_velocity_now,
            has_velocity_estimate=has_velocity_estimate,
        )
        return _VerifiedHitStep(
            "proceed", phase=phase, ret=ret, now_t=now_t,
            center_nudges_done=center_nudges_done,
            speed_wait_logged=speed_wait_logged, rechecked=rechecked,
        )
    rechecked = True
    moving_measured = (
        tracked is not None
        and tracked.vel_samples >= 2
        and math.isfinite(math.hypot(tracked.vx, tracked.vy))
    )
    recheck_res = _confirm_verified_hit(
        ret=ret,
        phase=phase,
        now_t=now_t,
        aim_deadline=aim_deadline,
        center_nudges_done=center_nudges_done,
        quality_policy=quality_policy,
        runtime=runtime,
        servo=servo,
        evidence=evidence,
        detect_reticle=detect_reticle,
        scan_fish=scan_fish,
        abort_check=abort_check,
        move_fn=move_fn,
        monotonic_fn=monotonic_fn,
        release_on_solid=False,
        active_tracker=active_tracker,
    )
    if not isinstance(recheck_res, _RecheckContinue):
        if isinstance(recheck_res, _ExitHitLocked):
            # Record the real release sample even when only one genuine
            # displacement exists; catch/miss confirmation decides the weight.
            _audit_decision(
                "release_ready",
                "verified_hit_locked",
                (ret.state, round(center_nudges_done, 0), type(phase).__name__),
                source="verified",
                band=speed_band,
                speed=measured_speed,
                edge_px=getattr(recheck_res, "edge_px", None),
                center_nudges=center_nudges_done,
            )
            _record_speed_release(
                runtime, speed_range, active_tracker, tracked, adaptive_enabled,
                now_t, audit=audit, lead_delay=lead_delay,
            )
        else:
            _audit_decision(
                "release_skip",
                str(getattr(recheck_res, "reason", "") or type(recheck_res).__name__),
                type(recheck_res).__name__,
                source="verified",
                exit_type=type(recheck_res).__name__,
                abort_triggered=getattr(recheck_res, "abort_triggered", None),
                target=_aim_audit_target(
                    getattr(recheck_res, "target", None), now_t=now_t
                ),
                band=speed_band,
            )
        return _VerifiedHitStep(
            "break", loop_exit=recheck_res, phase=phase, ret=ret, now_t=now_t,
            center_nudges_done=center_nudges_done,
            speed_wait_logged=speed_wait_logged, rechecked=rechecked,
            verification_attempted=True,
        )

    # A failed pre-release recheck is an aiming outcome, not a cast failure:
    # keep the scored speed tiers unchanged.  Only a real catch or a positively
    # confirmed escape after the cast may teach the thresholds through
    # confirm_cast_caught()/confirm_cast_miss().
    recheck_edge_px = recheck_res.edge_px
    recheck_reason = recheck_res.reason or None
    recheck_extra = (
        f"edge_px={recheck_edge_px:.1f}" if recheck_edge_px is not None else ""
    )
    if recheck_reason is not None or recheck_edge_px is not None:
        edge_text = (
            f"{recheck_edge_px:.1f}" if recheck_edge_px is not None else "n/a"
        )
        runtime.log(
            "抛竿前复核继续："
            f"reason={recheck_reason or 'not_given'}, edge_px={edge_text}, "
            f"center_nudges_done={center_nudges_done}, "
            f"remaining_ms={max(0.0, aim_deadline - recheck_res.now_t) * 1000.0:.0f}。",
            detail=True,
        )
    _audit_decision(
        "recheck_continue",
        recheck_reason or "not_given",
        (
            recheck_reason,
            _audit_round(recheck_edge_px, 1) if recheck_edge_px is not None else None,
            bool(recheck_res.center_nudge_used),
            recheck_res.sleep_s is not None,
            recheck_res.ret is None,
        ),
        edge_px=recheck_edge_px,
        center_nudge_used=recheck_res.center_nudge_used,
        sleep_s=recheck_res.sleep_s,
        ret_state=(
            recheck_res.ret.state if recheck_res.ret is not None else None
        ),
        center_nudges_done=center_nudges_done,
        band=speed_band,
        target=_aim_audit_target(
            _phase_target(recheck_res.phase), now_t=recheck_res.now_t
        ),
    )
    phase = recheck_res.phase
    # _confirm_verified_hit clears velocity when its recheck cannot confirm a
    # release. Carry the just-rejected sample through that cleared steering
    # state so the next solid frame must supply a fresh in-range measurement
    # instead of bypassing the learned range.
    if (
        moving_measured
        and tracked is not None
        and not recheck_res.center_nudge_used
        and isinstance(phase, (_ApproachTarget, _MicroProbing))
        and phase.target.vel_samples < 2
    ):
        phase = replace(
            phase,
            target=replace(
                phase.target,
                vx=tracked.vx,
                vy=tracked.vy,
                vel_samples=tracked.vel_samples,
                velocity_history=((tracked.vx, tracked.vy),),
                velocity_history_times=(tracked.last_seen_at,),
            ),
        )
    now_t = recheck_res.now_t
    response: _CastResponse | None = None
    if recheck_res.center_nudge_used:
        center_nudges_done += 1
        _audit_decision(
            "center_nudge",
            "recheck_center_nudge",
            (center_nudges_done, recheck_res.sleep_s is not None),
            center_nudges=center_nudges_done,
            edge_px=recheck_res.edge_px,
            sleep_s=recheck_res.sleep_s,
            band=speed_band,
        )
        if trial_active:
            active_tracker.aim_trial_motion(
                direct=False, probing=False, retry=False,
            )
        if trace_approach:
            response = _CastResponse(
                monotonic_fn() + _CAST_RESPONSE_TIMEOUT_S, near=True,
            )
    if recheck_res.sleep_s is not None:
        _audit_decision(
            "recheck_wait",
            "sleep",
            (
                recheck_reason,
                _audit_round(recheck_res.sleep_s, 3),
                recheck_res.ret is None,
            ),
            sleep_s=recheck_res.sleep_s,
            edge_px=recheck_res.edge_px,
            band=speed_band,
        )
        return _VerifiedHitStep(
            "continue", phase=phase, ret=ret, now_t=now_t,
            center_nudges_done=center_nudges_done,
            response=response, speed_wait_logged=speed_wait_logged,
            rechecked=rechecked, verification_attempted=True,
            recheck_edge_px=recheck_edge_px, recheck_reason=recheck_reason,
            recheck_extra=recheck_extra,
        )
    if recheck_res.ret is None:
        _audit_decision(
            "recheck_wait",
            "ret_missing",
            recheck_reason,
            edge_px=recheck_res.edge_px,
            band=speed_band,
        )
        return _VerifiedHitStep(
            "continue", phase=phase, ret=ret, now_t=now_t,
            center_nudges_done=center_nudges_done,
            response=response, speed_wait_logged=speed_wait_logged,
            rechecked=rechecked, verification_attempted=True,
            recheck_edge_px=recheck_edge_px, recheck_reason=recheck_reason,
            recheck_extra=recheck_extra,
        )
    _audit_decision(
        "recheck_passed",
        "verified_release_path",
        (
            recheck_reason,
            recheck_res.ret.state,
            type(recheck_res.phase).__name__,
        ),
        ret_state=recheck_res.ret.state,
        edge_px=recheck_edge_px,
        center_nudge_used=recheck_res.center_nudge_used,
        band=speed_band,
    )
    return _VerifiedHitStep(
        "proceed", phase=phase, ret=recheck_res.ret, now_t=now_t,
        center_nudges_done=center_nudges_done, response=response,
        speed_wait_logged=speed_wait_logged, rechecked=rechecked,
        verification_attempted=True,
        recheck_edge_px=recheck_edge_px, recheck_reason=recheck_reason,
        recheck_extra=recheck_extra,
    )


def _resolve_adaptive_steering_lead(
    phase: _AimPhase,
    *,
    verify_fish_before_release: bool,
    adaptive_enabled: bool,
    speed_range: MovingSpeedRange,
    active_tracker: CoastalAdaptiveTracker | None = None,
    now_t: float | None = None,
    runtime: RuntimeProtocol | None = None,
    lead_delay: LeadDelaySample | None = None,
) -> tuple[tuple[float, float], bool, bool]:
    """Return (lead, lead_active, speed_blocked) for the current steering tick."""
    adaptive_lead = (0.0, 0.0)
    adaptive_active = False
    tracked = _phase_target(phase)
    tracked = tracked if isinstance(tracked, _TrackedFish) else None
    if tracked is not None and now_t is not None:
        eff_vx, eff_vy, eff_speed, valid = _fresh_tracked_velocity(tracked, now_t)
    else:
        eff_vx = eff_vy = eff_speed = 0.0
        valid = False
    adaptive_tracking = verify_fish_before_release and valid
    speed_band = (
        speed_range.band(eff_vx, eff_vy, lead_enabled=adaptive_enabled)
        if adaptive_tracking
        else "unknown"
    )
    target_stale = (
        tracked is not None
        and now_t is not None
        and now_t - tracked.last_seen_at > _STALE_TARGET_MICRO_PROBE_AGE_S
    )
    if active_tracker is not None and now_t is not None and valid and eff_speed > 1e-6:
        active_tracker.note_adaptive_speed(eff_speed, now_t)
    speed_blocked = (
        adaptive_tracking and speed_band in ("follow", "unknown")
    ) or (
        adaptive_enabled
        and verify_fish_before_release
        and speed_band == "unknown"
        # A stale target keeps its last known coordinates but loses its velocity
        # sample.  Let the bounded six-way micro-probe inspect that old point
        # instead of holding a dashed reticle there until the whole aim timeout.
        and not target_stale
    )
    # Measured-delay fixed feed-forward lead uses only the confirmed target's
    # current, fresh tracker velocity and a delay measured on this frame path.
    # Undefined, stale, turning, non-predictive or unmeasured targets receive
    # no lead at all; a measured zero speed is a valid direct tier.
    if (
        adaptive_enabled
        and adaptive_tracking
        and valid
        and eff_speed > 1e-6
        and speed_band == "predict"
    ):
        plan = fixed_lead_plan(
            eff_vx,
            eff_vy,
            band=speed_band,
            delay=lead_delay,
        )
        if plan.applied_px > 0.0:
            adaptive_lead = (plan.dx, plan.dy)
            adaptive_active = True
            if runtime is not None:
                runtime.log(
                    f"移动抛竿固定提前量：{plan.log_text()}。",
                    detail=True,
                )
    return adaptive_lead, adaptive_active, speed_blocked


def _log_steering_move(
    runtime: RuntimeProtocol,
    phase: _AimPhase,
    ret: CastReticle,
    target: _TrackedFish,
    move_delta: tuple[int, int],
    servo: _CastAimReticleServo,
    *,
    direct: bool,
) -> None:
    reason = "首段直达" if direct else "闭环纠偏"
    if isinstance(phase, _MicroProbing):
        reason = "微扫" if phase.step else "收心纠偏"
    runtime.log(
        f"瞄准[{reason}] 落点 {ret.state} ({ret.cx},{ret.cy})，鱼影 ({target.x:.0f},{target.y:.0f})，"
        f"距离 {math.hypot(target.x - ret.cx, target.y - ret.cy):.0f}px，"
        f"输入 {move_delta}，倍率 ({servo.gain_x:.2f},{servo.gain_y:.2f})。", detail=True,
    )
    route = getattr(servo, "last_route", None)
    if route is not None and route[3] and route[2] is not None:
        start, goal, waypoint, _detoured = route
        runtime.log(
            f"绕行中心不可达区：({start[0]:.0f},{start[1]:.0f}) → 路点 "
            f"({waypoint[0]:.0f},{waypoint[1]:.0f}) → 鱼影 ({goal[0]:.0f},{goal[1]:.0f})。",
            detail=True,
        )


def _emit_route_audit(
    audit: _AimAudit | None,
    servo: _CastAimReticleServo,
    *,
    direct: bool,
    phase: _AimPhase,
    previous: object,
) -> object:
    """Emit one audit record when the executed aim route changes to a detour."""
    route = getattr(servo, "last_route", None)
    if route is None or route == previous:
        return previous
    if route[3] and audit is not None:
        start, goal, waypoint, _detoured = route
        audit.emit(
            "aim_route_detour",
            start=[round(start[0], 1), round(start[1], 1)],
            goal=[round(goal[0], 1), round(goal[1], 1)],
            waypoint=[round(waypoint[0], 1), round(waypoint[1], 1)] if waypoint is not None else None,
            direct=bool(direct),
            phase=type(phase).__name__,
        )
    return route


@dataclass(frozen=True)
class _CastResponseWaitOutcome:
    action: Literal["continue", "break", "proceed"]
    phase: _AimPhase
    response_retries: int
    clamped_timeouts: int
    settling: bool
    retry_used: bool
    retry_now: bool
    clamp_recorded: bool
    retry_pixels: Frame | None
    loop_exit: _LoopExit | None = None
    clamped_timeout_event: bool = False


def _await_cast_response(
    *,
    runtime: RuntimeProtocol,
    active_tracker: CoastalAdaptiveTracker,
    servo: _CastAimReticleServo,
    response: _CastResponse,
    ret: CastReticle,
    frame: Frame,
    phase: _AimPhase,
    now_t: float,
    trace_approach: bool,
    settling: bool,
    trial_active: bool,
    response_retries: int,
    clamped_timeouts: int,
    retry_pixels: Frame | None,
    retry_used: bool,
) -> _CastResponseWaitOutcome:
    """Wait for the reticle to answer the last steering command and retry or bail when it does not."""
    retry_now = False
    clamp_recorded = False
    clamped_timeout_event = False
    response_waiting = (
        trace_approach
        and ret.state != "hit"
        and servo.awaiting_response(ret, near=response.near)
    )
    if not response_waiting:
        # A recovered (or newly solid) response ends the retry streak;
        # the next timeout starts with a fresh retry budget.
        response_retries = 0
        clamped_timeouts = 0
    if response_waiting:
        response.observe(frame)
        if now_t < response.deadline:
            runtime.sleep(_CAST_DIRECT_SAMPLE_GAP_S)
            return _CastResponseWaitOutcome(
                "continue", phase, response_retries, clamped_timeouts,
                settling, retry_used, retry_now, clamp_recorded, retry_pixels,
            )
        if response.samples < _CAST_RESPONSE_MIN_FRESH_SAMPLES:
            runtime.log(
                "落点响应等待样本不足，延长一帧观察后再判断。",
                detail=True,
            )
            response.deadline = now_t + _CAST_RESPONSE_TIMEOUT_S * 0.5
            runtime.sleep(_CAST_DIRECT_SAMPLE_GAP_S)
            return _CastResponseWaitOutcome(
                "continue", phase, response_retries, clamped_timeouts,
                settling, retry_used, retry_now, clamp_recorded, retry_pixels,
            )
        detail = servo.response_detail(ret, response.samples)
        if settling:
            # The first long move is still being observed. Let the
            # dedicated settle loop decide when it is safe to reassess;
            # a soft response timeout alone must not cancel the cast.
            if trial_active:
                active_tracker.aim_trial_reject("首段响应超时")
            # Drop the unresolved first-move sample so a later water
            # ripple cannot be taught as this cast's direct gain.
            servo.clear_history()
            retry_pixels = None
        elif ret.state != "miss":
            # The reticle changed state while feedback was late. Move on
            # to the normal closed-loop handling instead of cancelling.
            if trial_active:
                active_tracker.aim_trial_reject("落点响应超时后状态变化")
            retry_pixels = None
            retry_used = False
            response_retries = 0
            clamped_timeouts = 0
            settling = False
            runtime.log(
                f"落点响应已变化为 {ret.state}，继续闭环纠偏：{detail}。",
                detail=True,
            )
        else:
            # A full response window with no usable movement is usually
            # the max cast radius, not a transient staging error.  Do
            # not spend the retry budget on half steps: count the
            # clamped timeout now and end the cast on the second one
            # instead of waiting for the overall aim deadline.
            if (
                response.samples >= _CAST_CLAMPED_MIN_SAMPLES
                and servo.is_clamped(ret)
            ):
                clamped_timeouts += 1
                clamped_timeout_event = True
                runtime.log(
                    f"纠偏响应不足且移动受限（连续第 {clamped_timeouts} 次），"
                    f"跳过限幅重试并退出等待：{detail}。",
                    detail=True,
                )
                if clamped_timeouts >= _CAST_CLAMPED_TIMEOUT_LIMIT:
                    runtime.log(
                        f"连续 {_CAST_CLAMPED_TIMEOUT_LIMIT} 次纠偏等待均无有效位移，"
                        "判定已达最大抛竿半径，放弃本次抛竿。",
                        detail=True,
                    )
                    loop_exit = _ExitNeedCancelPull(
                        reason="out_of_range",
                        abort_triggered=False,
                        target=_phase_target(phase),
                    )
                    return _CastResponseWaitOutcome(
                        "break", phase, response_retries, clamped_timeouts,
                        settling, retry_used, retry_now, clamp_recorded, None,
                        loop_exit,
                    )
                clamp_outcome = _update_clamp_state(
                    phase,
                    ret,
                    servo,
                    runtime=runtime,
                    required_clamped=_CAST_CLAMPED_TIMEOUT_LIMIT,
                )
                if isinstance(clamp_outcome, _ExitNeedCancelPull):
                    return _CastResponseWaitOutcome(
                        "break", phase, response_retries, clamped_timeouts,
                        settling, retry_used, retry_now, clamp_recorded, None,
                        clamp_outcome,
                    )
                phase = clamp_outcome
                clamp_recorded = True
            else:
                # One extra observation, without a predicted position
                # hint.  Do not replay an old delta: rescan and
                # recompute.
                if retry_pixels is None:
                    runtime.log(f"纠偏响应不足，复测落点：{detail}。", detail=True)
                    retry_pixels = frame[::16, ::16].copy()
                    runtime.sleep(_CAST_AIM_STEP_SETTLE_S)
                    return _CastResponseWaitOutcome(
                        "continue", phase, response_retries, clamped_timeouts,
                        settling, retry_used, retry_now, clamp_recorded, retry_pixels,
                    )
                if np.array_equal(retry_pixels, frame[::16, ::16]):
                    # Static/duplicate capture is weak evidence; keep waiting
                    # for a fresh frame instead of cancelling the cast.
                    runtime.log(
                        "纠偏复测画面未更新，延长等待后继续观察。",
                        detail=True,
                    )
                    response.deadline = now_t + _CAST_RESPONSE_TIMEOUT_S
                    runtime.sleep(_CAST_DIRECT_SAMPLE_GAP_S)
                    return _CastResponseWaitOutcome(
                        "continue", phase, response_retries, clamped_timeouts,
                        settling, retry_used, retry_now, clamp_recorded, retry_pixels,
                    )
                if response_retries >= _CAST_RESPONSE_MAX_RETRIES:
                    if trial_active:
                        active_tracker.aim_trial_reject("纠偏多次未响应")
                    runtime.log(
                        "多次纠偏仍未响应，转入闭环纠偏并等待限幅判定。",
                        detail=True,
                    )
                    # Fall through to the normal closed-loop handling below,
                    # like the legacy flow, so _update_clamp_state can turn a
                    # clamped-at-edge retry streak into out_of_range instead
                    # of idling here until the overall aim timeout.
                    retry_pixels = None
                else:
                    response_retries += 1
                    retry_used = retry_now = True
                    servo.clear_history()
                    if isinstance(phase, _MicroProbing):
                        phase = _ApproachTarget(target=phase.target)
                    runtime.log(f"纠偏复测仍未响应，重新定位后限幅重试：{detail}。", detail=True)
    retry_pixels = None
    return _CastResponseWaitOutcome(
        "proceed", phase, response_retries, clamped_timeouts,
        settling, retry_used, retry_now, clamp_recorded, None,
        clamped_timeout_event=clamped_timeout_event,
    )


@dataclass(frozen=True)
class _SettleObservationOutcome:
    action: Literal["continue", "proceed"]
    settling: bool
    settle_count: int
    previous_sample: CastReticle | None
    previous_pixels: Frame | None
    retrying: bool


def _observe_settle_and_calibrate(
    *,
    runtime: RuntimeProtocol,
    active_tracker: CoastalAdaptiveTracker,
    servo: _CastAimReticleServo,
    response: _CastResponse,
    ret: CastReticle,
    cur_target: _TrackedFish | None,
    frame: Frame,
    settling: bool,
    trial_active: bool,
    trace_approach: bool,
    settle_count: int,
    previous_sample: CastReticle | None,
    previous_pixels: Frame | None,
    retrying: bool,
) -> _SettleObservationOutcome:
    """Observe a direct first move, then calibrate gain and clear the settling flag."""
    if settling and cur_target is not None:
        gap = math.hypot(ret.cx - cur_target.x, ret.cy - cur_target.y)
        settle_count += 1
        previous = previous_sample
        drift = math.hypot(ret.cx - previous.cx, ret.cy - previous.cy) if previous else 0.0
        # Copy a small frame sample; some backends reuse their capture buffer.
        pixels = frame[::16, ::16]
        duplicate = previous_pixels is not None and drift == 0 and np.array_equal(previous_pixels, pixels)
        moving = drift > _CAST_DIRECT_DRIFT_PX
        if trial_active and previous is not None:
            prior_gap = math.hypot(previous.cx - cur_target.x, previous.cy - cur_target.y)
            if gap - prior_gap >= 24.0:
                active_tracker.aim_trial_reject("首段明显回弹")
        observe = ret.state != "hit" and (previous is None or moving or duplicate)
        status = "重复画面" if duplicate else "继续观察" if observe else "结束观察"
        runtime.log(
            f"首段复测：落点 {ret.state} ({ret.cx},{ret.cy})，距目标 {gap:.0f}px，"
            f"帧间位移 {drift:.0f}px，{status}。", detail=True,
        )
        if observe:
            if settle_count >= _CAST_DIRECT_MAX_SAMPLES:
                runtime.log(
                    "首段落点仍在校准观察上限，转入闭环纠偏。",
                    detail=True,
                )
                if trial_active:
                    active_tracker.aim_trial_reject("首段观察超限")
                observe = False
            else:
                previous_sample = ret
                previous_pixels = pixels.copy()
                near_or_moving = gap <= _CAST_DIRECT_NEAR_PX or moving
                runtime.sleep(_CAST_AIM_STEP_SETTLE_S if near_or_moving else _CAST_DIRECT_SAMPLE_GAP_S)
                return _SettleObservationOutcome(
                    "continue", settling, settle_count, previous_sample,
                    previous_pixels, retrying,
                )
        if moving or duplicate:
            servo.clear_history()
        active_tracker.record_flick_result(
            overshot=ret.state != "hit" and servo.crossed_target(ret, cur_target),
        )

    # Calibrate before processing a solid lock, including single-step hits.
    before_gain = (servo.gain_x, servo.gain_y)
    if retrying:
        # A late response can include both commands; never teach that as gain.
        runtime.log(f"纠偏重试收到反馈：{servo.response_detail(ret, response.samples + 1)}。", detail=True)
        servo.clear_history()
        retrying = False
    else:
        servo.calibrate(ret, direct=settling)
    if trace_approach and not settling and before_gain != (servo.gain_x, servo.gain_y):
        runtime.log(
            f"纠偏校准：倍率 ({before_gain[0]:.2f},{before_gain[1]:.2f}) → "
            f"({servo.gain_x:.2f},{servo.gain_y:.2f})。", detail=True,
        )
    if settling:
        runtime.log(
            f"首段校准：落点 ({ret.cx},{ret.cy})，更新后倍率 ({servo.gain_x:.2f},{servo.gain_y:.2f})。",
            detail=True,
        )
    return _SettleObservationOutcome(
        "proceed", False, settle_count, previous_sample, previous_pixels, retrying,
    )


@dataclass(frozen=True)
class _CastHitOutcome:
    action: Literal["break", "continue", "proceed"]
    phase: _AimPhase
    ret: CastReticle
    now_t: float
    center_nudges_done: int
    speed_wait_logged: bool
    rechecked: bool
    last_edge_px: float | None
    last_recheck_reason: str | None
    last_recheck_extra: str
    prediction_after_first_verification: bool
    response: _CastResponse
    loop_exit: _LoopExit | None = None


def _handle_cast_hit(
    *,
    runtime: RuntimeProtocol,
    active_tracker: CoastalAdaptiveTracker,
    servo: _CastAimReticleServo,
    evidence: _AimEvidence,
    ret: CastReticle,
    phase: _AimPhase,
    cur_target: _TrackedFish | None,
    frame: Frame,
    now_t: float,
    aim_deadline: float,
    center_nudges_done: int,
    speed_range: MovingSpeedRange,
    adaptive_enabled: bool,
    prediction_after_first_verification: bool,
    speed_wait_logged: bool,
    quality_policy: str,
    track_coastal_target: bool,
    trial_active: bool,
    trace_approach: bool,
    verify_fish_before_release: bool,
    hit_allowed: bool,
    last_edge_px: float | None,
    last_recheck_reason: str | None,
    last_recheck_extra: str,
    response: _CastResponse,
    scan_fish: Callable[[Frame, tuple[float, float] | None, bool], list[FishShadow]],
    detect_reticle: Callable[[Frame, tuple[int, int] | None], CastReticle | None],
    abort_check: Callable[[Frame, CastReticle | None], str | None] | None,
    move_fn: Callable[..., object],
    monotonic_fn: Callable[[], float],
    audit: _AimAudit | None = None,
    lead_delay: LeadDelaySample | None = None,
) -> _CastHitOutcome:
    """Run verified/direct hit handling for this frame and report the loop action."""
    action: Literal["break", "continue", "proceed"] = "proceed"
    loop_exit: _LoopExit | None = None
    rechecked = False

    def _audit_hit(
        action_name: str,
        reason: str,
        signature: tuple[Any, ...] | None = None,
        **fields: Any,
    ) -> None:
        if audit is None:
            return
        payload: dict[str, Any] = {
            "reason": reason,
            "ret": _aim_audit_ret(ret),
            "ret_state": ret.state,
            "phase": type(phase).__name__,
            "target": _aim_audit_target(cur_target, now_t=now_t),
            "center_nudges_done": center_nudges_done,
            "remaining_ms": max(0.0, aim_deadline - now_t) * 1000.0,
        }
        payload.update(fields)
        key = (
            signature
            if signature is not None
            else (reason, ret.state, type(phase).__name__)
        )
        audit.decide(action_name, key, **payload)

    if (
        ret.state == "hit"
        and hit_allowed
        and verify_fish_before_release
    ):
        verified = _handle_verified_hit(
            runtime=runtime,
            ret=ret,
            phase=phase,
            frame=frame,
            now_t=now_t,
            aim_deadline=aim_deadline,
            center_nudges_done=center_nudges_done,
            speed_range=speed_range,
            adaptive_enabled=adaptive_enabled,
            speed_wait_logged=speed_wait_logged,
            quality_policy=quality_policy,
            track_coastal_target=track_coastal_target,
            active_tracker=active_tracker,
            servo=servo,
            evidence=evidence,
            trial_active=trial_active,
            trace_approach=trace_approach,
            scan_fish=scan_fish,
            detect_reticle=detect_reticle,
            abort_check=abort_check,
            move_fn=move_fn,
            monotonic_fn=monotonic_fn,
            audit=audit,
            lead_delay=lead_delay,
        )
        if verified.phase is not None:
            phase = verified.phase
        now_t = verified.now_t
        center_nudges_done = verified.center_nudges_done
        speed_wait_logged = verified.speed_wait_logged
        rechecked = verified.rechecked
        if verified.recheck_edge_px is not None:
            last_edge_px = verified.recheck_edge_px
        if verified.recheck_reason is not None:
            last_recheck_reason = verified.recheck_reason
        if verified.recheck_extra:
            last_recheck_extra = verified.recheck_extra
        if (
            verified.verification_attempted
            and verified.action != "break"
            and not prediction_after_first_verification
        ):
            prediction_after_first_verification = True
            runtime.log(
                "移动抛竿预判：首次复核未完成，进入第二轮校验后启用预判。",
                detail=True,
            )
            _audit_hit(
                "prediction_ready",
                "first_verification_finished",
                (type(phase).__name__, ret.state),
                prediction_after_first_verification=True,
            )
        if verified.response is not None:
            response = verified.response
        if verified.ret is not None:
            ret = verified.ret
        if verified.action == "break":
            loop_exit = verified.loop_exit
            action = "break"
        elif verified.action == "continue":
            action = "continue"

    elif (
        ret.state == "hit"
        and hit_allowed
        and not verify_fish_before_release
    ):
        direct_res = _confirm_direct_hit(
            frame=frame,
            ret=ret,
            cur_target=cur_target,
            now_t=now_t,
            track_coastal_target=track_coastal_target,
            center_nudges_done=center_nudges_done,
            runtime=runtime,
            servo=servo,
            evidence=evidence,
            detect_reticle=detect_reticle,
            move_fn=move_fn,
        )
        if direct_res.center_nudge_used:
            center_nudges_done += 1
        if isinstance(direct_res, _DirectHitConfirmed):
            tracked = _phase_target(phase)
            if not isinstance(tracked, _TrackedFish):
                tracked = cur_target
            _audit_hit(
                "release_ready",
                "direct_hit_confirmed",
                (ret.state, center_nudges_done),
                source="direct",
                direct_center_nudge=direct_res.center_nudge_used,
                band=(
                    speed_range.band(
                        tracked.vx, tracked.vy, lead_enabled=adaptive_enabled
                    )
                    if tracked is not None
                    else "unknown"
                ),
            )
            # A direct release is a real cast too; keep its measured speed so a
            # later catch/early-retract/timeout can train the speed tiers.
            _record_speed_release(
                runtime, speed_range, active_tracker, tracked, adaptive_enabled,
                now_t, audit=audit, lead_delay=lead_delay,
            )
            loop_exit = direct_res.exit_state
            action = "break"
        else:
            _audit_hit(
                "direct_slipped",
                "direct_center_nudge_slipped",
                (
                    direct_res.center_nudge_used,
                    center_nudges_done,
                ),
                source="direct",
                direct_center_nudge=direct_res.center_nudge_used,
            )
            action = "continue"

    return _CastHitOutcome(
        action=action,
        phase=phase,
        ret=ret,
        now_t=now_t,
        center_nudges_done=center_nudges_done,
        speed_wait_logged=speed_wait_logged,
        rechecked=rechecked,
        last_edge_px=last_edge_px,
        last_recheck_reason=last_recheck_reason,
        last_recheck_extra=last_recheck_extra,
        prediction_after_first_verification=prediction_after_first_verification,
        response=response,
        loop_exit=loop_exit,
    )


def _finalize_cast_aim_loop(
    *,
    runtime: RuntimeProtocol,
    active_tracker: CoastalAdaptiveTracker,
    servo: _CastAimReticleServo,
    evidence: _AimEvidence,
    phase: _AimPhase,
    loop_exit: _LoopExit | None,
    speed_range: MovingSpeedRange,
    adaptive_enabled: bool,
    solid_lock_seen: bool,
    last_edge_px: float | None,
    center_nudges_done: int,
    clamped_timeouts: int,
    last_recheck_reason: str | None,
    last_recheck_extra: str,
    aim_deadline: float,
    aim_started_at: float,
    trial_active: bool,
    verify_fish_before_release: bool,
    quality_policy: str,
    track_coastal_target: bool,
    ocean_side: str | None,
    cancel_direction: str | None,
    detect_reticle: Callable[[Frame, tuple[int, int] | None], CastReticle | None],
    move_fn: Callable[..., object],
    monotonic_fn: Callable[[], float],
    audit: _AimAudit | None = None,
) -> _ReleasePlan:
    """Turn the loop exit into a release plan, logging timeout and non-timeout exits."""
    def _audit_exit(
        action_name: str,
        reason: str,
        signature: tuple[Any, ...] | None = None,
        **fields: Any,
    ) -> None:
        if audit is None:
            return
        payload: dict[str, Any] = {
            "reason": reason,
            "phase": type(phase).__name__,
            "target": _aim_audit_target(_phase_target(phase)),
            "center_nudges_done": center_nudges_done,
            "clamped_timeouts": clamped_timeouts,
            "handle": _aim_audit_handle(
                adaptive_enabled,
                verify_fish_before_release,
                track_coastal_target,
                quality_policy,
            ),
        }
        payload.update(fields)
        key = signature if signature is not None else (reason,)
        audit.decide(action_name, key, **payload)
        summary_update: dict[str, Any] = {
            "exit_reason": reason,
            "clamped_timeouts": clamped_timeouts,
            "center_nudges_done": center_nudges_done,
        }
        if payload.get("target") is not None:
            summary_update["target"] = payload["target"]
        if fields.get("last_recheck_reason") is not None:
            summary_update["last_recheck_reason"] = fields["last_recheck_reason"]
        if fields.get("timeout_class") is not None:
            summary_update["timeout_class"] = fields["timeout_class"]
        if fields.get("plan_kind") is not None:
            summary_update["release_plan_kind"] = fields["plan_kind"]
        audit.note_summary(**summary_update)

    if loop_exit is None:
        if runtime.stopped:
            loop_exit = _ExitUserStopped(frame=evidence.last_frame)
        else:
            best = evidence.best_ring_diag
            now_timeout = monotonic_fn()
            timeout_target = _phase_target(phase)
            timeout_tracked = (
                timeout_target if isinstance(timeout_target, _TrackedFish) else None
            )
            timeout_band = "unknown"
            if timeout_tracked is not None:
                tvx, tvy, _, tv = _fresh_tracked_velocity(timeout_tracked, now_timeout)
                if tv:
                    timeout_band = speed_range.band(
                        tvx, tvy, lead_enabled=adaptive_enabled
                    )
            timeout_moving = bool(
                timeout_tracked is not None and timeout_tracked.moving
            )
            timeout_clamped = bool(
                evidence.last_ret is not None
                and servo.is_clamped(evidence.last_ret)
            )
            hit_locked = bool(
                solid_lock_seen or evidence.hit_ring_diag is not None
            )
            timeout_class = (
                "hit_locked_release_rejected" if hit_locked else "no_solid_hit"
            )
            evidence.timeout_class = timeout_class
            last_ret = evidence.last_ret
            last_ret_state = getattr(last_ret, "state", None)
            last_edge_text = (
                f"{last_edge_px:.1f}" if last_edge_px is not None else "n/a"
            )
            clamped_streak = int(getattr(phase, "clamped_streak", 0))
            remaining_ms = max(0.0, (aim_deadline - now_timeout) * 1000.0)
            elapsed_ms = max(0.0, (now_timeout - aim_started_at) * 1000.0)
            if hit_locked:
                timeout_header = "闭环瞄准超时：已有实线锁定但安全释放未完成"
            else:
                timeout_header = "闭环瞄准超时：未触发实线命中"
            runtime.log(
                f"{timeout_header}（exit_reason=timeout, "
                f"timeout_class={timeout_class}, "
                f"best_cov={best[0]:.2f}, tr={best[1]}, ib={best[2]}, "
                f"last_ret={last_ret_state}, last_edge_px={last_edge_text}, "
                f"center_nudges_done={center_nudges_done}, "
                f"clamp={timeout_clamped}, clamped_streak={clamped_streak}, "
                f"clamped_timeouts={clamped_timeouts}, moving={timeout_moving}, "
                f"no_recenter={center_nudges_done == 0}, "
                f"speed_band={timeout_band}, "
                f"last_recheck_reason={last_recheck_reason or 'none'}, "
                f"last_recheck_extra={last_recheck_extra or 'none'}, "
                f"phase={type(phase).__name__}, "
                f"remaining_ms={remaining_ms:.0f}, elapsed_ms={elapsed_ms:.0f}）。",
                detail=True,
            )
            _audit_exit(
                "loop_exit",
                "timeout",
                signature=("timeout", timeout_class),
                timeout_class=timeout_class,
                best_cov=best[0],
                transitions=best[1],
                inner_bright=best[2],
                last_ret=last_ret_state,
                last_edge_px=last_edge_px,
                clamp=timeout_clamped,
                clamped_streak=clamped_streak,
                moving=timeout_moving,
                band=timeout_band,
                last_recheck_reason=last_recheck_reason,
                remaining_ms=remaining_ms,
                elapsed_ms=elapsed_ms,
            )
            loop_exit = _ExitNeedCancelPull(
                reason="timeout",
                abort_triggered=False,
                target=_phase_target(phase),
            )

    if isinstance(loop_exit, _ExitNeedCancelPull):
        exit_reason_text = loop_exit.reason
        if exit_reason_text and exit_reason_text != "timeout":
            last_edge_text = (
                f"{last_edge_px:.1f}" if last_edge_px is not None else "n/a"
            )
            runtime.log(
                "闭环瞄准结束："
                f"exit_reason={exit_reason_text}, "
                f"last_edge_px={last_edge_text}, "
                f"center_nudges_done={center_nudges_done}, "
                f"remaining_ms={max(0.0, (aim_deadline - monotonic_fn()) * 1000.0):.0f}"
                + (f", last_recheck_extra={last_recheck_extra}" if last_recheck_extra else "")
                + "。",
                detail=True,
            )
            _audit_exit(
                "loop_exit",
                exit_reason_text,
                signature=("cancel", exit_reason_text),
                abort_triggered=getattr(loop_exit, "abort_triggered", None),
                last_edge_px=last_edge_px,
                last_recheck_reason=last_recheck_reason,
                last_recheck_extra=last_recheck_extra or None,
            )

    if isinstance(loop_exit, _ExitStaminaExhausted):
        plan = _ReleaseStamina(frame=loop_exit.frame)
    elif isinstance(loop_exit, _ExitUserStopped):
        plan = _ReleaseStopped(frame=loop_exit.frame)
    elif runtime.stopped:
        plan = _ReleaseStopped(frame=evidence.last_frame)
    elif isinstance(loop_exit, _ExitHitLocked):
        plan = _ReleaseCastNow(kind="hit_cast", frame=loop_exit.aim_frame, target=loop_exit.target)
    else:
        if trial_active:
            active_tracker.aim_trial_reject("取消抛竿")
        plan = _execute_cancel_pull(
            loop_exit,
            runtime=runtime,
            servo=servo,
            evidence=evidence,
            detect_reticle=detect_reticle,
            move_fn=move_fn,
            ocean_side=ocean_side,
            cancel_direction=cancel_direction,
            verify_fish_before_release=verify_fish_before_release,
            quality_policy=quality_policy,
            track_coastal_target=track_coastal_target,
            # This loop has fresh reticle evidence.  Scale the drag by the
            # active aim gain so a failed cast can actually reach dry land, and
            # keep the existing immediate release when the reticle is red.
            fast_red_release=True,
            scaled_cancel_pull=True,
        )
    plan_target = getattr(plan, "target", None)
    if not isinstance(plan_target, _TrackedFish):
        plan_target = None
    _audit_exit(
        "release_plan",
        type(plan).__name__,
        signature=("plan", type(plan).__name__),
        plan_kind=type(plan).__name__,
        release_kind=getattr(plan, "kind", None),
        target=_aim_audit_target(plan_target),
        on_red=getattr(plan, "on_red", None),
        abort_triggered=getattr(loop_exit, "abort_triggered", None),
        exit_reason=getattr(loop_exit, "reason", None),
    )
    return plan


def _finish_cast_aim_after_release(
    plan: _ReleasePlan,
    *,
    runtime: RuntimeProtocol,
    adapter: ForegroundInputProtocol,
    fishing_vision: FishingVisionProtocol,
    evidence: _AimEvidence,
    active_tracker: CoastalAdaptiveTracker,
    adaptive_enabled: bool,
    scan_fish: Callable[[Frame, tuple[float, float] | None, bool], list[FishShadow]],
    track_coastal_target: bool,
    quality_policy: str,
    monotonic_fn: Callable[[], float],
    audit: _AimAudit | None = None,
) -> AimResult:
    """Build the final aim result after the cast release plan was executed."""
    if isinstance(plan, _ReleaseStamina):
        return AimResult("stamina", plan.frame, None)
    if isinstance(plan, _ReleaseStopped) or runtime.stopped:
        return AimResult("stopped", evidence.last_frame, evidence.drop_xy)
    if isinstance(plan, _ReleaseCancelled):
        return _settle_cancelled_release(
            plan,
            runtime=runtime,
            adapter=adapter,
            fishing_vision=fishing_vision,
            evidence=evidence,
            monotonic_fn=monotonic_fn,
        )

    return evidence.build_result(
        plan.kind,
        plan.frame,
        cancel_reason=None,
        target=plan.target,
        clear_target_source=plan.clear_target_source,
    )


def _is_hit_allowed(
    cur_target: _TrackedFish | None,
    ret: CastReticle,
    quality_policy: str,
) -> bool:
    """Reject incidental gold-target locks that land outside the allowed snap/hit radius."""
    if (
        cur_target is not None
        and (quality_policy == "gold_only" or cur_target.is_gold)
        and math.hypot(ret.cx - cur_target.x, ret.cy - cur_target.y)
        > (_CAST_TARGET_SNAP_RADIUS if cur_target.first_live_snap else _CAST_TARGET_HIT_RADIUS)
    ):
        return False
    return True


@dataclass(frozen=True)
class _RefreshClampOutcome:
    phase: _AimPhase
    loop_exit: _ExitNeedCancelPull | None = None


def _refresh_and_clamp_phase(
    *,
    runtime: RuntimeProtocol,
    active_tracker: CoastalAdaptiveTracker,
    servo: _CastAimReticleServo,
    phase: _AimPhase,
    ret: CastReticle,
    frame: Frame,
    now_t: float,
    rechecked: bool,
    clamp_recorded: bool,
    track_coastal_target: bool,
    quality_policy: str,
    adaptive_enabled: bool,
    scan_fish: Callable[[Frame, tuple[float, float] | None, bool], list[FishShadow]],
) -> _RefreshClampOutcome:
    """Refresh visible fish/velocity and apply the max-range clamp gate for this frame."""
    # Refresh visible open-water fish shadows & estimate 2D swimming velocity on static camera.
    # Cache ocean_mask once on the locked aiming camera (~3x faster loop) and mask out the
    # active cast reticle itself so its glowing ring/halo on dark night water is never
    # self-detected as a moving fish shadow.
    if not rechecked:
        ret_exclude = (float(ret.cx), float(ret.cy)) if ret.state in ("hit", "miss") else None
        all_fishes = scan_fish(frame, ret_exclude, _phase_first_live_snap(phase))
        phase = _refresh_phase_from_scan(
            phase,
            ret,
            all_fishes,
            now_t,
            track_coastal_target=track_coastal_target,
            quality_policy=quality_policy,
            runtime=runtime,
        )

    scan_target = _phase_target(phase)
    if (
        adaptive_enabled
        and isinstance(scan_target, _TrackedFish)
        and scan_target.turn_detected
    ):
        active_tracker.mark_cast_dirty("鱼影掉头")

    loop_exit: _ExitNeedCancelPull | None = None
    if not clamp_recorded:
        clamp_outcome = _update_clamp_state(phase, ret, servo, runtime=runtime)
        if isinstance(clamp_outcome, _ExitNeedCancelPull):
            loop_exit = clamp_outcome
        else:
            phase = clamp_outcome
    return _RefreshClampOutcome(phase=phase, loop_exit=loop_exit)


def _update_aiming_hud(
    *,
    ret: CastReticle,
    cur_target: _TrackedFish | None,
    now_t: float,
    aim_started_at: float,
    timeout_s: float,
) -> None:
    """Push the aiming phase and reticle state to the optional debug HUD."""
    if not debug_hud.is_active():
        return
    debug_hud.update_fishing(
        phase="aiming",
        phase_label="闭环瞄准中",
        detail=f"落点 {ret.state} ({ret.cx},{ret.cy}) cov={getattr(ret, 'coverage', 0.0):.2f} tr={getattr(ret, 'transitions', 0)}",
        timer_label="瞄准超时",
        elapsed_s=max(0.0, now_t - aim_started_at),
        timeout_s=timeout_s,
        fish_shadow={
            "state": "locked" if ret.state == "hit" else "aiming",
            "x": int(round(cur_target.x)) if cur_target is not None else None,
            "y": int(round(cur_target.y)) if cur_target is not None else None,
            "reticle_state": str(ret.state),
            "reticle_xy": [int(ret.cx), int(ret.cy)],
        },
        force=ret.state == "hit",
    )


def _aim_and_cast_reticle_v2_core(
    runtime: RuntimeProtocol,
    adapter: ForegroundInputProtocol,
    coastal: CoastalVisionProtocol,
    fishing_vision: FishingVisionProtocol,
    *,
    mode: str = "strict",
    initial_target: FishShadow | None = None,
    ocean_side: str | None = None,
    fallback_hold_s: float = 0.35,
    timeout_s: float = 10.0,
    target_quality: str = "all",
    fish_detector: Callable[[Frame], list[FishShadow]] | None = None,
    cancel_direction: str | None = None,
    tracker: CoastalAdaptiveTracker | None = None,
    abort_check: Callable[[Frame, CastReticle | None], str | None] | None = None,
    verify_fish_before_release: bool = False,
    predictive_lead: bool = True,
    direct_first_move: bool = False,
    unhide_upward_on_miss: bool = False,
    local_gain: Callable[[float, float], tuple[float, float] | None] | None = None,
    local_observer: Callable[
        [float, float, tuple[float | None, float | None], tuple[str | None, str | None]],
        object,
    ]
    | None = None,
    planner: CastAimPathPlanner | None = None,
    adaptive_predict: bool = False,
    horizontal_scale: float = 1.0,
    audit: _AimAudit | None = None,
    reach_map: CastAimReachMap | None = None,
) -> AimResult:
    """Hold Left Mouse Button and closed-loop steer the cast reticle onto a fish until solid HIT.

    - While holding LMB, the camera locks in place and mouse deltas move the 2D cast reticle.
    - With predictive lead enabled, uses the measured capture-to-decision delay for a fixed feed-forward lead (capped at 46 px).
    - Coastal patrol rechecks a solid ring before release, nudges once toward a visible
      off-center fish and rechecks again. A persistent solid ring can still confirm a
      fish hidden by its glow.
    - `mode="strict"`: Servos onto `initial_target` (or live deep-water fish); fast-fails if
      the reticle covers the candidate without turning solid (proving it is not a real fish)
      or hits max cast radius, then drags onto dry land (`red`) before release to cancel cleanly.

    All `relative_camera()` calls here pass `humanize=False`: this is a tight per-frame
    proportional closed loop against `timeout_s`, and stacking humanized sub-stepping on top
    of its own corrections would slow convergence and risk timing out the aim.
    """
    from maapetit.agent.fishing_vision import CENTER_TOAST_ROI, NO_STAMINA_KEYWORDS, set_left_hold
    from maapetit.agent.navigation.controller import relative_camera
    from maapetit.agent.task_control import task_time

    if mode != "strict":
        raise ValueError(f"Unsupported fishing aim mode: {mode}")
    track_coastal_target = initial_target is not None and (
        ocean_side in ("left", "right") or direct_first_move
    )
    # Bridge fishing also uses strict mode without opting into direct_first_move.
    # Coastal and inland-lake patrol opt in, and only the first steering tick may
    # use the new locked-camera position.
    trace_approach = direct_first_move and track_coastal_target
    direct_pending = trace_approach
    settling = False
    response = _CastResponse(deadline=0.0, near=False)
    retry_used = False
    response_retries = 0
    retrying = False
    retry_pixels: Frame | None = None
    settle_count = 0
    previous_sample: CastReticle | None = None
    previous_pixels: Frame | None = None
    quality_policy = normalize_fish_target_quality(target_quality)
    adapter.release()
    adapter.check()

    init_now = task_time.monotonic()
    active_tracker = tracker if tracker is not None else CoastalAdaptiveTracker()
    adaptive_enabled = adaptive_predict and verify_fish_before_release
    speed_range = getattr(active_tracker, "moving_speed_range", None)
    if not isinstance(speed_range, MovingSpeedRange):
        speed_range = MovingSpeedRange()
    speed_wait_logged = False
    trial_active = trace_approach and active_tracker.has_active_trial
    evidence = _AimEvidence(last_frame=runtime.capture())
    servo = _CastAimReticleServo(
        active_tracker,
        runtime.capture_vertical_scale,
        flick=trace_approach,
        local_gain=local_gain,
        local_observer=local_observer,
        direct_fraction_cap=0.80,
        planner=planner,
        audit=audit,
    )
    if trace_approach and not active_tracker.allow_flick():
        direct_pending = False
        runtime.log("连续两次首段过冲，本次改用分段瞄准。", detail=True)
    phase: _AimPhase = (
        _ApproachTarget(target=_TrackedFish.from_initial(initial_target, init_now))
        if initial_target is not None
        else _AwaitingTarget()
    )
    cached_ocean: Frame | None = None
    missing_ret_streak = 0
    reticle_reveal = _ReticleReveal()
    center_nudges_done = 0
    last_route_audit: object = None
    # Fixed feed-forward lead is a second-verification tool: the first aim and
    # first pre-release check stay direct.  Only after that check has been
    # attempted and did not finish the cast may steering add the fixed lead.
    prediction_after_first_verification = False

    def _detect_reticle(img: Frame, hint: tuple[int, int] | None = None) -> CastReticle | None:
        return detect_runtime_reticle(coastal, runtime, img, hint_xy=hint)

    def _scan_fish(
        img: Frame,
        exclude_xy: tuple[float, float] | None,
        first_live_snap: bool,
    ) -> list[FishShadow]:
        nonlocal cached_ocean
        if fish_detector is not None:
            fishes = fish_detector(img)
            if exclude_xy is not None and not first_live_snap:
                return [f for f in fishes if abs(f.cx - exclude_xy[0]) > 72.0 or abs(f.cy - exclude_xy[1]) > 50.0]
            return fishes
        if cached_ocean is None:
            cached_ocean = segment_open_ocean(
                img, tracker=active_tracker, horizontal_scale=horizontal_scale,
            )
        return detect_fish_shadows(
            img,
            ocean_mask=cached_ocean,
            tracker=active_tracker,
            max_y=COASTAL_FISH_MAX_Y if track_coastal_target or verify_fish_before_release else 575,
            exclude_xy=None if track_coastal_target and first_live_snap else exclude_xy,
            horizontal_scale=horizontal_scale,
        )

    plan: _ReleasePlan
    audit_plan_kind: str | None = None
    set_left_hold(adapter, True, allow_background=False)
    try:
        runtime.sleep(max(0.18, min(0.25, fallback_hold_s)))
        aim_started_at = task_time.monotonic()
        aim_deadline = aim_started_at + timeout_s
        loop_exit: _LoopExit | None = None
        clamped_timeouts = 0
        solid_lock_seen = False
        last_edge_px: float | None = None
        last_recheck_reason: str | None = None
        last_recheck_extra = ""
        lead_delay_sampler = FixedLeadDelaySampler()
        lead_delay_sample = LeadDelaySample.unavailable()
        lead_frame_started_at = aim_started_at
        early_stop_guard = _AimEarlyStopGuard(reach_map=reach_map)

        def _audit_interval_state(
            ret: CastReticle | None, now_t: float
        ) -> None:
            if audit is None:
                return
            try:
                target = _phase_target(phase)
                tracked = target if isinstance(target, _TrackedFish) else None
                speed = 0.0
                valid_speed = False
                band = "unknown"
                if tracked is not None:
                    tvx, tvy, speed, valid_speed = _fresh_tracked_velocity(tracked, now_t)
                    if valid_speed:
                        band = speed_range.band(
                            tvx, tvy, lead_enabled=adaptive_enabled
                        )
                line = (
                    "unknown"
                    if ret is None
                    else {"hit": "solid", "miss": "dashed", "red": "red"}.get(
                        ret.state, "unknown"
                    )
                )
                offset_px = (
                    math.hypot(ret.cx - tracked.x, ret.cy - tracked.y)
                    if ret is not None and tracked is not None
                    else None
                )
                gain = _aim_audit_gain(active_tracker.reticle_gain)
                signature = (
                    type(phase).__name__,
                    line,
                    id(tracked.identity) if tracked is not None else None,
                    valid_speed,
                    bool(prediction_after_first_verification),
                    bool(settling),
                    bool(direct_pending),
                    bool(servo.calibrated),
                    round(servo.gain_x, 3),
                    round(servo.gain_y, 3),
                    missing_ret_streak > 0,
                    center_nudges_done,
                )
                if not audit.state_due(signature, now_t):
                    return
                fields: dict[str, object] = {
                    "phase": type(phase).__name__,
                    "line": line,
                    "ret": _aim_audit_ret(ret),
                    "target": _aim_audit_target(tracked, now_t=now_t),
                    "target_lost": bool(
                        tracked is None and not isinstance(phase, _AwaitingTarget)
                    ),
                    "offset_px": offset_px,
                    "elapsed_ms": max(0.0, now_t - aim_started_at) * 1000.0,
                    "remaining_ms": max(0.0, aim_deadline - now_t) * 1000.0,
                    "center_nudges_done": center_nudges_done,
                    "clamped_timeouts": clamped_timeouts,
                    "clamp": {
                        "clamped": (
                            bool(servo.is_clamped(ret)) if ret is not None else None
                        ),
                        "clamped_streak": int(getattr(phase, "clamped_streak", 0)),
                    },
                    "prediction": {
                        "adaptive_enabled": bool(adaptive_enabled),
                        "verify": bool(verify_fish_before_release),
                        "predictive": bool(predictive_lead),
                        "adaptive_predict": bool(adaptive_predict),
                        "after_first_verify": bool(
                            prediction_after_first_verification
                        ),
                        "direct_pending": bool(direct_pending),
                        "settling": bool(settling),
                        "trace_approach": bool(trace_approach),
                        "lead_enabled": bool(
                            adaptive_enabled and prediction_after_first_verification
                        ),
                    },
                    "speed": {
                        "valid": valid_speed,
                        "band": band,
                        "speed_px_s": speed,
                        "thresholds": _aim_audit_speed_snapshot(speed_range),
                    },
                    "gain": {
                        "value": gain,
                        "samples": _aim_audit_samples(active_tracker),
                        "calibrated": bool(servo.calibrated),
                    },
                    "local": {
                        "enabled": local_gain is not None or local_observer is not None,
                        "observer": local_observer is not None,
                        "used": bool(servo._used_local),
                        "last_xy": (
                            list(servo._local_observation_xy)
                            if servo._local_observation_xy is not None
                            else None
                        ),
                        "last_gain": (
                            list(servo._local_observation_gain)
                            if servo._local_observation_gain is not None
                            else None
                        ),
                    },
                    "cache_key": _aim_audit_cache_key(active_tracker),
                    "learning": {
                        "clean": bool(active_tracker.cast_learning_clean),
                        "reason": active_tracker.cast_learning_reason or None,
                    },
                }
                audit.state(signature=signature, now_t=now_t, fields=fields)
            except Exception as exc:
                if _aim_audit_is_stopped(exc):
                    raise

        while task_time.monotonic() < aim_deadline and not runtime.stopped:
            adapter.check()
            lead_frame_started_at = task_time.monotonic()
            frame = runtime.capture()
            now_t = task_time.monotonic()
            evidence.last_frame = frame
            evidence.last_aim_frame = frame

            ret = _detect_reticle(frame, None if missing_ret_streak > 0 or retry_pixels is not None else servo.predict_hint())
            evidence.last_ret = ret
            if audit is not None:
                _audit_interval_state(ret, now_t)
                line_target = _phase_target(phase)
                line_offset = (
                    math.hypot(ret.cx - line_target.x, ret.cy - line_target.y)
                    if ret is not None and isinstance(line_target, _TrackedFish)
                    else None
                )
                audit.line_changed(
                    ret,
                    target=line_target,
                    phase=phase,
                    offset_px=line_offset,
                    elapsed_ms=max(0.0, now_t - aim_started_at) * 1000.0,
                    remaining_ms=max(0.0, aim_deadline - now_t) * 1000.0,
                    center_nudges_done=center_nudges_done,
                    now_t=now_t,
                )
            if abort_check is not None:
                abort_reason = abort_check(frame, ret)
                if abort_reason:
                    loop_exit = _ExitNeedCancelPull(
                        reason=str(abort_reason),
                        abort_triggered=True,
                        target=_phase_target(phase),
                    )
                    break
            if ret is None:
                missing_outcome = _handle_missing_reticle(
                    runtime,
                    frame,
                    phase=phase,
                    missing_ret_streak=missing_ret_streak,
                    settling=settling,
                    unhide_upward_on_miss=unhide_upward_on_miss,
                    reveal=reticle_reveal,
                    gain_y=servo.gain_y,
                    now_t=now_t,
                    aim_started_at=aim_started_at,
                    timeout_s=timeout_s,
                )
                missing_ret_streak = missing_outcome.streak
                if missing_outcome.exit_state is not None:
                    loop_exit = missing_outcome.exit_state
                    break
                continue

            missing_ret_streak = 0
            cur_target = _phase_target(phase)
            if cur_target is not None:
                last_edge_px = math.hypot(
                    ret.cx - cur_target.x, ret.cy - cur_target.y
                )
            _update_aiming_hud(
                ret=ret,
                cur_target=cur_target,
                now_t=now_t,
                aim_started_at=aim_started_at,
                timeout_s=timeout_s,
            )

            evidence.observe_reticle(frame, ret)

            early_stop = early_stop_guard.observe(phase, ret, now_t)
            if early_stop is not None:
                runtime.log(
                    f"提前结束瞄准：{early_stop.reason}（目标长时间未刷新、超出可达范围或落点无法收敛），跳过本次抛竿。",
                    detail=True,
                )
                loop_exit = early_stop
                break

            # Wait for actual reticle motion, even when the game renders fresh
            # scenery. Never stack compensation on an unacknowledged command.
            response_wait = _await_cast_response(
                runtime=runtime,
                active_tracker=active_tracker,
                servo=servo,
                response=response,
                ret=ret,
                frame=frame,
                phase=phase,
                now_t=now_t,
                trace_approach=trace_approach,
                settling=settling,
                trial_active=trial_active,
                response_retries=response_retries,
                clamped_timeouts=clamped_timeouts,
                retry_pixels=retry_pixels,
                retry_used=retry_used,
            )
            phase = response_wait.phase
            response_retries = response_wait.response_retries
            clamped_timeouts = response_wait.clamped_timeouts
            settling = response_wait.settling
            retry_used = response_wait.retry_used
            retry_now = response_wait.retry_now
            clamp_recorded = response_wait.clamp_recorded
            retry_pixels = response_wait.retry_pixels
            if response_wait.action == "break":
                loop_exit = response_wait.loop_exit
                break
            if response_wait.clamped_timeout_event:
                clamp_guard_exit = early_stop_guard.note_clamp_timeout(phase)
                if clamp_guard_exit is not None:
                    runtime.log(
                        "累计两次纠偏等待均无有效位移，判定已达最大抛竿半径，提前取消本次抛竿。",
                        detail=True,
                    )
                    loop_exit = clamp_guard_exit
                    break
            if response_wait.action == "continue":
                continue

            settle_observation = _observe_settle_and_calibrate(
                runtime=runtime,
                active_tracker=active_tracker,
                servo=servo,
                response=response,
                ret=ret,
                cur_target=cur_target,
                frame=frame,
                settling=settling,
                trial_active=trial_active,
                trace_approach=trace_approach,
                settle_count=settle_count,
                previous_sample=previous_sample,
                previous_pixels=previous_pixels,
                retrying=retrying,
            )
            settling = settle_observation.settling
            settle_count = settle_observation.settle_count
            previous_sample = settle_observation.previous_sample
            previous_pixels = settle_observation.previous_pixels
            retrying = settle_observation.retrying
            if settle_observation.action == "continue":
                continue

            # Gate incidental gold-target hits before the final release check.
            hit_allowed = _is_hit_allowed(cur_target, ret, quality_policy)

            if ret.state == "hit" and hit_allowed:
                solid_lock_seen = True
            if ret.state == "hit":
                direct_pending = False
            hit_outcome = _handle_cast_hit(
                runtime=runtime,
                active_tracker=active_tracker,
                servo=servo,
                evidence=evidence,
                ret=ret,
                phase=phase,
                cur_target=cur_target,
                frame=frame,
                now_t=now_t,
                aim_deadline=aim_deadline,
                center_nudges_done=center_nudges_done,
                speed_range=speed_range,
                adaptive_enabled=adaptive_enabled,
                prediction_after_first_verification=prediction_after_first_verification,
                speed_wait_logged=speed_wait_logged,
                quality_policy=quality_policy,
                track_coastal_target=track_coastal_target,
                trial_active=trial_active,
                trace_approach=trace_approach,
                verify_fish_before_release=verify_fish_before_release,
                hit_allowed=hit_allowed,
                last_edge_px=last_edge_px,
                last_recheck_reason=last_recheck_reason,
                last_recheck_extra=last_recheck_extra,
                response=response,
                scan_fish=_scan_fish,
                detect_reticle=_detect_reticle,
                abort_check=abort_check,
                move_fn=relative_camera,
                monotonic_fn=task_time.monotonic,
                audit=audit,
                lead_delay=lead_delay_sample,
            )
            phase = hit_outcome.phase
            ret = hit_outcome.ret
            now_t = hit_outcome.now_t
            center_nudges_done = hit_outcome.center_nudges_done
            speed_wait_logged = hit_outcome.speed_wait_logged
            rechecked = hit_outcome.rechecked
            last_edge_px = hit_outcome.last_edge_px
            last_recheck_reason = hit_outcome.last_recheck_reason
            last_recheck_extra = hit_outcome.last_recheck_extra
            prediction_after_first_verification = hit_outcome.prediction_after_first_verification
            response = hit_outcome.response
            if hit_outcome.action == "break":
                loop_exit = hit_outcome.loop_exit
                break
            if hit_outcome.action == "continue":
                continue

            refresh_outcome = _refresh_and_clamp_phase(
                runtime=runtime,
                active_tracker=active_tracker,
                servo=servo,
                phase=phase,
                ret=ret,
                frame=frame,
                now_t=now_t,
                rechecked=rechecked,
                clamp_recorded=clamp_recorded,
                track_coastal_target=track_coastal_target,
                quality_policy=quality_policy,
                adaptive_enabled=adaptive_enabled,
                scan_fish=_scan_fish,
            )
            phase = refresh_outcome.phase
            if refresh_outcome.loop_exit is not None:
                loop_exit = refresh_outcome.loop_exit
                break

            # Existing aim-frame path timing: frame request -> capture ->
            # reticle detection -> target refresh -> steering decision.  This
            # is the measured perception latency for the fixed lead, smoothed
            # by the sampler; an empty/invalid sample produces no lead.
            lead_delay_sample = lead_delay_sampler.observe(
                task_time.monotonic() - lead_frame_started_at,
                source=FIXED_LEAD_DELAY_SOURCE,
            )

            adaptive_lead, adaptive_active, speed_blocked = (
                _resolve_adaptive_steering_lead(
                    phase,
                    verify_fish_before_release=verify_fish_before_release,
                    adaptive_enabled=adaptive_enabled,
                    speed_range=speed_range,
                    active_tracker=active_tracker,
                    now_t=now_t,
                    runtime=runtime,
                    lead_delay=lead_delay_sample,
                )
            )

            step_outcome = _compute_steering_step(
                phase,
                ret,
                servo,
                predictive_lead=predictive_lead and not verify_fish_before_release,
                evidence=evidence,
                runtime=runtime,
                direct_first_move=direct_pending,
                adaptive_lead=adaptive_lead,
                suppress_micro_probe=adaptive_active or speed_blocked,
            )
            direct_pending = False
            if not isinstance(step_outcome, _SteeringMove):
                loop_exit = step_outcome
                break
            phase = step_outcome.phase
            move_delta = step_outcome.move
            if move_delta is None:
                continue

            near_correction = False
            if trace_approach and isinstance(phase, (_ApproachTarget, _MicroProbing)):
                target = phase.target
                near_correction = not step_outcome.direct and math.hypot(
                    target.x - ret.cx, target.y - ret.cy,
                ) <= _CAST_DIRECT_MIN_DISTANCE
                if retry_now:
                    # A stale target inside the micro-probe radius must not cause a new
                    # outward sweep. Retry only toward the refreshed target center.
                    if isinstance(phase, _MicroProbing):
                        move_delta = servo.approach_move(
                            ret, target.x, target.y, math.hypot(target.x - ret.cx, target.y - ret.cy), center=True,
                        )
                        phase = replace(phase, step=0)
                    move_delta = (round(move_delta[0] * 0.5), round(move_delta[1] * 0.5))
                    if move_delta == (0, 0):
                        loop_exit = _ExitNeedCancelPull(reason="timeout", abort_triggered=False, target=target)
                        break
                    retrying = True
                _log_steering_move(
                    runtime, phase, ret, target, move_delta, servo,
                    direct=step_outcome.direct,
                )
            last_route_audit = _emit_route_audit(
                audit, servo, direct=step_outcome.direct, phase=phase, previous=last_route_audit,
            )
            if trial_active:
                active_tracker.aim_trial_motion(
                    direct=step_outcome.direct,
                    retry=retry_now,
                    probing=isinstance(phase, _MicroProbing) and phase.step > 0,
                )
            servo.send_split(
                runtime.controller, ret, move_delta[0], move_delta[1], move_fn=relative_camera,
                between_chunks=(lambda: runtime.sleep(_CAST_CHUNK_GAP_S)) if step_outcome.direct else None,
            )
            if trace_approach:
                response = _CastResponse(task_time.monotonic() + _CAST_RESPONSE_TIMEOUT_S, near=near_correction)
            settling = step_outcome.direct
            runtime.sleep(_CAST_DIRECT_SETTLE_S if settling else _CAST_AIM_STEP_SETTLE_S)

        plan = _finalize_cast_aim_loop(
            runtime=runtime,
            active_tracker=active_tracker,
            servo=servo,
            evidence=evidence,
            phase=phase,
            loop_exit=loop_exit,
            speed_range=speed_range,
            adaptive_enabled=adaptive_enabled,
            solid_lock_seen=solid_lock_seen,
            last_edge_px=last_edge_px,
            center_nudges_done=center_nudges_done,
            clamped_timeouts=clamped_timeouts,
            last_recheck_reason=last_recheck_reason,
            last_recheck_extra=last_recheck_extra,
            aim_deadline=aim_deadline,
            aim_started_at=aim_started_at,
            trial_active=trial_active,
            verify_fish_before_release=verify_fish_before_release,
            quality_policy=quality_policy,
            track_coastal_target=track_coastal_target,
            ocean_side=ocean_side,
            cancel_direction=cancel_direction,
            detect_reticle=_detect_reticle,
            move_fn=relative_camera,
            monotonic_fn=task_time.monotonic,
            audit=audit,
        )
        audit_plan_kind = type(plan).__name__
    finally:
        set_left_hold(adapter, False, allow_background=False)
        if audit is not None:
            try:
                payload: dict[str, object] = {
                    "reason": "hold_release",
                    "kind": "hold_release",
                    "plan_kind": audit_plan_kind,
                    "phase": type(phase).__name__,
                    "target": _aim_audit_target(_phase_target(phase)),
                    "center_nudges_done": center_nudges_done,
                    "elapsed_ms": max(
                        0.0, task_time.monotonic() - audit.created_monotonic
                    )
                    * 1000.0,
                    "left_hold": False,
                    "released": True,
                }
                audit.emit("release", **payload)
            except Exception as exc:
                if _aim_audit_is_stopped(exc):
                    raise

    return _finish_cast_aim_after_release(
        plan,
        runtime=runtime,
        adapter=adapter,
        fishing_vision=fishing_vision,
        evidence=evidence,
        active_tracker=active_tracker,
        adaptive_enabled=adaptive_enabled,
        scan_fish=_scan_fish,
        track_coastal_target=track_coastal_target,
        quality_policy=quality_policy,
        monotonic_fn=task_time.monotonic,
        audit=audit,
    )


class _CastAimFlickAdapter:
    """Adapter letting the shared per-cast trial logic write the new cache."""

    def __init__(
        self,
        store: CastAimGainStore,
        view_sector: str | None = None,
        *,
        persist: bool = True,
        needs_local: bool | None = None,
    ) -> None:
        self.store = store
        self.persist = persist
        self.needs_local = needs_local
        # Include the fish-direction bucket in the tracker key: switching the
        # target to another side must reload that side's baseline, not carry
        # over the previous side's live gain or correction candidates.
        self.key: AimGainCacheKey = (
            (store.mode, *store.content_size, view_sector)
            if view_sector is not None
            else (store.mode, *store.content_size)
        )

    def save(self, gain: tuple[float, float], observed: tuple[bool, bool]) -> bool:
        if not self.persist:
            return True
        # A direction bucket only stores gain feedback.  Whether the local gain
        # table is needed is part of the initial calibration policy and must not
        # be reset to the view store's default True on its first write.
        return self.store.save(gain, observed=observed, needs_local=self.needs_local)


def aim_and_cast_reticle_v2(
    runtime: RuntimeProtocol,
    adapter: ForegroundInputProtocol,
    coastal: CoastalVisionProtocol,
    fishing_vision: FishingVisionProtocol,
    *,
    mode: str = "strict",
    initial_target: FishShadow | None = None,
    ocean_side: str | None = None,
    fallback_hold_s: float = 0.35,
    timeout_s: float = 10.0,
    target_quality: str = "all",
    fish_detector: Callable[[Frame], list[FishShadow]] | None = None,
    cancel_direction: str | None = None,
    abort_check: Callable[[Frame, CastReticle | None], str | None] | None = None,
    verify_fish_before_release: bool = False,
    predictive_lead: bool = True,
    direct_first_move: bool = False,
    unhide_upward_on_miss: bool = False,
    calibration_mode: Literal["coastal", "pond"] = "coastal",
    session_tracker: CoastalAdaptiveTracker | None = None,
    adaptive_predict: bool = False,
    horizontal_scale: float = 1.0,
    reach_map: CastAimReachMap | None = None,
) -> AimResult:
    """Production entry for the independent cast-aim path.

    ``session_tracker`` must be a fresh new-entry tracker shared across casts of
    this action.  Passing the legacy tracker is not supported.  The entry never
    writes the legacy flick cache.

    ``reach_map`` lets a caller supply the reach map already oriented for the
    current view (for example the inland patrol's mirrored or water-ahead map).
    When omitted, the reach cache is loaded from disk as before.
    """
    active_tracker = session_tracker if session_tracker is not None else CoastalAdaptiveTracker()
    active_tracker.bind_diagnostic_runtime(runtime)
    viewport = getattr(runtime, "frame_viewport", None)
    content_size = getattr(viewport, "content_size", None)
    audit = _AimAudit(runtime, mode=mode, content_size=content_size)
    base_store = (
        CastAimGainStore(calibration_mode, content_size)
        if content_size is not None
        else None
    )
    view_sector = (
        view_sector_for_target(
            initial_target.cx, initial_target.cy, base_store.content_size
        )
        if base_store is not None and initial_target is not None
        else None
    )
    view_store = (
        CastAimGainStore(
            calibration_mode,
            base_store.content_size,
            path=base_store.path.with_name(
                view_gain_filename(
                    calibration_mode, base_store.content_size, view_sector
                )
            ),
        )
        if base_store is not None and view_sector is not None
        else None
    )
    # New evidence is written only to the fish-direction bucket.  When the
    # target has no reliable direction (centre dead-zone, or no initial
    # target), keep a keyed memory-only adapter: it still reloads on a
    # resolution change, but never touches the shared base file.  The base
    # (initial-calibration) file is therefore read-only during routine casts
    # and remains the fallback for empty buckets.
    base_state = base_store.load_state() if base_store is not None else None
    view_state = view_store.load_state() if view_store is not None else None
    state = merge_gain_cache_states(base_state, view_state)
    effective_needs_local = state.needs_local if state is not None else None
    cache_adapter = (
        _CastAimFlickAdapter(view_store, view_sector, needs_local=effective_needs_local)
        if view_store is not None and view_sector is not None
        else _CastAimFlickAdapter(base_store, persist=False, needs_local=effective_needs_local)
        if base_store is not None
        else None
    )
    if (
        view_state is not None
        and state is not None
        and state.complete
        and view_sector is not None
    ):
        runtime.log(
            f"独立瞄准按鱼影方向加载 {VIEW_SECTOR_LABELS_ZH[view_sector]} 侧的自学习倍率。",
            detail=True,
        )
    if base_store is not None:
        cache_key = cache_adapter.key if cache_adapter is not None else None
        if active_tracker.aim_cache_key != cache_key:
            active_tracker.reset_reticle_gain(new_key=cache_key)
        speed_store = MovingSpeedStore(
            calibration_mode,
            base_store.content_size,
            sector=view_sector,
        )
        if active_tracker.attach_moving_speed_store(speed_store):
            speed_range = active_tracker.moving_speed_range
            runtime.log(
                "独立瞄准速度档已加载："
                f"直接抛竿档≤{speed_range.direct_max_speed_px_s:.0f}px/s，"
                f"预判档≤{speed_range.predict_max_speed_px_s:.0f}px/s"
                f"（提前量{'开启' if adaptive_predict else '关闭'}；"
                "超出预判档时保持跟随，等鱼减速）。",
                detail=True,
            )
        if state is None or not state.complete:
            fallback = builtin_default_gain(calibration_mode, content_size)
            if fallback is None:
                runtime.log(
                    "当前分辨率没有完整的抛竿标定，也没有内置默认倍率；"
                    "本次先用通用倍率继续瞄准，实际抛竿会继续学习。",
                    detail=True,
                )
            else:
                if active_tracker.reticle_gain is None:
                    active_tracker.record_reticle_gain(
                        fallback[0],
                        fallback[1],
                        observed=(True, True),
                        max_gain=CAST_AIM_GAIN_MAX,
                    )
                runtime.log(
                    "当前没有可用的实测抛竿标定，独立瞄准先使用内置默认标定表；"
                    "实际抛竿的反馈会继续更新倍率。",
                )
        elif active_tracker.reticle_gain is None:
            seed = gain_seed_from_state(state)
            if seed is not None:
                active_tracker.record_reticle_gain(
                    seed.x,
                    seed.y,
                    observed=(seed.observed_x, seed.observed_y),
                    max_gain=CAST_AIM_GAIN_MAX,
                )
                runtime.log(f"独立瞄准已加载{seed.source}倍率：{active_tracker.reticle_gain}。", detail=True)
    local_table: CastAimLocalGainTable | None = None
    local_query: Callable[[float, float], tuple[float, float] | None] | None = None
    local_allowed = state is None or not state.complete or state.needs_local
    builtin_points: tuple[LocalGainPoint, ...] = ()
    local_loaded = False
    local_saved: bool | None = None
    local_filename: str | None = None
    legacy_local_ignored = False
    if base_store is not None and local_allowed:
        local_path = base_store.path.with_name(
            local_gain_filename(
                calibration_mode, base_store.content_size, view_sector
            )
        )
        local_filename = local_path.name
        if view_sector is not None:
            legacy_path = base_store.path.with_name(
                local_gain_filename(calibration_mode, base_store.content_size)
            )
            if legacy_path.exists():
                legacy_local_ignored = True
                runtime.log(
                    "独立瞄准局部增益表按鱼影方向隔离："
                    f"view_sector={view_sector}, file={legacy_path.name} 是旧未分扇区表，"
                    "可能混有多个方向的观测；本竿不读取、不迁移、不删除旧文件，"
                    f"当前方向缺少独立表时从空表/内置回退冷启动（target={local_path.name}）。",
                    detail=True,
                )
        local_table = CastAimLocalGainTable(
            calibration_mode,
            base_store.content_size,
            path=local_path,
            audit=lambda line: runtime.log(line, detail=True),
            min_persist_points=1 if view_sector is not None else MIN_LOCAL_POINTS,
        )
        local_loaded = local_table.load()
        if local_loaded:
            runtime.log(
                "独立瞄准已加载局部增益表："
                f"view_sector={view_sector or 'centre'}, file={local_filename}, "
                f"points={len(local_table.points)}。",
                detail=True,
            )
        # Built-in rows are a read-only fallback.  They must never be seeded
        # into the measured table: doing so would both shadow this cast's own
        # observations and persist defaults as real device calibration.
        builtin_points = builtin_local_gain_points(calibration_mode, content_size)
    if local_table is not None or builtin_points:
        def _local_query(x: float, y: float) -> tuple[float, float] | None:
            # Query the live in-memory table so observations from this cast are
            # visible immediately, long before the cast-end flush.  Built-in
            # rows remain a read-only fallback and are never seeded into it.
            if local_table is not None:
                measured = local_table.query(x, y)
                if measured is not None:
                    return measured
            if builtin_points:
                return query_local_points(builtin_points, x, y)
            return None

        local_query = _local_query

    def _observe_local(
        x: float,
        y: float,
        gains: tuple[float | None, float | None],
        skip_reasons: tuple[str | None, str | None],
    ) -> dict[str, object]:
        cache_key = active_tracker.aim_cache_key
        key_text = "none" if cache_key is None else repr(cache_key)
        if local_table is None:
            active_tracker.note_gain_skip(
                (skip_reasons[0] or "no_local_table", skip_reasons[1] or "no_local_table"),
                source="servo_local",
            )
            return {
                "table": False,
                "key": key_text,
                "points": 0,
                "reason": "no_local_table",
                "skip_reasons": [skip_reasons[0], skip_reasons[1]],
                "cache_saved": False,
                "deferred": True,
            }
        update = local_table.observe(
            x, y, gain_x=gains[0], gain_y=gains[1]
        )
        if update is None:
            axis_details = [
                f"{'xy'[axis]}={skip_reasons[axis] or 'no_observation'}"
                for axis in (0, 1)
                if gains[axis] is None
            ]
            reason = local_table.last_observe_reason or "no_valid_observation"
            active_tracker.diag_log(
                "独立标定局部自学习跳过："
                f"source=servo_local, key={key_text}, "
                f"pos=({x:.1f},{y:.1f}), "
                + (", ".join(axis_details) + ", " if axis_details else "")
                + f"reason={reason}, points={len(local_table.points)}。"
            )
            return {
                "table": True,
                "key": key_text,
                "points": len(local_table.points),
                "reason": reason,
                "skip_reasons": [skip_reasons[0], skip_reasons[1]],
                "axis_details": axis_details,
                "previous": None,
                "current": None,
                "cache_saved": False,
                "deferred": True,
            }
        previous = update.previous
        current = update.current
        if previous is None:
            detail = (
                f"new_point=({current.x:.1f},{current.y:.1f}), "
                f"gain=({current.mouse_per_screen_px_x:.4f},"
                f"{current.mouse_per_screen_px_y:.4f}), "
                f"confidence={current.confidence:.2f}, samples={current.samples}"
            )
        else:
            detail = (
                f"point=({current.x:.1f},{current.y:.1f}), "
                f"gain=({previous.mouse_per_screen_px_x:.4f},"
                f"{previous.mouse_per_screen_px_y:.4f})→("
                f"{current.mouse_per_screen_px_x:.4f},"
                f"{current.mouse_per_screen_px_y:.4f}), "
                f"confidence={current.confidence:.2f}, samples={current.samples}"
            )
        skipped = [
            f"{'xy'[axis]}={update.skipped[axis]}"
            for axis in (0, 1)
            if update.skipped[axis]
        ]
        active_tracker.diag_log(
            "独立标定局部自学习更新："
            f"source=servo_local, key={key_text}, {detail}, "
            f"reason={update.reason}"
            + (f", skipped={','.join(skipped)}" if skipped else "")
            + f", cache_saved=False, deferred=True, points={len(local_table.points)}。"
        )
        local_info: dict[str, object] = {
            "table": True,
            "key": key_text,
            "points": len(local_table.points),
            "reason": update.reason,
            "skipped": skipped,
            "new_point": previous is None,
            "previous": (
                None
                if previous is None
                else {
                    "x": previous.x,
                    "y": previous.y,
                    "gain": [
                        previous.mouse_per_screen_px_x,
                        previous.mouse_per_screen_px_y,
                    ],
                    "confidence": previous.confidence,
                    "samples": previous.samples,
                }
            ),
            "current": {
                "x": current.x,
                "y": current.y,
                "gain": [
                    current.mouse_per_screen_px_x,
                    current.mouse_per_screen_px_y,
                ],
                "confidence": current.confidence,
                "samples": current.samples,
            },
            "cache_saved": False,
            "deferred": True,
        }
        return local_info
    planner_reach = reach_map
    if planner_reach is None and content_size is not None:
        with_reach = CastAimReachStore(calibration_mode, content_size).load()
        planner_reach = with_reach or default_reach(calibration_mode, content_size)
    planner = CastAimPathPlanner(planner_reach) if planner_reach is not None and planner_reach.valid else None
    active_tracker.start_aim_session(cache_adapter, guarded_learning=True)
    active_tracker.clear_release_attempt()
    active_tracker.begin_cast_learning()
    wrapper_track = initial_target is not None and (
        ocean_side in ("left", "right") or direct_first_move
    )
    wrapper_trace = direct_first_move and wrapper_track
    wrapper_adaptive = adaptive_predict and verify_fish_before_release
    wrapper_trial = bool(wrapper_trace and active_tracker.has_active_trial)
    session_speed = getattr(active_tracker, "moving_speed_range", None)
    audit.start_session(
        {
            "mode": mode,
            "calibration_mode": calibration_mode,
            "resolution": list(content_size) if content_size is not None else None,
            "initial_target": _aim_audit_initial_target(initial_target),
            "ocean_side": ocean_side,
            "view_sector": view_sector,
            "track_coastal_target": wrapper_track,
            "trace_approach": wrapper_trace,
            "adaptive_enabled": wrapper_adaptive,
            "guarded_learning": bool(
                getattr(active_tracker, "guarded_learning_active", False)
            ),
            "trial_active": wrapper_trial,
            "session_tracker_reused": session_tracker is not None,
            "cache": {
                "key": _aim_audit_cache_key(active_tracker),
                "adapter_key": getattr(cache_adapter, "key", None),
                "base": base_store.path.name if base_store is not None else None,
                "view": view_store.path.name if view_store is not None else None,
                "base_loaded": base_state is not None,
                "view_loaded": view_state is not None,
                "merged_loaded": state is not None,
                "complete": (
                    bool(getattr(state, "complete", False))
                    if state is not None
                    else None
                ),
                "needs_local": effective_needs_local,
            },
            "gain": _aim_audit_gain(active_tracker.reticle_gain),
            "samples": _aim_audit_samples(active_tracker),
            "local": {
                "allowed": local_allowed,
                "table": local_table is not None,
                "loaded": local_loaded,
                "points": len(local_table.points) if local_table is not None else 0,
                "builtin_points": len(builtin_points),
                "sector": view_sector,
                "path": local_filename,
                "legacy_ignored": legacy_local_ignored,
            },
            "speed": _aim_audit_speed_snapshot(session_speed),
            "timeout_s": timeout_s,
            "fallback_hold_s": fallback_hold_s,
            "target_quality": target_quality,
            "horizontal_scale": horizontal_scale,
            "unhide_upward_on_miss": unhide_upward_on_miss,
            "verify_fish_before_release": verify_fish_before_release,
            "predictive_lead": predictive_lead,
            "adaptive_predict": adaptive_predict,
            "direct_first_move": direct_first_move,
            "planner": planner is not None,
            "planner_reach_valid": (
                bool(getattr(planner_reach, "valid", False))
                if planner_reach is not None
                else False
            ),
            "abort_check": abort_check is not None,
            "fish_detector": fish_detector is not None,
        }
    )
    result: AimResult | None = None
    local_saved: bool | None = None
    try:
        try:
            result = _aim_and_cast_reticle_v2_core(
                runtime,
                adapter,
                coastal,
                fishing_vision,
                mode=mode,
                initial_target=initial_target,
                ocean_side=ocean_side,
                fallback_hold_s=fallback_hold_s,
                timeout_s=timeout_s,
                target_quality=target_quality,
                fish_detector=fish_detector,
                cancel_direction=cancel_direction,
                tracker=active_tracker,
                abort_check=abort_check,
                verify_fish_before_release=verify_fish_before_release,
                predictive_lead=predictive_lead,
                direct_first_move=direct_first_move,
                unhide_upward_on_miss=unhide_upward_on_miss,
                local_gain=local_query,
                local_observer=_observe_local,
                planner=planner,
                adaptive_predict=adaptive_predict,
                horizontal_scale=horizontal_scale,
                audit=audit,
                reach_map=planner_reach,
            )
        finally:
            try:
                active_tracker.finish_cast_learning(runtime, result)
            finally:
                try:
                    if active_tracker.has_active_trial:
                        if result is None:
                            active_tracker.abort_aim_session()
                        else:
                            active_tracker.finish_flick(
                                runtime, result, max_gain=CAST_AIM_GAIN_MAX
                            )
                finally:
                    try:
                        if local_table is not None:
                            local_saved = local_table.flush()
                            if local_saved is not None:
                                runtime.log(
                                    "独立标定局部自学习收尾落盘："
                                    f"cache_saved={'true' if local_saved else 'false'}, "
                                    f"points={len(local_table.points)}, "
                                    f"view_sector={view_sector or 'centre'}, "
                                    f"file={local_filename}。",
                                    detail=True,
                                )
                    finally:
                        active_tracker.flush_pending_learning()
    finally:
        try:
            summary_fields: dict[str, object] = dict(audit.summary_fields)
            initial_gain = _aim_audit_gain(audit.session_fields.get("gain"))
            final_gain = _aim_audit_gain(active_tracker.reticle_gain)
            initial_speed = audit.session_fields.get("speed")
            final_speed = _aim_audit_speed_snapshot(
                getattr(active_tracker, "moving_speed_range", None)
            )
            if not isinstance(initial_speed, dict):
                initial_speed = {}
            summary_fields.update(
                {
                    "elapsed_ms": max(0.0, time.monotonic() - audit.created_monotonic)
                    * 1000.0,
                    "gain": final_gain,
                    "gain_before": initial_gain,
                    "gain_updated": (
                        final_gain != initial_gain
                        if final_gain is not None and initial_gain is not None
                        else None
                    ),
                    "samples": _aim_audit_samples(active_tracker),
                    "local": {
                        "sector": view_sector,
                        "path": local_filename,
                        "points": (
                            len(local_table.points)
                            if local_table is not None
                            else 0
                        ),
                        "saved": local_saved,
                        "loaded": local_loaded,
                        "allowed": local_allowed,
                        "legacy_ignored": legacy_local_ignored,
                    },
                    "speed": final_speed,
                    "speed_updated": (
                        final_speed != initial_speed
                        if initial_speed
                        else None
                    ),
                    "learning": {
                        "clean": getattr(active_tracker, "cast_learning_clean", None),
                        "reason": getattr(active_tracker, "cast_learning_reason", None),
                    },
                    "result": (
                        None
                        if result is None
                        else {
                            "status": result.status,
                            "cancel_reason": result.cancel_reason,
                            "target_source": result.target_source,
                            "drop_xy": result.drop_xy,
                            "target_conf": result.target_conf,
                            "target_is_gold": result.target_is_gold,
                            "aim_frame": _aim_audit_frame_summary(result.aim_frame),
                            "miss_frame": _aim_audit_frame_summary(result.miss_frame),
                            "red_frame": _aim_audit_frame_summary(result.red_frame),
                            "released_at": result.released_at,
                        }
                    ),
                }
            )
            audit.emit("cast_summary", **summary_fields)
        except Exception as exc:
            if _aim_audit_is_stopped(exc):
                raise
    return result
