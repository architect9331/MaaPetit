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
from typing import Any, Callable, Literal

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
from maapetit.agent.cast_aim_prediction import (
    MAX_LEAD_PX,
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

# Adaptive lead calibration: probe in small steps from zero until the solid
# lock breaks, then keep a safety margin below that measured boundary.
_CAST_LEAD_PROBE_STEP_PX = 7.0
# A solid/miss verdict must persist across frames and a step must settle before
# it is trusted: a one-frame flicker still reports the old reticle state before
# the new offset has rendered.  These gates are what make a sampled boundary a
# real solid-lock break instead of an animation artifact.
_CAST_LEAD_PROBE_CONFIRM_FRAMES = 2
_CAST_LEAD_PROBE_STOP_FRAMES = 2
_CAST_LEAD_PROBE_SETTLE_FRAMES = 1
# Only a real boundary break or an upper-limit solid release may feed the
# continuous boundary average; early aborts (turn/speed/frame/deadline/retry)
# are right-censored lower bounds and stay diagnostic-only.
_CAST_LEAD_PROBE_LEARN_REASONS = ("boundary_break", "upper_limit")
# Real-observation fallback window for velocity estimation when the tracker
# cannot produce a multi-frame velocity (vel_samples=0 or stale target).
_LEAD_OBS_FRESH_MAX_AGE_S = 0.75
_LEAD_OBS_HISTORY_MAX_AGE_S = 1.5
_LEAD_OBS_MIN_DT_S = 0.015
_LEAD_OBS_MAX_DT_S = 0.75
# Sanity guard against teleport/scan jumps only; not a learned speed tier gate.
_LEAD_OBS_MAX_SPEED_PX_S = 2400.0
_LEAD_OBS_SAMPLE_MAX = 12
# Budget guard for lead probing: use the full geometric worst case from 0 to
# MAX_LEAD_PX in fixed steps.  Each confirmed position costs confirm frames,
# each step costs a settle frame, and loss confirmation costs stop frames.
# The frame estimate is a floor; the live loop period is used instead when it
# is slower, so a sluggish capture rate cannot let the probe consume the whole
# deadline.  The same frame/step/wall limits are enforced inside the probe.
_CAST_LEAD_PROBE_BUDGET_STEPS = max(
    1, math.ceil(MAX_LEAD_PX / _CAST_LEAD_PROBE_STEP_PX)
)
_CAST_LEAD_PROBE_BUDGET_POSITIONS = _CAST_LEAD_PROBE_BUDGET_STEPS + 1
_CAST_LEAD_PROBE_FRAME_ESTIMATE_S = 0.30
_CAST_LEAD_PROBE_RELEASE_MARGIN_S = 0.60
_CAST_LEAD_PROBE_BUDGET_FRAMES = (
    _CAST_LEAD_PROBE_BUDGET_POSITIONS * _CAST_LEAD_PROBE_CONFIRM_FRAMES
    + _CAST_LEAD_PROBE_BUDGET_STEPS * _CAST_LEAD_PROBE_SETTLE_FRAMES
    + _CAST_LEAD_PROBE_STOP_FRAMES
)
_CAST_RESPONSE_MAX_RETRIES = 2
_CAST_RESPONSE_MIN_FRESH_SAMPLES = 3
_CAST_CLAMPED_TIMEOUT_LIMIT = 2
_CAST_CLAMPED_MIN_SAMPLES = 3
_CAST_RELEASE_OBSERVATION_S = 0.42
_CAST_RELEASE_OBSERVATION_STEP_S = 0.06
_AIM_AUDIT_STATE_HEARTBEAT_S = 1.0
_AIM_AUDIT_CAST_SEQ = 0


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
        return [float(value) for value in gain]  # type: ignore[union-attr]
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

    samples = getattr(speed_range, "lead_boundary_samples", ()) or ()
    return {
        "direct_max": field("direct_max_speed_px_s"),
        "predict_max": field("predict_max_speed_px_s"),
        "direct_accepted": field("direct_accepted", 0),
        "predict_accepted": field("predict_accepted", 0),
        "direct_updates": field("direct_updates", 0),
        "predict_updates": field("predict_updates", 0),
        "lead_max": field("lead_max_px"),
        "lead_boundary": field("lead_boundary_px"),
        "lead_known": bool(field("lead_max_known", False)),
        "lead_samples": len(samples),
        "lead_updates": field("lead_continuous_updates", 0),
        "lead_source": field("lead_last_source", "") or None,
        "lead_time_s": field("lead_time_s", 0.0),
        "probe_max": field("probe_max_speed_px_s", None),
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


def _aim_audit_lead_snapshot(probe: _LeadProbeState) -> dict[str, object]:
    return {
        "active": probe.active,
        "offset": probe.offset,
        "last_stable": probe.last_stable,
        "steps": probe.steps,
        "frames": probe.frames,
        "deadline": probe.deadline,
        "obs_valid": probe.obs_valid,
        "obs_motion_valid": probe.obs_motion_valid,
        "obs_position_ok": probe.obs_position_ok,
        "obs_source": probe.obs_source,
        "obs_speed": probe.obs_speed,
        "obs_vx": probe.obs_vx,
        "obs_vy": probe.obs_vy,
        "obs_samples": len(probe.obs_samples),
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


def _lead_probe_diag(
    speed_range: MovingSpeedRange,
    target: _TrackedFish | _AimPhase | None,
    tracker: CoastalAdaptiveTracker,
    *,
    offset_px: float,
    elapsed_s: float,
    remaining_s: float,
) -> str:
    """One-line, structured probe state for native production logs."""
    tracked = target if isinstance(target, _TrackedFish) else None
    speed = 0.0
    tracking = False
    if tracked is not None:
        speed = math.hypot(tracked.vx, tracked.vy)
        tracking = bool(tracked.vel_samples >= 2 and math.isfinite(speed))
    if tracking and tracked is not None:
        band = speed_range.adaptive_band(tracked.vx, tracked.vy, lead_enabled=True)
    else:
        band = "unknown"
    turn = bool(tracked is not None and tracked.turn_detected)
    speed_mutation = bool(getattr(tracker, "speed_mutation_detected", False))
    return (
        f"offset={offset_px:.1f}px, elapsed_ms={max(0.0, elapsed_s) * 1000.0:.0f}, "
        f"remaining_ms={max(0.0, remaining_s) * 1000.0:.0f}, "
        f"speed_px_s={speed if math.isfinite(speed) else 0.0:.0f}, "
        f"band={band}, turn={turn}, speed_mutation={speed_mutation}, "
        f"tracking={tracking}"
    )


def _lead_probe_budget(
    now_t: float,
    aim_deadline: float,
    loop_period_s: float,
) -> tuple[float, float, float, float, bool]:
    """Return remaining/estimate/budget/frame-estimate/budget-short.

    A probe reserves the release margin before the aim deadline and uses the
    live loop period when it is slower than the nominal frame estimate.  If the
    remaining budget cannot cover the worst-case confirmed probe, the cast skips
    probing instead of interrupting the solid lock and running out of time.
    """
    remaining_s = max(0.0, float(aim_deadline) - float(now_t))
    loop_period_s = max(0.0, float(loop_period_s))
    frame_estimate_s = max(
        _CAST_LEAD_PROBE_FRAME_ESTIMATE_S, loop_period_s
    )
    probe_budget_s = _CAST_LEAD_PROBE_BUDGET_FRAMES * frame_estimate_s
    estimate_s = probe_budget_s + _CAST_LEAD_PROBE_RELEASE_MARGIN_S
    budget_short = remaining_s < estimate_s
    return (
        remaining_s,
        estimate_s,
        probe_budget_s,
        frame_estimate_s,
        budget_short,
    )


def _lead_probe_candidate(
    *,
    active_tracker: CoastalAdaptiveTracker,
    speed_range: MovingSpeedRange,
    probe: _LeadProbeState | None,
    observation: _LeadObservation,
    adaptive_enabled: bool,
    ret_state: str,
) -> bool:
    """Shared, velocity-source-consistent predicate for opening/keeping a probe.

    Both the pre-verification gate and ``_advance_lead_probe`` use the exact
    same observation produced by ``_observe_lead_motion``, so there is no
    window where one side uses tracker velocity and the other only uses a
    position-derived observation.  Once a real boundary is known (or a probe
    was already attempted/completed this cast), later hits learn from real
    catch/miss outcomes instead of interrupting the line again.
    """
    return (
        adaptive_enabled
        and probe is not None
        and not probe.active
        and ret_state == "hit"
        and observation.valid
        and not observation.identity_changed
        and not observation.stationary
        and bool(observation.motion_valid)
        and bool(active_tracker.cast_learning_clean)
        and not bool(active_tracker.lead_probe_attempted)
        and not bool(active_tracker.lead_probe_completed)
        and speed_range.allows_lead_probe(observation.vx, observation.vy)
    )


@dataclass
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
        if self._planner is not None:
            waypoint, detoured = self._planner.route((ret.cx, ret.cy), (aim_x, aim_y))
            self._last_route_detoured = detoured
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
            budget = (4, 7, 10)[self._tracker.direct_confidence(ex, ey)]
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
        off_x, off_y = _MICRO_SWEEP_OFFSETS[phase.step - 1]
        probe_x = phase.anchor[0] + off_x * phase.scale
        probe_y = phase.anchor[1] + off_y * phase.scale
        if self._planner is not None:
            waypoint, detoured = self._planner.route((ret.cx, ret.cy), (probe_x, probe_y))
            self._last_route_detoured = detoured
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
    if unhide_upward_on_miss and not settling and missing_ret_streak in (2, 3, 4):
        if missing_ret_streak == 2:
            runtime.log("未识别到抛竿落点，疑似被岸边草地遮挡，尝试上移落点显露。", detail=True)
        relative_camera(runtime.controller, 0, -240, humanize=False)
        runtime.sleep(0.09)
        return _MissingReticleOutcome(missing_ret_streak, None)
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
    lead_probe_aborted: bool = False
    recheck_edge_px: float | None = None
    recheck_reason: str | None = None
    recheck_extra: str = ""


@dataclass
class _LeadObservation:
    """One frame's validated real-observation velocity for lead learning."""

    valid: bool = False
    motion_valid: bool = False
    position_ok: bool = False
    stationary: bool = False
    identity_changed: bool = False
    vx: float = 0.0
    vy: float = 0.0
    speed: float = 0.0
    source: str = "none"
    sample_count: int = 0
    vel_samples: int = 0


def _lead_observation_from_tracker(target: _TrackedFish | None) -> _LeadObservation:
    """Build one validity-checked observation from a tracker frame.

    Missing/unmeasured velocity stays ``motion_valid=False`` (unknown) so the
    continuous probe is still allowed from a real position.  Only an explicitly
    measured zero speed is marked ``stationary`` and skipped as no-motion.
    """
    if target is None:
        return _LeadObservation()
    vel_samples = int(getattr(target, "vel_samples", 0) or 0)
    has_velocity = vel_samples >= 2
    raw_speed = (
        math.hypot(target.vx, target.vy) if has_velocity else math.nan
    )
    finite = math.isfinite(raw_speed)
    moving = finite and raw_speed > 1e-6
    stationary = finite and raw_speed <= 1e-6
    return _LeadObservation(
        valid=True,
        motion_valid=moving,
        position_ok=True,
        stationary=stationary,
        vx=target.vx if finite else 0.0,
        vy=target.vy if finite else 0.0,
        speed=raw_speed if finite else 0.0,
        source=(
            "tracker_velocity"
            if moving
            else ("tracker_stationary" if stationary else "position_only")
        ),
        vel_samples=vel_samples,
    )


@dataclass
class _LeadProbeObservationState:
    """Snapshot of the observation fields before a frame's first observation."""

    identity: object | None
    last_x: float | None
    last_y: float | None
    last_at: float | None
    samples: list[tuple[float, float, float, float, str]]
    valid: bool
    motion_valid: bool
    position_ok: bool
    vx: float
    vy: float
    speed: float
    source: str
    sample_count: int


@dataclass
class _LeadObservationFrame:
    """One frame's committed lead observation shared by every consumer."""

    at: float
    target_key: tuple[object, ...] | None
    observation: _LeadObservation
    base: _LeadProbeObservationState


@dataclass
class _LeadProbeState:
    """Mutable state for continuous moving-target lead learning in one cast."""

    active: bool = False
    offset: float = 0.0
    last_stable: float = 0.0
    hit_streak: int = 0
    loss_streak: int = 0
    settle: int = 0
    frames: int = 0
    steps: int = 0
    deadline: float = 0.0
    budget_logged: bool = False
    gate_logged: bool = False
    # All observations below come from real target positions/tracker velocity
    # for one identity; a change of identity clears the history so another
    # fish can never supply a fallback speed.
    obs_identity: object | None = None
    obs_last_x: float | None = None
    obs_last_y: float | None = None
    obs_last_at: float | None = None
    obs_samples: list[tuple[float, float, float, float, str]] = field(default_factory=list)
    obs_valid: bool = False
    obs_motion_valid: bool = False
    obs_position_ok: bool = False
    obs_vx: float = 0.0
    obs_vy: float = 0.0
    obs_speed: float = 0.0
    obs_source: str = "none"
    obs_sample_count: int = 0
    # The observation is computed at most once per loop frame; consumers in the
    # same frame reuse it so stationarity/identity guards cannot be replayed.
    obs_frame: _LeadObservationFrame | None = None

    def reset(self) -> None:
        """Stop probing and clear per-probe counters while retaining observations."""
        self.active = False
        self.offset = 0.0
        self.last_stable = 0.0
        self.hit_streak = 0
        self.loss_streak = 0
        self.settle = 0
        self.frames = 0
        self.steps = 0
        self.deadline = 0.0


def _append_lead_observation_sample(
    probe: _LeadProbeState,
    now_t: float,
    vx: float,
    vy: float,
    speed: float,
    source: str,
) -> None:
    """Store one real velocity observation, replacing same-frame duplicates."""
    samples = probe.obs_samples
    if samples and abs(samples[-1][0] - now_t) < 1e-4:
        samples[-1] = (now_t, vx, vy, speed, source)
    else:
        samples.append((now_t, vx, vy, speed, source))
    if len(samples) > _LEAD_OBS_SAMPLE_MAX:
        del samples[: -_LEAD_OBS_SAMPLE_MAX]


def _recent_lead_observation_average(
    probe: _LeadProbeState, now_t: float
) -> tuple[float, float, float] | None:
    """Mean of recent same-target real observations as a fallback only."""
    recent = [
        sample
        for sample in probe.obs_samples
        if -0.05 <= now_t - sample[0] <= _LEAD_OBS_HISTORY_MAX_AGE_S
    ]
    if not recent:
        return None
    count = float(len(recent))
    vx = sum(sample[1] for sample in recent) / count
    vy = sum(sample[2] for sample in recent) / count
    speed = math.hypot(vx, vy)
    if not (math.isfinite(vx) and math.isfinite(vy) and math.isfinite(speed)):
        return None
    if speed > _LEAD_OBS_MAX_SPEED_PX_S:
        return None
    return vx, vy, speed


def _snapshot_lead_observation_state(
    probe: _LeadProbeState,
) -> _LeadProbeObservationState:
    return _LeadProbeObservationState(
        identity=probe.obs_identity,
        last_x=probe.obs_last_x,
        last_y=probe.obs_last_y,
        last_at=probe.obs_last_at,
        samples=list(probe.obs_samples),
        valid=probe.obs_valid,
        motion_valid=probe.obs_motion_valid,
        position_ok=probe.obs_position_ok,
        vx=probe.obs_vx,
        vy=probe.obs_vy,
        speed=probe.obs_speed,
        source=probe.obs_source,
        sample_count=probe.obs_sample_count,
    )


def _restore_lead_observation_state(
    probe: _LeadProbeState, state: _LeadProbeObservationState
) -> None:
    probe.obs_identity = state.identity
    probe.obs_last_x = state.last_x
    probe.obs_last_y = state.last_y
    probe.obs_last_at = state.last_at
    probe.obs_samples = list(state.samples)
    probe.obs_valid = state.valid
    probe.obs_motion_valid = state.motion_valid
    probe.obs_position_ok = state.position_ok
    probe.obs_vx = state.vx
    probe.obs_vy = state.vy
    probe.obs_speed = state.speed
    probe.obs_source = state.source
    probe.obs_sample_count = state.sample_count


def _lead_observation_key_number(value: object) -> object:
    if isinstance(value, (int, float)):
        number = float(value)
        return ("nan",) if math.isnan(number) else number
    if isinstance(value, str):
        try:
            number = float(value)
        except ValueError:
            return value
        return ("nan",) if math.isnan(number) else number
    return repr(value)


def _lead_observation_target_key(
    target: _TrackedFish | None,
) -> tuple[object, ...] | None:
    if target is None:
        return None
    return (
        getattr(target, "identity", None),
        bool(getattr(target, "is_gold", False)),
        _lead_observation_key_number(getattr(target, "x", None)),
        _lead_observation_key_number(getattr(target, "y", None)),
        _lead_observation_key_number(getattr(target, "last_seen_at", None)),
        _lead_observation_key_number(getattr(target, "vx", None)),
        _lead_observation_key_number(getattr(target, "vy", None)),
        _lead_observation_key_number(getattr(target, "vel_samples", None)),
    )


def _compute_lead_observation(
    probe: _LeadProbeState,
    target: _TrackedFish | None,
    now_t: float,
) -> _LeadObservation:
    """Derive one validated velocity observation without inventing motion.

    Priority is: the tracker's own multi-frame velocity when valid, a measured
    position displacement between two real sightings, then a short same-target
    average of real observations.  A fresh stationary position is preserved as
    a real zero-speed observation instead of falling back to an older speed.
    """
    obs = _LeadObservation()
    if not math.isfinite(now_t):
        probe.obs_valid = False
        probe.obs_motion_valid = False
        probe.obs_speed = 0.0
        probe.obs_vx = 0.0
        probe.obs_vy = 0.0
        probe.obs_source = "invalid_time"
        return obs
    if target is not None:
        identity = (getattr(target, "identity", None), bool(getattr(target, "is_gold", False)))
        if probe.obs_identity is None:
            probe.obs_identity = identity
        elif probe.obs_identity != identity:
            obs.identity_changed = True
            probe.obs_identity = identity
            probe.obs_samples.clear()
            probe.obs_last_x = None
            probe.obs_last_y = None
            probe.obs_last_at = None
    vel_samples = 0
    fresh = False
    x = 0.0
    y = 0.0
    if target is not None:
        try:
            x = float(target.x)
            y = float(target.y)
            last_seen = float(getattr(target, "last_seen_at", 0.0))
        except (TypeError, ValueError):
            x = math.nan
            y = math.nan
            last_seen = math.nan
        fresh = (
            math.isfinite(x)
            and math.isfinite(y)
            and math.isfinite(last_seen)
            and -1.0 <= now_t - last_seen <= _LEAD_OBS_FRESH_MAX_AGE_S
        )
        raw_samples = getattr(target, "vel_samples", 0)
        vel_samples = int(raw_samples) if isinstance(raw_samples, (int, float)) else 0
    obs.vel_samples = vel_samples
    obs.position_ok = fresh
    measured = False
    measured_zero = False
    if fresh and target is not None:
        tx = getattr(target, "vx", math.nan)
        ty = getattr(target, "vy", math.nan)
        try:
            vx = float(tx)
            vy = float(ty)
        except (TypeError, ValueError):
            vx = math.nan
            vy = math.nan
        speed = math.hypot(vx, vy) if math.isfinite(vx) and math.isfinite(vy) else math.nan
        if (
            vel_samples >= 1
            and math.isfinite(speed)
            and 0.0 < speed <= _LEAD_OBS_MAX_SPEED_PX_S
        ):
            _append_lead_observation_sample(
                probe, now_t, vx, vy, speed, "tracker_velocity"
            )
            obs.vx, obs.vy, obs.speed = vx, vy, speed
            obs.source = "tracker_velocity"
            obs.motion_valid = True
            measured = True
        elif vel_samples >= 1 and math.isfinite(vx) and math.isfinite(vy) and speed <= 1e-6:
            obs.source = "tracker_stationary"
            measured_zero = True
            measured = True
        if not measured and probe.obs_last_x is not None and probe.obs_last_y is not None and probe.obs_last_at is not None:
            dt = now_t - probe.obs_last_at
            if _LEAD_OBS_MIN_DT_S <= dt <= _LEAD_OBS_MAX_DT_S:
                dx = x - probe.obs_last_x
                dy = y - probe.obs_last_y
                inst_speed = math.hypot(dx, dy) / dt
                if math.isfinite(inst_speed) and inst_speed <= _LEAD_OBS_MAX_SPEED_PX_S:
                    if inst_speed > 1e-6:
                        obs.vx = dx / dt
                        obs.vy = dy / dt
                        obs.speed = inst_speed
                        obs.source = "position_delta"
                        obs.motion_valid = True
                        _append_lead_observation_sample(
                            probe, now_t, obs.vx, obs.vy, inst_speed, "position_delta"
                        )
                        measured = True
                    else:
                        obs.source = "position_stationary"
                        measured_zero = True
                        measured = True
        probe.obs_last_x = x
        probe.obs_last_y = y
        probe.obs_last_at = now_t
        if not measured:
            average = _recent_lead_observation_average(probe, now_t)
            if average is not None:
                obs.vx, obs.vy, obs.speed = average
                obs.source = "observation_average"
                obs.motion_valid = obs.speed > 1e-6
                obs.valid = True
            else:
                obs.source = "position_only"
                obs.valid = True
    else:
        average = _recent_lead_observation_average(probe, now_t)
        if average is not None:
            obs.vx, obs.vy, obs.speed = average
            obs.source = "observation_average"
            obs.motion_valid = obs.speed > 1e-6
            obs.valid = True
        else:
            obs.source = "stale_or_missing"
            obs.valid = False
    if measured_zero:
        obs.vx = 0.0
        obs.vy = 0.0
        obs.speed = 0.0
        obs.motion_valid = False
        obs.stationary = True
        obs.valid = True
    elif measured:
        obs.valid = True
    elif obs.valid and obs.source == "observation_average":
        obs.stationary = obs.speed <= 1e-6
    obs.sample_count = len(probe.obs_samples)
    probe.obs_valid = obs.valid
    probe.obs_motion_valid = obs.motion_valid
    probe.obs_position_ok = obs.position_ok
    probe.obs_vx = obs.vx
    probe.obs_vy = obs.vy
    probe.obs_speed = obs.speed
    probe.obs_source = obs.source
    probe.obs_sample_count = obs.sample_count
    return obs


def _observe_lead_motion(
    probe: _LeadProbeState,
    target: _TrackedFish | None,
    now_t: float,
) -> _LeadObservation:
    """Return this frame's single lead observation for all consumers.

    Every consumer in the same frame receives the same ``_LeadObservation``;
    only a phase refresh that supplies a newer target snapshot at the same
    ``now_t`` recomputes it, starting again from the observation state captured
    before this frame's first observation.  That keeps a same-frame ``dt == 0``
    from skipping position measurement (and reviving old velocity through the
    fallback average) and keeps ``identity_changed`` meaningful for the frame.
    """
    if not math.isfinite(now_t):
        probe.obs_frame = None
        return _compute_lead_observation(probe, target, now_t)
    target_key = _lead_observation_target_key(target)
    frame = probe.obs_frame
    if frame is not None and frame.at == now_t:
        if frame.target_key == target_key:
            return frame.observation
        _restore_lead_observation_state(probe, frame.base)
    else:
        frame = _LeadObservationFrame(
            at=now_t,
            target_key=target_key,
            observation=_LeadObservation(),
            base=_snapshot_lead_observation_state(probe),
        )
        probe.obs_frame = frame
    observation = _compute_lead_observation(probe, target, now_t)
    frame.target_key = target_key
    frame.observation = observation
    return observation


def _complete_lead_probe_observed(
    *,
    runtime: RuntimeProtocol,
    active_tracker: CoastalAdaptiveTracker,
    speed_range: MovingSpeedRange,
    probe: _LeadProbeState,
    boundary_px: float,
    reason: str,
    target: _TrackedFish | None,
    now_t: float,
    aim_started_at: float,
    aim_deadline: float,
    frames: int,
    steps: int,
    audit: _AimAudit | None = None,
) -> tuple[float, float]:
    """Complete a probe; only real boundary/upper-limit samples are learned.

    The speed/lead cache is flushed once at the cast-end boundary, not inside
    the probe/servo loop. Early aborts because of target turn, speed mutation,
    frame/step limits, probe deadline or a transient reticle state only prove
    an upper bound; the last stable offset is a right-censored lower bound,
    not where the solid line actually broke. Those samples stay
    diagnostic-only and never enter the boundary running average or overwrite
    the learned lead ceiling.
    """
    before = (speed_range.lead_max_px, speed_range.lead_boundary_px)
    speed_before = _aim_audit_speed_snapshot(speed_range)
    learned = reason in _CAST_LEAD_PROBE_LEARN_REASONS and boundary_px > 0.0
    measured = boundary_px if learned else 0.0
    if not learned:
        active_tracker.mark_cast_unknown(f"提前量探测早退:{reason}")
    active_tracker.complete_lead_probe(measured)
    if learned:
        speed_range.observe_lead_boundary(
            boundary_px,
            source=probe.obs_source if probe.obs_source != "none" else "probe",
            speed_px_s=probe.obs_speed,
            prior_boundary_px=before[1],
        )
    after = (speed_range.lead_max_px, speed_range.lead_boundary_px)
    header = (
        "移动抛竿提前量持续学习："
        if learned
        else "移动抛竿提前量探测早退（仅诊断，不写入边界学习）："
    )
    runtime.log(
        header
        + f"reason={reason}, boundary={boundary_px:.1f}px, "
        f"learned={learned}, stored_boundary={measured:.1f}px, "
        f"lead_max={before[0]:.1f}->{after[0]:.1f}px, "
        f"lead_boundary={before[1]:.1f}->{after[1]:.1f}px, "
        f"updated={after != before}, saved=False, deferred=True, "
        f"lead_known={speed_range.lead_max_known}, "
        f"source={probe.obs_source or 'none'}, "
        f"obs_valid={probe.obs_valid}, obs_motion_valid={probe.obs_motion_valid}, "
        f"obs_position_ok={probe.obs_position_ok}, "
        f"obs_speed={probe.obs_speed:.1f}px/s, "
        f"obs_velocity=({probe.obs_vx:.1f},{probe.obs_vy:.1f}), "
        f"obs_samples={len(probe.obs_samples)}, "
        f"lead_samples={len(speed_range.lead_boundary_samples)}, "
        f"updates={speed_range.lead_continuous_updates}, "
        f"last_source={speed_range.lead_last_source or 'none'}, "
        f"vel_samples={getattr(target, 'vel_samples', 0) if target is not None else 0}, "
        f"frames={frames}/{_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
        f"steps={steps}/{_CAST_LEAD_PROBE_BUDGET_STEPS}, "
        f"positions={_CAST_LEAD_PROBE_BUDGET_POSITIONS}, "
        f"elapsed_ms={max(0.0, now_t - aim_started_at) * 1000.0:.0f}, "
        f"remaining_ms={max(0.0, aim_deadline - now_t) * 1000.0:.0f}, "
        f"frame_budget_ms={_CAST_LEAD_PROBE_BUDGET_FRAMES * _CAST_LEAD_PROBE_FRAME_ESTIMATE_S * 1000.0:.0f}。",
        detail=True,
    )
    if audit is not None:
        try:
            audit.emit(
                "lead",
                kind="probe_end",
                reason=reason,
                learned=learned,
                boundary_px=boundary_px,
                stored_boundary=measured,
                updated=after != before,
                lead_max_before=before[0],
                lead_boundary_before=before[1],
                lead_max_after=after[0],
                lead_boundary_after=after[1],
                lead_known=speed_range.lead_max_known,
                source=probe.obs_source or "none",
                obs_valid=probe.obs_valid,
                obs_motion_valid=probe.obs_motion_valid,
                obs_position_ok=probe.obs_position_ok,
                obs_speed=probe.obs_speed,
                obs_vx=probe.obs_vx,
                obs_vy=probe.obs_vy,
                obs_samples=len(probe.obs_samples),
                lead_samples=len(speed_range.lead_boundary_samples),
                updates=speed_range.lead_continuous_updates,
                last_source=speed_range.lead_last_source or None,
                vel_samples=getattr(target, "vel_samples", 0) if target is not None else 0,
                target=_aim_audit_target(target, now_t=now_t),
                frames=frames,
                steps=steps,
                budget_frames=_CAST_LEAD_PROBE_BUDGET_FRAMES,
                budget_steps=_CAST_LEAD_PROBE_BUDGET_STEPS,
                positions=_CAST_LEAD_PROBE_BUDGET_POSITIONS,
                elapsed_ms=max(0.0, now_t - aim_started_at) * 1000.0,
                remaining_ms=max(0.0, aim_deadline - now_t) * 1000.0,
                thresholds_before=speed_before,
                thresholds_after=_aim_audit_speed_snapshot(speed_range),
                saved=False,
                deferred=True,
                persist="deferred_cast_end",
            )
        except Exception as exc:
            if _aim_audit_is_stopped(exc):
                raise
    return before


def _record_speed_release(
    runtime: RuntimeProtocol,
    speed_range: MovingSpeedRange,
    active_tracker: CoastalAdaptiveTracker,
    tracked: _TrackedFish | None,
    adaptive_enabled: bool,
    *,
    audit: _AimAudit | None = None,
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
                "observe": bool(
                    adaptive_enabled and band == "predict" and active_tracker.cast_learning_clean
                ),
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
    if recorded_band == "predict":
        lead_dx, lead_dy = speed_range.adaptive_offset(tracked.vx, tracked.vy)
        lead_px = math.hypot(lead_dx, lead_dy)
        lead_note = (
            f"；预判档，延迟 {speed_range.lead_time_s:.2f}s / "
            f"{lead_px:.0f}px（上限 {speed_range.lead_max_px:.1f}px）"
        )
    clean = active_tracker.cast_learning_clean
    dirty_reason = active_tracker.cast_learning_reason or "none"
    active_tracker.note_release_attempt(
        tracked.vx,
        tracked.vy,
        recorded_band,
        observe=adaptive_enabled and recorded_band == "predict" and clean,
    )
    runtime.log(
        "移动抛竿速度学习：释放样本已登记，"
        f"reason={'solid_release' if recorded else 'solid_not_recorded'}, "
        f"clean={'true' if clean else 'false'}, dirty_reason={dirty_reason}, "
        f"vel_samples={tracked.vel_samples}, "
        f"{active_tracker.speed_learning_diag(speed, recorded_band, updated=False)}。",
        detail=True,
    )
    if adaptive_enabled and speed_range.lead_max_known:
        cap_text = (
            f"提前量≤{speed_range.lead_max_px:.0f}px"
            f"（测得上限 {speed_range.lead_boundary_px:.0f}px）"
        )
    elif adaptive_enabled:
        cap_text = "提前量尚未测得"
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
    )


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
    adaptive_lead_ready: bool,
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
    lead_probe_offset_px: float = 0.0,
    aim_started_at: float | None = None,
    probe: _LeadProbeState | None = None,
    loop_period_s: float = 0.0,
    audit: _AimAudit | None = None,
) -> _VerifiedHitStep:
    """Handle a verified solid hit: wait for speed, recheck, or learn the tier."""
    tracked = _phase_target(phase)
    tracked = tracked if isinstance(tracked, _TrackedFish) else None
    has_velocity_estimate = tracked is not None and tracked.vel_samples >= 2
    measured_speed = 0.0
    rechecked = False
    if probe is not None:
        lead_obs = _observe_lead_motion(probe, tracked, now_t)
    else:
        lead_obs = _lead_observation_from_tracker(tracked)
    if math.isfinite(lead_obs.speed) and lead_obs.motion_valid:
        measured_speed = lead_obs.speed
    has_velocity_estimate = has_velocity_estimate or (
        lead_obs.valid and lead_obs.motion_valid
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
                "lead_max": speed_range.lead_max_px,
                "lead_boundary": speed_range.lead_boundary_px,
                "lead_known": speed_range.lead_max_known,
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

    if adaptive_enabled and tracked is not None and tracked.turn_detected:
        active_tracker.mark_cast_dirty("鱼影掉头")
    if adaptive_enabled and (has_velocity_estimate or lead_obs.motion_valid):
        active_tracker.note_adaptive_speed(measured_speed, now_t)
    candidate = _lead_probe_candidate(
        active_tracker=active_tracker,
        speed_range=speed_range,
        probe=probe,
        observation=lead_obs,
        adaptive_enabled=adaptive_enabled,
        ret_state="hit",
    )
    budget_short = False
    if candidate:
        remaining_s, estimate_s, budget_s, _, budget_short = _lead_probe_budget(
            now_t, aim_deadline, loop_period_s
        )
        if budget_short and probe is not None and not probe.budget_logged:
            # Record the skip here as well: verification below may release
            # before the caller reaches _advance_lead_probe this frame.
            runtime.log(
                "移动抛竿提前量探测：剩余时间不足，自动跳过本次持续学习探测。"
                f"reason=budget_short, offset={probe.offset:.1f}px, "
                f"lead_max={speed_range.lead_max_px:.1f}px, "
                f"lead_boundary={speed_range.lead_boundary_px:.1f}px, "
                f"lead_known={speed_range.lead_max_known}, "
                f"budget_short=True, "
                f"budget_ms={budget_s * 1000.0:.0f}, "
                f"remaining_ms={remaining_s * 1000.0:.0f}, "
                f"estimate_ms={estimate_s * 1000.0:.0f}, "
                f"margin_ms={_CAST_LEAD_PROBE_RELEASE_MARGIN_S * 1000.0:.0f}, "
                f"frames={_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
                f"steps={_CAST_LEAD_PROBE_BUDGET_STEPS}, "
                f"positions={_CAST_LEAD_PROBE_BUDGET_POSITIONS}。",
                detail=True,
            )
            _audit_decision(
                "probe_skip",
                "budget_short",
                ("verified", _audit_round(probe.offset, 1)),
                probe_offset=probe.offset,
                candidate=True,
                budget_short=True,
                budget_ms=budget_s * 1000.0,
                remaining_ms=remaining_s * 1000.0,
                estimate_ms=estimate_s * 1000.0,
                frames=_CAST_LEAD_PROBE_BUDGET_FRAMES,
                steps=_CAST_LEAD_PROBE_BUDGET_STEPS,
                positions=_CAST_LEAD_PROBE_BUDGET_POSITIONS,
            )
            probe.budget_logged = True
    if adaptive_enabled and (
        active_tracker.lead_probe_in_progress
        or (candidate and not budget_short)
    ):
        # Continuous lead learning: any valid measured motion may open the
        # probe (even before a first verification and even when the tracker
        # reports vel_samples=0).  Release waits until the probe ends; the
        # caller refreshes and advances it immediately after this step.  When
        # the remaining aim budget cannot finish a confirmed probe, skip it in
        # this cast instead of interrupting the solid lock.
        _audit_decision(
            "probe_proceed",
            "lead_probe_pending",
            (
                bool(probe is not None and probe.active),
                bool(candidate),
                budget_short,
            ),
            probe_active=bool(probe is not None and probe.active),
            probe_offset=probe.offset if probe is not None else None,
            candidate=bool(candidate),
            budget_short=budget_short,
            observe=lead_obs.source,
            obs_valid=lead_obs.valid,
            obs_motion_valid=lead_obs.motion_valid,
            obs_speed=lead_obs.speed,
            obs_vel_samples=lead_obs.vel_samples,
        )
        return _VerifiedHitStep(
            "proceed", phase=phase, ret=ret, now_t=now_t,
            center_nudges_done=center_nudges_done,
            speed_wait_logged=speed_wait_logged, rechecked=rechecked,
        )
    speed_band = (
        (
            speed_range.adaptive_band(tracked.vx, tracked.vy, lead_enabled=True)
            if adaptive_enabled
            else speed_range.band(tracked.vx, tracked.vy, lead_enabled=False)
        )
        if tracked is not None
        else "unknown"
    )
    if adaptive_enabled and tracked is not None:
        active_tracker.note_adaptive_band(speed_band, now_t)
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
        if adaptive_enabled:
            if probe is not None:
                lead_obs = _observe_lead_motion(probe, tracked, now_t)
            else:
                lead_obs = _lead_observation_from_tracker(tracked)
        still_measurable = (
            lead_obs.motion_valid
            and math.isfinite(lead_obs.speed)
            and (tracked is not None or lead_obs.valid)
        )
        if adaptive_enabled and still_measurable:
            active_tracker.note_adaptive_speed(lead_obs.speed, now_t)
        speed_band = (
            (
                speed_range.adaptive_band(
                    lead_obs.vx if lead_obs.motion_valid else tracked.vx,
                    lead_obs.vy if lead_obs.motion_valid else tracked.vy,
                    lead_enabled=True,
                )
                if adaptive_enabled
                else speed_range.band(
                    lead_obs.vx if lead_obs.motion_valid else tracked.vx,
                    lead_obs.vy if lead_obs.motion_valid else tracked.vy,
                    lead_enabled=False,
                )
            )
            if (still_measurable or lead_obs.motion_valid) and tracked is not None
            else "unknown"
        )
        if adaptive_enabled and tracked is not None:
            active_tracker.note_adaptive_band(speed_band, now_t)
        wait_for_speed = not still_measurable or speed_band in ("follow", "unknown")
        if wait_for_speed:
            if not speed_wait_logged:
                if still_measurable and tracked is not None:
                    if adaptive_enabled and speed_range.lead_max_known:
                        cap = speed_range.lead_max_px
                        tier_text = "可预判提前量上限"
                        unit = "px"
                    else:
                        cap = (
                            speed_range.predict_max_speed_px_s
                            if adaptive_enabled
                            else speed_range.direct_max_speed_px_s
                        )
                        tier_text = "可预判上限" if adaptive_enabled else "直接抛竿上限"
                        unit = "px/s"
                    cap_note = (
                        f"提前量≤{speed_range.lead_max_px:.0f}px"
                        if adaptive_enabled and speed_range.lead_max_known
                        else f"预判档≤{speed_range.predict_max_speed_px_s:.0f}px/s"
                    )
                    measured_speed_px_s = (
                        lead_obs.speed
                        if lead_obs.motion_valid
                        else math.hypot(tracked.vx, tracked.vy)
                    )
                    runtime.log(
                        "移动抛竿测速：鱼影表观速度 "
                        f"{measured_speed_px_s:.0f}px/s 超过当前{tier_text} "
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
            wait_speed = (
                lead_obs.speed
                if lead_obs.motion_valid
                else (
                    math.hypot(tracked.vx, tracked.vy)
                    if tracked is not None
                    else 0.0
                )
            )
            if audit is not None:
                _audit_decision(
                    "speed_wait",
                    "follow_or_unknown",
                    (speed_band, _audit_round(wait_speed / 25.0), still_measurable),
                    band=speed_band,
                    speed=wait_speed,
                    still_measurable=still_measurable,
                    observe=lead_obs.source,
                    obs_valid=lead_obs.valid,
                    obs_motion_valid=lead_obs.motion_valid,
                    direct_limit=speed_range.direct_max_speed_px_s,
                    predict_limit=speed_range.predict_max_speed_px_s,
                )
            speed_wait_logged = True
            rechecked = True
        elif speed_wait_logged and tracked is not None:
            reduced_cap = (
                f"提前量≤{speed_range.lead_max_px:.0f}px"
                if adaptive_enabled and speed_range.lead_max_known
                else f"≤{speed_range.predict_max_speed_px_s if adaptive_enabled else speed_range.direct_max_speed_px_s:.0f}px/s"
            )
            runtime.log(
                "移动抛竿测速：鱼影已减速到可放行范围 "
                f"（{math.hypot(tracked.vx, tracked.vy):.0f}px/s，{reduced_cap}），重新复核实线。",
                detail=True,
            )
            if audit is not None:
                _audit_decision(
                    "speed_wait_end",
                    "reduced_to_releasable",
                    (
                        speed_band,
                        _audit_round(math.hypot(tracked.vx, tracked.vy) / 25.0),
                    ),
                    band=speed_band,
                    speed=math.hypot(tracked.vx, tracked.vy),
                    observe=lead_obs.source,
                )
            speed_wait_logged = False
    else:
        if speed_wait_logged and tracked is not None:
            tier_text = "预判档" if speed_band == "predict" else "直接档"
            runtime.log(
                "移动抛竿测速：鱼影已减速进入"
                f"{tier_text}（{math.hypot(tracked.vx, tracked.vy):.0f}px/s），重新复核后可放行。",
                detail=True,
            )
            if audit is not None:
                _audit_decision(
                    "speed_wait_end",
                    "tier_releasable",
                    (
                        speed_band,
                        _audit_round(math.hypot(tracked.vx, tracked.vy) / 25.0),
                    ),
                    band=speed_band,
                    speed=math.hypot(tracked.vx, tracked.vy),
                    observe=lead_obs.source,
                )
        speed_wait_logged = False

    if speed_band not in ("direct", "predict"):
        _audit_decision(
            "speed_skip",
            "band_not_releasable",
            speed_band,
            band=speed_band,
            still_measurable=lead_obs.motion_valid,
            has_velocity_estimate=has_velocity_estimate,
            observe=lead_obs.source,
        )
        return _VerifiedHitStep(
            "proceed", phase=phase, ret=ret, now_t=now_t,
            center_nudges_done=center_nudges_done,
            speed_wait_logged=speed_wait_logged, rechecked=rechecked,
        )
    if (
        adaptive_enabled
        and adaptive_lead_ready
        and tracked is not None
        and speed_range.lead_max_known
        and speed_band == "predict"
        and active_tracker.adaptive_lead_scale(now_t) < 1.0
    ):
        # Half-lead settling after a slowdown: keep steering with half lead and
        # only release once the reticle has had time to settle at the new lead.
        _audit_decision(
            "lead_settle_wait",
            "adaptive_lead_scale",
            _audit_round(active_tracker.adaptive_lead_scale(now_t), 3),
            band=speed_band,
            lead_scale=active_tracker.adaptive_lead_scale(now_t),
            lead_max=speed_range.lead_max_px,
            lead_boundary=speed_range.lead_boundary_px,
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
    # R1 A/B experiment (cycle 0456): ordinary independent casts keep the
    # shared 40px safety gate and center-nudge/recheck path. Only an explicit
    # calibration-only caller may opt into release_on_solid.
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
                observe=lead_obs.source,
                edge_px=getattr(recheck_res, "edge_px", None),
                center_nudges=center_nudges_done,
            )
            _record_speed_release(
                runtime, speed_range, active_tracker, tracked, adaptive_enabled,
                audit=audit,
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


def _observe_release_target(
    runtime: RuntimeProtocol,
    *,
    active_tracker: CoastalAdaptiveTracker,
    scan_fish: Callable[[Frame, tuple[float, float] | None, bool], list[FishShadow]],
    obs_target: _TrackedFish,
    track_coastal_target: bool,
    quality_policy: str,
    monotonic_fn: Callable[[], float],
) -> None:
    """Observe the released target for the full learning-confirmation window.

    A short reacquire used to end this check early.  Learning now requires the
    whole window and a fresh, nearby detection of the same fish at its end.
    """
    obs_phase: _AimPhase = _ApproachTarget(
        target=replace(obs_target, first_live_snap=False)
    )
    obs_ret = CastReticle(
        state="miss",
        cx=int(obs_target.x),
        cy=int(obs_target.y),
        score=0.0,
        coverage=0.0,
        transitions=0,
        inner_bright=0,
    )
    started_at = monotonic_fn()
    obs_deadline = started_at + _CAST_RELEASE_OBSERVATION_S
    release_speed = math.hypot(obs_target.vx, obs_target.vy)
    seen = 0
    final_confirmed = False
    last_reason = "释放后目标未确认"
    while (
        monotonic_fn() < obs_deadline
        and not runtime.stopped
        and active_tracker.cast_learning_clean
    ):
        runtime.sleep(_CAST_RELEASE_OBSERVATION_STEP_S)
        obs_frame = runtime.capture()
        if obs_frame is None:
            # A dropped capture must not be handed to the fish detector; keep
            # observing until the window closes or a real frame arrives.
            continue
        obs_now = monotonic_fn()
        obs_fishes = scan_fish(obs_frame, None, False)
        previous_target = _phase_target(obs_phase)
        previous_seen = (
            previous_target.last_seen_at
            if isinstance(previous_target, _TrackedFish)
            else 0.0
        )
        obs_phase = _refresh_phase_from_scan(
            obs_phase,
            obs_ret,
            obs_fishes,
            obs_now,
            track_coastal_target=track_coastal_target,
            quality_policy=quality_policy,
            runtime=runtime,
        )
        current = _phase_target(obs_phase)
        fresh = (
            isinstance(current, _TrackedFish)
            and current.last_seen_at > previous_seen + 1e-6
        )
        if not fresh:
            final_confirmed = False
            last_reason = "释放后目标丢失"
            continue
        if current.turn_detected:
            active_tracker.mark_cast_dirty("鱼影掉头")
            final_confirmed = False
            last_reason = "鱼影掉头"
            break
        elapsed = max(0.0, obs_now - started_at)
        near_radius = min(
            _CAST_TARGET_SNAP_RADIUS,
            _COASTAL_CAST_VERIFY_RADIUS + release_speed * elapsed,
        )
        near_target = (
            current.identity is obs_target.identity
            and current.is_gold == obs_target.is_gold
            and math.hypot(current.x - obs_target.x, current.y - obs_target.y)
            <= near_radius
        )
        if near_target:
            seen += 1
            final_confirmed = True
        else:
            final_confirmed = False
            last_reason = "释放后目标偏离"
    if (
        final_confirmed
        and seen >= 2
        and active_tracker.cast_learning_clean
        and not runtime.stopped
    ):
        active_tracker.mark_release_observation_done()
    elif active_tracker.cast_learning_clean and not runtime.stopped:
        if final_confirmed:
            last_reason = "释放后目标确认不足"
        active_tracker.mark_cast_unknown(last_reason)


def _resolve_adaptive_steering_lead(
    phase: _AimPhase,
    *,
    verify_fish_before_release: bool,
    adaptive_enabled: bool,
    speed_range: MovingSpeedRange,
    active_tracker: CoastalAdaptiveTracker | None = None,
    now_t: float | None = None,
    observed_vx: float | None = None,
    observed_vy: float | None = None,
    observed_speed: float | None = None,
) -> tuple[tuple[float, float], bool, bool]:
    """Return (lead, lead_active, speed_blocked) for the current steering tick."""
    adaptive_lead = (0.0, 0.0)
    adaptive_active = False
    tracked = _phase_target(phase)
    tracked = tracked if isinstance(tracked, _TrackedFish) else None
    tracked_velocity = (
        tracked is not None
        and tracked.vel_samples >= 2
        and math.isfinite(math.hypot(tracked.vx, tracked.vy))
    )
    observed_motion = (
        observed_vx is not None
        and observed_vy is not None
        and observed_speed is not None
        and math.isfinite(observed_vx)
        and math.isfinite(observed_vy)
        and math.isfinite(observed_speed)
        and observed_speed > 1e-6
    )
    if observed_motion:
        eff_vx = float(observed_vx)  # type: ignore[arg-type]
        eff_vy = float(observed_vy)  # type: ignore[arg-type]
        eff_speed = float(observed_speed)  # type: ignore[arg-type]
    elif tracked_velocity and tracked is not None:
        eff_vx = tracked.vx
        eff_vy = tracked.vy
        eff_speed = math.hypot(tracked.vx, tracked.vy)
    else:
        eff_vx = 0.0
        eff_vy = 0.0
        eff_speed = 0.0
    adaptive_tracking = verify_fish_before_release and (
        tracked_velocity or observed_motion
    )
    speed_band = (
        (
            speed_range.adaptive_band(eff_vx, eff_vy, lead_enabled=True)
            if adaptive_enabled
            else speed_range.band(eff_vx, eff_vy, lead_enabled=False)
        )
        if adaptive_tracking
        else "unknown"
    )
    if active_tracker is not None and now_t is not None:
        active_tracker.note_adaptive_band(speed_band, now_t)
        if adaptive_tracking and eff_speed > 0.0:
            active_tracker.note_adaptive_speed(eff_speed, now_t)
    speed_blocked = (
        adaptive_tracking and speed_band in ("follow", "unknown")
    ) or (
        adaptive_enabled
        and verify_fish_before_release
        and speed_band == "unknown"
    )
    if (
        adaptive_enabled
        and adaptive_tracking
        and speed_band in ("predict", "follow")
    ):
        lead_dx, lead_dy = speed_range.adaptive_offset(
            eff_vx, eff_vy, lead_enabled=True
        )
        if lead_dx != 0.0 or lead_dy != 0.0:
            scale = (
                active_tracker.adaptive_lead_scale(now_t)
                if active_tracker is not None and now_t is not None
                else 1.0
            )
            lead_dx *= scale
            lead_dy *= scale
            adaptive_lead = (lead_dx, lead_dy)
            adaptive_active = True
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


def _abort_lead_probe_before_release(
    *,
    runtime: RuntimeProtocol,
    active_tracker: CoastalAdaptiveTracker,
    speed_range: MovingSpeedRange,
    probe: _LeadProbeState,
    phase: _AimPhase,
    ret: CastReticle,
    adaptive_enabled: bool,
    now_t: float,
    aim_started_at: float,
    aim_deadline: float,
    audit: _AimAudit | None = None,
) -> bool:
    """Roll back an active lead probe before release only when observation is invalid."""
    probe_aborted_before_release = False
    early_probe_target = _phase_target(phase)
    tracked_target = (
        early_probe_target if isinstance(early_probe_target, _TrackedFish) else None
    )
    observation = _observe_lead_motion(probe, tracked_target, now_t)
    if adaptive_enabled and probe.active:
        early_probe_reason: str | None = None
        if observation.identity_changed:
            early_probe_reason = "identity_changed"
        elif not observation.valid:
            early_probe_reason = "tracking_lost"
        elif tracked_target is not None and tracked_target.turn_detected:
            early_probe_reason = "target_turned"
        elif active_tracker.speed_mutation_detected:
            early_probe_reason = "speed_mutation"
        elif (
            observation.motion_valid
            and observation.speed <= speed_range.direct_max_speed_px_s + 1e-9
        ):
            early_probe_reason = "speed_below_direct"
        if early_probe_reason is not None:
            if early_probe_reason == "target_turned":
                active_tracker.mark_cast_dirty("鱼影掉头")
            else:
                active_tracker.mark_cast_unknown("提前量探测中目标状态改变")
            boundary = probe.last_stable
            runtime.log(
                "移动抛竿提前量探测：目标状态改变，先停止当前探测，"
                "保留已测边界，重新对位后再释放。"
                f"reason={early_probe_reason}, "
                f"obs_valid={observation.valid}, obs_source={observation.source}, "
                f"obs_speed={observation.speed:.1f}px/s, obs_samples={observation.sample_count}, "
                f"vel_samples={observation.vel_samples}, "
                f"lead_max={speed_range.lead_max_px:.1f}px, "
                f"lead_boundary={speed_range.lead_boundary_px:.1f}px, "
                f"offset={probe.offset:.1f}px, last_stable={boundary:.1f}px, "
                f"frames={probe.frames}/{_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
                f"steps={probe.steps}/{_CAST_LEAD_PROBE_BUDGET_STEPS}, "
                f"elapsed_ms={max(0.0, now_t - aim_started_at) * 1000.0:.0f}, "
                f"remaining_ms={max(0.0, aim_deadline - now_t) * 1000.0:.0f}, "
                f"ret={ret.state}。",
                detail=True,
            )
            _finish_lead_probe(
                runtime, active_tracker, speed_range, probe, tracked_target,
                now_t, aim_started_at, aim_deadline,
                boundary_px=boundary, reason=early_probe_reason,
                reset_offset=None, reset_probe=True, audit=audit,
            )
            probe_aborted_before_release = True
    return probe_aborted_before_release


def _finish_lead_probe(
    runtime: RuntimeProtocol,
    active_tracker: CoastalAdaptiveTracker,
    speed_range: MovingSpeedRange,
    probe: _LeadProbeState,
    target: _TrackedFish | None,
    now_t: float,
    aim_started_at: float,
    aim_deadline: float,
    *,
    boundary_px: float,
    reason: str,
    reset_offset: float | None,
    reset_probe: bool = False,
    audit: _AimAudit | None = None,
) -> None:
    """Record one finished probe boundary and restore its loop state."""
    _complete_lead_probe_observed(
        runtime=runtime,
        active_tracker=active_tracker,
        speed_range=speed_range,
        probe=probe,
        boundary_px=boundary_px,
        reason=reason,
        target=target,
        now_t=now_t,
        aim_started_at=aim_started_at,
        aim_deadline=aim_deadline,
        frames=probe.frames,
        steps=probe.steps,
        audit=audit,
    )
    if reset_probe:
        probe.reset()
        return
    probe.active = False
    if reset_offset is not None:
        probe.offset = reset_offset
    probe.frames = 0
    probe.steps = 0
    probe.deadline = 0.0


def _advance_lead_probe(
    *,
    runtime: RuntimeProtocol,
    active_tracker: CoastalAdaptiveTracker,
    speed_range: MovingSpeedRange,
    probe: _LeadProbeState,
    phase: _AimPhase,
    ret: CastReticle,
    adaptive_enabled: bool,
    prediction_after_first_verification: bool,
    now_t: float,
    aim_started_at: float,
    aim_deadline: float,
    loop_period_s: float,
    audit: _AimAudit | None = None,
) -> tuple[_TrackedFish | None, float]:
    """Start or advance the moving-target lead probe for one aim-loop frame.

    Returns the current probe target and its speed so steering can build the
    staged lead from the probed offset before the first verification completes.
    """
    probe_target = _phase_target(phase)
    tracked_target = (
        probe_target if isinstance(probe_target, _TrackedFish) else None
    )
    observation = _observe_lead_motion(probe, tracked_target, now_t)

    def _audit_lead(kind: str, **fields: object) -> None:
        if audit is None:
            return
        try:
            payload: dict[str, object] = {
                "kind": kind,
                "target": _aim_audit_target(tracked_target, now_t=now_t),
                "observation": {
                    "valid": observation.valid,
                    "motion_valid": observation.motion_valid,
                    "position_ok": observation.position_ok,
                    "stationary": observation.stationary,
                    "identity_changed": observation.identity_changed,
                    "vx": observation.vx,
                    "vy": observation.vy,
                    "speed": report_speed,
                    "source": observation.source,
                    "sample_count": observation.sample_count,
                    "vel_samples": observation.vel_samples,
                },
                "thresholds": _aim_audit_speed_snapshot(speed_range),
                "probe": _aim_audit_lead_snapshot(probe),
                "adaptive_enabled": adaptive_enabled,
                "prediction_after_first_verification": prediction_after_first_verification,
                "elapsed_ms": max(0.0, now_t - aim_started_at) * 1000.0,
                "remaining_ms": max(0.0, aim_deadline - now_t) * 1000.0,
                "ret": ret.state,
                "clean": active_tracker.cast_learning_clean,
                "dirty_reason": active_tracker.cast_learning_reason or None,
                "attempted": active_tracker.lead_probe_attempted,
                "completed": active_tracker.lead_probe_completed,
                "in_progress": active_tracker.lead_probe_in_progress,
            }
            payload.update(fields)
            audit.emit("lead", **payload)
        except Exception as exc:
            if _aim_audit_is_stopped(exc):
                raise

    probe_tracking = observation.valid
    probe_speed = observation.speed if observation.motion_valid else 0.0
    report_speed = observation.speed if probe_speed > 0.0 else 0.0
    lead_probe_candidate = _lead_probe_candidate(
        active_tracker=active_tracker,
        speed_range=speed_range,
        probe=probe,
        observation=observation,
        adaptive_enabled=adaptive_enabled,
        ret_state=ret.state,
    )
    if (
        not lead_probe_candidate
        and not probe.active
        and not probe.gate_logged
        and ret.state == "hit"
        and not active_tracker.lead_probe_completed
    ):
        if not adaptive_enabled:
            gate_reason = "adaptive_disabled"
        elif observation.identity_changed:
            gate_reason = "identity_changed"
        elif not observation.valid:
            gate_reason = "no_valid_observation"
        elif observation.stationary:
            gate_reason = "stationary_no_motion"
        elif not observation.motion_valid:
            gate_reason = "no_motion_sample"
        elif not active_tracker.cast_learning_clean:
            gate_reason = "cast_dirty"
        elif active_tracker.lead_probe_attempted:
            gate_reason = "already_attempted"
        else:
            gate_reason = "gate_blocked"
        remaining_s = max(0.0, aim_deadline - now_t)
        frame_estimate_s = max(_CAST_LEAD_PROBE_FRAME_ESTIMATE_S, loop_period_s)
        probe_budget_s = _CAST_LEAD_PROBE_BUDGET_FRAMES * frame_estimate_s
        probe_estimate_s = probe_budget_s + _CAST_LEAD_PROBE_RELEASE_MARGIN_S
        runtime.log(
            "移动抛竿提前量探测：未启动，"
            f"reason={gate_reason}, adaptive_enabled={adaptive_enabled}, "
            f"prediction_after_first_verification={prediction_after_first_verification}, "
            f"probe_tracking={probe_tracking}, obs_valid={observation.valid}, "
            f"obs_stationary={observation.stationary}, "
            f"obs_source={observation.source}, obs_speed={report_speed:.1f}, "
            f"obs_velocity=({observation.vx:.1f},{observation.vy:.1f}), "
            f"obs_samples={observation.sample_count}, "
            f"vel_samples={observation.vel_samples}, "
            f"speed_px_s={probe_speed:.1f}, "
            f"allows_probe={speed_range.allows_lead_probe(observation.vx, observation.vy)}, "
            f"clean={active_tracker.cast_learning_clean}, "
            f"dirty_reason={active_tracker.cast_learning_reason or 'none'}, "
            f"attempted={active_tracker.lead_probe_attempted}, "
            f"lead_max={speed_range.lead_max_px:.1f}px, "
            f"lead_boundary={speed_range.lead_boundary_px:.1f}px, "
            f"lead_known={speed_range.lead_max_known}, "
            f"lead_band={speed_range.adaptive_band(observation.vx, observation.vy, lead_enabled=True)}, "
            f"budget_ok={remaining_s >= probe_estimate_s}, "
            f"remaining_ms={remaining_s * 1000.0:.0f}, "
            f"estimate_ms={probe_estimate_s * 1000.0:.0f}, "
            f"frames={_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
            f"steps={_CAST_LEAD_PROBE_BUDGET_STEPS}, "
            f"positions={_CAST_LEAD_PROBE_BUDGET_POSITIONS}, "
            f"frame_estimate_ms={frame_estimate_s * 1000.0:.0f}, "
            f"ret={ret.state}。",
            detail=True,
        )
        _audit_lead(
            "probe_skip",
            reason=gate_reason,
            band=speed_range.adaptive_band(
                observation.vx, observation.vy, lead_enabled=True
            ),
            allows_probe=speed_range.allows_lead_probe(
                observation.vx, observation.vy
            ),
            budget_ok=remaining_s >= probe_estimate_s,
            budget_ms=probe_budget_s * 1000.0,
            estimate_ms=probe_estimate_s * 1000.0,
            frame_estimate_ms=frame_estimate_s * 1000.0,
            margin_ms=_CAST_LEAD_PROBE_RELEASE_MARGIN_S * 1000.0,
            budget_frames=_CAST_LEAD_PROBE_BUDGET_FRAMES,
            budget_steps=_CAST_LEAD_PROBE_BUDGET_STEPS,
            positions=_CAST_LEAD_PROBE_BUDGET_POSITIONS,
        )
        probe.gate_logged = True
    if lead_probe_candidate:
        (
            remaining_s,
            probe_estimate_s,
            probe_budget_s,
            frame_estimate_s,
            budget_short,
        ) = _lead_probe_budget(now_t, aim_deadline, loop_period_s)
        if budget_short:
            if not probe.budget_logged:
                runtime.log(
                    "移动抛竿提前量探测：剩余时间不足，自动跳过本次持续学习探测。"
                    f"reason=budget_short, offset={probe.offset:.1f}px, "
                    f"lead_max={speed_range.lead_max_px:.1f}px, "
                    f"lead_boundary={speed_range.lead_boundary_px:.1f}px, "
                    f"lead_known={speed_range.lead_max_known}, "
                    f"obs_source={observation.source}, "
                    f"obs_valid={observation.valid}, "
                    f"obs_motion_valid={observation.motion_valid}, "
                    f"obs_position_ok={observation.position_ok}, "
                    f"obs_stationary={observation.stationary}, "
                    f"obs_speed={observation.speed:.1f}px/s, "
                    f"obs_velocity=({observation.vx:.1f},{observation.vy:.1f}), "
                    f"obs_samples={observation.sample_count}, "
                    f"vel_samples={observation.vel_samples}, "
                    f"adaptive_band={speed_range.adaptive_band(observation.vx, observation.vy, lead_enabled=True)}, "
                    f"budget_short=True, "
                    f"budget_ms={probe_budget_s * 1000.0:.0f}, "
                    f"remaining_ms={remaining_s * 1000.0:.0f}, "
                    f"estimate_ms={probe_estimate_s * 1000.0:.0f}, "
                    f"margin_ms={_CAST_LEAD_PROBE_RELEASE_MARGIN_S * 1000.0:.0f}, "
                    f"frames={_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
                    f"steps={_CAST_LEAD_PROBE_BUDGET_STEPS}, "
                    f"positions={_CAST_LEAD_PROBE_BUDGET_POSITIONS}, "
                    f"frame_estimate_ms={frame_estimate_s * 1000.0:.0f}。",
                    detail=True,
                )
                _audit_lead(
                    "probe_skip",
                    reason="budget_short",
                    band=speed_range.adaptive_band(
                        observation.vx, observation.vy, lead_enabled=True
                    ),
                    budget_ok=False,
                    budget_short=True,
                    budget_ms=probe_budget_s * 1000.0,
                    estimate_ms=probe_estimate_s * 1000.0,
                    frame_estimate_ms=frame_estimate_s * 1000.0,
                    margin_ms=_CAST_LEAD_PROBE_RELEASE_MARGIN_S * 1000.0,
                    budget_frames=_CAST_LEAD_PROBE_BUDGET_FRAMES,
                    budget_steps=_CAST_LEAD_PROBE_BUDGET_STEPS,
                    positions=_CAST_LEAD_PROBE_BUDGET_POSITIONS,
                )
                probe.budget_logged = True
        else:
            active_tracker.begin_lead_probe()
            probe.active = True
            probe.offset = 0.0
            probe.last_stable = 0.0
            probe.hit_streak = 0
            probe.loss_streak = 0
            probe.settle = 0
            probe.frames = 0
            probe.steps = 0
            # Reserve the release margin before the aim deadline and never
            # spend more than the worst-case probe budget on the live loop.
            probe.deadline = min(
                aim_deadline - _CAST_LEAD_PROBE_RELEASE_MARGIN_S,
                now_t + probe_budget_s,
            )
            runtime.log(
                "移动抛竿提前量探测：从 0px 开始逐步外移，确认实线稳定边界。"
                f"reason=start, "
                f"lead_max={speed_range.lead_max_px:.1f}px, "
                f"lead_boundary={speed_range.lead_boundary_px:.1f}px, "
                f"lead_known={speed_range.lead_max_known}, "
                f"obs_source={observation.source}, "
                f"obs_valid={observation.valid}, obs_motion_valid={observation.motion_valid}, "
                f"obs_position_ok={observation.position_ok}, "
                f"obs_stationary={observation.stationary}, "
                f"obs_speed={observation.speed:.1f}px/s, "
                f"obs_velocity=({observation.vx:.1f},{observation.vy:.1f}), "
                f"obs_samples={observation.sample_count}, "
                f"vel_samples={observation.vel_samples}, "
                f"adaptive_band={speed_range.adaptive_band(observation.vx, observation.vy, lead_enabled=True)}, "
                f"{_lead_probe_diag(speed_range, probe_target, active_tracker, offset_px=probe.offset, elapsed_s=now_t - aim_started_at, remaining_s=aim_deadline - now_t)}, "
                f"frames={_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
                f"steps={_CAST_LEAD_PROBE_BUDGET_STEPS}, "
                f"positions={_CAST_LEAD_PROBE_BUDGET_POSITIONS}, "
                f"frame_estimate_ms={frame_estimate_s * 1000.0:.0f}, "
                f"budget_ms={probe_budget_s * 1000.0:.0f}, "
                f"estimate_ms={probe_estimate_s * 1000.0:.0f}, "
                f"margin_ms={_CAST_LEAD_PROBE_RELEASE_MARGIN_S * 1000.0:.0f}, "
                f"deadline_ms={(probe.deadline - now_t) * 1000.0:.0f}, "
                f"remaining_ms={remaining_s * 1000.0:.0f}, "
                f"budget_short={budget_short}。",
                detail=True,
            )
            _audit_lead(
                "probe_start",
                reason="start",
                band=speed_range.adaptive_band(
                    observation.vx, observation.vy, lead_enabled=True
                ),
                budget_short=budget_short,
                budget_ms=probe_budget_s * 1000.0,
                estimate_ms=probe_estimate_s * 1000.0,
                frame_estimate_ms=frame_estimate_s * 1000.0,
                margin_ms=_CAST_LEAD_PROBE_RELEASE_MARGIN_S * 1000.0,
                deadline_ms=max(0.0, probe.deadline - now_t) * 1000.0,
                budget_frames=_CAST_LEAD_PROBE_BUDGET_FRAMES,
                budget_steps=_CAST_LEAD_PROBE_BUDGET_STEPS,
                positions=_CAST_LEAD_PROBE_BUDGET_POSITIONS,
            )
    if probe.active:
        probe_offset_before = probe.offset
        probe.frames += 1
        probe_target_turned = bool(
            isinstance(probe_target, _TrackedFish)
            and probe_target.turn_detected
        )
        probe_abort_reason: str | None = None
        if observation.identity_changed:
            probe_abort_reason = "identity_changed"
        elif not observation.valid:
            probe_abort_reason = (
                "target_turned" if probe_target_turned else "tracking_lost"
            )
        elif probe_target_turned:
            probe_abort_reason = "target_turned"
        elif active_tracker.speed_mutation_detected:
            probe_abort_reason = "speed_mutation"
        elif (
            observation.motion_valid
            and observation.speed <= speed_range.direct_max_speed_px_s + 1e-9
        ):
            probe_abort_reason = "speed_below_direct"
        probe_limit_reason: str | None = None
        if probe_abort_reason is None:
            if now_t >= probe.deadline:
                probe_limit_reason = "probe_deadline"
        if probe_abort_reason is not None:
            if probe_abort_reason == "target_turned":
                active_tracker.mark_cast_dirty("鱼影掉头")
            else:
                active_tracker.mark_cast_unknown("提前量探测中目标状态改变")
            runtime.log(
                "移动抛竿提前量探测：目标状态已改变，停止当前探测，"
                "重新对位后再释放。"
                f"reason={probe_abort_reason}, "
                f"obs_source={observation.source}, obs_speed={observation.speed:.1f}px/s, "
                f"obs_samples={observation.sample_count}, "
                f"lead_max={speed_range.lead_max_px:.1f}px, "
                f"lead_boundary={speed_range.lead_boundary_px:.1f}px, "
                f"offset={probe.offset:.1f}px, last_stable={probe.last_stable:.1f}px, "
                f"{_lead_probe_diag(speed_range, probe_target, active_tracker, offset_px=probe_offset_before, elapsed_s=now_t - aim_started_at, remaining_s=aim_deadline - now_t)}, "
                f"ret={ret.state}, frames={probe.frames}/{_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
                f"steps={probe.steps}/{_CAST_LEAD_PROBE_BUDGET_STEPS}。",
                detail=True,
            )
            _finish_lead_probe(
                runtime, active_tracker, speed_range, probe, tracked_target,
                now_t, aim_started_at, aim_deadline,
                boundary_px=probe.last_stable, reason=probe_abort_reason,
                reset_offset=None, reset_probe=True, audit=audit,
            )
        elif probe_limit_reason is not None:
            boundary = probe.last_stable
            runtime.log(
                "移动抛竿提前量探测中止：探测预算上限，回退到安全提前量。"
                f"reason={probe_limit_reason}, "
                f"{_lead_probe_diag(speed_range, probe_target, active_tracker, offset_px=probe.offset, elapsed_s=now_t - aim_started_at, remaining_s=aim_deadline - now_t)}, "
                f"ret={ret.state}, boundary={boundary:.0f}px, "
                f"frames={probe.frames}/{_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
                f"steps={probe.steps}/{_CAST_LEAD_PROBE_BUDGET_STEPS}。",
                detail=True,
            )
            _finish_lead_probe(
                runtime, active_tracker, speed_range, probe, tracked_target,
                now_t, aim_started_at, aim_deadline,
                boundary_px=boundary,
                reason=probe_limit_reason or "probe_deadline",
                reset_offset=boundary, audit=audit,
            )
        elif ret.state == "hit":
            probe.loss_streak = 0
            if probe.settle > 0:
                probe.settle -= 1
            else:
                probe.hit_streak += 1
                if probe.hit_streak >= _CAST_LEAD_PROBE_CONFIRM_FRAMES:
                    probe.last_stable = probe.offset
                    if probe.offset >= MAX_LEAD_PX - 1e-6:
                        runtime.log(
                            f"移动抛竿提前量探测：到上限 {MAX_LEAD_PX:.0f}px 仍为实线，"
                            "使用安全余量后的提前量。"
                            f"reason=upper_limit, "
                            f"{_lead_probe_diag(speed_range, probe_target, active_tracker, offset_px=probe.offset, elapsed_s=now_t - aim_started_at, remaining_s=aim_deadline - now_t)}, "
                            f"frames={probe.frames}/{_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
                            f"steps={probe.steps}/{_CAST_LEAD_PROBE_BUDGET_STEPS}。",
                            detail=True,
                        )
                        _finish_lead_probe(
                            runtime, active_tracker, speed_range, probe,
                            tracked_target, now_t, aim_started_at,
                            aim_deadline, boundary_px=MAX_LEAD_PX,
                            reason="upper_limit", reset_offset=None,
                            audit=audit,
                        )
                    elif probe.steps >= _CAST_LEAD_PROBE_BUDGET_STEPS:
                        boundary = probe.offset
                        runtime.log(
                            "移动抛竿提前量探测中止：探测步数上限，回退到安全提前量。"
                            f"reason=step_limit, "
                            f"{_lead_probe_diag(speed_range, probe_target, active_tracker, offset_px=probe.offset, elapsed_s=now_t - aim_started_at, remaining_s=aim_deadline - now_t)}, "
                            f"ret={ret.state}, boundary={boundary:.0f}px, "
                            f"frames={probe.frames}/{_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
                            f"steps={probe.steps}/{_CAST_LEAD_PROBE_BUDGET_STEPS}。",
                            detail=True,
                        )
                        _finish_lead_probe(
                            runtime, active_tracker, speed_range, probe,
                            tracked_target, now_t, aim_started_at,
                            aim_deadline, boundary_px=boundary,
                            reason="step_limit", reset_offset=boundary,
                            audit=audit,
                        )
                    elif probe.frames >= _CAST_LEAD_PROBE_BUDGET_FRAMES:
                        # The post-frame budget check below ends the probe
                        # at this confirmed stable offset without stepping.
                        pass
                    else:
                        next_offset = min(
                            MAX_LEAD_PX,
                            probe.offset + _CAST_LEAD_PROBE_STEP_PX,
                        )
                        if observation.motion_valid and observation.speed > 1e-6:
                            runtime.log(
                                f"移动抛竿提前量探测：{probe.offset:.0f}px 处实线稳定，"
                                f"步进到 {next_offset:.0f}px。"
                                f"reason=stable_step, "
                                f"obs_source={observation.source}, obs_speed={observation.speed:.1f}px/s, "
                                f"{_lead_probe_diag(speed_range, probe_target, active_tracker, offset_px=probe.offset, elapsed_s=now_t - aim_started_at, remaining_s=aim_deadline - now_t)}, "
                                f"next_offset={next_offset:.0f}px, "
                                f"steps={probe.steps + 1}/{_CAST_LEAD_PROBE_BUDGET_STEPS}。",
                                detail=True,
                            )
                            _audit_lead(
                                "probe_step",
                                reason="stable_step",
                                offset_px=probe.offset,
                                next_offset=next_offset,
                                steps_before=probe.steps,
                                steps_after=probe.steps + 1,
                                frames=probe.frames,
                                hit_streak=probe.hit_streak,
                            )
                            probe.offset = next_offset
                            probe.steps += 1
                            probe.hit_streak = 0
                            probe.settle = _CAST_LEAD_PROBE_SETTLE_FRAMES
                        else:
                            runtime.log(
                                "移动抛竿提前量探测：位置稳定但暂无有效运动方向，"
                                "等待真实位移后再步进。"
                                f"reason=awaiting_motion, offset={probe.offset:.1f}px, "
                                f"obs_source={observation.source}, obs_valid={observation.valid}, "
                                f"obs_speed={observation.speed:.1f}px/s, "
                                f"obs_samples={observation.sample_count}, "
                                f"vel_samples={observation.vel_samples}, "
                                f"lead_max={speed_range.lead_max_px:.1f}px, "
                                f"lead_boundary={speed_range.lead_boundary_px:.1f}px, "
                                f"frames={probe.frames}/{_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
                                f"steps={probe.steps}/{_CAST_LEAD_PROBE_BUDGET_STEPS}。",
                                detail=True,
                            )
                            if audit is not None:
                                audit.decide(
                                    "probe_motion_wait",
                                    (round(probe.offset, 1), observation.source),
                                    offset_px=probe.offset,
                                    source=observation.source,
                                    obs_valid=observation.valid,
                                    obs_speed=observation.speed,
                                    obs_samples=observation.sample_count,
                                    vel_samples=observation.vel_samples,
                                    frames=probe.frames,
                                    steps=probe.steps,
                                )
                        probe.hit_streak = 0
        elif ret.state == "miss":
            probe.hit_streak = 0
            probe.loss_streak += 1
            if probe.loss_streak >= _CAST_LEAD_PROBE_STOP_FRAMES:
                boundary = probe.last_stable
                runtime.log(
                    f"移动抛竿提前量探测：实线在 {boundary:.0f}px 附近断开，"
                    "记录稳定边界并回退到安全提前量。"
                    f"reason=boundary_break, "
                    f"obs_source={observation.source}, obs_speed={observation.speed:.1f}px/s, "
                    f"{_lead_probe_diag(speed_range, probe_target, active_tracker, offset_px=probe_offset_before, elapsed_s=now_t - aim_started_at, remaining_s=aim_deadline - now_t)}, "
                    f"boundary={boundary:.0f}px, "
                    f"frames={probe.frames}/{_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
                    f"steps={probe.steps}/{_CAST_LEAD_PROBE_BUDGET_STEPS}。",
                    detail=True,
                )
                _finish_lead_probe(
                    runtime, active_tracker, speed_range, probe,
                    tracked_target, now_t, aim_started_at, aim_deadline,
                    boundary_px=boundary, reason="boundary_break",
                    reset_offset=boundary, audit=audit,
                )
        else:
            runtime.log(
                f"移动抛竿提前量探测中止：reason=ret_state_{ret.state}, "
                f"{_lead_probe_diag(speed_range, probe_target, active_tracker, offset_px=probe_offset_before, elapsed_s=now_t - aim_started_at, remaining_s=aim_deadline - now_t)}, "
                f"ret={ret.state}, frames={probe.frames}/{_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
                f"steps={probe.steps}/{_CAST_LEAD_PROBE_BUDGET_STEPS}。",
                detail=True,
            )
            active_tracker.mark_cast_unknown("提前量探测中落点异常")
            _finish_lead_probe(
                runtime, active_tracker, speed_range, probe, tracked_target,
                now_t, aim_started_at, aim_deadline,
                boundary_px=probe.last_stable, reason=f"ret_state_{ret.state}",
                reset_offset=0.0, audit=audit,
            )

        if (
            probe.active
            and probe.frames >= _CAST_LEAD_PROBE_BUDGET_FRAMES
        ):
            # The frame budget covers processed probe frames: this check
            # runs after the budget-th frame so a boundary confirmed on
            # that frame is preserved, then stops without another step.
            boundary = probe.last_stable
            runtime.log(
                "移动抛竿提前量探测中止：探测预算上限，回退到安全提前量。"
                f"reason=frame_limit, "
                f"{_lead_probe_diag(speed_range, probe_target, active_tracker, offset_px=probe.offset, elapsed_s=now_t - aim_started_at, remaining_s=aim_deadline - now_t)}, "
                f"ret={ret.state}, boundary={boundary:.0f}px, "
                f"frames={probe.frames}/{_CAST_LEAD_PROBE_BUDGET_FRAMES}, "
                f"steps={probe.steps}/{_CAST_LEAD_PROBE_BUDGET_STEPS}。",
                detail=True,
            )
            _finish_lead_probe(
                runtime, active_tracker, speed_range, probe, tracked_target,
                now_t, aim_started_at, aim_deadline,
                boundary_px=boundary, reason="frame_limit",
                reset_offset=boundary, audit=audit,
            )
    return probe_target, probe_speed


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
    lead_probe_active: bool = False,
) -> _CastResponseWaitOutcome:
    """Wait for the reticle to answer the last steering command and retry or bail when it does not.

    During an active lead probe a reported ``hit`` can still be the previous
    offset before the step rendered; wait for the reticle response in that case
    so the next probe frame does not advance on a stale solid-lock reading.
    """
    retry_now = False
    clamp_recorded = False
    response_waiting = (
        (trace_approach or (lead_probe_active and response.deadline > 0.0))
        and (ret.state != "hit" or lead_probe_active)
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
    aim_started_at: float,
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
    probe: _LeadProbeState,
    last_edge_px: float | None,
    last_recheck_reason: str | None,
    last_recheck_extra: str,
    response: _CastResponse,
    scan_fish: Callable[[Frame, tuple[float, float] | None, bool], list[FishShadow]],
    detect_reticle: Callable[[Frame, tuple[int, int] | None], CastReticle | None],
    abort_check: Callable[[Frame, CastReticle | None], str | None] | None,
    move_fn: Callable[..., object],
    monotonic_fn: Callable[[], float],
    probe_aborted_before_release: bool = False,
    loop_period_s: float = 0.0,
    audit: _AimAudit | None = None,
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
            "probe_active": bool(probe is not None and probe.active),
            "probe_offset": probe.offset if probe is not None else None,
            "lead_probe_aborted": probe_aborted_before_release,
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
        and not probe_aborted_before_release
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
            adaptive_lead_ready=prediction_after_first_verification,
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
            lead_probe_offset_px=probe.offset,
            aim_started_at=aim_started_at,
            probe=probe,
            loop_period_s=loop_period_s,
            audit=audit,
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
        if verified.lead_probe_aborted:
            probe.reset()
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
        and not probe_aborted_before_release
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
                audit=audit,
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

    elif (
        ret.state == "hit"
        and hit_allowed
        and probe_aborted_before_release
    ):
        _audit_hit(
            "release_skip",
            "probe_aborted_before_release",
            (type(phase).__name__, ret.state),
            verify_fish_before_release=verify_fish_before_release,
            adaptive_enabled=adaptive_enabled,
        )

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
    probe: _LeadProbeState,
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
            "probe": _aim_audit_lead_snapshot(probe),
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
            if timeout_tracked is not None and timeout_tracked.vel_samples >= 2:
                timeout_speed = math.hypot(timeout_tracked.vx, timeout_tracked.vy)
                if math.isfinite(timeout_speed):
                    timeout_band = speed_range.adaptive_band(
                        timeout_tracked.vx,
                        timeout_tracked.vy,
                        lead_enabled=adaptive_enabled,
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
            probe_active = bool(
                probe.active
                or getattr(active_tracker, "lead_probe_in_progress", False)
            )
            probe_attempted = bool(
                getattr(active_tracker, "lead_probe_attempted", False)
            )
            lead_max_known = bool(getattr(speed_range, "lead_max_known", False))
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
                f"probe_active={probe_active}, probe_attempted={probe_attempted}, "
                f"lead_max_known={lead_max_known}, speed_band={timeout_band}, "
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
                probe_active=probe_active,
                probe_attempted=probe_attempted,
                lead_max_known=lead_max_known,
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
    """Observe the released cast when learning requires it, then build the final result."""
    if isinstance(plan, _ReleaseCastNow):
        observation_required = (
            active_tracker.release_observation_required
            or active_tracker.lead_probe_completed
        )
        if (
            adaptive_enabled
            and observation_required
            and active_tracker.cast_learning_clean
            and not runtime.stopped
        ):
            obs_target = plan.target
            if not isinstance(obs_target, _TrackedFish):
                active_tracker.mark_cast_unknown("释放后目标不可见")
            else:
                _observe_release_target(
                    runtime,
                    active_tracker=active_tracker,
                    scan_fish=scan_fish,
                    obs_target=obs_target,
                    track_coastal_target=track_coastal_target,
                    quality_policy=quality_policy,
                    monotonic_fn=monotonic_fn,
                )

    if audit is not None:
        observation_required = bool(
            active_tracker.release_observation_required
            or active_tracker.lead_probe_completed
        )
        plan_target = getattr(plan, "target", None)
        if not isinstance(plan_target, _TrackedFish):
            plan_target = None
        payload: dict[str, Any] = {
            "reason": "release_observation",
            "plan_kind": type(plan).__name__,
            "release_kind": getattr(plan, "kind", None),
            "target": _aim_audit_target(plan_target),
            "adaptive_enabled": adaptive_enabled,
            "observation_required": observation_required,
            "observation_done": bool(active_tracker.release_observation_done),
            "clean": bool(active_tracker.cast_learning_clean),
            "lead_probe_completed": bool(active_tracker.lead_probe_completed),
            "clean_reason": getattr(active_tracker, "_speed_learning_reason", None),
            "band": (
                active_tracker.moving_speed_range.band(
                    plan_target.vx,
                    plan_target.vy,
                    lead_enabled=adaptive_enabled,
                )
                if plan_target is not None
                else "unknown"
            ),
        }
        audit.emit("release_observation", **payload)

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


def _resolve_probe_steering_lead(
    phase: _AimPhase,
    *,
    probe: _LeadProbeState,
    probe_speed: float,
    verify_fish_before_release: bool,
    adaptive_enabled: bool,
    speed_range: MovingSpeedRange,
    active_tracker: CoastalAdaptiveTracker,
    now_t: float,
    prediction_after_first_verification: bool,
) -> tuple[tuple[float, float], bool, bool]:
    """Choose the steering lead, letting an active probe supply its offset."""
    adaptive_lead, adaptive_active, speed_blocked = (
        _resolve_adaptive_steering_lead(
            phase,
            verify_fish_before_release=verify_fish_before_release,
            adaptive_enabled=adaptive_enabled,
            speed_range=speed_range,
            active_tracker=active_tracker,
            now_t=now_t,
            observed_vx=probe.obs_vx if probe.obs_motion_valid else None,
            observed_vy=probe.obs_vy if probe.obs_motion_valid else None,
            observed_speed=probe.obs_speed if probe.obs_motion_valid else None,
        )
    )
    if probe.active and probe.obs_motion_valid and probe_speed > 1e-6:
        lead_direction_speed = math.hypot(probe.obs_vx, probe.obs_vy)
        if lead_direction_speed > 1e-6:
            adaptive_lead = (
                probe.obs_vx / lead_direction_speed * probe.offset,
                probe.obs_vy / lead_direction_speed * probe.offset,
            )
        adaptive_active = True
    elif probe.active:
        adaptive_lead = (0.0, 0.0)
        adaptive_active = True
    if not prediction_after_first_verification and not probe.active:
        # Keep adaptive micro-probe suppression, but do not move the
        # reticle ahead of the fish before the first verification
        # except while the continuous lead probe is actively stepping.
        adaptive_lead = (0.0, 0.0)
    return adaptive_lead, adaptive_active, speed_blocked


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
) -> AimResult:
    """Hold Left Mouse Button and closed-loop steer the cast reticle onto a fish until solid HIT.

    - While holding LMB, the camera locks in place and mouse deltas move the 2D cast reticle.
    - With predictive lead enabled, uses live fish velocity to lead the target by up to 42 px.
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
    center_nudges_done = 0
    probe = _LeadProbeState()
    speed_range.begin_cast_lead_observation()
    # Predictive lead is a second-verification tool: the first aim and first
    # pre-release check stay direct.  Only after that check has been attempted
    # and did not finish the cast may steering add the learned lead/probe.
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
        last_loop_at = aim_started_at
        loop_period_s = 0.0
        probe.budget_logged = False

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
                    speed = math.hypot(tracked.vx, tracked.vy)
                    if tracked.vel_samples >= 2 and math.isfinite(speed):
                        valid_speed = True
                        band = speed_range.adaptive_band(
                            tracked.vx, tracked.vy, lead_enabled=adaptive_enabled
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
                    bool(probe.active),
                    round(probe.offset, 1),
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
                    "probe": _aim_audit_lead_snapshot(probe),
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
                        "lead_max_known": bool(speed_range.lead_max_known),
                        "lead_max": speed_range.lead_max_px,
                        "lead_boundary": speed_range.lead_boundary_px,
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
            frame = runtime.capture()
            now_t = task_time.monotonic()
            loop_period_s = max(0.0, now_t - last_loop_at)
            last_loop_at = now_t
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
                lead_probe_active=probe.active,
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

            # A lead probe steers the reticle away from the fish.  If the fish
            # changes state while that probe is still running, stop the probe
            # and keep the boundary measured so far before this release
            # decision; a failed probe never masquerades as a measured zero.
            # The frame must not release: the reticle is still offset.
            probe_aborted_before_release = _abort_lead_probe_before_release(
                runtime=runtime,
                active_tracker=active_tracker,
                speed_range=speed_range,
                probe=probe,
                phase=phase,
                ret=ret,
                adaptive_enabled=adaptive_enabled,
                now_t=now_t,
                aim_started_at=aim_started_at,
                aim_deadline=aim_deadline,
            )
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
                aim_started_at=aim_started_at,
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
                probe=probe,
                last_edge_px=last_edge_px,
                last_recheck_reason=last_recheck_reason,
                last_recheck_extra=last_recheck_extra,
                response=response,
                scan_fish=_scan_fish,
                detect_reticle=_detect_reticle,
                abort_check=abort_check,
                move_fn=relative_camera,
                monotonic_fn=task_time.monotonic,
                probe_aborted_before_release=probe_aborted_before_release,
                loop_period_s=loop_period_s,
                audit=audit,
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

            probe_target, probe_speed = _advance_lead_probe(
                runtime=runtime,
                active_tracker=active_tracker,
                speed_range=speed_range,
                probe=probe,
                phase=phase,
                ret=ret,
                adaptive_enabled=adaptive_enabled,
                prediction_after_first_verification=prediction_after_first_verification,
                now_t=now_t,
                aim_started_at=aim_started_at,
                aim_deadline=aim_deadline,
                loop_period_s=loop_period_s,
            )
            adaptive_lead, adaptive_active, speed_blocked = (
                _resolve_probe_steering_lead(
                    phase,
                    probe=probe,
                    probe_speed=probe_speed,
                    verify_fish_before_release=verify_fish_before_release,
                    adaptive_enabled=adaptive_enabled,
                    speed_range=speed_range,
                    active_tracker=active_tracker,
                    now_t=now_t,
                    prediction_after_first_verification=prediction_after_first_verification,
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
            if trace_approach or probe.active:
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
            probe=probe,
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
                    "probe": _aim_audit_lead_snapshot(probe),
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
                    "lead_updated": (
                        (
                            final_speed.get("lead_max"),
                            final_speed.get("lead_boundary"),
                        )
                        != (
                            initial_speed.get("lead_max"),
                            initial_speed.get("lead_boundary"),
                        )
                        if initial_speed
                        else None
                    ),
                    "learning": {
                        "clean": getattr(active_tracker, "cast_learning_clean", None),
                        "reason": getattr(active_tracker, "cast_learning_reason", None),
                        "lead_probe_attempted": getattr(
                            active_tracker, "lead_probe_attempted", None
                        ),
                        "lead_probe_completed": getattr(
                            active_tracker, "lead_probe_completed", None
                        ),
                        "release_observation_done": getattr(
                            active_tracker, "release_observation_done", None
                        ),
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
