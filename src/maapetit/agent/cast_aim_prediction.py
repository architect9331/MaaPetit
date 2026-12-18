"""Online lead prediction for casting at moving fish.

The fish shadow moves slower on screen than the fish in the water.  Its
visible direction and apparent speed seed a bounded candidate screen lead;
the reticle's solid/dashed feedback then adapts that lead.  Screen speed is
never treated as the physical swimming speed, fishing power, or depth.
"""

from __future__ import annotations

from dataclasses import dataclass
import math


INITIAL_LEAD_S = 0.10
MAX_LEAD_S = 0.36
PROBE_STEP_S = 0.08
MAX_LEAD_PX = 46.0
MIN_SPEED_PX_S = 26.0
MIN_PROBE_DELTA_PX = 2.0
NEAR_MISS_RADIUS_PX = 34.0
NEAR_MISS_COOLDOWN_S = 0.18
NEAR_MISSES_BEFORE_SHRINK = 2
SHRINK_TO_ZERO_S = 0.025
_S_EPS = 1e-6


@dataclass(frozen=True)
class LeadProbe:
    """A bounded attempt to cast ahead of the already-solid prediction."""

    target_lead_s: float
    delta_x: float
    delta_y: float
    current_px: float
    target_px: float


@dataclass
class WaterLayerLead:
    """Per-session state for prediction on moving fish."""

    lead_s: float = INITIAL_LEAD_S
    probe_ceiling_s: float | None = None
    near_misses: int = 0
    last_near_miss_at: float | None = None
    solids: int = 0
    probes_ok: int = 0
    probes_rolled_back: int = 0
    probes_slipped: int = 0
    shrinks: int = 0

    def offset(self, vx: float, vy: float) -> tuple[float, float]:
        """Return the screen-space lead along the shadow's velocity."""
        speed = math.hypot(vx, vy)
        if not math.isfinite(speed) or speed < MIN_SPEED_PX_S or self.lead_s <= 0.0:
            return 0.0, 0.0
        distance = min(MAX_LEAD_PX, speed * self.lead_s)
        return vx / speed * distance, vy / speed * distance

    def can_adapt(self, vx: float, vy: float) -> bool:
        """Whether this shadow is moving fast enough to probe its lead."""
        speed = math.hypot(vx, vy)
        return math.isfinite(speed) and speed >= MIN_SPEED_PX_S

    def lead_px(self, vx: float, vy: float) -> float:
        dx, dy = self.offset(vx, vy)
        return math.hypot(dx, dy)

    def next_probe(self, vx: float, vy: float) -> LeadProbe | None:
        """Return the next forward probe from the current predicted lead."""
        speed = math.hypot(vx, vy)
        if (
            not math.isfinite(speed)
            or speed < MIN_SPEED_PX_S
            or self.lead_s >= MAX_LEAD_S - _S_EPS
        ):
            return None
        candidate_s = min(MAX_LEAD_S, self.lead_s + PROBE_STEP_S)
        if (
            self.probe_ceiling_s is not None
            and candidate_s >= self.probe_ceiling_s - _S_EPS
        ):
            return None
        current_px = min(MAX_LEAD_PX, speed * max(0.0, self.lead_s))
        target_px = min(MAX_LEAD_PX, speed * candidate_s)
        delta_px = target_px - current_px
        if delta_px < MIN_PROBE_DELTA_PX:
            return None
        unit_x, unit_y = vx / speed, vy / speed
        return LeadProbe(
            target_lead_s=candidate_s,
            delta_x=unit_x * delta_px,
            delta_y=unit_y * delta_px,
            current_px=current_px,
            target_px=target_px,
        )

    def record_solid(self) -> None:
        """Record a solid ring at the current predicted point."""
        self.solids += 1
        self.near_misses = 0
        self.last_near_miss_at = None

    def note_near_miss(self, now: float) -> bool:
        """Record a dashed read at our predicted point; return True if shrunk."""
        if (
            self.last_near_miss_at is not None
            and now - self.last_near_miss_at < NEAR_MISS_COOLDOWN_S - _S_EPS
        ):
            return False
        self.last_near_miss_at = now
        self.near_misses += 1
        if self.near_misses < NEAR_MISSES_BEFORE_SHRINK:
            return False
        self.near_misses = 0
        old = self.lead_s
        self.lead_s = 0.0 if old <= SHRINK_TO_ZERO_S else old * 0.5
        if self.lead_s == old:
            return False
        self.shrinks += 1
        return True

    def record_probe_success(self, target_lead_s: float) -> None:
        self.lead_s = min(MAX_LEAD_S, max(0.0, target_lead_s))
        self.probe_ceiling_s = None
        self.near_misses = 0
        self.last_near_miss_at = None
        self.probes_ok += 1

    def _remember_ceiling(self, target_lead_s: float) -> None:
        if self.probe_ceiling_s is None:
            self.probe_ceiling_s = target_lead_s
        else:
            self.probe_ceiling_s = min(self.probe_ceiling_s, target_lead_s)

    def record_probe_back(self, target_lead_s: float) -> None:
        """The forward probe missed but rolling back recovered the solid ring."""
        self._remember_ceiling(target_lead_s)
        self.near_misses = 0
        self.last_near_miss_at = None
        self.probes_rolled_back += 1

    def record_probe_slip(self, target_lead_s: float) -> None:
        """The forward probe and its rollback both lost the solid ring."""
        self._remember_ceiling(target_lead_s)
        old = self.lead_s
        self.lead_s = 0.0 if old <= SHRINK_TO_ZERO_S else old * 0.5
        if self.lead_s != old:
            self.shrinks += 1
        self.near_misses = 0
        self.last_near_miss_at = None
        self.probes_slipped += 1
