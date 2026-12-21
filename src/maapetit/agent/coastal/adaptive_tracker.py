"""Coastal fishing adaptive tracker."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
import math
import statistics
from types import MappingProxyType
from typing import TYPE_CHECKING, Literal, cast

import numpy as np

from maapetit.agent.adaptive_flick import AdaptiveProfile
from maapetit.agent.img_types import Frame
from maapetit.agent.pond_patrol import PondPatrol
from maapetit.agent.pond_response import PondResponse
from maapetit.agent.cast_aim_calibration import CAST_AIM_GAIN_MAX, AimGainCache, AimGainCacheKey
from maapetit.agent.cast_aim_prediction import (
    AuditSink,
    MovingSpeedRange,
    MovingSpeedStore,
    SpeedBand,
    format_learning_audit,
)
from maapetit.agent.flick_calibration import (
    ADAPTIVE_GAIN_MAX,
    FlickCalibration,
    FlickModel,
    FlickObservation,
    FlickTrial,
    MotionContext,
    PondMotion,
    plan_z,
)

from .models import FishShadow, ADAPTIVE_FISH_BRANCHES, AimResult
from .cast_settings import (
    CAST_AIM_GUARDED_GAIN_TOLERANCE,
    CAST_AIM_GUARDED_MIN_SAMPLES,
    CAST_AIM_GUARDED_SPREAD_TOLERANCE,
    CAST_AIM_LEAD_TRANSITION_S,
    _CAST_MOVING_SPEED,
    _CAST_SPEED_SHOCK_MIN_DELTA_PX_S,
    _CAST_SPEED_SHOCK_RATIO,
    _CAST_SPEED_SHOCK_MAX_GAP_S,
)

if TYPE_CHECKING:
    from maapetit.agent.protocols import RuntimeProtocol

# Bounded continuous reticle-gain updates used by the independent cast entry.
CAST_AIM_CONTINUOUS_GAIN_WEIGHT = 0.35
CAST_AIM_CONTINUOUS_GAIN_MAX_STEP_RATIO = 0.08
CAST_AIM_CONTINUOUS_GAIN_OUTLIER_RATIO = 2.0


@dataclass(frozen=True)
class _CalibBaseline:
    """Coupled ocean-lighting baseline `(v, rb)` used to decay stale sensitivity biases."""

    v: float
    rb: float


@dataclass(frozen=True)
class _ReticleGain:
    """Coupled mouse-delta -> 1280x720 reticle-pixel gain persisted across casts."""

    x: float
    y: float


@dataclass(frozen=True)
class _VerifyRejectStreak:
    """Consecutive multi-angle verification rejections attributed to a single branch."""

    source: str
    count: int


@dataclass
class _OceanEmaState:
    """Internal cross-frame ocean appearance EMA and static-confirmed anchor envelope."""

    confirmed_frames: int = 0
    ema_b: float = 0.0
    ema_g: float = 0.0
    ema_r: float = 0.0
    ema_v: float = 0.0
    ema_s: float = 0.0
    ema_bg: float = 0.0
    ema_rb: float = 0.0
    ema_b_std: float = 10.0
    ema_g_std: float = 10.0
    ema_r_std: float = 10.0
    ema_v_std: float = 10.0
    ema_bg_std: float = 8.0
    ema_rb_std: float = 10.0
    anchor_v: float = 0.0
    anchor_bg: float = 0.0
    anchor_rb: float = 0.0
    fallback_streak: int = 0
    lost_frames: int = 0
    ema_rescues: int = 0
    last_ocean_mode: str = "init"


@dataclass
class _IndependentGainTrial:
    """Independent cast-aim provisional gains (kept separate from FlickModel)."""

    previous_candidates: dict[int, list[float]]
    values: list[float | None] = field(default_factory=lambda: [None, None])
    corrections: int = 0
    rejected: str = ""

    def motion(self, *, direct: bool, probing: bool, retry: bool) -> None:
        if not direct:
            self.corrections += 1
        if retry:
            self.rejected = "限幅重试"
        elif probing:
            self.rejected = "微扫探测"
        elif self.corrections > 3 and not self.rejected:
            self.rejected = "多次纠偏"


class _IndependentGainHistory:
    """Bounded per-axis history used only by the independent cast entry."""

    def __init__(self, seed: tuple[float | None, float | None] = (None, None)) -> None:
        self.samples: list[list[float]] = [[] if value is None else [value] for value in seed]

    def accept(self, axis: int, value: float, current: float) -> float:
        window = self.samples[axis]
        window.append(value)
        del window[:-5]
        if len(window) == 1:
            return value
        ordered = sorted(window)
        middle = len(ordered) // 2
        med = ordered[middle] if len(ordered) % 2 else (ordered[middle - 1] + ordered[middle]) / 2.0
        weight = 0.25 if len(window) >= 4 else 0.5
        delta = (med - current) * weight
        limit = current * 0.08
        return round(current + max(-limit, min(limit, delta)), 4)


class CoastalAdaptiveTracker:
    """Session-scoped online adaptation complementing static coastal optical rules.

    Two strictly bounded closed-loop mechanisms:
    1. **Cross-frame EMA ocean appearance tracking**: Learns the calm interior color
       statistics (BGR, V, B-G, R-B and robust MAD spreads) from statically confirmed
       deep-ocean frames. Only activates as a transitional fallback when all static
       tiers collapse (`area < 20000`), while preserving hard physical rejections
       against glowing blue/pink surf foam, saturated red sand, green reefs/grass,
       and beige inland plazas, and staying bounded within an anchor drift envelope.
    2. **Reticle `hit / miss` closed-loop per-branch sensitivity**: Scales contrast
       thresholds per detection branch within tight safety bounds (`[0.78, 1.35]`,
       `[0.85, 1.35]` for `"gold"`) without ever loosening geometric, hue, surf, or
       shore-attachment guards:
       - Confirmed `on_target_miss` (reticle stayed dashed on candidate) tightens ONLY
         the offending branch and reels back any over-relaxed dry-spell probe.
       - Confirmed `hit_cast` (solid reticle on real fish) gently relaxes prior
         penalties and retains a working loosened probe under dim/low-contrast scenes.
       - Prolonged zero-candidate patrol over confirmed deep ocean gently lowers
         contrast thresholds step-by-step to recover faint fish shadows.
       - Significant lighting transitions automatically decay stale branch biases
         halfway back toward neutral `1.0`.
    """

    MIN_CONFIRM_FRAMES = 3
    MIN_SCALE = 0.78
    GOLD_MIN_SCALE = 0.85
    MAX_SCALE = 1.35

    def __init__(self, *, global_scale: float = 1.0) -> None:
        self._ocean = _OceanEmaState()
        self._global_scale: float = float(max(self.MIN_SCALE, min(self.MAX_SCALE, global_scale)))
        self._branch_bias: dict[str, float] = {b: 1.0 for b in ADAPTIVE_FISH_BRANCHES}
        self._hit_count: int = 0
        self._false_positive_count: int = 0
        self.px_per_deg: float | None = None
        self._verify_reject: _VerifyRejectStreak | None = None
        self._last_activity_at: float | None = None
        self._last_relax_at: float | None = None
        self._calib_baseline: _CalibBaseline | None = None
        self._reticle_gain: _ReticleGain | None = None
        self._reticle_samples: tuple[int, int] = (0, 0)
        self.adaptive_profile: AdaptiveProfile | None = None
        self._flick_cache: AimGainCache | FlickCalibration | None = None
        self._flick_trial: FlickTrial | _IndependentGainTrial | None = None
        self.pond_patrol: PondPatrol | None = None
        self._aim_log_label = "甩狙"
        self._independent_gain_history = _IndependentGainHistory()
        # Independent cast-aim only: each accepted observation is persisted
        # immediately by the continuous learner.
        self._guarded_learning = False
        # Retain at most two recent correction candidates per axis across casts.
        self._correction_gain: dict[int, list[float]] = {}
        self._flick_model = FlickModel()
        self._flick_mode: str | None = None
        self._flick_overshoots = 0
        # Per-action screen-speed range and optional range-derived lead.
        self.moving_speed_range = MovingSpeedRange()
        self._speed_store: MovingSpeedStore | None = None
        # Last state known to be on disk for the attached speed store.  Cast
        # learning mutates the range in memory and flushes only the delta.
        self._speed_saved_state: dict[str, object] | None = None
        # Per-frame continuous gain observations stay in memory until the cast
        # end.  The pending cache retains the latest observed-axis flags so the
        # final atomic write preserves the legacy cache payload semantics.
        self._pending_gain_cache: AimGainCache | None = None
        self._pending_gain_observed: tuple[bool, bool] = (False, False)
        # If the active cache is replaced without a cast boundary, keep the old
        # pending payload (with the gain it ended on) for the next safe flush.
        self._deferred_gain_flushes: list[
            tuple[AimGainCache, tuple[bool, bool], tuple[float, float]]
        ] = []
        self._last_release_attempt: tuple[float, float, SpeedBand] | None = None
        # Per-cast learning gates.  Turns/losses mark the whole trial dirty so
        # speed, lead-maximum, delayed-lead and gain learning all skip it.
        self._speed_learning_clean = True
        self._speed_learning_reason = ""
        self._speed_mutation_detected = False
        self._lead_probe_snapshot: tuple[float, float] | None = None
        self._lead_probe_attempted = False
        self._lead_probe_in_progress = False
        self._lead_probe_completed = False
        self._release_was_moving = False
        self._release_observation_required = False
        self._release_observation_done = False
        self._adaptive_band_prev: SpeedBand = "unknown"
        self._adaptive_speed_prev: float | None = None
        self._adaptive_speed_prev_at = 0.0
        self._lead_transition_until = 0.0
        self._diag_runtime: RuntimeProtocol | None = None
        self._learning_audit: AuditSink | None = None
        self._audit_content_size: tuple[int, int] | None = None
        self._gain_skip_audit_prev: tuple[object, ...] | None = None

    def start_pond_patrol(self) -> PondPatrol:
        self.pond_patrol = PondPatrol(_CAST_MOVING_SPEED)
        return self.pond_patrol

    def begin_flick(
        self,
        runtime: RuntimeProtocol,
        mode: Literal["coastal", "pond"],
        *,
        pond_motion: bool | None = None,
    ) -> None:
        """Load once per capture geometry, after the first real screenshot."""
        self.bind_diagnostic_runtime(runtime)
        # Flush leftovers from a legacy/direct caller before switching caches.
        self.flush_pending_learning()
        viewport = getattr(runtime, "frame_viewport", None)
        key = (mode, *viewport.content_size) if viewport is not None else None
        self._audit_content_size = (
            (int(viewport.content_size[0]), int(viewport.content_size[1]))
            if viewport is not None and getattr(viewport, "content_size", None) is not None
            else None
        )
        self._aim_log_label = "甩狙"
        self._guarded_learning = False
        # The legacy flick path never calls begin_cast_learning(); reset its
        # quality gate here so one dirty cast cannot disable gain learning for
        # every later flick cast.
        self._speed_learning_clean = True
        self._speed_learning_reason = ""
        self._speed_mutation_detected = False
        current_flick = isinstance(self._flick_cache, FlickCalibration)
        current_key = self._flick_cache.key if current_flick and self._flick_cache is not None else None
        reloaded = False
        flick_load = "kept"
        if (
            mode != self._flick_mode
            or key != current_key
            or (key is not None and not current_flick)
        ):
            self._flick_mode = mode
            if self.pond_patrol is not None:
                self.pond_patrol.response = PondResponse()
            self._flick_cache = FlickCalibration(key) if key is not None else None
            saved = self._flick_cache.load() if self._flick_cache else None
            self._flick_model = saved or FlickModel()
            self._flick_overshoots = 0
            self._correction_gain.clear()
            self._independent_gain_history = _IndependentGainHistory((None, None))
            reloaded = True
            flick_load = "loaded" if saved is not None else ("default" if self._flick_cache is not None else "no_key")
        self._flick_trial = self._flick_model.snapshot()
        use_pond_motion = (mode == "pond") if pond_motion is None else bool(pond_motion)
        if use_pond_motion:
            self._flick_trial.pond_motion = PondMotion(
                device=self.pond_patrol.response if self.pond_patrol is not None else None,
            )
        self._sync_range_audit_sink()
        self._audit_learning(
            "gain_cache",
            act="begin",
            mode=mode,
            label=self._aim_log_label,
            cache_key=self._cache_key_text(key),
            reloaded=reloaded,
            flick_load=flick_load,
            pond_motion=use_pond_motion,
            guarded=self._guarded_learning,
            content_size=list(self._audit_content_size) if self._audit_content_size is not None else [],
        )

    def finish_flick(
        self,
        runtime: RuntimeProtocol,
        result: AimResult,
        *,
        max_gain: float = 10.0,
    ) -> None:
        """Finish the cast and flush all deferred learning at this boundary."""
        self.bind_diagnostic_runtime(runtime)
        try:
            self._finish_flick_impl(runtime, result, max_gain=max_gain)
        finally:
            self.flush_pending_learning()

    def _finish_guarded_learning(
        self,
        runtime: RuntimeProtocol,
        trial: _IndependentGainTrial,
        cache: AimGainCache | None,
        before: tuple[float, float],
        samples: tuple[float | None, float | None],
        observed: tuple[bool, bool],
        *,
        outcome: str = "",
        cast_reason: str = "",
        resolution_changed: bool = False,
    ) -> None:
        """Finish a continuous guarded session without a second approval gate.

        Each valid observation is applied in memory by
        :meth:`record_reticle_gain` and flushed once atomically at cast end;
        this end-of-session line summarizes the result.  A cancelled/dirty cast
        never discards an observation that was actually measured, and no
        per-cast correction count or clean flag gates the update.
        """
        label = self._aim_log_label
        cache_key = cache.key if cache is not None else None
        x, y = samples
        if x is None and y is None:
            runtime.log(
                f"{label}自学习结算：reason=no_valid_observation, source=servo, "
                f"key={self._cache_key_text(cache_key)}, outcome={outcome or 'unknown'}, "
                f"cast_state={cast_reason or 'clean'}, "
                f"resolution_changed={resolution_changed}, "
                f"本竿纠偏 {trial.corrections} 次，"
                f"保留已保存稳定倍率 {before}。",
                detail=True,
            )
            self._audit_learning(
                "gain_cache", act="finish", result="skipped", source="guarded",
                outcome=outcome or "unknown", reason="no_valid_observation",
                cast_state=cast_reason or "clean",
                resolution_changed=resolution_changed,
                gain=list(before), observed=list(observed),
                corrections=trial.corrections,
                cache_key=self._cache_key_text(cache_key),
            )
            return
        self.diag_log(
            f"{label}自学习结算：reason=continuous_updates, source=servo, "
            f"key={self._cache_key_text(cache_key)}, outcome={outcome or 'unknown'}, "
            f"cast_state={cast_reason or 'clean'}, "
            f"resolution_changed={resolution_changed}, "
            f"observed=({observed[0]},{observed[1]}), "
            f"稳定倍率={before}, 本竿纠偏 {trial.corrections} 次；"
            f"继续学习的有效观测已保留，竿末统一落盘。"
        )
        self._audit_learning(
            "gain_cache", act="finish", result="completed", source="guarded",
            outcome=outcome or "unknown", reason="continuous_updates",
            cast_state=cast_reason or "clean",
            resolution_changed=resolution_changed,
            gain=list(self.reticle_gain or before),
            observed=list(observed), samples=list(self._reticle_samples),
            corrections=trial.corrections,
            cache_key=self._cache_key_text(cache_key),
        )

    def start_aim_session(
        self,
        cache: AimGainCache | None = None,
        *,
        guarded_learning: bool = False,
    ) -> None:
        """Start a per-cast session with an optional independent cache adapter.

        This is the public extension point for the independent cast entry.  It
        keeps the trial/history/correction state on the tracker instead of
        letting callers assemble private fields.
        """
        self.flush_pending_learning()
        if isinstance(self._flick_trial, _IndependentGainTrial):
            self._correction_gain = self._flick_trial.previous_candidates
        self._aim_log_label = "独立标定"
        self._guarded_learning = bool(guarded_learning)
        old_key = self._flick_cache.key if self._flick_cache is not None else None
        new_key = cache.key if cache is not None else None
        self._flick_cache = cache
        if cache is None or new_key != old_key:
            self._independent_gain_history = _IndependentGainHistory(
                self.reticle_gain or (None, None)
            )
        self._flick_trial = _IndependentGainTrial({k: v.copy() for k, v in self._correction_gain.items()})
        self._audit_learning(
            "gain_cache", act="aim_session",
            guarded=self._guarded_learning,
            cache_key=self._cache_key_text(new_key),
            key_changed=new_key != old_key,
            cache_none=cache is None,
            label=self._aim_log_label,
            gain=list(self.reticle_gain) if self.reticle_gain is not None else None,
        )

    def abort_aim_session(self) -> None:
        """Discard an unfinished cast trial without publishing its gains.

        Every valid observation was already persisted by the continuous
        learner, so aborting only drops the per-cast trial bookkeeping.
        """
        self.flush_pending_learning()
        self._flick_trial = None

    @property
    def has_active_trial(self) -> bool:
        return self._flick_trial is not None

    @property
    def aim_cache_key(self) -> AimGainCacheKey | None:
        return self._flick_cache.key if self._flick_cache is not None else None

    def reset_reticle_gain(
        self, *, new_key: AimGainCacheKey | None = None
    ) -> None:
        """Drop gains learned for a previous calibration geometry/mode.

        ``new_key`` is retained for call-site compatibility. Continuous
        observations are already persisted, so there is no pending evidence to
        archive or restore here.
        """
        self.flush_pending_learning()
        self._reticle_gain = None
        self._flick_trial = None
        self._guarded_learning = False
        self._reticle_samples = (0, 0)
        self._independent_gain_history = _IndependentGainHistory((None, None))
        self._correction_gain.clear()
        self._flick_overshoots = 0
        self.moving_speed_range = MovingSpeedRange()
        self._sync_range_audit_sink()
        store = self._speed_store
        self._audit_learning(
            "gain_cache", act="reset", reason="reticle_gain_reset",
            new_key=self._cache_key_text(new_key),
            sector=store.sector if store is not None and store.sector else "none",
        )
        self._speed_store = None
        self._speed_saved_state = None
        self._last_release_attempt = None
        self._speed_learning_clean = True
        self._speed_learning_reason = ""
        self._speed_mutation_detected = False
        self._lead_probe_snapshot = None
        self._lead_probe_attempted = False
        self._lead_probe_in_progress = False
        self._lead_probe_completed = False
        self._release_was_moving = False
        self._release_observation_required = False
        self._release_observation_done = False
        self._adaptive_band_prev = "unknown"
        self._adaptive_speed_prev = None
        self._adaptive_speed_prev_at = 0.0
        self._lead_transition_until = 0.0

    def begin_cast_learning(self) -> None:
        """Reset per-cast quality gates and snapshot the lead ceiling."""
        self._speed_learning_clean = True
        self._speed_learning_reason = ""
        self._speed_mutation_detected = False
        self._lead_probe_snapshot = (
            self.moving_speed_range.lead_max_px,
            self.moving_speed_range.lead_boundary_px,
        )
        self._lead_probe_attempted = False
        self._lead_probe_in_progress = False
        self._lead_probe_completed = False
        self._release_was_moving = False
        self._release_observation_required = False
        self._release_observation_done = False
        self._adaptive_band_prev = "unknown"
        self._adaptive_speed_prev = None
        self._adaptive_speed_prev_at = 0.0
        self._lead_transition_until = 0.0
        store = self._speed_store
        speed_range = self.moving_speed_range
        self._audit_learning(
            "speed", act="begin", clean=self._speed_learning_clean,
            sector=store.sector if store is not None and store.sector else "none",
            lead_snapshot=list(self._lead_probe_snapshot) if self._lead_probe_snapshot is not None else None,
            lead_max=speed_range.lead_max_px,
            lead_boundary=speed_range.lead_boundary_px,
            direct=speed_range.direct_max_speed_px_s,
            predict=speed_range.predict_ceiling_px_s,
            lead_known=speed_range.lead_max_known,
        )

    @property
    def cast_learning_clean(self) -> bool:
        return self._speed_learning_clean

    @property
    def cast_learning_reason(self) -> str:
        return self._speed_learning_reason

    @property
    def speed_mutation_detected(self) -> bool:
        return self._speed_mutation_detected

    def mark_cast_dirty(self, reason: str) -> None:
        if not self._speed_learning_clean:
            return
        self._speed_learning_clean = False
        self._speed_learning_reason = reason
        store = self._speed_store
        sector = store.sector if store is not None and store.sector else "none"
        speed_range = self.moving_speed_range
        self.diag_log(
            "移动抛竿学习标记：clean→dirty，"
            f"reason={reason}, sector={sector}, "
            f"direct_max={speed_range.direct_max_speed_px_s:.1f}, "
            f"predict_ceiling={speed_range.predict_ceiling_px_s:.1f}, "
            f"lead_max={speed_range.lead_max_px:.1f}。"
        )
        self._audit_learning(
            "speed", act="dirty", reason=reason, sector=sector,
            clean=False, state=speed_range._audit_state(),
        )

    def mark_cast_unknown(self, reason: str = "目标不清晰") -> None:
        self.mark_cast_dirty(reason)

    @property
    def lead_probe_attempted(self) -> bool:
        return self._lead_probe_attempted

    @property
    def lead_probe_in_progress(self) -> bool:
        return self._lead_probe_in_progress

    @property
    def lead_probe_completed(self) -> bool:
        return self._lead_probe_completed

    def begin_lead_probe(self) -> None:
        self._lead_probe_attempted = True
        self._lead_probe_in_progress = True
        self._lead_probe_completed = False
        self._audit_learning(
            "lead", act="begin", clean=self._speed_learning_clean,
            lead_max=self.moving_speed_range.lead_max_px,
            lead_boundary=self.moving_speed_range.lead_boundary_px,
            lead_known=self.moving_speed_range.lead_max_known,
            snapshot=list(self._lead_probe_snapshot) if self._lead_probe_snapshot is not None else None,
        )

    def complete_lead_probe(self, boundary_px: float) -> None:
        before_max = self.moving_speed_range.lead_max_px
        before_boundary = self.moving_speed_range.lead_boundary_px
        self._lead_probe_in_progress = False
        self._lead_probe_completed = True
        applied = boundary_px > 0.0
        if applied:
            self.moving_speed_range.apply_probed_lead_max(boundary_px)
        else:
            self.mark_cast_unknown("提前量探测未锁定")
        self._audit_learning(
            "lead", act="complete", boundary_px=boundary_px, applied=applied,
            before_lead_max=before_max, before_lead_boundary=before_boundary,
            after_lead_max=self.moving_speed_range.lead_max_px,
            after_lead_boundary=self.moving_speed_range.lead_boundary_px,
            lead_known=self.moving_speed_range.lead_max_known,
            clean=self._speed_learning_clean,
            reason=self._speed_learning_reason or "none",
        )

    @property
    def release_was_moving(self) -> bool:
        return self._release_was_moving

    @property
    def release_observation_required(self) -> bool:
        return self._release_observation_required

    @property
    def release_observation_done(self) -> bool:
        return self._release_observation_done

    def mark_release_observation_done(self) -> None:
        self._release_observation_done = True
        self._audit_learning(
            "speed", act="observe_done",
            clean=self._speed_learning_clean,
            reason=self._speed_learning_reason or "none",
        )

    def note_adaptive_band(self, band: SpeedBand, now: float) -> None:
        """Track band transitions so slowdown can briefly use half lead."""
        previous = self._adaptive_band_prev
        if (
            band == "predict"
            and self._adaptive_band_prev == "follow"
            and self.moving_speed_range.lead_max_known
        ):
            self._lead_transition_until = now + CAST_AIM_LEAD_TRANSITION_S
        elif band != "predict":
            self._lead_transition_until = 0.0
        self._adaptive_band_prev = band
        if band != previous:
            speed_range = self.moving_speed_range
            self._audit_learning(
                "speed", act="band", previous=previous, band=band, now=now,
                lead_max=speed_range.lead_max_px,
                lead_boundary=speed_range.lead_boundary_px,
                lead_max_known=speed_range.lead_max_known,
                direct=speed_range.direct_max_speed_px_s,
                predict=speed_range.predict_max_speed_px_s,
                predict_ceiling=speed_range.predict_ceiling_px_s,
                transition_until=self._lead_transition_until,
                lead_scale=self.adaptive_lead_scale(now),
            )

    def note_adaptive_speed(self, speed: float, now: float) -> None:
        """Invalidate a cast when the fish's releasable speed jumps abruptly."""
        if not math.isfinite(speed) or speed <= 0.0:
            # Zero/non-finite here means the tracker currently has no usable
            # velocity estimate, not that the fish truly stopped.  Keep the
            # previous baseline instead of turning the next frame into a
            # bogus speed shock.
            return
        previous = self._adaptive_speed_prev
        previous_at = self._adaptive_speed_prev_at
        self._adaptive_speed_prev = speed
        self._adaptive_speed_prev_at = now
        if (
            not self._speed_learning_clean
            or previous is None
            or not math.isfinite(previous)
            or previous <= 0.0
        ):
            return
        speed_limit = self.moving_speed_range.predict_ceiling_px_s
        if (
            now - previous_at > _CAST_SPEED_SHOCK_MAX_GAP_S
            or previous > speed_limit + 1e-6
            or speed > speed_limit + 1e-6
        ):
            return
        delta = abs(speed - previous)
        threshold = max(
            _CAST_SPEED_SHOCK_MIN_DELTA_PX_S,
            _CAST_SPEED_SHOCK_RATIO * previous,
        )
        if delta >= threshold:
            self._speed_mutation_detected = True
            self._audit_learning(
                "speed", act="speed_shock", speed=speed, previous=previous,
                delta=delta, threshold=threshold, limit=speed_limit,
                gap_s=now - previous_at, now=now,
            )
            self.mark_cast_dirty("鱼影速度突变")

    def adaptive_lead_scale(self, now: float) -> float:
        return 0.5 if now < self._lead_transition_until else 1.0

    def finish_cast_learning(
        self, runtime: RuntimeProtocol, result: AimResult | None
    ) -> None:
        """Commit a clean probed ceiling, otherwise restore the old one."""
        snapshot = self._lead_probe_snapshot
        self._lead_probe_snapshot = None
        self._lead_probe_in_progress = False
        if snapshot is None:
            return
        clean_hit = (
            result is not None
            and result.status == "hit_cast"
            and self._speed_learning_clean
        )
        if (
            (self._lead_probe_completed or self._release_observation_required)
            and clean_hit
            and not self._release_observation_done
        ):
            self.mark_cast_unknown("释放后目标未确认")
            clean_hit = False
        if self._lead_probe_completed:
            reason = self._speed_learning_reason or (
                result.cancel_reason if result is not None else ""
            ) or "目标不清晰"
            if clean_hit:
                saved = self.flush_moving_speed()
                saved_text = (
                    "none" if saved is None else ("true" if saved else "false")
                )
                runtime.log(
                    "移动抛竿提前量已校准：实线稳定边界 "
                    f"{self.moving_speed_range.lead_boundary_px:.0f}px，"
                    f"最大使用提前量 {self.moving_speed_range.lead_max_px:.1f}px"
                    f"（cache_saved={saved_text}）。",
                    detail=True,
                )
                self._audit_learning(
                    "speed", act="finish", result="calibrated", saved=saved,
                    clean_hit=True, lead_probe_completed=True,
                    release_observation_required=self._release_observation_required,
                    release_observation_done=self._release_observation_done,
                    snapshot=list(snapshot),
                    lead_max=self.moving_speed_range.lead_max_px,
                    lead_boundary=self.moving_speed_range.lead_boundary_px,
                    state=self.moving_speed_range._audit_state(),
                    outcome=result.status if result is not None else "none",
                    reason=reason,
                )
            else:
                self.moving_speed_range.restore_lead_state(snapshot[0], snapshot[1])
                saved = self.flush_moving_speed()
                if not runtime.stopped:
                    saved_text = (
                        "none" if saved is None else ("true" if saved else "false")
                    )
                    runtime.log(
                        f"移动抛竿提前量未判定为干净校准：{reason}；"
                        f"连续观测按既有回退规则处理，"
                        f"cache_saved={saved_text}。",
                        detail=True,
                    )
                self._audit_learning(
                    "speed", act="finish", result="rolled_back", saved=saved,
                    clean_hit=False, lead_probe_completed=True,
                    release_observation_required=self._release_observation_required,
                    release_observation_done=self._release_observation_done,
                    snapshot=list(snapshot),
                    lead_max=self.moving_speed_range.lead_max_px,
                    lead_boundary=self.moving_speed_range.lead_boundary_px,
                    state=self.moving_speed_range._audit_state(),
                    outcome=result.status if result is not None else "none",
                    cancel_reason=result.cancel_reason if result is not None else "",
                    reason=reason,
                )

    def attach_moving_speed_store(self, store: MovingSpeedStore) -> bool:
        """Bind a per-view speed store once and load its two learned tiers."""
        if self._speed_store is not None and self._speed_store.path == store.path:
            return False
        if self._speed_store is not None:
            self.flush_moving_speed()
        self._speed_store = store
        self.moving_speed_range = store.load_or_default()
        self._speed_saved_state = self.moving_speed_range.to_dict()
        self._sync_range_audit_sink()
        speed_range = self.moving_speed_range
        if self._learning_audit is not None:
            audit_path = getattr(store, "path", None)
            self._audit_learning(
                "speed", act="cache", op="load",
                result=store.last_load_state or "unknown",
                sector=store.sector or "none",
                path=None if audit_path is None else str(audit_path),
                mode=store.mode, content_size=list(store.content_size),
                state=speed_range._audit_state(),
            )
        return True

    def save_moving_speed(self) -> bool:
        if self._speed_store is None:
            return False
        return self.flush_moving_speed() is not False

    def note_release_attempt(
        self, vx: float, vy: float, band: SpeedBand, *, observe: bool = False
    ) -> None:
        # Never fabricate a zero/missing measurement as a speed sample.
        speed = math.hypot(vx, vy)
        valid = (
            band in ("direct", "predict")
            and math.isfinite(speed)
            and speed > 0.0
        )
        if not valid:
            self._audit_learning(
                "speed", act="attempt", result="ignored",
                reason=(
                    "invalid_band"
                    if band not in ("direct", "predict")
                    else "invalid_speed"
                ),
                band=band, vx=vx, vy=vy, speed=speed, observe=observe,
                clean=self._speed_learning_clean,
                dirty_reason=self._speed_learning_reason or "none",
            )
            return
        self._last_release_attempt = (vx, vy, band)
        self._release_was_moving = True
        self._release_observation_required = self._release_observation_required or observe
        speed_range = self.moving_speed_range
        self._audit_learning(
            "speed", act="attempt", result="accepted", band=band,
            vx=vx, vy=vy, speed=speed, observe=observe,
            observe_required=self._release_observation_required,
            clean=self._speed_learning_clean,
            dirty_reason=self._speed_learning_reason or "none",
            sector=(
                self._speed_store.sector
                if self._speed_store is not None and self._speed_store.sector
                else "none"
            ),
            direct=speed_range.direct_max_speed_px_s,
            predict_ceiling=speed_range.predict_ceiling_px_s,
            predict_max=speed_range.predict_max_speed_px_s,
            lead_max=speed_range.lead_max_px,
            lead_boundary=speed_range.lead_boundary_px,
        )

    def clear_release_attempt(self) -> None:
        self._last_release_attempt = None

    def confirm_cast_caught(self) -> float | None:
        """Continuously score a real catch from the stored release attempt.

        Every real catch with a measured speed contributes a small weighted
        upward step.  A dirty cast is down-weighted at half confidence rather
        than being rejected, so the sample is still logged and learnable.

        Returns the threshold that moved: the direct tier when it changed,
        otherwise the predictive ceiling, or ``None`` when neither moved.
        """
        attempt = self._last_release_attempt
        self._last_release_attempt = None
        if attempt is None:
            self.diag_log(
                "移动抛竿速度学习：catch 未评分，reason=no_release_attempt。"
            )
            self._audit_learning(
                "speed", act="result", outcome="catch",
                reason="no_release_attempt", clean=self._speed_learning_clean,
                dirty_reason=self._speed_learning_reason or "none",
            )
            return None
        vx, vy, band = attempt
        speed = math.hypot(vx, vy)
        speed_range = self.moving_speed_range
        clean = self._speed_learning_clean
        dirty_reason = self._speed_learning_reason or "none"
        confidence = 1.0 if clean else 0.5
        before_state = speed_range.to_dict()
        pending_before = self._speed_saved_state != before_state
        before = (speed_range.direct_max_speed_px_s, speed_range.predict_ceiling_px_s)
        before_counts = (
            speed_range.direct_accepted,
            speed_range.predict_accepted,
            speed_range.direct_escapes,
            speed_range.predict_escapes,
            speed_range.direct_updates,
            speed_range.predict_updates,
        )
        speed_range.record_caught(
            vx, vy, band=band, lead_enabled=True, confidence=confidence
        )
        after = (speed_range.direct_max_speed_px_s, speed_range.predict_ceiling_px_s)
        updated = abs(after[0] - before[0]) > 1e-6 or abs(after[1] - before[1]) > 1e-6
        state_changed = speed_range.to_dict() != before_state
        persisted: bool | None = None
        if state_changed or pending_before:
            persisted = self.flush_moving_speed()
        persisted_text = "none" if persisted is None else ("true" if persisted else "false")
        if not math.isfinite(speed) or speed <= 0.0:
            reason = "invalid_speed"
        elif updated:
            reason = "updated"
        elif speed_range.at_learning_ceiling(band):
            reason = "ceiling_cap"
        else:
            reason = "no_threshold_change"
        self.diag_log(
            "移动抛竿速度学习：catch 评分，"
            f"reason={reason}, "
            f"direct_old={before[0]:.1f}, direct_new={after[0]:.1f}, "
            f"predict_old={before[1]:.1f}, predict_new={after[1]:.1f}, "
            f"accepted={before_counts[0]}->{speed_range.direct_accepted}/"
            f"{before_counts[1]}->{speed_range.predict_accepted}, "
            f"escapes={before_counts[2]}->{speed_range.direct_escapes}/"
            f"{before_counts[3]}->{speed_range.predict_escapes}, "
            f"updates={before_counts[4]}->{speed_range.direct_updates}/"
            f"{before_counts[5]}->{speed_range.predict_updates}, "
            f"confidence={confidence:.2f}, clean={'true' if clean else 'false'}, "
            f"dirty_reason={dirty_reason}, "
            f"cache_saved={persisted_text}, "
            f"{self.speed_learning_diag(speed, band, updated=updated)}。"
        )
        self._audit_learning(
            "speed", act="result", outcome="catch", reason=reason,
            band=band, vx=vx, vy=vy, speed=speed,
            confidence=confidence, clean=clean, dirty_reason=dirty_reason,
            updated=updated, cache_saved=persisted,
            direct_old=before[0], direct_new=after[0],
            predict_old=before[1], predict_new=after[1],
            state=speed_range._audit_state(),
        )
        if not updated:
            return None
        if abs(after[0] - before[0]) > 1e-6:
            return after[0]
        return after[1]

    def confirm_cast_miss(
        self, *, confirmed_detected: bool = False
    ) -> tuple[float, float, bool] | None:
        """Continuously score a real cast failure from the stored attempt.

        Score only a speed-attributable failure with a measured speed: a
        positively detected escape, or a pre-bite landing miss.  Positive
        detection scores at full confidence; unconfirmed failures and dirty
        casts are down-weighted instead of being dropped.  Callers must not
        report wait, bite or post-bite reel failures here; a missing
        measurement still never fabricates a speed.
        """
        attempt = self._last_release_attempt
        self._last_release_attempt = None
        if attempt is None:
            self.diag_log(
                "移动抛竿速度学习：miss 未评分，reason=no_release_attempt。"
            )
            self._audit_learning(
                "speed", act="result", outcome="miss",
                reason="no_release_attempt", clean=self._speed_learning_clean,
                dirty_reason=self._speed_learning_reason or "none",
            )
            return None
        vx, vy, band = attempt
        speed = math.hypot(vx, vy)
        speed_range = self.moving_speed_range
        clean = self._speed_learning_clean
        dirty_reason = self._speed_learning_reason or "none"
        confidence = (1.0 if confirmed_detected else 0.5) * (1.0 if clean else 0.5)
        before_state = speed_range.to_dict()
        pending_before = self._speed_saved_state != before_state
        before = (
            speed_range.direct_max_speed_px_s,
            speed_range.predict_max_speed_px_s,
            speed_range.predict_ceiling_px_s,
        )
        before_counts = (
            speed_range.direct_accepted,
            speed_range.predict_accepted,
            speed_range.direct_escapes,
            speed_range.predict_escapes,
            speed_range.direct_updates,
            speed_range.predict_updates,
        )
        before_failures = (
            len(speed_range.direct_failure_speeds),
            len(speed_range.predict_failure_speeds),
        )
        changed = speed_range.tighten(
            vx, vy, band=band, lead_enabled=True, confidence=confidence
        )
        after = (
            speed_range.direct_max_speed_px_s,
            speed_range.predict_max_speed_px_s,
            speed_range.predict_ceiling_px_s,
        )
        updated = changed or abs(after[0] - before[0]) > 1e-6 or abs(after[2] - before[2]) > 1e-6
        state_changed = speed_range.to_dict() != before_state
        persisted: bool | None = None
        if state_changed or pending_before:
            persisted = self.flush_moving_speed()
        persisted_text = "none" if persisted is None else ("true" if persisted else "false")
        if not math.isfinite(speed) or speed <= 0.0:
            reason = "invalid_speed"
        elif updated:
            reason = "tightened"
        elif speed_range.at_learning_floor(band):
            reason = "floor_cap"
        else:
            reason = "no_threshold_change"
        self.diag_log(
            "移动抛竿速度学习：miss 评分，"
            f"reason={reason}, "
            f"confirmed_detected={'true' if confirmed_detected else 'false'}, "
            f"confidence={confidence:.2f}, clean={'true' if clean else 'false'}, "
            f"dirty_reason={dirty_reason}, cache_saved={persisted_text}, "
            f"direct_old={before[0]:.1f}, direct_new={after[0]:.1f}, "
            f"predict_old={before[2]:.1f}, predict_new={after[2]:.1f}, "
            f"predict_mirror_old={before[1]:.1f}, predict_mirror_new={after[1]:.1f}, "
            f"direct_failures={before_failures[0]}->{len(speed_range.direct_failure_speeds)}, "
            f"predict_failures={before_failures[1]}->{len(speed_range.predict_failure_speeds)}, "
            f"accepted={before_counts[0]}->{speed_range.direct_accepted}/"
            f"{before_counts[1]}->{speed_range.predict_accepted}, "
            f"escapes={before_counts[2]}->{speed_range.direct_escapes}/"
            f"{before_counts[3]}->{speed_range.predict_escapes}, "
            f"updates={before_counts[4]}->{speed_range.direct_updates}/"
            f"{before_counts[5]}->{speed_range.predict_updates}, "
            f"{self.speed_learning_diag(speed, band, updated=updated)}。"
        )
        self._audit_learning(
            "speed", act="result", outcome="miss", reason=reason,
            band=band, vx=vx, vy=vy, speed=speed, changed=changed,
            confirmed_detected=confirmed_detected,
            confidence=confidence, clean=clean, dirty_reason=dirty_reason,
            updated=updated, cache_saved=persisted,
            direct_old=before[0], direct_new=after[0],
            predict_old=before[2], predict_new=after[2],
            predict_mirror_old=before[1], predict_mirror_new=after[1],
            direct_failures=len(speed_range.direct_failure_speeds),
            predict_failures=len(speed_range.predict_failure_speeds),
            state=speed_range._audit_state(),
        )
        return before[0], before[1], changed

    def aim_trial_motion(self, *, direct: bool, probing: bool, retry: bool) -> None:
        if isinstance(self._flick_trial, _IndependentGainTrial):
            self._flick_trial.motion(direct=direct, probing=probing, retry=retry)

    def aim_trial_reject(self, reason: str) -> None:
        if isinstance(self._flick_trial, _IndependentGainTrial):
            self._flick_trial.rejected = reason

    def direct_confidence(self, ex: float, ey: float) -> int:
        """An unobserved minor axis must not throttle an otherwise calibrated cast."""
        trial = self._flick_trial
        sx, sy = (
            (trial.confidence(0), trial.confidence(1))
            if isinstance(trial, FlickTrial)
            else self._reticle_samples
        )
        significant = max(6.0, 0.2 * max(abs(ex), abs(ey)))
        return min(sx if abs(ex) >= significant else 2, sy if abs(ey) >= significant else 2)

    def direct_fraction(self, ex: float, ey: float) -> float:
        confidence = self.direct_confidence(ex, ey)
        if confidence == 0:
            return 0.78
        return 0.84 if confidence == 1 else 1.0

    def confirm_correction_gain(self, axis: int, observed: float) -> float | None:
        """Pair similar corrections on the same axis, even across casts."""
        samples = self._correction_gain.setdefault(axis, [])
        for previous in reversed(samples):
            if abs(observed - previous) <= 0.18 * min(observed, previous):
                samples.clear()
                return min(previous, observed)
        samples.append(observed)
        del samples[:-2]
        return None

    def axis_calibrated(self, axis: int) -> bool:
        return self._reticle_samples[axis] > 0

    def clear_correction_gain(self, axis: int) -> None:
        self._correction_gain.pop(axis, None)

    def record_flick_result(self, *, overshot: bool) -> None:
        self._flick_overshoots = self._flick_overshoots + 1 if overshot else 0

    @property
    def flick_overran(self) -> bool:
        return self._flick_overshoots > 0

    def allow_flick(self) -> bool:
        """After two consecutive overshoots, use a segmented approach for one cast."""
        if self._flick_overshoots < 2:
            return True
        self._flick_overshoots = 0
        return False

    @property
    def ocean_ready(self) -> bool:
        return self._ocean.confirmed_frames >= self.MIN_CONFIRM_FRAMES

    @property
    def ema_v(self) -> float:
        return self._ocean.ema_v

    @property
    def fallback_streak(self) -> int:
        return self._ocean.fallback_streak

    @property
    def last_ocean_mode(self) -> str:
        return self._ocean.last_ocean_mode

    @property
    def global_scale(self) -> float:
        return self._global_scale

    @property
    def branch_bias(self) -> Mapping[str, float]:
        return MappingProxyType(self._branch_bias)

    @property
    def hit_count(self) -> int:
        return self._hit_count

    @property
    def false_positive_count(self) -> int:
        return self._false_positive_count

    @property
    def verify_reject_streak(self) -> int:
        return self._verify_reject.count if self._verify_reject is not None else 0

    @property
    def reticle_gain(self) -> tuple[float, float] | None:
        gain = self._reticle_gain
        return (gain.x, gain.y) if gain is not None else None

    def record_reticle_gain(
        self,
        gain_x: float,
        gain_y: float,
        *,
        observed: tuple[bool, bool] = (True, True),
        max_gain: float = 10.0,
        source: str = "record",
        skip_reasons: tuple[str | None, str | None] = (None, None),
    ) -> None:
        """Update bounded horizontal/vertical reticle gain across casts.

        During an independent guarded cast every valid observation takes a
        bounded EMA step in memory; the dirty cache is flushed atomically at
        cast end. Cast outcome and per-cast sample-agreement gates no longer
        decide whether it is kept.
        """
        ceiling = max(0.5, float(max_gain))
        if self.guarded_learning_active:
            self._apply_continuous_gain(
                (
                    float(gain_x) if observed[0] else None,
                    float(gain_y) if observed[1] else None,
                ),
                observed,
                max_gain=ceiling,
                source=source,
                skip_reasons=skip_reasons,
            )
            return
        gain = _ReticleGain(
            x=round(max(0.5, min(ceiling, float(gain_x))), 4),
            y=round(max(0.5, min(ceiling, float(gain_y))), 4),
        )
        if isinstance(self._flick_trial, _IndependentGainTrial):
            if observed[0]:
                self._flick_trial.values[0] = gain.x
            if observed[1]:
                self._flick_trial.values[1] = gain.y
            self._audit_learning(
                "gain_observe", act="record", result="staged", source=source,
                reason="independent_trial", gain_x=gain.x, gain_y=gain.y,
                observed=list(observed), skip_x=skip_reasons[0], skip_y=skip_reasons[1],
                key=self._cache_key_text(
                    self._flick_cache.key if self._flick_cache is not None else None
                ),
            )
            return
        if isinstance(self._flick_trial, FlickTrial):
            self._audit_learning(
                "gain_observe", act="record", result="ignored", source=source,
                reason="flick_trial", gain_x=gain.x, gain_y=gain.y,
                observed=list(observed), skip_x=skip_reasons[0], skip_y=skip_reasons[1],
            )
            return
        x, y = self._reticle_samples
        self._reticle_samples = (min(2, x + int(observed[0])), min(2, y + int(observed[1])))
        self._reticle_gain = gain
        self._audit_learning(
            "gain_observe", act="record", result="updated", source=source,
            reason="legacy", gain_x=gain.x, gain_y=gain.y,
            observed=list(observed), skip_x=skip_reasons[0], skip_y=skip_reasons[1],
            samples=list(self._reticle_samples),
            key=self._cache_key_text(
                self._flick_cache.key if self._flick_cache is not None else None
            ),
        )

    def observe_ai_ocean(self, *, has_ocean: bool) -> None:
        """Record the active AI segmentation ocean mode."""
        self._ocean.last_ocean_mode = "ai_seg" if has_ocean else "ai_lost"

    @staticmethod
    def _robust_stats(arr: Frame) -> tuple[float, float]:
        med = float(np.median(arr))
        mad = float(np.median(np.abs(arr - med)))
        return med, max(3.0, 1.4826 * mad)

    def _decay_biases_on_lighting_shift(self) -> None:
        ocean = self._ocean
        baseline = self._calib_baseline
        if baseline is None:
            self._calib_baseline = _CalibBaseline(v=ocean.ema_v, rb=ocean.ema_rb)
            return
        if abs(ocean.ema_v - baseline.v) >= 18.0 or abs(ocean.ema_rb - baseline.rb) >= 24.0:
            self._global_scale = round(1.0 + 0.5 * (self._global_scale - 1.0), 4)
            for name in list(self._branch_bias):
                self._branch_bias[name] = round(1.0 + 0.5 * (self._branch_bias[name] - 1.0), 4)
            self._calib_baseline = _CalibBaseline(v=ocean.ema_v, rb=ocean.ema_rb)

    def observe_static_ocean(
        self,
        b: Frame,
        g: Frame,
        r: Frame,
        ss: Frame,
        vv: Frame,
        ocean_mask: Frame,
    ) -> None:
        """Update ocean EMA and reset anchor from a statically confirmed ocean mask."""
        mask_s = ocean_mask[::8, ::8] > 0
        if int(np.count_nonzero(mask_s)) < 300:
            return
        bs = b[::8, ::8][mask_s]
        gs = g[::8, ::8][mask_s]
        rs = r[::8, ::8][mask_s]
        ss_s = ss[::8, ::8][mask_s].astype(np.float32)
        vs = vv[::8, ::8][mask_s].astype(np.float32)
        bgs = bs - gs
        rbs = rs - bs

        med_v, std_v = self._robust_stats(vs)
        if std_v > 32.0:
            return
        med_b, std_b = self._robust_stats(bs)
        med_g, std_g = self._robust_stats(gs)
        med_r, std_r = self._robust_stats(rs)
        med_s = float(np.median(ss_s))
        med_bg, std_bg = self._robust_stats(bgs)
        med_rb, std_rb = self._robust_stats(rbs)

        ocean = self._ocean
        alpha = 1.0 if ocean.confirmed_frames == 0 else max(0.35, 1.0 / float(ocean.confirmed_frames + 1))
        ocean.ema_b = (1.0 - alpha) * ocean.ema_b + alpha * med_b
        ocean.ema_g = (1.0 - alpha) * ocean.ema_g + alpha * med_g
        ocean.ema_r = (1.0 - alpha) * ocean.ema_r + alpha * med_r
        ocean.ema_v = (1.0 - alpha) * ocean.ema_v + alpha * med_v
        ocean.ema_s = (1.0 - alpha) * ocean.ema_s + alpha * med_s
        ocean.ema_bg = (1.0 - alpha) * ocean.ema_bg + alpha * med_bg
        ocean.ema_rb = (1.0 - alpha) * ocean.ema_rb + alpha * med_rb

        ocean.ema_b_std = (1.0 - alpha) * ocean.ema_b_std + alpha * min(24.0, std_b)
        ocean.ema_g_std = (1.0 - alpha) * ocean.ema_g_std + alpha * min(24.0, std_g)
        ocean.ema_r_std = (1.0 - alpha) * ocean.ema_r_std + alpha * min(24.0, std_r)
        ocean.ema_v_std = (1.0 - alpha) * ocean.ema_v_std + alpha * min(24.0, std_v)
        ocean.ema_bg_std = (1.0 - alpha) * ocean.ema_bg_std + alpha * min(18.0, std_bg)
        ocean.ema_rb_std = (1.0 - alpha) * ocean.ema_rb_std + alpha * min(22.0, std_rb)

        ocean.anchor_v = med_v
        ocean.anchor_bg = med_bg
        ocean.anchor_rb = med_rb
        ocean.confirmed_frames += 1
        ocean.fallback_streak = 0
        ocean.lost_frames = 0
        ocean.last_ocean_mode = "static"
        self._decay_biases_on_lighting_shift()

    def observe_ema_ocean(
        self,
        med_b: float,
        med_g: float,
        med_r: float,
        med_v: float,
        med_s: float,
        med_bg: float,
        med_rb: float,
    ) -> None:
        """Gently blend ocean EMA on a validated transitional fallback frame."""
        ocean = self._ocean
        alpha = 0.12
        ocean.ema_b = (1.0 - alpha) * ocean.ema_b + alpha * med_b
        ocean.ema_g = (1.0 - alpha) * ocean.ema_g + alpha * med_g
        ocean.ema_r = (1.0 - alpha) * ocean.ema_r + alpha * med_r
        ocean.ema_v = (1.0 - alpha) * ocean.ema_v + alpha * med_v
        ocean.ema_s = (1.0 - alpha) * ocean.ema_s + alpha * med_s
        ocean.ema_bg = (1.0 - alpha) * ocean.ema_bg + alpha * med_bg
        ocean.ema_rb = (1.0 - alpha) * ocean.ema_rb + alpha * med_rb
        ocean.fallback_streak += 1
        ocean.lost_frames = 0
        ocean.ema_rescues += 1
        ocean.last_ocean_mode = "ema_tracked"
        self._decay_biases_on_lighting_shift()

    def observe_ocean_lost(self) -> None:
        """Record a frame with no valid ocean; reset stale EMA if ocean disappears for long."""
        ocean = self._ocean
        ocean.lost_frames += 1
        ocean.last_ocean_mode = "lost"
        if ocean.lost_frames >= 12:
            ocean.confirmed_frames = 0
            ocean.fallback_streak = 0

    def branch_scale(self, branch: str) -> float:
        """Return effective contrast threshold multiplier for `branch`."""
        raw = self._global_scale * self._branch_bias.get(branch, 1.0)
        lo = self.GOLD_MIN_SCALE if branch == "gold" else self.MIN_SCALE
        return float(max(lo, min(self.MAX_SCALE, raw)))

    def record_patrol_tick(
        self,
        now: float,
        *,
        ocean_ratio: float,
        had_candidates: bool,
    ) -> str | None:
        """Gently relax contrast thresholds after prolonged zero-fish patrol over open ocean."""
        if self._last_activity_at is None:
            self._last_activity_at = now
        if had_candidates or ocean_ratio < 0.06:
            self._last_activity_at = now
            self._last_relax_at = None
            return None
        elapsed = now - self._last_activity_at
        if elapsed < 22.0:
            return None
        if self._last_relax_at is not None and (now - self._last_relax_at) < 14.0:
            return None
        self._last_relax_at = now
        prev = self._global_scale
        changed = False
        if self._global_scale > self.MIN_SCALE + 1e-6:
            self._global_scale = max(self.MIN_SCALE, round(self._global_scale - 0.06, 4))
            changed = True
        for name, bias in list(self._branch_bias.items()):
            if bias > 1.0 + 1e-6:
                self._branch_bias[name] = max(1.0, round(bias - 0.03, 4))
                changed = True
        if changed:
            return (
                f"连续巡逻 {int(elapsed)}s 暂未发现鱼影（海面占比 {ocean_ratio * 100:.0f}%），"
                f"在线自适应微调识鱼灵敏度系数（{prev:.2f} -> {self._global_scale:.2f}）。"
            )
        return None

    def record_verify_result(
        self,
        *,
        verified: bool,
        candidate: FishShadow,
        now: float,
    ) -> str | None:
        """Slightly tighten a branch if multi-angle verification rejects 3 candidates in a row."""
        if verified:
            self._verify_reject = None
            self._last_activity_at = now
            return None
        src = candidate.source
        streak = self._verify_reject
        next_count = streak.count + 1 if streak is not None and streak.source == src else 1
        if next_count < 3:
            self._verify_reject = _VerifyRejectStreak(source=src, count=next_count)
            return None
        self._verify_reject = None
        prev = self.branch_scale(src)
        cur_bias = self._branch_bias.get(src, 1.0)
        self._branch_bias[src] = min(1.30, round(cur_bias + 0.04, 4))
        after = self.branch_scale(src)
        if abs(after - prev) >= 0.01:
            return (
                f"连续 3 次换视角二次确认未命中（疑似水面反光），"
                f"温和收紧 {src} 分支阈值系数（{prev:.2f} -> {after:.2f}）。"
            )
        return None

    def record_aim_outcome(
        self,
        aim_res: AimResult,
        *,
        candidate: FishShadow | None = None,
        now: float,
    ) -> str | None:
        """Update per-branch sensitivity from ground-truth reticle `hit_cast` / `on_target_miss`."""
        notes: list[str] = []
        for r_src in aim_res.rejected_sources:
            self._false_positive_count += 1
            prev_r = self.branch_scale(r_src)
            self._branch_bias[r_src] = min(self.MAX_SCALE, round(self._branch_bias.get(r_src, 1.0) + 0.08, 4))
            after_r = self.branch_scale(r_src)
            if abs(after_r - prev_r) >= 0.01:
                notes.append(f"{r_src}({prev_r:.2f}->{after_r:.2f})")

        src = aim_res.target_source or (candidate.source if candidate is not None else "primary")
        if aim_res.status == "hit_cast":
            self._hit_count += 1
            self._verify_reject = None
            self._last_activity_at = now
            self._last_relax_at = None
            cur_bias = self._branch_bias.get(src, 1.0)
            if cur_bias > 1.0:
                self._branch_bias[src] = max(1.0, round(cur_bias - 0.04, 4))
            if self._global_scale > 1.0:
                self._global_scale = max(1.0, round(self._global_scale - 0.04, 4))
            if notes:
                return f"瞄准过程中剔除误检分支并自动收紧：{', '.join(notes)}。"
            return None

        if aim_res.status == "cancelled" and aim_res.cancel_reason == "on_target_miss":
            self._false_positive_count += 1
            prev = self.branch_scale(src)
            cur_bias = self._branch_bias.get(src, 1.0)
            self._branch_bias[src] = min(self.MAX_SCALE, round(cur_bias + 0.09, 4))
            if self._global_scale < 1.0:
                self._global_scale = min(1.0, round(self._global_scale + 0.05, 4))
            after = self.branch_scale(src)
            if abs(after - prev) >= 0.01:
                return (
                    f"浮标覆盖目标但未亮实心环（确认非真鱼），"
                    f"在线收紧 {src} 分支阈值系数（{prev:.2f} -> {after:.2f}）。"
                )
        return None

    def diagnostic_tag(self) -> str:
        """Compact diagnostic suffix for patrol logs when online adaptation is active."""
        parts: list[str] = []
        if self._ocean.last_ocean_mode == "ema_tracked":
            parts.append(f"EMA海面追踪中(V≈{self._ocean.ema_v:.0f})")
        if abs(self._global_scale - 1.0) >= 0.01:
            parts.append(f"灵敏度系数 {self._global_scale:.2f}")
        if self._hit_count > 0 or self._false_positive_count > 0:
            parts.append(f"闭环命中/误检 {self._hit_count}/{self._false_positive_count}")
        return "，".join(parts)

    def bind_diagnostic_runtime(self, runtime: RuntimeProtocol | None) -> None:
        """Remember the runtime used only for learning diagnostics."""
        self._diag_runtime = runtime
        if self._learning_audit is None:
            self._learning_audit = self._default_learning_audit_sink
        self._sync_range_audit_sink()

    def _default_learning_audit_sink(
        self, event: str, fields: Mapping[str, object]
    ) -> None:
        self.diag_log(format_learning_audit(event, fields))

    def diag_log(self, message: str) -> None:
        """Log one tracker diagnostic when a live runtime is bound."""
        runtime = self._diag_runtime
        if runtime is None or getattr(runtime, "stopped", False):
            return
        runtime.log(message, detail=True)

    def bind_learning_audit(self, sink: AuditSink | None) -> None:
        """Attach/clear the structured learning-audit sink for this tracker."""
        self._learning_audit = sink
        self._sync_range_audit_sink()

    def _sync_range_audit_sink(self) -> None:
        self.moving_speed_range.bind_audit_sink(self._learning_audit_sink_callback)

    def _learning_audit_sink_callback(
        self, event: str, fields: Mapping[str, object]
    ) -> None:
        sink = self._learning_audit
        if sink is None:
            return
        payload: dict[str, object] = {}
        if self._flick_mode:
            payload["mode"] = self._flick_mode
        if self._audit_content_size is not None:
            payload["content_size"] = list(self._audit_content_size)
        payload.update(fields)
        try:
            sink(event, payload)
        except Exception:
            pass

    def _audit_learning(self, event: str, **fields: object) -> None:
        self._learning_audit_sink_callback(event, fields)

    @staticmethod
    def _cache_key_text(key: object) -> str:
        return "none" if key is None else repr(key)

    @property
    def guarded_learning_active(self) -> bool:
        return self._guarded_learning and isinstance(
            self._flick_trial, _IndependentGainTrial
        )

    def note_gain_skip(
        self,
        reasons: tuple[str | None, str | None],
        *,
        source: str,
    ) -> None:
        """Log one invalid/ignored observation for the active cache key."""
        details = [
            f"{'xy'[axis]}={reason}"
            for axis, reason in enumerate(reasons)
            if reason
        ]
        cache_key = self._flick_cache.key if self._flick_cache is not None else None
        self.diag_log(
            f"{self._aim_log_label}自学习未写入："
            f"reason={','.join(details) or 'no_valid_observation'}, "
            f"source={source}, key={self._cache_key_text(cache_key)}, "
            f"samples={self._reticle_samples}。"
        )

    def _audit_gain_skip(
        self,
        skipped: tuple[str | None, str | None],
        observed: tuple[bool, bool],
        source: str,
    ) -> None:
        key = (skipped[0], skipped[1], observed[0], observed[1], source)
        if key == self._gain_skip_audit_prev:
            return
        self._gain_skip_audit_prev = key
        current = self._reticle_gain
        self._audit_learning(
            "gain_observe",
            act="continuous",
            result="skipped",
            source=source,
            observed=list(observed),
            skipped_x=skipped[0],
            skipped_y=skipped[1],
            gain_x=current.x if current is not None else None,
            gain_y=current.y if current is not None else None,
            samples=list(self._reticle_samples),
            reason=skipped[0] or skipped[1] or "no_observed_axis",
            key=self._cache_key_text(
                self._flick_cache.key if self._flick_cache is not None else None
            ),
        )

    def _apply_continuous_gain(
        self,
        samples: tuple[float | None, float | None],
        observed: tuple[bool, bool],
        *,
        max_gain: float,
        source: str,
        skip_reasons: tuple[str | None, str | None] = (None, None),
    ) -> None:
        """Apply one bounded EMA step per observed axis in memory.

        Disk persistence is deferred to the cast-end flush so the servo loop
        never performs an atomic cache write between frames.
        """
        ceiling = max(0.5, float(max_gain))
        current = self._reticle_gain
        before = (
            current.x if current is not None else 3.2,
            current.y if current is not None else 3.2,
        )
        after = [before[0], before[1]]
        changed = [False, False]
        skipped = [skip_reasons[0], skip_reasons[1]]
        save_observed = [False, False]
        for axis in (0, 1):
            if not observed[axis]:
                continue
            sample = samples[axis]
            if sample is None:
                skipped[axis] = skipped[axis] or "no_sample"
                continue
            if (
                not math.isfinite(sample)
                or sample < 0.5
                or sample > ceiling
            ):
                skipped[axis] = "axis_out_of_range"
                continue
            base = float(before[axis])
            if not math.isfinite(base) or base <= 0.0:
                skipped[axis] = "invalid_baseline"
                continue
            ratio = float(sample) / base
            outlier = CAST_AIM_CONTINUOUS_GAIN_OUTLIER_RATIO
            if not math.isfinite(ratio) or ratio < 1.0 / outlier or ratio > outlier:
                skipped[axis] = "outlier_ratio"
                continue
            delta = (float(sample) - base) * CAST_AIM_CONTINUOUS_GAIN_WEIGHT
            max_step = base * CAST_AIM_CONTINUOUS_GAIN_MAX_STEP_RATIO
            delta = max(-max_step, min(max_step, delta))
            proposed = round(max(0.5, min(ceiling, base + delta)), 4)
            if abs(proposed - base) < 0.00005:
                skipped[axis] = "no_change"
                save_observed[axis] = True
                continue
            after[axis] = proposed
            changed[axis] = True
            save_observed[axis] = True

        if not changed[0] and not changed[1]:
            if any(skipped) or observed[0] or observed[1]:
                self.note_gain_skip((skipped[0], skipped[1]), source=source)
                self._audit_gain_skip((skipped[0], skipped[1]), observed, source)
            return

        self._reticle_gain = _ReticleGain(
            x=round(float(after[0]), 4),
            y=round(float(after[1]), 4),
        )
        old_samples = self._reticle_samples
        self._reticle_samples = (
            min(1_000_000, old_samples[0] + int(changed[0])),
            min(1_000_000, old_samples[1] + int(changed[1])),
        )
        self._independent_gain_history = _IndependentGainHistory(
            (self._reticle_gain.x, self._reticle_gain.y)
        )
        trial = self._flick_trial
        if isinstance(trial, _IndependentGainTrial):
            trial.values[0] = self._reticle_gain.x
            trial.values[1] = self._reticle_gain.y

        cache = cast(AimGainCache | None, self._flick_cache)
        resolution_changed = False
        if cache is not None:
            # Never queue gains measured under a different capture geometry:
            # the cache key belongs to the resolution the session started with.
            # `finish_flick` reports the resolution change separately.
            viewport = getattr(self._diag_runtime, "frame_viewport", None)
            if viewport is None or viewport.content_size != cache.key[1:3]:
                resolution_changed = True
            else:
                previous_cache = self._pending_gain_cache
                if previous_cache is not None and previous_cache is not cache:
                    self._queue_pending_gain_cache()
                if self._pending_gain_cache is cache:
                    self._pending_gain_observed = (
                        self._pending_gain_observed[0] or save_observed[0],
                        self._pending_gain_observed[1] or save_observed[1],
                    )
                else:
                    self._pending_gain_cache = cache
                    self._pending_gain_observed = (
                        save_observed[0],
                        save_observed[1],
                    )
        cache_key = cache.key if cache is not None else None
        parts: list[str] = []
        for axis in (0, 1):
            name = "xy"[axis]
            if changed[axis]:
                parts.append(
                    f"{name}:{before[axis]:.4f}→{after[axis]:.4f}"
                    f"(sample={float(samples[axis] or 0.0):.4f})"  # type: ignore[arg-type]
                )
            elif skipped[axis]:
                parts.append(f"{name}:skipped({skipped[axis]})")
        if cache is None:
            reason = "ema_update_memory_only"
        elif resolution_changed:
            reason = "resolution_changed"
        else:
            reason = "ema_update"
        cache_saved = None if cache is None or resolution_changed else False
        deferred = cache is not None and not resolution_changed
        self.diag_log(
            f"{self._aim_log_label}自学习更新："
            f"source={source}, key={self._cache_key_text(cache_key)}, "
            f"{', '.join(parts)}, "
            f"samples=({self._reticle_samples[0]},{self._reticle_samples[1]}), "
            f"reason={reason}, cache_saved={cache_saved}, deferred={deferred}。"
        )
        self._gain_skip_audit_prev = None
        self._audit_learning(
            "gain_observe",
            act="continuous",
            result="updated",
            source=source,
            observed=list(observed),
            changed=list(changed),
            sample_x=samples[0],
            sample_y=samples[1],
            before_x=before[0],
            before_y=before[1],
            after_x=after[0],
            after_y=after[1],
            skipped_x=skipped[0],
            skipped_y=skipped[1],
            samples=list(self._reticle_samples),
            reason=reason,
            cached=cache is not None,
            resolution_changed=resolution_changed,
            deferred=deferred,
            key=self._cache_key_text(cache_key),
        )

    def _queue_pending_gain_cache(self) -> None:
        """Defer an active cache payload when the cache changes mid-cast."""
        cache = self._pending_gain_cache
        if cache is None:
            return
        gain = self.reticle_gain or (3.2, 3.2)
        observed = self._pending_gain_observed
        for index, (queued, queued_observed, _queued_gain) in enumerate(
            self._deferred_gain_flushes
        ):
            if queued is cache:
                self._deferred_gain_flushes[index] = (
                    queued,
                    (
                        queued_observed[0] or observed[0],
                        queued_observed[1] or observed[1],
                    ),
                    (gain[0], gain[1]),
                )
                break
        else:
            self._deferred_gain_flushes.append(
                (cache, observed, (gain[0], gain[1]))
            )
        self._pending_gain_cache = None
        self._pending_gain_observed = (False, False)

    def _persist_pending_gain_payload(
        self,
        cache: AimGainCache,
        observed: tuple[bool, bool],
        gain: tuple[float, float],
    ) -> tuple[bool, bool]:
        """Write one pending gain payload; return ``(persisted, accepted)``."""
        viewport = getattr(self._diag_runtime, "frame_viewport", None)
        if viewport is None or viewport.content_size != cache.key[1:3]:
            self.diag_log(
                f"{self._aim_log_label}自学习收尾落盘："
                f"key={self._cache_key_text(cache.key)}, "
                "reason=resolution_changed, cache_saved=False。"
            )
            # Accepted as dropped: a cache from another capture geometry must
            # never be written, and retrying cannot make it valid.
            return False, True
        accepted = False
        try:
            accepted = bool(cache.save(gain, observed))
        except (OSError, ValueError):
            accepted = False
        persistent = accepted and bool(getattr(cache, "persist", True))
        self.diag_log(
            f"{self._aim_log_label}自学习收尾落盘："
            f"key={self._cache_key_text(cache.key)}, "
            f"observed=({observed[0]},{observed[1]}), "
            f"gain=({gain[0]:.4f},{gain[1]:.4f}), "
            f"cache_saved={persistent}。"
        )
        return persistent, accepted

    def flush_pending_gain_cache(self) -> bool | None:
        """Atomically persist all deferred continuous-gain observations.

        Returns ``None`` when nothing is pending, ``True`` when at least one
        persistent cache was written, and ``False`` when a write failed or the
        payload was memory-only.  Failed payloads stay queued for a later retry.
        """
        queued = self._deferred_gain_flushes
        self._deferred_gain_flushes = []
        active = self._pending_gain_cache
        active_observed = self._pending_gain_observed
        active_gain = self.reticle_gain or (3.2, 3.2)
        if not queued and active is None:
            self._pending_gain_observed = (False, False)
            return None
        retry: list[
            tuple[AimGainCache, tuple[bool, bool], tuple[float, float]]
        ] = []
        persisted_any = False
        failed_any = False
        for cache, observed, gain in queued:
            persistent, accepted = self._persist_pending_gain_payload(
                cache, observed, gain
            )
            if accepted:
                persisted_any = persisted_any or persistent
            else:
                failed_any = True
                retry.append((cache, observed, gain))
        if active is not None:
            persistent, accepted = self._persist_pending_gain_payload(
                active, active_observed, (active_gain[0], active_gain[1])
            )
            if accepted:
                persisted_any = persisted_any or persistent
                self._pending_gain_cache = None
                self._pending_gain_observed = (False, False)
            else:
                failed_any = True
        if retry:
            self._deferred_gain_flushes = retry + self._deferred_gain_flushes
        if failed_any:
            return False
        return persisted_any

    def flush_pending_learning(self) -> None:
        """Flush all dirty cast-learning state at a safe cast boundary."""
        try:
            self.flush_pending_gain_cache()
        finally:
            self.flush_moving_speed()

    def speed_learning_diag(
        self,
        speed: float,
        band: SpeedBand,
        *,
        updated: bool | None = None,
    ) -> str:
        """Render speed-learning inputs and counters for one diagnostic line."""
        speed_range = self.moving_speed_range
        store = self._speed_store
        sector = store.sector if store is not None and store.sector else "none"
        fields = (
            f"sector={sector}, band={band}, speed_px_s={speed:.1f}, "
            f"direct_max={speed_range.direct_max_speed_px_s:.1f}, "
            f"predict_max={speed_range.predict_max_speed_px_s:.1f}, "
            f"predict_ceiling={speed_range.predict_ceiling_px_s:.1f}, "
            f"direct_floor={speed_range.direct_floor_px_s:.1f}, "
            f"predict_floor={speed_range.predict_floor_px_s:.1f}, "
            f"lead_max={speed_range.lead_max_px:.1f}, "
            f"direct_near={speed_range.direct_near_successes}, "
            f"predict_near={speed_range.predict_near_successes}, "
            f"direct_escapes={speed_range.direct_escapes}, "
            f"predict_escapes={speed_range.predict_escapes}, "
            f"direct_updates={speed_range.direct_updates}, "
            f"predict_updates={speed_range.predict_updates}, "
            f"direct_failures={len(speed_range.direct_failure_speeds)}, "
            f"predict_failures={len(speed_range.predict_failure_speeds)}, "
            f"direct_accepted={speed_range.direct_accepted}, "
            f"predict_accepted={speed_range.predict_accepted}"
        )
        if updated is not None:
            fields += f", updated={'true' if updated else 'false'}"
        return fields

    def _finish_flick_impl(
        self,
        runtime: RuntimeProtocol,
        result: AimResult,
        *,
        max_gain: float = 10.0,
    ) -> None:
        trial, self._flick_trial = self._flick_trial, None
        if trial is None:
            return
        if runtime.stopped:
            return
        cache = self._flick_cache
        viewport = getattr(runtime, "frame_viewport", None)
        if isinstance(trial, _IndependentGainTrial):
            gain_cache = cast(AimGainCache | None, cache)
            reason = trial.rejected
            if not self._speed_learning_clean:
                reason = reason or self._speed_learning_reason or "鱼影掉头或目标不清晰"
            resolution_changed = gain_cache is not None and (
                viewport is None or viewport.content_size != gain_cache.key[1:3]
            )
            x, y = trial.values
            if self._guarded_learning:
                self._finish_guarded_learning(
                    runtime,
                    trial,
                    gain_cache,
                    self.reticle_gain or (3.2, 3.2),
                    (x, y),
                    (x is not None, y is not None),
                    outcome=result.status,
                    cast_reason=reason or "",
                    resolution_changed=resolution_changed,
                )
                return
            if resolution_changed:
                reason = "分辨率改变"
            if result.status != "hit_cast" or reason:
                self._correction_gain = trial.previous_candidates
                self._audit_learning(
                    "gain_cache", act="finish", result="skipped", source="independent",
                    outcome=result.status,
                    reason=result.cancel_reason or reason or result.status,
                    resolution_changed=resolution_changed, guarded=False,
                    gain=list(self.reticle_gain or (3.2, 3.2)),
                    corrections=trial.corrections,
                    cache_key=self._cache_key_text(gain_cache),
                )
                if not runtime.stopped:
                    runtime.log(
                        f"{self._aim_log_label}跳过学习（{result.cancel_reason or reason or result.status}），"
                        f"保留稳定倍率 {self.reticle_gain or (3.2, 3.2)}。", detail=True,
                    )
                return
            if x is None and y is None:
                runtime.log(
                    f"{self._aim_log_label}自学习跳过：reason=no_valid_observation, "
                    f"本竿纠偏 {trial.corrections} 次，x/y 均无有效增益样本，"
                    f"保留稳定倍率 {self.reticle_gain or (3.2, 3.2)}。",
                    detail=True,
                )
                self._audit_learning(
                    "gain_cache", act="finish", result="skipped", source="independent",
                    outcome=result.status, reason="no_valid_observation",
                    resolution_changed=resolution_changed, guarded=False,
                    gain=list(self.reticle_gain or (3.2, 3.2)),
                    corrections=trial.corrections,
                    cache_key=self._cache_key_text(gain_cache),
                )
                return
            before = self.reticle_gain or (3.2, 3.2)
            observed = (x is not None, y is not None)
            stable = (
                self._independent_gain_history.accept(0, x, before[0]) if x is not None else before[0],
                self._independent_gain_history.accept(1, y, before[1]) if y is not None else before[1],
            )
            self.record_reticle_gain(*stable, observed=observed, max_gain=max_gain)
            runtime.log(f"{self._aim_log_label}稳定倍率：{before} → {stable}，本竿纠偏 {trial.corrections} 次。", detail=True)
            save_ok: bool | None = None
            if gain_cache is not None:
                save_ok = bool(gain_cache.save(stable, observed))
                if not save_ok:
                    runtime.log(
                        f"{self._aim_log_label}倍率缓存写入失败，本次任务继续使用内存校准。",
                        detail=True,
                    )
            self._audit_learning(
                "gain_cache", act="finish", result="completed", source="independent",
                outcome=result.status, before=list(before),
                gain=list(self.reticle_gain or stable), stable=list(stable),
                observed=list(observed), corrections=trial.corrections,
                cache_key=self._cache_key_text(gain_cache), cache_saved=save_ok,
            )
            return
        if not isinstance(trial, FlickTrial):
            return
        flick_cache = cast(FlickCalibration | None, cache)
        if flick_cache is not None and (
            viewport is None or viewport.content_size != flick_cache.key[1:]
        ):
            runtime.log("甩狙跳过学习：分辨率改变。", detail=True)
            self._audit_learning(
                "gain_cache", act="finish", result="skipped", source="flick",
                outcome=result.status, reason="resolution_changed",
                cache_key=self._cache_key_text(flick_cache.key),
            )
            return
        if not self._speed_learning_clean:
            runtime.log(
                f"甩狙跳过学习（{self._speed_learning_reason or '鱼影掉头或目标不清晰'}），"
                "保留当前倍率。",
                detail=True,
            )
            self._audit_learning(
                "gain_cache", act="finish", result="skipped", source="flick",
                outcome=result.status,
                reason=self._speed_learning_reason or "鱼影掉头或目标不清晰",
                cache_key=self._cache_key_text(flick_cache.key if flick_cache is not None else None),
            )
            return
        success = result.status == "hit_cast"
        reports = self._flick_model.commit(trial, success)
        cache_saved: bool | None = None
        if reports:
            runtime.log(f"甩狙结算 {result.status}：{' '.join(reports)}", detail=True)
            if success and flick_cache is not None:
                cache_saved = bool(flick_cache.save(self._flick_model))
                if not cache_saved:
                    runtime.log("甩狙倍率缓存写入失败，本次任务继续使用内存校准。", detail=True)
        self._audit_learning(
            "gain_cache", act="finish", result="committed" if reports else "no_change",
            source="flick", outcome=result.status, success=success,
            reports=list(reports), cache_saved=cache_saved,
            cache_key=self._cache_key_text(flick_cache.key if flick_cache is not None else None),
        )

    def flush_moving_speed(self) -> bool | None:
        """Atomically persist changed speed/lead learning, skipping clean state."""
        store = self._speed_store
        if store is None:
            return None
        state = self.moving_speed_range.to_dict()
        if self._speed_saved_state == state:
            return None
        saved = bool(store.save(self.moving_speed_range))
        if saved:
            self._speed_saved_state = state
        self.diag_log(
            "移动抛竿速度学习收尾落盘："
            f"sector={store.sector or 'none'}, cache_saved={saved}。"
        )
        if self._learning_audit is not None:
            audit_path = getattr(store, "path", None)
            self._audit_learning(
                "speed", act="cache", op="flush", saved=saved,
                sector=store.sector or "none",
                path=None if audit_path is None else str(audit_path),
                state=self.moving_speed_range._audit_state(),
            )
        return saved

    @property
    def has_release_attempt(self) -> bool:
        return self._last_release_attempt is not None
