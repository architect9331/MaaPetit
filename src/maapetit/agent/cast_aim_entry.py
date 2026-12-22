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

from dataclasses import dataclass, replace
import math
from typing import Callable, Literal

import numpy as np

from maapetit.agent import debug_hud
from maapetit.agent.cast_aim_calibration import (
    CAST_AIM_GAIN_MAX,
    CAST_AIM_GAIN_MIN,
    AimGainCacheKey,
    CastAimGainStore,
)
from maapetit.agent.cast_aim_defaults import default_gain as builtin_default_gain
from maapetit.agent.cast_aim_learning import (
    VIEW_SECTOR_LABELS_ZH,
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
_CAST_RESPONSE_MAX_RETRIES = 2
_CAST_RESPONSE_MIN_FRESH_SAMPLES = 3
_CAST_CLAMPED_TIMEOUT_LIMIT = 2
_CAST_CLAMPED_MIN_SAMPLES = 3

# Inland missing-reticle recovery: up to three bounded upward camera pushes,
# expressed as on-screen reticle travel and converted through the live
# vertical gain. Mirrors the legacy calibrated reveal instead of raw counts.
_RETICLE_REVEAL_DISTANCES_PX = (35.0, 50.0, 70.0)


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
        direct_fraction_cap: float | None = None,
        planner: CastAimPathPlanner | None = None,
    ) -> None:
        self.flick = flick
        self._local_gain = local_gain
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
        if self._used_local:
            # Local-gain corrections must not also train the global gain.
            self._sample_consumed = True
            return
        motion_sample = self._history.motion_sample(ret)
        if motion_sample is None or self._sample_consumed:
            return
        self._sample_consumed = True
        sent_dx, sent_dy, drx, dry = motion_sample

        def learn(axis: int, sent: int, delta: int, gain: float) -> float | None:
            if abs(sent) < 40 or (self.flick and (abs(sent) < 60 or ret.state == "red")):
                return None
            if abs(delta) < (12 if self.flick else 6):
                # A substantial command with no travel may have hit the cast limit.
                # Unlike a tiny adjustment, it invalidates the earlier estimate.
                self._gain_candidate.pop(axis, None)
                return None
            candidate = self._gain_candidate.pop(axis, None)
            observed = sent / delta
            if not CAST_AIM_GAIN_MIN <= observed <= CAST_AIM_GAIN_MAX:
                return None
            # Reject delayed input and travel clipped at the cast boundary independently
            # per axis. Retain the motion history for clamp detection.
            expected = sent / gain
            tolerance = max(8.0, abs(expected) * _CAST_DIRECT_MAX_TRAVEL_ERROR)
            if (direct or self.flick) and abs(delta - expected) > tolerance:
                if not self.flick or abs(delta) < 20:
                    return None
                if direct:
                    if 0.5 * gain <= observed <= 2 * gain:
                        self._gain_candidate[axis] = (sent, observed)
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
                return None
            if self.flick and direct and abs(sent) < 120:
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
    if samples < 2 or not (
        math.isfinite(vx) and math.isfinite(vy) and math.isfinite(last_seen)
    ):
        return 0.0, 0.0, 0.0, False
    age = now_t - last_seen
    if not (-1e-6 <= age <= _FIXED_LEAD_FRESH_MAX_AGE_S):
        return 0.0, 0.0, 0.0, False
    speed = math.hypot(vx, vy)
    if speed > 2400.0:
        return 0.0, 0.0, 0.0, False
    return vx, vy, speed, True


def _record_speed_release(
    runtime: RuntimeProtocol,
    speed_range: MovingSpeedRange,
    active_tracker: CoastalAdaptiveTracker,
    tracked: _TrackedFish,
    adaptive_enabled: bool,
    now_t: float = 0.0,
    *,
    lead_delay: LeadDelaySample | None = None,
) -> None:
    """Persist a verified release sample and explain its speed tier."""
    if not active_tracker.cast_learning_clean:
        return
    if tracked.turn_detected:
        active_tracker.mark_cast_dirty("鱼影掉头")
        return
    recorded_band = speed_range.band(
        tracked.vx, tracked.vy, lead_enabled=adaptive_enabled
    )
    if recorded_band not in ("direct", "predict"):
        return
    speed_range.record_solid(
        tracked.vx,
        tracked.vy,
        band=recorded_band,
        lead_enabled=adaptive_enabled,
    )
    lead_note = "；直接抛竿档，不使用提前量"
    if recorded_band == "predict":
        lvx, lvy, _, lead_valid = _fresh_tracked_velocity(tracked, now_t)
        plan = fixed_lead_plan(
            lvx if lead_valid else 0.0,
            lvy if lead_valid else 0.0,
            band=recorded_band,
            delay=lead_delay,
        )
        lead_note = "；" + plan.log_text()
    active_tracker.note_release_attempt(
        tracked.vx,
        tracked.vy,
        recorded_band,
    )
    if adaptive_enabled:
        cap_text = f"预判档≤{speed_range.predict_max_speed_px_s:.0f}px/s"
    else:
        cap_text = f"预判档≤{speed_range.predict_max_speed_px_s:.0f}px/s"
    runtime.log(
        "移动抛竿测速：鱼影表观速度 "
        f"{math.hypot(tracked.vx, tracked.vy):.0f}px/s 在已测可放行范围 "
        f"（直接档≤{speed_range.direct_max_speed_px_s:.0f}px/s，{cap_text}）内，复核仍为实线"
        f"{lead_note}。像素速度只用于屏幕落点控制，不代表真实游速或水深。",
        detail=True,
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
    lead_delay: LeadDelaySample | None = None,
) -> _VerifiedHitStep:
    """Handle a verified solid hit: wait for speed, recheck, or learn the tier."""
    tracked = _phase_target(phase)
    tracked = tracked if isinstance(tracked, _TrackedFish) else None
    has_velocity_estimate = tracked is not None and tracked.vel_samples >= 2
    rechecked = False

    def _band_for(
        target: _TrackedFish | None, at: float
    ) -> tuple[str, float, bool]:
        """Return raw-tier band plus fresh measured motion when available."""
        if target is None:
            return "unknown", 0.0, False
        try:
            raw_vx = float(target.vx)
            raw_vy = float(target.vy)
        except (TypeError, ValueError):
            return "unknown", 0.0, False
        if not (math.isfinite(raw_vx) and math.isfinite(raw_vy)):
            return "unknown", 0.0, False
        band = speed_range.band(raw_vx, raw_vy, lead_enabled=adaptive_enabled)
        _, _, tspeed, valid = _fresh_tracked_velocity(target, at)
        still_measurable = valid and tspeed > 1e-6
        return band, (tspeed if valid else 0.0), still_measurable

    if adaptive_enabled and tracked is not None and tracked.turn_detected:
        active_tracker.mark_cast_dirty("鱼影掉头")
    _, _, measured_speed, fresh_velocity = _fresh_tracked_velocity(tracked, now_t)
    if adaptive_enabled and fresh_velocity and measured_speed > 1e-6:
        active_tracker.note_adaptive_speed(measured_speed, now_t)
    speed_band, measured_speed, still_measurable = _band_for(tracked, now_t)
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
            speed_wait_logged = False
    else:
        if speed_wait_logged and tracked is not None:
            tier_text = "预判档" if speed_band == "predict" else "直接档"
            runtime.log(
                "移动抛竿测速：鱼影已减速进入"
                f"{tier_text}（{measured_speed:.0f}px/s），重新复核后可放行。",
                detail=True,
            )
        speed_wait_logged = False

    if speed_band not in ("direct", "predict"):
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
    # Two-step direct cast: targets inside the predictive (second-tier) speed
    # ceiling have passed the follow gate above.  They get one lock plus this
    # single verification, then release; pre-release centering and the extra
    # recheck that follows it stay reserved for speeds above that ceiling.
    skip_center_nudge = speed_band in ("direct", "predict")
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
        skip_center_nudge=skip_center_nudge,
        active_tracker=active_tracker,
    )
    if not isinstance(recheck_res, _RecheckContinue):
        if (
            isinstance(recheck_res, _ExitHitLocked)
            and moving_measured
            and tracked is not None
        ):
            _record_speed_release(
                runtime, speed_range, active_tracker, tracked, adaptive_enabled,
                now_t, lead_delay=lead_delay,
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
        if trial_active:
            active_tracker.aim_trial_motion(
                direct=False, probing=False, retry=False,
            )
        if trace_approach:
            response = _CastResponse(
                monotonic_fn() + _CAST_RESPONSE_TIMEOUT_S, near=True,
            )
    if recheck_res.sleep_s is not None:
        return _VerifiedHitStep(
            "continue", phase=phase, ret=ret, now_t=now_t,
            center_nudges_done=center_nudges_done,
            response=response, speed_wait_logged=speed_wait_logged,
            rechecked=rechecked, verification_attempted=True,
        )
    if recheck_res.ret is None:
        return _VerifiedHitStep(
            "continue", phase=phase, ret=ret, now_t=now_t,
            center_nudges_done=center_nudges_done,
            response=response, speed_wait_logged=speed_wait_logged,
            rechecked=rechecked, verification_attempted=True,
        )
    return _VerifiedHitStep(
        "proceed", phase=phase, ret=recheck_res.ret, now_t=now_t,
        center_nudges_done=center_nudges_done, response=response,
        speed_wait_logged=speed_wait_logged, rechecked=rechecked,
        verification_attempted=True,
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
    """Return (lead, lead_active, speed_blocked) for the current steering tick.

    Predictive lead is fixed feed-forward from the target's apparent velocity
    and the measured capture-to-decision delay.  It never learns above the
    fixed 1.5x speed ceiling or probes the boundary with the reticle.
    """
    adaptive_lead = (0.0, 0.0)
    adaptive_active = False
    tracked = _phase_target(phase)
    tracking_now = now_t if now_t is not None else 0.0
    lvx, lvy, speed, velocity_valid = _fresh_tracked_velocity(
        tracked if isinstance(tracked, _TrackedFish) else None,
        tracking_now,
    )
    adaptive_tracking = verify_fish_before_release and velocity_valid
    speed_band = (
        speed_range.band(lvx, lvy, lead_enabled=adaptive_enabled)
        if adaptive_tracking
        else "unknown"
    )
    if (
        active_tracker is not None
        and now_t is not None
        and velocity_valid
        and speed > 1e-6
    ):
        active_tracker.note_adaptive_speed(speed, now_t)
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
        and speed > 1e-6
        and speed_band == "predict"
    ):
        plan = fixed_lead_plan(
            lvx, lvy, band=speed_band, delay=lead_delay,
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
    timeout_s: float = 4.5,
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
    planner: CastAimPathPlanner | None = None,
    adaptive_predict: bool = False,
    horizontal_scale: float = 1.0,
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
        direct_fraction_cap=0.80,
        planner=planner,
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
    # Predictive lead is a second-verification tool: the first aim and first
    # pre-release check stay direct.  Only after that check has been attempted
    # and did not finish the cast may steering add the measured fixed lead.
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
    set_left_hold(adapter, True, allow_background=False)
    try:
        runtime.sleep(max(0.18, min(0.25, fallback_hold_s)))
        aim_started_at = task_time.monotonic()
        aim_deadline = aim_started_at + timeout_s
        lead_delay_sampler = FixedLeadDelaySampler()
        lead_delay_sample = LeadDelaySample.unavailable()
        lead_frame_started_at = aim_started_at
        loop_exit: _LoopExit | None = None
        clamped_timeouts = 0

        while task_time.monotonic() < aim_deadline and not runtime.stopped:
            adapter.check()
            lead_frame_started_at = task_time.monotonic()
            frame = runtime.capture()
            now_t = task_time.monotonic()
            evidence.last_frame = frame
            evidence.last_aim_frame = frame

            ret = _detect_reticle(frame, None if missing_ret_streak > 0 or retry_pixels is not None else servo.predict_hint())
            evidence.last_ret = ret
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
            if debug_hud.is_active():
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

            evidence.observe_reticle(frame, ret)

            # Wait for actual reticle motion, even when the game renders fresh
            # scenery. Never stack compensation on an unacknowledged command.
            retry_now = False
            clamp_recorded = False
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
                    continue
                if response.samples < _CAST_RESPONSE_MIN_FRESH_SAMPLES:
                    runtime.log(
                        "落点响应等待样本不足，延长一帧观察后再判断。",
                        detail=True,
                    )
                    response.deadline = now_t + _CAST_RESPONSE_TIMEOUT_S * 0.5
                    runtime.sleep(_CAST_DIRECT_SAMPLE_GAP_S)
                    continue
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
                            break
                        clamp_outcome = _update_clamp_state(
                            phase,
                            ret,
                            servo,
                            runtime=runtime,
                            required_clamped=_CAST_CLAMPED_TIMEOUT_LIMIT,
                        )
                        if isinstance(clamp_outcome, _ExitNeedCancelPull):
                            loop_exit = clamp_outcome
                            break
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
                            continue
                        if np.array_equal(retry_pixels, frame[::16, ::16]):
                            # Static/duplicate capture is weak evidence; keep waiting
                            # for a fresh frame instead of cancelling the cast.
                            runtime.log(
                                "纠偏复测画面未更新，延长等待后继续观察。",
                                detail=True,
                            )
                            response.deadline = now_t + _CAST_RESPONSE_TIMEOUT_S
                            runtime.sleep(_CAST_DIRECT_SAMPLE_GAP_S)
                            continue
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

            # Observe the long move before calibrating or issuing a second input.
            # Re-enter the normal loop to preserve the deadline and stop checks.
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
                        continue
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
            settling = False

            # Gate incidental gold-target hits before the final release check. Ordinary casts
            # must not be gated against pre-aim coordinates: holding LMB shifts the camera
            # by ~70-190 px, and the game's solid ring can lock well off the fish center.
            hit_allowed = True
            if (
                cur_target is not None
                and (quality_policy == "gold_only" or cur_target.is_gold)
                and math.hypot(ret.cx - cur_target.x, ret.cy - cur_target.y)
                > (_CAST_TARGET_SNAP_RADIUS if cur_target.first_live_snap else _CAST_TARGET_HIT_RADIUS)
            ):
                hit_allowed = False

            if ret.state == "hit":
                direct_pending = False
            rechecked = False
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
                    scan_fish=_scan_fish,
                    detect_reticle=_detect_reticle,
                    abort_check=abort_check,
                    move_fn=relative_camera,
                    monotonic_fn=task_time.monotonic,
                    lead_delay=lead_delay_sample,
                )
                if verified.phase is not None:
                    phase = verified.phase
                now_t = verified.now_t
                center_nudges_done = verified.center_nudges_done
                speed_wait_logged = verified.speed_wait_logged
                rechecked = verified.rechecked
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
                if verified.response is not None:
                    response = verified.response
                if verified.ret is not None:
                    ret = verified.ret
                if verified.action == "break":
                    loop_exit = verified.loop_exit
                    break
                if verified.action == "continue":
                    continue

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
                    detect_reticle=_detect_reticle,
                    move_fn=relative_camera,
                )
                if direct_res.center_nudge_used:
                    center_nudges_done += 1
                if isinstance(direct_res, _DirectHitConfirmed):
                    loop_exit = direct_res.exit_state
                    break
                continue

            # Refresh visible open-water fish shadows & estimate 2D swimming velocity on static camera.
            # Cache ocean_mask once on the locked aiming camera (~3x faster loop) and mask out the
            # active cast reticle itself so its glowing ring/halo on dark night water is never
            # self-detected as a moving fish shadow.
            if not rechecked:
                ret_exclude = (float(ret.cx), float(ret.cy)) if ret.state in ("hit", "miss") else None
                all_fishes = _scan_fish(frame, ret_exclude, _phase_first_live_snap(phase))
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

            if not clamp_recorded:
                clamp_outcome = _update_clamp_state(phase, ret, servo, runtime=runtime)
                if isinstance(clamp_outcome, _ExitNeedCancelPull):
                    loop_exit = clamp_outcome
                    break
                phase = clamp_outcome

            lead_delay_sample = lead_delay_sampler.observe(
                task_time.monotonic() - lead_frame_started_at,
                source=FIXED_LEAD_DELAY_SOURCE,
            )
            adaptive_lead, adaptive_active, speed_blocked = _resolve_adaptive_steering_lead(
                phase, verify_fish_before_release=verify_fish_before_release,
                adaptive_enabled=adaptive_enabled, speed_range=speed_range,
                active_tracker=active_tracker, now_t=now_t,
                runtime=runtime, lead_delay=lead_delay_sample,
            )
            if not prediction_after_first_verification:
                # Keep adaptive micro-probe suppression, but do not move the
                # reticle ahead of the fish before the first verification.
                adaptive_lead = (0.0, 0.0)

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
            if trace_approach:
                response = _CastResponse(task_time.monotonic() + _CAST_RESPONSE_TIMEOUT_S, near=near_correction)
            settling = step_outcome.direct
            runtime.sleep(_CAST_DIRECT_SETTLE_S if settling else _CAST_AIM_STEP_SETTLE_S)

        if loop_exit is None:
            if runtime.stopped:
                loop_exit = _ExitUserStopped(frame=evidence.last_frame)
            else:
                best = evidence.best_ring_diag
                runtime.log(
                    f"闭环瞄准超时未触发实线命中（最佳 cov={best[0]:.2f}, tr={best[1]}, ib={best[2]}），取消本次抛竿。",
                    detail=True,
                )
                loop_exit = _ExitNeedCancelPull(
                    reason="timeout",
                    abort_triggered=False,
                    target=_phase_target(phase),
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
                detect_reticle=_detect_reticle,
                move_fn=relative_camera,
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
    finally:
        set_left_hold(adapter, False, allow_background=False)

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
            monotonic_fn=task_time.monotonic,
        )

    return evidence.build_result(
        plan.kind,
        plan.frame,
        cancel_reason=None,
        target=plan.target,
        clear_target_source=plan.clear_target_source,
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
        # over the previous side's live gain or pending sample.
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
    timeout_s: float = 4.5,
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
) -> AimResult:
    """Production entry for the independent cast-aim path.

    ``session_tracker`` must be a fresh new-entry tracker shared across casts of
    this action.  Passing the legacy tracker is not supported.  The entry never
    writes the legacy flick cache.
    """
    active_tracker = session_tracker if session_tracker is not None else CoastalAdaptiveTracker()
    viewport = getattr(runtime, "frame_viewport", None)
    content_size = getattr(viewport, "content_size", None)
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
    base_needs_local = base_state.needs_local if base_state is not None else None
    cache_adapter = (
        _CastAimFlickAdapter(view_store, view_sector, needs_local=base_needs_local)
        if view_store is not None and view_sector is not None
        else _CastAimFlickAdapter(base_store, persist=False, needs_local=base_needs_local)
        if base_store is not None
        else None
    )
    view_state = view_store.load_state() if view_store is not None else None
    if (
        view_store is not None
        and view_state is not None
        and view_state.complete
        and view_sector is not None
    ):
        state = (
            replace(
                view_state,
                needs_local=view_state.needs_local and base_needs_local,
            )
            if base_needs_local is not None
            else view_state
        )
        state_store = view_store
        runtime.log(
            f"独立瞄准按鱼影方向加载 {VIEW_SECTOR_LABELS_ZH[view_sector]} 侧的自学习倍率。",
            detail=True,
        )
    else:
        state = base_state
        state_store = base_store
    builtin_points: tuple[LocalGainPoint, ...] = ()
    if base_store is not None:
        cache_key = cache_adapter.key if cache_adapter is not None else None
        if active_tracker.aim_cache_key != cache_key:
            active_tracker.reset_reticle_gain()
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
                builtin_points = builtin_local_gain_points(calibration_mode, content_size)
                runtime.log(
                    "当前没有可用的实测抛竿标定，独立瞄准先使用内置默认标定表；"
                    "实际抛竿的反馈会继续更新倍率。",
                )
        elif active_tracker.reticle_gain is None:
            seed = state_store.load_seed() if state_store is not None else None
            if seed is not None:
                active_tracker.record_reticle_gain(
                    seed.x,
                    seed.y,
                    observed=(seed.observed_x, seed.observed_y),
                    max_gain=CAST_AIM_GAIN_MAX,
                )
                runtime.log(f"独立瞄准已加载{seed.source}倍率：{active_tracker.reticle_gain}。", detail=True)
    local_query: Callable[[float, float], tuple[float, float] | None] | None = None
    if base_store is not None and state is not None and state.complete and state.needs_local:
        local_table = CastAimLocalGainTable(
            calibration_mode,
            base_store.content_size,
            path=base_store.path.with_name(f"local-{base_store.path.name}"),
        )
        if local_table.load():
            local_query = local_table.query
            runtime.log("独立瞄准已加载局部增益表。", detail=True)
    local_allowed = state is None or not state.complete or state.needs_local
    if local_query is None and not builtin_points and local_allowed:
        builtin_points = builtin_local_gain_points(calibration_mode, content_size)
    if local_query is None and builtin_points:
        local_query = lambda x, y: query_local_points(builtin_points, x, y)
    reach_map: CastAimReachMap | None = None
    if content_size is not None:
        with_reach = CastAimReachStore(calibration_mode, content_size).load()
        reach_map = with_reach or default_reach(calibration_mode, content_size)
    planner = CastAimPathPlanner(reach_map) if reach_map is not None and reach_map.valid else None
    active_tracker.start_aim_session(cache_adapter, guarded_learning=True)
    active_tracker.clear_release_attempt()
    active_tracker.begin_cast_learning()
    result: AimResult | None = None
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
            planner=planner,
            adaptive_predict=adaptive_predict,
            horizontal_scale=horizontal_scale,
        )
    finally:
        if active_tracker.has_active_trial:
            if result is None:
                active_tracker.abort_aim_session()
            else:
                active_tracker.finish_flick(runtime, result, max_gain=CAST_AIM_GAIN_MAX)
    return result
