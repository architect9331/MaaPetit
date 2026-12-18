"""Session speed ceiling for casting at moving fish.

The value measured here is the fish shadow's apparent speed in screen pixels,
not its swimming speed, water depth or a game stat.  A moving shadow is only
released after a solid-ring recheck while it is at or below the learned
ceiling.  If a slower, accepted shadow leaves the ring before the recheck, the
ceiling is tightened a little.  Faster shadows stay solid-locked and are
re-aimed until they slow down into the accepted range.

An optional bounded screen-space lead can be enabled separately.  Its duration
is derived from the learned ceiling, so tightening the range also reduces the
candidate lead.  Nothing in this module writes persistent calibration files.
"""

from __future__ import annotations

from dataclasses import dataclass
import math


# _TrackedFish discards single-frame velocity samples above 220 px/s.  Start
# from that full measured range, then only tighten from real release failures.
INITIAL_SPEED_MAX_PX_S = 220.0
MIN_SPEED_RANGE_PX_S = 18.0
SPEED_TIGHTEN_STEP_PX_S = 6.0
MAX_LEAD_S = 0.36
MAX_LEAD_PX = 46.0
MIN_LEAD_SPEED_PX_S = 26.0
_EPS = 1e-6


@dataclass
class MovingSpeedRange:
    """Per-action upper speed bound, tightened by failed release rechecks."""

    max_speed_px_s: float = INITIAL_SPEED_MAX_PX_S
    accepted: int = 0
    escapes: int = 0
    last_accepted_speed_px_s: float | None = None
    last_rejected_speed_px_s: float | None = None

    @staticmethod
    def _speed(vx: float, vy: float) -> float | None:
        speed = math.hypot(vx, vy)
        return speed if math.isfinite(speed) else None

    def within_range(self, vx: float, vy: float) -> bool:
        """Whether this visible speed may proceed to the release recheck."""
        speed = self._speed(vx, vy)
        return speed is not None and speed <= self.max_speed_px_s + _EPS

    def record_solid(self, vx: float, vy: float) -> None:
        """Record that a moving target inside this range passed the recheck."""
        speed = self._speed(vx, vy)
        if speed is None or speed > self.max_speed_px_s + _EPS:
            return
        self.accepted += 1
        self.last_accepted_speed_px_s = speed

    def tighten(self, vx: float, vy: float) -> bool:
        """Tighten just below a speed that escaped a solid-ring recheck.

        Tightening by at least ``SPEED_TIGHTEN_STEP_PX_S`` avoids repeatedly
        retrying a boundary sample with indistinguishable frame noise.  The
        floor keeps the gate usable for the slowest visibly moving shadows.
        """
        speed = self._speed(vx, vy)
        if speed is None:
            return False
        self.escapes += 1
        self.last_rejected_speed_px_s = speed
        old = self.max_speed_px_s
        candidate = min(old - SPEED_TIGHTEN_STEP_PX_S, speed - SPEED_TIGHTEN_STEP_PX_S)
        tightened = max(MIN_SPEED_RANGE_PX_S, candidate)
        tightened = round(tightened, 4)
        if tightened >= old - _EPS:
            return False
        self.max_speed_px_s = tightened
        return True

    @property
    def lead_s(self) -> float:
        """Screen-space lead duration derived from the learned speed range."""
        span = INITIAL_SPEED_MAX_PX_S - MIN_SPEED_RANGE_PX_S
        usable = self.max_speed_px_s - MIN_SPEED_RANGE_PX_S
        ratio = max(0.0, min(1.0, usable / span))
        return MAX_LEAD_S * ratio

    def offset(self, vx: float, vy: float) -> tuple[float, float]:
        """Optional screen lead along velocity, bounded and range-gated."""
        speed = self._speed(vx, vy)
        if (
            speed is None
            or speed < MIN_LEAD_SPEED_PX_S
            or speed > self.max_speed_px_s + _EPS
            or self.lead_s <= 0.0
        ):
            return 0.0, 0.0
        distance = min(MAX_LEAD_PX, speed * self.lead_s)
        return vx / speed * distance, vy / speed * distance

    def lead_px(self, vx: float, vy: float) -> float:
        dx, dy = self.offset(vx, vy)
        return math.hypot(dx, dy)
