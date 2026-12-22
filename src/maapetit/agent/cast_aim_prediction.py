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

Failures tighten the ceiling of the band that was actually used.  Clean catches
can raise it again by a small step.
"""

from __future__ import annotations

import statistics
from collections.abc import Mapping
from dataclasses import asdict, dataclass, field
import json
import math
from pathlib import Path
from typing import Literal, cast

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
# A single cast never changes a threshold.  Confirmed losses must repeat at
# speeds close to the active boundary; cautious catches need a longer streak.
SPEED_TIGHTEN_STEP_PX_S = 4.0
SPEED_MAX_TIGHTEN_STEP_PX_S = 8.0
SPEED_TIGHTEN_MIN_FAILURES = 3
SPEED_TIGHTEN_BAND_MARGIN_RATIO = 0.20
SPEED_TIGHTEN_MIN_BAND_MARGIN_PX_S = 6.0
SPEED_RELAX_STEP_PX_S = 2.0
SPEED_RELAX_MIN_SUCCESSES = 3
# Do not promote a band from far below its current ceiling: a slow fish cannot
# prove that a much faster shadow can be released safely.
SPEED_RELAX_MARGIN_PX_S = 10.0
# Speed-tier learning only.  Lead computation lives in ``cast_aim_fixed_lead``;
# legacy lead_* keys in old speed caches are ignored when loading.
_EPS = 1e-6
SPEED_CACHE_VERSION = 1
SpeedBand = Literal["unknown", "direct", "predict", "follow"]


@dataclass
class MovingSpeedRange:
    """Per-view learned speed tiers and accumulated evidence."""

    direct_max_speed_px_s: float = INITIAL_DIRECT_SPEED_MAX_PX_S
    predict_max_speed_px_s: float = INITIAL_SPEED_MAX_PX_S
    direct_accepted: int = 0
    predict_accepted: int = 0
    direct_escapes: int = 0
    predict_escapes: int = 0
    direct_near_successes: int = 0
    predict_near_successes: int = 0
    last_direct_speed_px_s: float | None = None
    last_predict_speed_px_s: float | None = None
    last_rejected_speed_px_s: float | None = None
    # Recent positively-confirmed failures near this band's boundary.  A
    # threshold is only allowed to move after several independent records.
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

    @staticmethod
    def _speed(vx: float, vy: float) -> float | None:
        speed = math.hypot(vx, vy)
        return speed if math.isfinite(speed) else None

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
        if lead_enabled and speed <= self.predict_max_speed_px_s + _EPS:
            return "predict"
        return "follow"

    def _set_predict_ceiling(self, ceiling: float) -> None:
        self.predict_max_speed_px_s = self._clamp_predict_ceiling(ceiling)

    def _clamp_predict_ceiling(
        self, ceiling: float, *, apply_floor: bool = True
    ) -> float:
        floor = self.direct_max_speed_px_s + SPEED_MIN_PREDICT_GAP_PX_S
        if apply_floor:
            floor = max(floor, self.predict_floor_px_s)
        return round(
            min(SPEED_HARD_MAX_PX_S, max(floor, float(ceiling))), 4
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
        speed = self._speed(vx, vy)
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
    ) -> float | None:
        """Promote the used band after a real catch, requiring repeated success."""
        used = band or self.band(vx, vy, lead_enabled=lead_enabled)
        speed = self._speed(vx, vy)
        if speed is None or used not in ("direct", "predict"):
            return None
        if used == "direct":
            if speed < self.direct_max_speed_px_s - SPEED_RELAX_MARGIN_PX_S:
                self.direct_near_successes = 0
                return self.direct_max_speed_px_s
            self.direct_near_successes += 1
            self.predict_near_successes = 0
            if self.direct_near_successes < SPEED_RELAX_MIN_SUCCESSES:
                return self.direct_max_speed_px_s
            old = self.direct_max_speed_px_s
            ceiling = min(
                max(old, self.predict_max_speed_px_s - SPEED_MIN_PREDICT_GAP_PX_S),
                self.reference_direct_px_s * SPEED_DIRECT_CEILING_RATIO,
            )
            promoted = round(min(ceiling, old + SPEED_RELAX_STEP_PX_S), 4)
            promoted = max(self.direct_floor_px_s, promoted)
            if promoted == old:
                return None
            self.direct_max_speed_px_s = promoted
            self.direct_near_successes = 0
            return self.direct_max_speed_px_s
        self.direct_near_successes = 0
        old = self.predict_max_speed_px_s
        if speed < old - SPEED_RELAX_MARGIN_PX_S:
            self.predict_near_successes = 0
            return self.predict_max_speed_px_s
        self.predict_near_successes += 1
        if self.predict_near_successes < SPEED_RELAX_MIN_SUCCESSES:
            return self.predict_max_speed_px_s
        # A caught prediction may be promoted above the initial 95 px/s ceiling,
        # but never beyond the tracker's hard sample ceiling (220 px/s).
        promoted = round(min(SPEED_HARD_MAX_PX_S, old + SPEED_RELAX_STEP_PX_S), 4)
        if promoted <= old + _EPS:
            return None
        self.predict_max_speed_px_s = self._clamp_predict_ceiling(promoted)
        if self.predict_max_speed_px_s <= old + _EPS:
            return None
        self.predict_near_successes = 0
        return self.predict_max_speed_px_s

    @staticmethod
    def _near_boundary(
        speed: float, limit: float, *, require_above: float | None = None
    ) -> bool:
        """Only label failures near the active boundary as a speed problem."""
        if require_above is not None and speed <= require_above + _EPS:
            return False
        margin = max(
            SPEED_TIGHTEN_MIN_BAND_MARGIN_PX_S,
            limit * SPEED_TIGHTEN_BAND_MARGIN_RATIO,
        )
        return speed >= limit - margin - _EPS

    def tighten(
        self,
        vx: float,
        vy: float,
        *,
        band: SpeedBand | None = None,
        lead_enabled: bool = True,
    ) -> bool:
        """Record a positively-confirmed escape; move a threshold only after 3.

        Failures far below the active boundary are ignored because they are not
        evidence that the speed tier itself is unsafe.  Each real failure adds
        one observation; three recent near-boundary failures are required before
        the ceiling moves, and one update is limited to a small step.
        """
        speed = self._speed(vx, vy)
        if speed is None:
            return False
        used = band or self.band(vx, vy, lead_enabled=lead_enabled)
        self.last_rejected_speed_px_s = speed
        if used == "direct":
            self.direct_escapes += 1
            self.direct_near_successes = 0
            if not self._near_boundary(speed, self.direct_max_speed_px_s):
                return False
            failures = self.direct_failure_speeds
            failures.append(round(speed, 4))
            del failures[:-SPEED_TIGHTEN_MIN_FAILURES]
            if len(failures) < SPEED_TIGHTEN_MIN_FAILURES:
                return False
            median_failure = statistics.median(failures)
            old = self.direct_max_speed_px_s
            candidate = min(
                old - SPEED_TIGHTEN_STEP_PX_S,
                median_failure - SPEED_TIGHTEN_STEP_PX_S,
            )
            tightened = max(
                self.direct_floor_px_s,
                old - SPEED_MAX_TIGHTEN_STEP_PX_S,
                candidate,
            )
            tightened = min(old, round(tightened, 4))
            self.direct_max_speed_px_s = tightened
            self.predict_max_speed_px_s = max(
                self.predict_max_speed_px_s,
                tightened + SPEED_MIN_PREDICT_GAP_PX_S,
            )
            changed = tightened < old - _EPS
            if changed:
                failures.clear()
            self.last_rejected_speed_px_s = round(median_failure, 4)
            return changed
        if used == "predict":
            self.predict_escapes += 1
            self.predict_near_successes = 0
            old = self.predict_max_speed_px_s
            if not self._near_boundary(
                speed,
                old,
                require_above=self.direct_max_speed_px_s,
            ):
                return False
            failures = self.predict_failure_speeds
            failures.append(round(speed, 4))
            del failures[:-SPEED_TIGHTEN_MIN_FAILURES]
            if len(failures) < SPEED_TIGHTEN_MIN_FAILURES:
                return False
            median_failure = statistics.median(failures)
            candidate = min(
                old - SPEED_TIGHTEN_STEP_PX_S,
                median_failure - SPEED_TIGHTEN_STEP_PX_S,
            )
            floor = max(
                self.predict_floor_px_s,
                self.direct_max_speed_px_s + SPEED_MIN_PREDICT_GAP_PX_S,
            )
            tightened = max(floor, old - SPEED_MAX_TIGHTEN_STEP_PX_S, candidate)
            tightened = min(old, round(tightened, 4))
            self.predict_max_speed_px_s = self._clamp_predict_ceiling(tightened)
            changed = self.predict_max_speed_px_s < old - _EPS
            if changed:
                failures.clear()
            self.last_rejected_speed_px_s = round(median_failure, 4)
            return changed
        return False

    def apply_learning_floors(
        self, direct_floor: float, predict_floor: float
    ) -> None:
        """Enforce this build's relative floors and minimum predictive gap."""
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
            return result[-SPEED_TIGHTEN_MIN_FAILURES:]
        return cls(
            direct_max_speed_px_s=direct,
            predict_max_speed_px_s=predict,
            direct_accepted=max(0, integer("direct_accepted")),
            predict_accepted=max(0, integer("predict_accepted")),
            direct_escapes=max(0, integer("direct_escapes")),
            predict_escapes=max(0, integer("predict_escapes")),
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

    def load(self) -> MovingSpeedRange | None:
        self._saved = None
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(raw, Mapping):
            return None
        state = MovingSpeedRange.from_dict(raw)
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
