"""Independent measured-delay feed-forward lead for the cast-aim entry.

The lead only predicts where a confirmed moving shadow will be after the
machine's measured capture/recognition latency::

    lead_px = min(MAX_LEAD_PX, apparent_speed_px_s * delay_s * 1.5)

The delay is never a learned or fixed production constant.  Callers feed the
sampler with elapsed time measured on the live frame/decision path; a short
rolling average is clamped to a documented physical range and an empty sample
set produces no lead at all.  This module owns no speed-tier state and does not
start any probe.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import math
from typing import Literal

FIXED_LEAD_FACTOR = 1.5
MAX_LEAD_PX = 46.0
FIXED_LEAD_DELAY_MIN_S = 0.02
FIXED_LEAD_DELAY_MAX_S = 0.60
FIXED_LEAD_DELAY_SAMPLE_WINDOW = 5
FIXED_LEAD_DELAY_SOURCE = "aim_capture_to_decision"
_EPS = 1e-6

SpeedBand = Literal["unknown", "direct", "predict", "follow"]


@dataclass(frozen=True)
class LeadDelaySample:
    """One smoothed measured delay snapshot, already clamped when valid."""

    delay_s: float | None
    raw_delay_s: float | None
    source: str
    sample_count: int
    delay_clamped: bool

    @property
    def valid(self) -> bool:
        return (
            self.delay_s is not None
            and self.delay_s > 0.0
            and self.delay_s == self.delay_s
            and self.delay_s < float("inf")
            and self.source != "unavailable"
        )

    @classmethod
    def unavailable(cls) -> "LeadDelaySample":
        return cls(
            delay_s=None,
            raw_delay_s=None,
            source="unavailable",
            sample_count=0,
            delay_clamped=False,
        )


class FixedLeadDelaySampler:
    """Rolling measured-delay sampler; invalid samples never become a fallback."""

    def __init__(
        self,
        *,
        window: int = FIXED_LEAD_DELAY_SAMPLE_WINDOW,
        min_s: float = FIXED_LEAD_DELAY_MIN_S,
        max_s: float = FIXED_LEAD_DELAY_MAX_S,
    ) -> None:
        if window < 1:
            raise ValueError("window must be >= 1")
        if not (0.0 < min_s <= max_s):
            raise ValueError("delay clamp range must satisfy 0 < min_s <= max_s")
        self._window = window
        self._min_s = float(min_s)
        self._max_s = float(max_s)
        self._entries: deque[tuple[float, float, str]] = deque(maxlen=window)

    def observe(
        self,
        delay_s: float,
        *,
        source: str = FIXED_LEAD_DELAY_SOURCE,
    ) -> LeadDelaySample:
        """Add one nonnegative measured delay and return the updated snapshot."""
        try:
            raw = float(delay_s)
        except (TypeError, ValueError):
            return self.sample()
        if not (-0.0 < raw < float("inf")) or source == "unavailable":
            return self.sample()
        clamped = min(self._max_s, max(self._min_s, raw))
        self._entries.append((raw, clamped, source))
        return self.sample()

    def sample(self) -> LeadDelaySample:
        if not self._entries:
            return LeadDelaySample.unavailable()
        count = len(self._entries)
        raw_mean = sum(entry[0] for entry in self._entries) / count
        clamped_mean = sum(entry[1] for entry in self._entries) / count
        clamped_any = any(
            abs(raw - clamped) > _EPS for raw, clamped, _ in self._entries
        )
        return LeadDelaySample(
            delay_s=clamped_mean,
            raw_delay_s=raw_mean,
            source=self._entries[-1][2],
            sample_count=count,
            delay_clamped=clamped_any,
        )


@dataclass(frozen=True)
class FixedLead:
    """One measured-delay feed-forward lead computation, safe to log verbatim."""

    band: str
    speed_px_s: float
    speed_valid: bool
    delay_s: float | None
    delay_ms: float | None
    delay_raw_s: float | None
    delay_source: str
    delay_valid: bool
    delay_clamped: bool
    factor: float
    raw_px: float
    clamped_px: float
    applied_px: float
    clamped: bool
    dx: float
    dy: float

    def log_text(self) -> str:
        delay_s = self.delay_s if self.delay_s is not None else 0.0
        delay_ms = self.delay_ms if self.delay_ms is not None else 0.0
        applied = f"{self.applied_px:.2f}px" if self.applied_px else "0px"
        return (
            f"fixed_lead: speed={self.speed_px_s:.1f}px/s, "
            f"delay_s={delay_s:.3f}, delay_ms={delay_ms:.1f}, "
            f"source={self.delay_source}, factor={self.factor:.2f}, "
            f"raw={self.raw_px:.2f}px, clamped={'true' if self.clamped else 'false'}, "
            f"delay_clamped={'true' if self.delay_clamped else 'false'}, "
            f"delay_valid={'true' if self.delay_valid else 'false'}, "
            f"band={self.band}, applied={applied}"
        )

    def audit_fields(self) -> dict[str, object]:
        return {
            "speed": self.speed_px_s,
            "speed_valid": bool(self.speed_valid),
            "delay_s": self.delay_s,
            "delay_ms": self.delay_ms,
            "delay_raw_s": self.delay_raw_s,
            "source": self.delay_source,
            "delay_source": self.delay_source,
            "delay_valid": bool(self.delay_valid),
            "delay_clamped": bool(self.delay_clamped),
            "factor": self.factor,
            "raw": self.raw_px,
            "clamped": bool(self.clamped),
            "band": self.band,
            "applied": self.applied_px,
            "px": self.applied_px,
        }


def fixed_lead_from_speed(
    speed_px_s: float,
    unit_x: float = 1.0,
    unit_y: float = 0.0,
    *,
    band: SpeedBand,
    delay: LeadDelaySample | None,
    factor: float = FIXED_LEAD_FACTOR,
    max_lead_px: float = MAX_LEAD_PX,
) -> FixedLead:
    """Compute a lead from a scalar speed and unit direction (pure helper)."""
    try:
        requested_speed = float(speed_px_s)
        dir_x = float(unit_x)
        dir_y = float(unit_y)
        factor_value = float(factor)
        cap_value = float(max_lead_px)
    except (TypeError, ValueError):
        requested_speed = float("nan")
        dir_x = dir_y = 0.0
        factor_value = FIXED_LEAD_FACTOR
        cap_value = MAX_LEAD_PX
    speed_valid = math.isfinite(requested_speed) and requested_speed >= 0.0
    speed = requested_speed if speed_valid else 0.0
    direction_ok = (
        math.isfinite(dir_x)
        and math.isfinite(dir_y)
        and (dir_x != 0.0 or dir_y != 0.0)
    )
    if not direction_ok:
        dir_x, dir_y = 0.0, 0.0
    delay_valid = delay is not None and delay.valid
    delay_s = float(delay.delay_s) if delay_valid and delay.delay_s is not None else None
    delay_ms = delay_s * 1000.0 if delay_s is not None else None
    delay_source = delay.source if delay is not None else "unavailable"
    delay_raw_s = delay.raw_delay_s if delay_valid and delay is not None else None
    delay_clamped = bool(delay.delay_clamped) if delay is not None else False
    can_lead = (
        band == "predict"
        and speed_valid
        and speed > 0.0
        and direction_ok
        and delay_valid
        and delay_s is not None
        and math.isfinite(factor_value)
        and factor_value > 0.0
        and math.isfinite(cap_value)
        and cap_value > 0.0
    )
    raw = speed * delay_s * factor_value if can_lead and delay_s is not None else 0.0
    if not math.isfinite(raw) or raw < 0.0:
        raw = 0.0
    clamped = can_lead and raw > cap_value + _EPS
    clamped_px = min(cap_value, raw) if can_lead else 0.0
    applied = clamped_px if can_lead else 0.0
    dx = applied * dir_x if can_lead else 0.0
    dy = applied * dir_y if can_lead else 0.0
    return FixedLead(
        band=band,
        speed_px_s=speed,
        speed_valid=speed_valid,
        delay_s=delay_s,
        delay_ms=delay_ms,
        delay_raw_s=delay_raw_s,
        delay_source=delay_source,
        delay_valid=delay_valid,
        delay_clamped=delay_clamped,
        factor=factor_value,
        raw_px=raw,
        clamped_px=clamped_px,
        applied_px=applied,
        clamped=clamped,
        dx=dx,
        dy=dy,
    )


def fixed_lead_plan(
    vx: float,
    vy: float,
    *,
    band: SpeedBand,
    delay: LeadDelaySample | None,
    factor: float = FIXED_LEAD_FACTOR,
    max_lead_px: float = MAX_LEAD_PX,
) -> FixedLead:
    """Compute the lead for a velocity vector; only the predict tier applies it."""
    try:
        vx_f = float(vx)
        vy_f = float(vy)
    except (TypeError, ValueError):
        vx_f = vy_f = float("nan")
    finite = math.isfinite(vx_f) and math.isfinite(vy_f)
    if not finite:
        return fixed_lead_from_speed(
            0.0, 0.0, 0.0, band=band, delay=delay, factor=factor,
            max_lead_px=max_lead_px,
        )
    speed = math.hypot(vx_f, vy_f)
    if speed <= 0.0:
        return fixed_lead_from_speed(
            0.0, 0.0, 0.0, band=band, delay=delay, factor=factor,
            max_lead_px=max_lead_px,
        )
    return fixed_lead_from_speed(
        speed,
        vx_f / speed,
        vy_f / speed,
        band=band,
        delay=delay,
        factor=factor,
        max_lead_px=max_lead_px,
    )
