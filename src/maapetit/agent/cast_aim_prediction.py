"""Learned apparent-speed bands for casting at moving fish.

The measured value is the fish shadow's apparent speed in screen pixels, not
its real swimming speed, water depth or a game stat.  Two ceilings are learned
from cast outcomes:

* ``direct_max_speed_px_s`` (<=): the reticle may be released directly without
  any screen-space lead;
* ``predict_max_speed_px_s`` (<=, and only when the separate lead switch is on):
  the reticle may lead the target by the fixed feed-forward amount from
  ``cast_aim_fixed_lead``: ``min(MAX_LEAD_PX, speed * measured_delay_s * 1.5)``.
  The delay is measured on the live aim frame path, never learned here;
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
# Speed-tier learning only.  Lead computation lives in ``cast_aim_fixed_lead``;
# legacy lead_* keys in old speed caches are ignored when loading.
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
    # starting value and caps direct-ceiling promotions.
    reference_direct_px_s: float = INITIAL_DIRECT_SPEED_MAX_PX_S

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
        self.predict_max_speed_px_s = self._clamp_predict_ceiling(
            self.predict_max_speed_px_s
        )
        # Optional structured-audit callback (non-persisted runtime state).
        self._audit_sink: AuditSink | None = None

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
            return self.predict_max_speed_px_s >= SPEED_HARD_MAX_PX_S - _EPS
        return False

    @property
    def predict_ceiling_px_s(self) -> float:
        """Authoritative predictive speed ceiling for steering and learning.

        The learned predictive speed tier is the authoritative predictive
        ceiling; fixed lead never consumes learned lead fields.
        """
        return self.predict_max_speed_px_s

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

    def _clamp_predict_ceiling(
        self, ceiling: float, *, apply_floor: bool = True
    ) -> float:
        floor = self.direct_max_speed_px_s + SPEED_MIN_PREDICT_GAP_PX_S
        if apply_floor:
            floor = max(floor, self.predict_floor_px_s)
        return round(
            min(SPEED_HARD_MAX_PX_S, max(floor, float(ceiling))), 4
        )

    def _set_predict_ceiling(self, ceiling: float) -> None:
        self.predict_max_speed_px_s = self._clamp_predict_ceiling(ceiling)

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
