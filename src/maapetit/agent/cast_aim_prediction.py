"""Learned apparent-speed bands for casting at moving fish.

The measured value is the fish shadow's apparent speed in screen pixels, not
its real swimming speed, water depth or a game stat.  Two ceilings are learned
from cast outcomes:

* ``direct_max_speed_px_s`` (<=): the reticle may be released directly without
  any screen-space lead;
* ``predict_max_speed_px_s`` (<=, and only when the separate lead switch is on):
  the reticle may lead the target by a bounded amount derived from the range;
* faster than both (or the switch is off): keep aiming/following the shadow at
  its current position and wait until a fresh measurement slows down.

Failures tighten the ceiling of the band that was actually used and catches
can raise it again, both by a small weighted step from every real outcome with
a measured speed.  There is no sample-count or near-boundary gate: slow or
dirty observations simply contribute less.  The optional multi-frame lead is
therefore bounded by the learned range instead of being applied to every
moving shadow.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass, field
from itertools import count
import json
import math
from pathlib import Path
import time as wall_time
from typing import Literal, cast
from uuid import uuid4

from maapetit.agent.cast_aim_defaults import (
    DEFAULT_SPEED_CEILINGS,
    SPEED_DIRECT_CEILING_RATIO,
    SPEED_DIRECT_FLOOR_RATIO,
    SPEED_HARD_FLOOR_PX_S,
    SPEED_MIN_PREDICT_GAP_PX_S,
    default_speed_ceilings,
    default_speed_floors,
)

# _TrackedFish discards single-frame velocity samples above 220 px/s.
INITIAL_DIRECT_SPEED_MAX_PX_S, INITIAL_SPEED_MAX_PX_S = DEFAULT_SPEED_CEILINGS
SPEED_HARD_MAX_PX_S = 220.0
MIN_SPEED_RANGE_PX_S = SPEED_HARD_FLOOR_PX_S
# Continuous speed learning: every real outcome with a measured speed applies
# a small weighted step.  There is no sample-count or near-boundary gate; a
# slow observation contributes less through the weight power instead of being
# rejected, and the per-sample step is bounded so one dirty sample cannot
# collapse a threshold.
SPEED_CONTINUOUS_CATCH_STEP_PX_S = 2.0
SPEED_CONTINUOUS_MISS_STEP_PX_S = 2.0
SPEED_CONTINUOUS_WEIGHT_POWER = 4.0
# Keep the three most recent failure speeds for diagnostics and old-cache
# compatibility only; threshold updates no longer wait for this list to fill.
SPEED_RECENT_SAMPLE_LIMIT = 3
MAX_LEAD_S = 0.36
MAX_LEAD_PX = 46.0
# Continuous lead learning keeps a short rolling record of real probed
# solid-lock boundaries.  The legacy cache fields stay authoritative; these
# extra fields are optional so older speed files still load unchanged.
LEAD_BOUNDARY_SAMPLES_MAX = 8
# The adaptive lead uses a physical delay estimate instead of the legacy
# gap-derived value.  The first tier keeps a narrow learning range so this
# delay remains a stable per-machine scale.
LEAD_BASE_TIME_S = 0.30
LEAD_MIN_TIME_S = 0.20
LEAD_MAX_TIME_S = 0.50
LEAD_MAX_USABLE_RATIO = 0.85
# Before the first real boundary is measured, keep a conservative quarter of
# the largest usable lead so a narrow solid-lock radius is not over-driven.
LEAD_UNKNOWN_FALLBACK_RATIO = 0.25
_EPS = 1e-6
SPEED_CACHE_VERSION = 1
SpeedBand = Literal["unknown", "direct", "predict", "follow"]
LEARNING_AUDIT_PREFIX = "[audit][learn] "
AuditSink = Callable[[str, Mapping[str, object]], None]
_AUDIT_SID = uuid4().hex[:8]
_AUDIT_SEQ = count(1)


def _audit_safe(value: object) -> object:
    """Convert one audit field into a JSON-safe, compact value."""
    if value is None or isinstance(value, (bool, str, int)):
        return value
    if isinstance(value, float):
        return round(value, 4) if math.isfinite(value) else None
    if isinstance(value, Mapping):
        return {str(key): _audit_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_audit_safe(item) for item in value]
    return str(value)


def format_learning_audit(event: str, fields: Mapping[str, object]) -> str:
    """Format one structured learning-audit line (JSON, single line)."""
    payload: dict[str, object] = {
        "t": round(wall_time.time(), 3),
        "seq": next(_AUDIT_SEQ),
        "sid": _AUDIT_SID,
        "ev": event,
    }
    for key, value in fields.items():
        if key not in payload:
            payload[str(key)] = _audit_safe(value)
    return LEARNING_AUDIT_PREFIX + json.dumps(
        payload, ensure_ascii=False, separators=(",", ":"), default=str
    )


@dataclass
class MovingSpeedRange:
    """Per-view learned speed tiers and accumulated evidence."""

    direct_max_speed_px_s: float = INITIAL_DIRECT_SPEED_MAX_PX_S
    predict_max_speed_px_s: float = INITIAL_SPEED_MAX_PX_S
    direct_accepted: int = 0
    predict_accepted: int = 0
    direct_escapes: int = 0
    predict_escapes: int = 0
    # Number of scored outcomes that changed each threshold.  Counts never gate
    # an update; they are persisted so later tuning can inspect real samples.
    direct_updates: int = 0
    predict_updates: int = 0
    # Legacy near-boundary streak counters kept for old cache compatibility.
    direct_near_successes: int = 0
    predict_near_successes: int = 0
    last_direct_speed_px_s: float | None = None
    last_predict_speed_px_s: float | None = None
    last_rejected_speed_px_s: float | None = None
    # Recent positively-confirmed failure speeds, kept for diagnostics.  The
    # continuous update below never waits for a streak or a boundary window.
    direct_failure_speeds: list[float] = field(default_factory=list)
    predict_failure_speeds: list[float] = field(default_factory=list)
    direct_floor_px_s: float = MIN_SPEED_RANGE_PX_S
    predict_floor_px_s: float = MIN_SPEED_RANGE_PX_S
    # The direct release threshold is intentionally kept near its per-view
    # starting value.  It is the reference for the per-machine delay estimate.
    reference_direct_px_s: float = INITIAL_DIRECT_SPEED_MAX_PX_S
    # Maximum reliable screen lead for this view/direction.  Zero means it has
    # not been measured yet; a probe is then required before predictive casts.
    lead_max_px: float = 0.0
    lead_boundary_px: float = 0.0
    # Continuous lead-learning evidence.  A boundary sample is only appended
    # from a real solid-lock break/step observation, never from a synthetic
    # default velocity or another target's history.
    lead_boundary_samples: list[float] = field(default_factory=list)
    lead_continuous_updates: int = 0
    lead_last_source: str = ""
    lead_last_speed_px_s: float | None = None

    def __post_init__(self) -> None:
        self.direct_floor_px_s = max(
            MIN_SPEED_RANGE_PX_S, float(self.direct_floor_px_s)
        )
        self.predict_floor_px_s = max(
            self.direct_floor_px_s + SPEED_MIN_PREDICT_GAP_PX_S,
            float(self.predict_floor_px_s),
        )
        self.direct_max_speed_px_s = max(
            self.direct_floor_px_s, float(self.direct_max_speed_px_s)
        )
        self.predict_max_speed_px_s = min(
            SPEED_HARD_MAX_PX_S,
            max(
                self.direct_max_speed_px_s + SPEED_MIN_PREDICT_GAP_PX_S,
                self.predict_floor_px_s,
                float(self.predict_max_speed_px_s),
            ),
        )
        self.direct_max_speed_px_s = min(
            self.direct_max_speed_px_s,
            self.predict_max_speed_px_s - SPEED_MIN_PREDICT_GAP_PX_S,
        )
        self.direct_max_speed_px_s = max(
            self.direct_floor_px_s, self.direct_max_speed_px_s
        )
        # The predictive floor is anchored to the direct *learning* floor, the
        # same reference ``apply_learning_floors`` uses.  Tying it to the current
        # direct ceiling made the two entry points disagree after every reload.
        self.predict_floor_px_s = min(
            SPEED_HARD_MAX_PX_S,
            max(self.predict_floor_px_s, self.direct_floor_px_s + SPEED_MIN_PREDICT_GAP_PX_S),
        )
        reference = float(self.reference_direct_px_s)
        if not math.isfinite(reference) or reference <= 0.0:
            reference = self.direct_max_speed_px_s
        self.reference_direct_px_s = max(MIN_SPEED_RANGE_PX_S, reference)
        self.lead_boundary_px = max(0.0, min(MAX_LEAD_PX, float(self.lead_boundary_px)))
        self.lead_max_px = max(0.0, min(MAX_LEAD_PX, float(self.lead_max_px)))
        if self.lead_boundary_px > 0.0:
            self.lead_max_px = min(self.lead_max_px, self.lead_boundary_px)
        cleaned = [
            round(float(item), 4)
            for item in self.lead_boundary_samples
            if isinstance(item, (int, float))
            and math.isfinite(item)
            and 0.0 < float(item) <= MAX_LEAD_PX
        ]
        self.lead_boundary_samples = cleaned[-LEAD_BOUNDARY_SAMPLES_MAX:]
        self.lead_continuous_updates = max(0, int(self.lead_continuous_updates))
        self.lead_last_source = str(self.lead_last_source)[:64]
        if self.lead_last_speed_px_s is not None and not math.isfinite(
            float(self.lead_last_speed_px_s)
        ):
            self.lead_last_speed_px_s = None
        # A restored state may carry an old predictive ceiling next to an
        # already-measured lead.  The lead is authoritative, so mirror it now.
        self._sync_predict_track()
        # Transient per-cast flag: a real boundary observed in this cast must
        # survive its dirty-rollback, while an old cumulative counter must not
        # disable rollback for every later cast.
        self._lead_observed_this_cast = False
        # Optional structured-audit callback (non-persisted runtime state).
        self._audit_sink: AuditSink | None = None
        self._audit_offset_key: tuple[object, ...] | None = None
        self._audit_offset_at = 0.0

    def bind_audit_sink(self, sink: AuditSink | None) -> None:
        """Attach or clear the runtime learning-audit callback."""
        self._audit_sink = sink

    def _emit_audit(self, event: str, **fields: object) -> None:
        sink = self._audit_sink
        if sink is None:
            return
        try:
            sink(event, fields)
        except Exception:
            pass

    def _audit_state(self) -> dict[str, object]:
        return {
            "direct": self.direct_max_speed_px_s,
            "predict": self.predict_ceiling_px_s,
            "predict_max": self.predict_max_speed_px_s,
            "direct_floor": self.direct_floor_px_s,
            "predict_floor": self.predict_floor_px_s,
            "reference": self.reference_direct_px_s,
            "lead_max": self.lead_max_px,
            "lead_boundary": self.lead_boundary_px,
            "lead_samples": len(self.lead_boundary_samples),
            "lead_updates": self.lead_continuous_updates,
            "lead_time": self.lead_time_s,
            "direct_updates": self.direct_updates,
            "predict_updates": self.predict_updates,
            "direct_accepted": self.direct_accepted,
            "predict_accepted": self.predict_accepted,
            "direct_escapes": self.direct_escapes,
            "predict_escapes": self.predict_escapes,
        }

    @staticmethod
    def _speed(vx: float, vy: float) -> float | None:
        speed = math.hypot(vx, vy)
        return speed if math.isfinite(speed) else None

    @staticmethod
    def _learning_speed(vx: float, vy: float) -> float | None:
        """A real measured speed clamped into the physical tracking range."""
        speed = math.hypot(vx, vy)
        if not math.isfinite(speed) or speed <= _EPS:
            return None
        return min(SPEED_HARD_MAX_PX_S, max(0.0, speed))

    def learning_band(self, vx: float, vy: float) -> SpeedBand:
        """Classify a measured speed for continuous threshold learning.

        Unlike ``band``, any valid speed above the direct tier belongs to the
        predictive learning tier even when it currently exceeds the predictive
        ceiling or the lead switch is off.  A real caught/escaped cast at that
        speed is still evidence about the tier that was released.
        """
        speed = self._learning_speed(vx, vy)
        if speed is None:
            return "unknown"
        if speed <= self.direct_max_speed_px_s + _EPS:
            return "direct"
        return "predict"

    @staticmethod
    def _learning_weight(speed: float, limit: float, confidence: float) -> float:
        """Soft relevance weight: closer/faster samples count more, never zero-gated."""
        if (
            not math.isfinite(speed)
            or not math.isfinite(limit)
            or not math.isfinite(confidence)
            or speed <= 0.0
            or limit <= _EPS
            or confidence <= 0.0
        ):
            return 0.0
        ratio = min(1.0, max(0.0, speed / limit))
        return min(1.0, confidence) * math.pow(ratio, SPEED_CONTINUOUS_WEIGHT_POWER)

    def at_learning_floor(self, band: SpeedBand) -> bool:
        if band == "direct":
            return self.direct_max_speed_px_s <= self.direct_floor_px_s + _EPS
        if band == "predict":
            floor = max(
                self.predict_floor_px_s,
                self.direct_max_speed_px_s + SPEED_MIN_PREDICT_GAP_PX_S,
            )
            return self.predict_ceiling_px_s <= floor + _EPS
        return False

    def at_learning_ceiling(self, band: SpeedBand) -> bool:
        if band == "direct":
            cap = min(
                self.predict_ceiling_px_s - SPEED_MIN_PREDICT_GAP_PX_S,
                self.reference_direct_px_s * SPEED_DIRECT_CEILING_RATIO,
            )
            return self.direct_max_speed_px_s >= cap - _EPS
        if band == "predict":
            if self.predict_ceiling_px_s >= SPEED_HARD_MAX_PX_S - _EPS:
                return True
            if self.lead_max_known:
                cap = MAX_LEAD_PX
                if self.lead_boundary_px > 0.0:
                    cap = min(cap, self.lead_boundary_px)
                return self.lead_max_px >= cap - _EPS
            return self.predict_max_speed_px_s >= SPEED_HARD_MAX_PX_S - _EPS
        return False

    @property
    def predict_ceiling_px_s(self) -> float:
        """Authoritative predictive speed ceiling for steering and learning.

        Once a lead ceiling has been measured it is the single source of truth:
        the largest speed whose required screen lead still fits inside
        ``lead_max_px``.  Until then the learnable ``predict_max_speed_px_s``
        prior stands in.  The legacy ``predict_max_speed_px_s`` field mirrors
        this property whenever the lead ceiling is known.
        """
        if self.lead_max_known:
            ceiling = self.direct_max_speed_px_s + self.lead_max_px / self.lead_time_s
            return min(SPEED_HARD_MAX_PX_S, ceiling)
        return self.predict_max_speed_px_s

    @property
    def probe_max_speed_px_s(self) -> float:
        """Upper bound of the first-probe window while no lead is known yet.

        A probe measures how much screen lead the reticle can hold, so it is
        worth running up to the fastest speed a full, usable lead could
        release.  Faster fish stay in follow and never open a probe that could
        not yield a releasable ceiling.  This keeps the initial window
        independent of a learned predictive prior that may have collapsed to
        only a few px/s above the direct tier.
        """
        usable_lead = MAX_LEAD_PX * LEAD_MAX_USABLE_RATIO
        return min(
            SPEED_HARD_MAX_PX_S,
            self.direct_max_speed_px_s + usable_lead / self.lead_time_s,
        )

    @property
    def max_speed_px_s(self) -> float:
        """Compatibility alias: the absolute ceiling when lead is enabled."""
        return self.predict_ceiling_px_s

    def allows_lead_probe(
        self, vx: float, vy: float, *, lead_enabled: bool = True
    ) -> bool:
        """Whether a valid velocity may start the initial lead probe.

        The active probe already requires multi-frame confirmation of a real
        solid-lock break.  Once a boundary is known, later casts learn through
        real catch/miss outcomes instead of probing and interrupting every
        predictive-tier fish; direct-tier fish need no lead and follow-tier
        fish stay release-gated.
        """
        if not lead_enabled or self.lead_max_known:
            return False
        speed = self._speed(vx, vy)
        if speed is None or speed <= self.direct_max_speed_px_s + _EPS:
            return False
        return speed <= self.probe_max_speed_px_s + _EPS

    def band(self, vx: float, vy: float, *, lead_enabled: bool) -> SpeedBand:
        """Classify a fresh measurement into direct / predict / follow."""
        speed = self._speed(vx, vy)
        if speed is None:
            return "unknown"
        if speed <= self.direct_max_speed_px_s + _EPS:
            return "direct"
        if lead_enabled and speed <= self.predict_ceiling_px_s + _EPS:
            return "predict"
        return "follow"

    @property
    def lead_max_known(self) -> bool:
        return self.lead_max_px > _EPS

    @property
    def lead_time_s(self) -> float:
        """Per-machine lead delay estimate, kept near the direct tier's value."""
        reference = max(MIN_SPEED_RANGE_PX_S, float(self.reference_direct_px_s))
        current = max(MIN_SPEED_RANGE_PX_S, float(self.direct_max_speed_px_s))
        raw = LEAD_BASE_TIME_S * reference / current
        return min(LEAD_MAX_TIME_S, max(LEAD_MIN_TIME_S, raw))

    def _clamp_predict_ceiling(
        self, ceiling: float, *, apply_floor: bool = True
    ) -> float:
        floor = self.direct_max_speed_px_s + SPEED_MIN_PREDICT_GAP_PX_S
        if apply_floor:
            floor = max(floor, self.predict_floor_px_s)
        return round(
            min(SPEED_HARD_MAX_PX_S, max(floor, float(ceiling))), 4
        )

    def _sync_predict_track(self) -> None:
        """Mirror the authoritative predictive ceiling into the legacy field."""
        self.predict_max_speed_px_s = self._clamp_predict_ceiling(
            self.predict_ceiling_px_s
        )

    def _set_predict_ceiling(self, ceiling: float) -> None:
        """Write the authoritative predictive ceiling to whichever track owns it.

        With a measured lead the ceiling is converted back into ``lead_max_px``
        so steering, learning and the legacy speed field cannot drift apart.
        The learning floor still bounds the mirrored prior, but a measured lead
        smaller than that floor is not silently widened by a failed cast.
        """
        if self.lead_max_known:
            ceiling = self._clamp_predict_ceiling(ceiling, apply_floor=False)
            max_lead = MAX_LEAD_PX
            if self.lead_boundary_px > 0.0:
                max_lead = min(max_lead, self.lead_boundary_px)
            lead = (ceiling - self.direct_max_speed_px_s) * self.lead_time_s
            self.lead_max_px = round(max(0.0, min(max_lead, lead)), 4)
            self._sync_predict_track()
            return
        self.predict_max_speed_px_s = self._clamp_predict_ceiling(ceiling)

    def adaptive_band(
        self, vx: float, vy: float, *, lead_enabled: bool
    ) -> SpeedBand:
        """Classify with the measured lead ceiling when it is available.

        Until the first lead ceiling is measured, speeds inside the probe
        window (``direct < speed <= probe_max``) count as predictive so a
        medium-speed fish reaches verification and can open the probe.  The
        narrow learned prior must not park those fish in follow: follow never
        spends a release attempt or a probe, so the ceiling would never be
        measured.  Speeds above the usable full-lead range still follow.
        """
        speed = self._speed(vx, vy)
        if speed is None:
            return self.band(vx, vy, lead_enabled=lead_enabled)
        if speed <= self.direct_max_speed_px_s + _EPS:
            # Direct-tier fish need no lead; keep their real release band.
            return self.band(vx, vy, lead_enabled=lead_enabled)
        if (
            lead_enabled
            and not self.lead_max_known
            and speed <= self.probe_max_speed_px_s + _EPS
        ):
            return "predict"
        return self.band(vx, vy, lead_enabled=lead_enabled)

    def adaptive_offset(
        self, vx: float, vy: float, *, lead_enabled: bool = True
    ) -> tuple[float, float]:
        """Lead from ``(speed - direct) * delay``, bounded by the probed max.

        While a fish is only followable (required lead above the measured
        ceiling), keep half of the maximum lead on the reticle so it remains
        ahead without chasing a target that is still too fast to release.
        """
        speed = self._speed(vx, vy)
        if not lead_enabled or speed is None or speed <= self.direct_max_speed_px_s + _EPS:
            reason = "lead_off" if not lead_enabled else ("no_speed" if speed is None else "direct")
            self._audit_adaptive_offset(
                vx, vy, speed, reason, 0.0, 0.0, 0.0, 0.0, 0.0, False
            )
            return 0.0, 0.0
        required = max(0.0, speed - self.direct_max_speed_px_s) * self.lead_time_s
        known = self.lead_max_known
        if known:
            distance = min(self.lead_max_px, required)
            cap = self.lead_max_px
        else:
            # Unknown-boundary fallback: stay far below the full usable lead
            # until a real solid-lock boundary is measured, so a narrow lock
            # radius view is not pushed straight through the reticle limit.
            cap = (
                MAX_LEAD_PX
                * LEAD_MAX_USABLE_RATIO
                * LEAD_UNKNOWN_FALLBACK_RATIO
            )
            distance = min(cap, required)
        capped = required > cap + _EPS
        if capped:
            distance = cap * 0.5
        if distance <= _EPS:
            self._audit_adaptive_offset(
                vx, vy, speed, "zero", required, cap, 0.0, 0.0, 0.0, capped
            )
            return 0.0, 0.0
        dx, dy = vx / speed * distance, vy / speed * distance
        self._audit_adaptive_offset(
            vx,
            vy,
            speed,
            "known" if known else "unknown_fallback",
            required,
            cap,
            distance,
            dx,
            dy,
            capped,
        )
        return dx, dy

    def _audit_adaptive_offset(
        self,
        vx: float,
        vy: float,
        speed: float | None,
        reason: str,
        required: float,
        cap: float,
        distance: float,
        dx: float,
        dy: float,
        capped: bool,
    ) -> None:
        """Emit a throttled structured lead-branch audit (branch changes at once)."""
        if self._audit_sink is None:
            return
        key = (reason, bool(capped), round(cap, 2), round(self.direct_max_speed_px_s, 2))
        now = wall_time.monotonic()
        periodic = reason in ("known", "unknown_fallback")
        if key == self._audit_offset_key and (
            not periodic or now - self._audit_offset_at < 5.0
        ):
            return
        self._audit_offset_key = key
        self._audit_offset_at = now
        self._emit_audit(
            "lead",
            act="offset",
            reason=reason,
            capped=bool(capped),
            speed=speed if speed is not None else 0.0,
            vx=vx if speed is not None else 0.0,
            vy=vy if speed is not None else 0.0,
            required=required,
            cap=cap,
            distance=distance,
            dx=dx,
            dy=dy,
            lead_known=self.lead_max_known,
            lead_max=self.lead_max_px,
            lead_boundary=self.lead_boundary_px,
            direct=self.direct_max_speed_px_s,
            predict=self.predict_ceiling_px_s,
        )

    def _lead_max_tightened(self) -> bool:
        """Whether a learned failure lowered lead_max below boundary*ratio."""
        return (
            self.lead_max_known
            and self.lead_boundary_px > 0.0
            and self.lead_max_px
            < self.lead_boundary_px * LEAD_MAX_USABLE_RATIO - 1e-4
        )

    def begin_cast_lead_observation(self) -> None:
        """Reset the transient per-cast real-boundary marker."""
        self._lead_observed_this_cast = False

    def apply_probed_lead_max(self, boundary_px: float) -> None:
        """Record a measured solid-lock boundary with a small safety margin.

        A tightened success ceiling already learned from failures is preserved
        instead of being overwritten by the raw boundary ratio.
        """
        tightened = self._lead_max_tightened()
        previous_max = self.lead_max_px
        before_boundary = self.lead_boundary_px
        self.lead_boundary_px = max(0.0, min(MAX_LEAD_PX, float(boundary_px)))
        measured_max = round(
            min(MAX_LEAD_PX, self.lead_boundary_px * LEAD_MAX_USABLE_RATIO), 4
        )
        if tightened:
            self.lead_max_px = min(measured_max, previous_max)
        else:
            self.lead_max_px = measured_max
        self._sync_predict_track()
        self._emit_audit(
            "lead",
            act="probed_apply",
            boundary_px=boundary_px,
            measured_max=measured_max,
            tightened=bool(tightened),
            before_lead_max=previous_max,
            before_boundary=before_boundary,
            after_lead_max=self.lead_max_px,
            after_boundary=self.lead_boundary_px,
            predict=self.predict_ceiling_px_s,
        )

    def observe_lead_boundary(
        self,
        boundary_px: float,
        *,
        source: str = "probe",
        speed_px_s: float | None = None,
        prior_boundary_px: float | None = None,
    ) -> tuple[float, float]:
        """Continuously fold one real probed boundary into the learned state.

        Returns the ``(lead_max_px, lead_boundary_px)`` values from before the
        update so callers can log the exact before/after transition.  The
        legacy ``apply_probed_lead_max`` remains an immediate overwrite for
        compatibility; this method keeps a rolling real-observation average
        and records enough source metadata for later threshold tuning.
        """
        before = (self.lead_max_px, self.lead_boundary_px)
        tightened = self._lead_max_tightened()
        previous_max = self.lead_max_px
        value = float(boundary_px)
        if not math.isfinite(value) or value <= 0.0:
            self._emit_audit(
                "lead",
                act="boundary",
                source=source,
                reason="invalid_boundary",
                boundary_px=value,
                before_lead_max=before[0],
                before_boundary=before[1],
                after_lead_max=self.lead_max_px,
                after_boundary=self.lead_boundary_px,
            )
            return before
        value = min(MAX_LEAD_PX, value)
        samples = list(self.lead_boundary_samples)
        prior = (
            self.lead_boundary_px
            if prior_boundary_px is None
            else float(prior_boundary_px)
        )
        if (
            not samples
            and math.isfinite(prior)
            and prior > 0.0
            and abs(min(MAX_LEAD_PX, prior) - value) > 1e-4
        ):
            samples.append(round(min(MAX_LEAD_PX, prior), 4))
        samples.append(round(value, 4))
        samples = samples[-LEAD_BOUNDARY_SAMPLES_MAX:]
        mean = sum(samples) / len(samples)
        self.lead_boundary_samples = samples
        self.lead_boundary_px = round(max(0.0, min(MAX_LEAD_PX, mean)), 4)
        measured_max = round(
            min(MAX_LEAD_PX, self.lead_boundary_px * LEAD_MAX_USABLE_RATIO), 4
        )
        if tightened:
            self.lead_max_px = min(measured_max, previous_max)
        else:
            self.lead_max_px = measured_max
        self.lead_continuous_updates += 1
        self._lead_observed_this_cast = True
        self.lead_last_source = str(source)[:64]
        if speed_px_s is not None and math.isfinite(float(speed_px_s)):
            self.lead_last_speed_px_s = round(float(speed_px_s), 4)
        self._sync_predict_track()
        self._emit_audit(
            "lead",
            act="boundary",
            source=source,
            reason="updated",
            boundary_px=value,
            prior_boundary=prior,
            speed_px_s=speed_px_s,
            measured_max=measured_max,
            tightened=bool(tightened),
            samples_n=len(samples),
            sample_mean=round(mean, 4),
            sample_list=samples,
            before_lead_max=before[0],
            before_boundary=before[1],
            after_lead_max=self.lead_max_px,
            after_boundary=self.lead_boundary_px,
            lead_updates=self.lead_continuous_updates,
            predict=self.predict_ceiling_px_s,
        )
        return before

    def restore_lead_state(self, lead_max_px: float, lead_boundary_px: float) -> None:
        """Restore a per-cast lead snapshot and refresh the mirrored prior.

        Rollback is bypassed only when this cast recorded a real boundary
        observation (the transient per-cast flag), so dirty/unknown casts keep
        measured evidence while later casts can still restore normally even
        though historical cumulative updates are non-zero.
        """
        if self._lead_observed_this_cast:
            self._sync_predict_track()
            self._emit_audit(
                "lead",
                act="restore",
                kept_observed=True,
                requested_lead_max=lead_max_px,
                requested_boundary=lead_boundary_px,
                after_lead_max=self.lead_max_px,
                after_boundary=self.lead_boundary_px,
            )
            return
        before = (self.lead_max_px, self.lead_boundary_px)
        self.lead_max_px = max(0.0, min(MAX_LEAD_PX, float(lead_max_px)))
        self.lead_boundary_px = max(0.0, min(MAX_LEAD_PX, float(lead_boundary_px)))
        if self.lead_boundary_px > 0.0:
            self.lead_max_px = min(self.lead_max_px, self.lead_boundary_px)
        self._sync_predict_track()
        self._emit_audit(
            "lead",
            act="restore",
            kept_observed=False,
            requested_lead_max=lead_max_px,
            requested_boundary=lead_boundary_px,
            before_lead_max=before[0],
            before_boundary=before[1],
            after_lead_max=self.lead_max_px,
            after_boundary=self.lead_boundary_px,
            predict=self.predict_ceiling_px_s,
        )

    def within_range(self, vx: float, vy: float, *, lead_enabled: bool = True) -> bool:
        """Whether this speed may be released rather than only followed."""
        return self.band(vx, vy, lead_enabled=lead_enabled) in ("direct", "predict")

    def record_solid(
        self,
        vx: float,
        vy: float,
        *,
        band: SpeedBand | None = None,
        lead_enabled: bool = True,
    ) -> SpeedBand:
        """Count a verified solid release and remember which learned tier it used."""
        band = band or self.band(vx, vy, lead_enabled=lead_enabled)
        speed = self._learning_speed(vx, vy)
        if speed is None or band not in ("direct", "predict"):
            return band
        if band == "direct":
            self.direct_accepted += 1
            self.last_direct_speed_px_s = speed
        else:
            self.predict_accepted += 1
            self.last_predict_speed_px_s = speed
        return band

    def record_caught(
        self,
        vx: float,
        vy: float,
        *,
        band: SpeedBand | None = None,
        lead_enabled: bool = True,
        confidence: float = 1.0,
    ) -> float | None:
        """Continuously raise the used band by a small weighted step per catch.

        Every catch with a real measured speed contributes.  A sample far below
        the boundary simply has a smaller weight (fourth-power relevance), and
        dirty/early-retract samples pass a lower ``confidence`` instead of
        being rejected.  Returns the new threshold only when it actually moved.
        """
        used = band or self.learning_band(vx, vy)
        speed = self._learning_speed(vx, vy)
        if speed is None or used not in ("direct", "predict"):
            return None
        if used == "direct":
            old = self.direct_max_speed_px_s
            weight = self._learning_weight(speed, old, confidence)
            step = SPEED_CONTINUOUS_CATCH_STEP_PX_S * weight
            ceiling = max(
                old,
                min(
                    self.predict_ceiling_px_s - SPEED_MIN_PREDICT_GAP_PX_S,
                    self.reference_direct_px_s * SPEED_DIRECT_CEILING_RATIO,
                ),
            )
            promoted = min(ceiling, old + step)
            promoted = max(self.direct_floor_px_s, round(promoted, 4))
            if promoted <= old + _EPS:
                self._emit_audit(
                    "speed", act="score", outcome="catch", band="direct",
                    speed=speed, confidence=confidence, weight=weight, step=step,
                    old=old, new=old, limit=ceiling, updated=False,
                    reason=(
                        "at_ceiling" if old >= ceiling - _EPS
                        else ("zero_weight" if weight <= 0.0 else "no_change")
                    ),
                    **self._audit_state(),
                )
                return None
            self.direct_max_speed_px_s = promoted
            self._sync_predict_track()
            self.direct_updates += 1
            self._emit_audit(
                "speed", act="score", outcome="catch", band="direct",
                speed=speed, confidence=confidence, weight=weight, step=step,
                old=old, new=promoted, limit=ceiling, updated=True,
                reason="updated", **self._audit_state(),
            )
            return promoted
        old = self.predict_ceiling_px_s
        weight = self._learning_weight(speed, old, confidence)
        step = SPEED_CONTINUOUS_CATCH_STEP_PX_S * weight
        promoted = round(min(SPEED_HARD_MAX_PX_S, old + step), 4)
        if promoted <= old + _EPS:
            self._emit_audit(
                "speed", act="score", outcome="catch", band="predict",
                speed=speed, confidence=confidence, weight=weight, step=step,
                old=old, new=old, limit=SPEED_HARD_MAX_PX_S, updated=False,
                reason=(
                    "at_ceiling" if old >= SPEED_HARD_MAX_PX_S - _EPS
                    else ("zero_weight" if weight <= 0.0 else "no_change")
                ),
                **self._audit_state(),
            )
            return None
        self._set_predict_ceiling(promoted)
        if self.predict_ceiling_px_s <= old + _EPS:
            self._emit_audit(
                "speed", act="score", outcome="catch", band="predict",
                speed=speed, confidence=confidence, weight=weight, step=step,
                old=old, new=self.predict_ceiling_px_s,
                limit=SPEED_HARD_MAX_PX_S, updated=False, reason="clamped",
                **self._audit_state(),
            )
            return None
        self.predict_updates += 1
        self._emit_audit(
            "speed", act="score", outcome="catch", band="predict",
            speed=speed, confidence=confidence, weight=weight, step=step,
            old=old, new=self.predict_ceiling_px_s, limit=SPEED_HARD_MAX_PX_S,
            updated=True, reason="updated", **self._audit_state(),
        )
        return self.predict_max_speed_px_s

    def tighten(
        self,
        vx: float,
        vy: float,
        *,
        band: SpeedBand | None = None,
        lead_enabled: bool = True,
        confidence: float = 1.0,
    ) -> bool:
        """Continuously lower the used band by a small weighted step per failure.

        A real failure outside the boundary is not gated out: far/slow failures
        get a smaller soft weight.  The step is capped and floors still hold, so
        one dirty sample cannot collapse the threshold.  Returns whether the
        threshold moved.
        """
        speed = self._learning_speed(vx, vy)
        if speed is None:
            return False
        used = band or self.learning_band(vx, vy)
        self.last_rejected_speed_px_s = round(speed, 4)
        if used == "direct":
            self.direct_escapes += 1
            failures = self.direct_failure_speeds
            failures.append(round(speed, 4))
            del failures[:-SPEED_RECENT_SAMPLE_LIMIT]
            old = self.direct_max_speed_px_s
            weight = self._learning_weight(speed, old, confidence)
            step = SPEED_CONTINUOUS_MISS_STEP_PX_S * weight
            tightened = round(max(self.direct_floor_px_s, old - step), 4)
            if tightened >= old - _EPS:
                self._emit_audit(
                    "speed", act="score", outcome="miss", band="direct",
                    speed=speed, confidence=confidence, weight=weight, step=step,
                    old=old, new=old, limit=self.direct_floor_px_s, updated=False,
                    reason=(
                        "at_floor" if old <= self.direct_floor_px_s + _EPS
                        else ("zero_weight" if weight <= 0.0 else "no_change")
                    ),
                    **self._audit_state(),
                )
                return False
            self.direct_max_speed_px_s = tightened
            if self.lead_max_known:
                self._sync_predict_track()
            else:
                self.predict_max_speed_px_s = max(
                    self.predict_max_speed_px_s,
                    tightened + SPEED_MIN_PREDICT_GAP_PX_S,
                )
            self.direct_updates += 1
            self._emit_audit(
                "speed", act="score", outcome="miss", band="direct",
                speed=speed, confidence=confidence, weight=weight, step=step,
                old=old, new=tightened, limit=self.direct_floor_px_s,
                updated=True, reason="updated", **self._audit_state(),
            )
            return True
        if used == "predict":
            self.predict_escapes += 1
            failures = self.predict_failure_speeds
            failures.append(round(speed, 4))
            del failures[:-SPEED_RECENT_SAMPLE_LIMIT]
            old = self.predict_ceiling_px_s
            weight = self._learning_weight(speed, old, confidence)
            step = SPEED_CONTINUOUS_MISS_STEP_PX_S * weight
            floor = max(
                self.predict_floor_px_s,
                self.direct_max_speed_px_s + SPEED_MIN_PREDICT_GAP_PX_S,
            )
            tightened = round(max(floor, old - step), 4)
            if tightened >= old - _EPS:
                self._emit_audit(
                    "speed", act="score", outcome="miss", band="predict",
                    speed=speed, confidence=confidence, weight=weight, step=step,
                    old=old, new=old, limit=floor, updated=False,
                    reason=(
                        "at_floor" if old <= floor + _EPS
                        else ("zero_weight" if weight <= 0.0 else "no_change")
                    ),
                    **self._audit_state(),
                )
                return False
            self._set_predict_ceiling(tightened)
            if self.predict_ceiling_px_s >= old - _EPS:
                self._emit_audit(
                    "speed", act="score", outcome="miss", band="predict",
                    speed=speed, confidence=confidence, weight=weight, step=step,
                    old=old, new=self.predict_ceiling_px_s, limit=floor,
                    updated=False, reason="clamped", **self._audit_state(),
                )
                return False
            self.predict_updates += 1
            self._emit_audit(
                "speed", act="score", outcome="miss", band="predict",
                speed=speed, confidence=confidence, weight=weight, step=step,
                old=old, new=self.predict_ceiling_px_s, limit=floor,
                updated=True, reason="updated", **self._audit_state(),
            )
            return True
        return False

    def apply_learning_floors(
        self, direct_floor: float, predict_floor: float
    ) -> None:
        """Enforce this build's relative floors and minimum predictive gap."""
        before = (
            self.direct_floor_px_s,
            self.predict_floor_px_s,
            self.direct_max_speed_px_s,
            self.predict_ceiling_px_s,
        )
        reference = max(MIN_SPEED_RANGE_PX_S, float(self.reference_direct_px_s))
        self.direct_floor_px_s = max(
            MIN_SPEED_RANGE_PX_S,
            float(direct_floor),
            reference * SPEED_DIRECT_FLOOR_RATIO,
        )
        self.predict_floor_px_s = max(
            self.direct_floor_px_s + SPEED_MIN_PREDICT_GAP_PX_S,
            float(predict_floor),
        )
        self.direct_max_speed_px_s = max(
            self.direct_floor_px_s, self.direct_max_speed_px_s
        )
        self.predict_max_speed_px_s = min(
            SPEED_HARD_MAX_PX_S,
            max(
                self.predict_max_speed_px_s,
                self.direct_max_speed_px_s + SPEED_MIN_PREDICT_GAP_PX_S,
                self.predict_floor_px_s,
            ),
        )
        self.direct_max_speed_px_s = min(
            self.direct_max_speed_px_s,
            self.predict_max_speed_px_s - SPEED_MIN_PREDICT_GAP_PX_S,
            reference * SPEED_DIRECT_CEILING_RATIO,
        )
        self.direct_max_speed_px_s = max(
            self.direct_floor_px_s, round(self.direct_max_speed_px_s, 4)
        )
        self.predict_max_speed_px_s = round(self.predict_max_speed_px_s, 4)
        self.predict_floor_px_s = round(self.predict_floor_px_s, 4)
        if self.lead_max_known:
            self._sync_predict_track()
        after = (
            self.direct_floor_px_s,
            self.predict_floor_px_s,
            self.direct_max_speed_px_s,
            self.predict_ceiling_px_s,
        )
        self._emit_audit(
            "speed",
            act="floors",
            reason="changed" if before != after else "unchanged",
            before_direct_floor=before[0],
            before_predict_floor=before[1],
            before_direct=before[2],
            before_predict=before[3],
            after_direct_floor=after[0],
            after_predict_floor=after[1],
            after_direct=after[2],
            after_predict=after[3],
            **self._audit_state(),
        )

    @property
    def lead_s(self) -> float:
        """Compatibility alias for the physical per-machine lead delay."""
        return self.lead_time_s

    def offset(
        self, vx: float, vy: float, *, lead_enabled: bool = True
    ) -> tuple[float, float]:
        """Compatibility alias for the bounded physical lead offset."""
        return self.adaptive_offset(vx, vy, lead_enabled=lead_enabled)

    def lead_px(self, vx: float, vy: float, *, lead_enabled: bool = True) -> float:
        dx, dy = self.offset(vx, vy, lead_enabled=lead_enabled)
        return math.hypot(dx, dy)

    def to_dict(self) -> dict[str, object]:
        data = asdict(self)
        data["version"] = SPEED_CACHE_VERSION
        return cast(dict[str, object], data)

    @classmethod
    def from_dict(cls, raw: Mapping[str, object]) -> MovingSpeedRange | None:
        if raw.get("version") != SPEED_CACHE_VERSION:
            return None
        try:
            direct = float(str(raw["direct_max_speed_px_s"]))
            predict = float(str(raw["predict_max_speed_px_s"]))
        except (KeyError, TypeError, ValueError):
            return None
        if not (math.isfinite(direct) and math.isfinite(predict)):
            return None
        if not (MIN_SPEED_RANGE_PX_S <= direct <= predict <= 220.0):
            return None
        def integer(name: str) -> int:
            value = raw.get(name, 0)
            return int(value) if isinstance(value, (int, float)) and math.isfinite(value) else 0
        def optional(name: str) -> float | None:
            value = raw.get(name)
            return float(value) if isinstance(value, (int, float)) and math.isfinite(value) else None
        def number(name: str, default: float) -> float:
            value = raw.get(name)
            if isinstance(value, (int, float)) and math.isfinite(value):
                return float(value)
            return default
        def speeds(name: str) -> list[float]:
            value = raw.get(name)
            if not isinstance(value, list):
                return []
            result: list[float] = []
            for item in value:
                if isinstance(item, (int, float)) and math.isfinite(item):
                    result.append(round(float(item), 4))
            return result[-SPEED_RECENT_SAMPLE_LIMIT:]
        def lead_speeds(name: str) -> list[float]:
            value = raw.get(name)
            if not isinstance(value, list):
                return []
            result: list[float] = []
            for item in value:
                if (
                    isinstance(item, (int, float))
                    and math.isfinite(item)
                    and 0.0 < float(item) <= MAX_LEAD_PX
                ):
                    result.append(round(float(item), 4))
            return result[-LEAD_BOUNDARY_SAMPLES_MAX:]
        return cls(
            direct_max_speed_px_s=direct,
            predict_max_speed_px_s=predict,
            direct_accepted=max(0, integer("direct_accepted")),
            predict_accepted=max(0, integer("predict_accepted")),
            direct_escapes=max(0, integer("direct_escapes")),
            predict_escapes=max(0, integer("predict_escapes")),
            direct_updates=max(0, integer("direct_updates")),
            predict_updates=max(0, integer("predict_updates")),
            direct_near_successes=max(0, integer("direct_near_successes")),
            predict_near_successes=max(0, integer("predict_near_successes")),
            last_direct_speed_px_s=optional("last_direct_speed_px_s"),
            last_predict_speed_px_s=optional("last_predict_speed_px_s"),
            last_rejected_speed_px_s=optional("last_rejected_speed_px_s"),
            direct_failure_speeds=speeds("direct_failure_speeds"),
            predict_failure_speeds=speeds("predict_failure_speeds"),
            direct_floor_px_s=number("direct_floor_px_s", MIN_SPEED_RANGE_PX_S),
            predict_floor_px_s=number("predict_floor_px_s", MIN_SPEED_RANGE_PX_S),
            reference_direct_px_s=number("reference_direct_px_s", direct),
            lead_max_px=number("lead_max_px", 0.0),
            lead_boundary_px=number("lead_boundary_px", 0.0),
            lead_boundary_samples=lead_speeds("lead_boundary_samples"),
            lead_continuous_updates=max(0, integer("lead_continuous_updates")),
            lead_last_source=(
                str(raw.get("lead_last_source"))
                if isinstance(raw.get("lead_last_source"), str)
                else ""
            ),
            lead_last_speed_px_s=optional("lead_last_speed_px_s"),
        )


class MovingSpeedStore:
    """Per-view atomic persistence under ``config/cast_aim_v2``."""

    def __init__(
        self,
        mode: str,
        content_size: tuple[int, int],
        *,
        sector: str | None = None,
        path: Path | None = None,
    ) -> None:
        if mode not in ("coastal", "pond"):
            raise ValueError(f"Unsupported cast-aim mode: {mode}")
        width, height = content_size
        if width <= 0 or height <= 0:
            raise ValueError("cast-aim content size must be positive")
        self.mode = mode
        self.content_size = (int(width), int(height))
        self.sector = sector
        if path is None:
            from maapetit.agent.runtime_paths import data_directory
            from maapetit.paths import app_root

            suffix = f"-{sector}" if sector else ""
            path = (
                data_directory(app_root())
                / "config"
                / "cast_aim_v2"
                / f"speed-{mode}-{width}x{height}{suffix}.json"
            )
        self.path = Path(path)
        self._saved: MovingSpeedRange | None = None
        self.last_load_state = ""

    def load(self) -> MovingSpeedRange | None:
        self._saved = None
        self.last_load_state = "missing"
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(raw, Mapping):
            self.last_load_state = "invalid_payload"
            return None
        state = MovingSpeedRange.from_dict(raw)
        if state is None:
            self.last_load_state = "invalid_state"
            return None
        self.last_load_state = "ok"
        if state is not None:
            self._saved = MovingSpeedRange.from_dict(state.to_dict())
        return state

    def default_state(self) -> MovingSpeedRange:
        """Start from the shipped per-view speed bounds for this setup."""
        direct, predicted = default_speed_ceilings(self.mode, self.content_size, self.sector)
        direct_floor, predict_floor = default_speed_floors(
            self.mode, self.content_size, self.sector
        )
        return MovingSpeedRange(
            direct_max_speed_px_s=direct,
            predict_max_speed_px_s=predicted,
            direct_floor_px_s=direct_floor,
            predict_floor_px_s=predict_floor,
            reference_direct_px_s=direct,
        )

    def load_or_default(self) -> MovingSpeedRange:
        """Load learned bounds, or seed them from the shipped snapshot.

        Older files are kept, but are brought up to this build's relative
        floors and minimum predictive gap before they can train further.
        """
        state = self.load()
        if state is None:
            self.last_load_state = "default"
            return self.default_state()
        direct, _predicted = default_speed_ceilings(
            self.mode, self.content_size, self.sector
        )
        direct_floor, predict_floor = default_speed_floors(
            self.mode, self.content_size, self.sector
        )
        # The shipped direct threshold is the per-machine reference; learned
        # values remain in a narrow band around it.
        state.reference_direct_px_s = direct
        state.apply_learning_floors(direct_floor, predict_floor)
        return state

    def save(self, state: MovingSpeedRange) -> bool:
        import os
        import tempfile

        if self._saved is not None and self._saved.to_dict() == state.to_dict():
            return True
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            payload = json.dumps(state.to_dict(), ensure_ascii=False, indent=2)
            fd, temporary = tempfile.mkstemp(
                prefix=self.path.name + ".", suffix=".tmp", dir=str(self.path.parent)
            )
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as handle:
                    handle.write(payload)
                os.replace(temporary, self.path)
            finally:
                try:
                    os.unlink(temporary)
                except OSError:
                    pass
            self._saved = MovingSpeedRange.from_dict(state.to_dict())
            return True
        except OSError:
            return False
