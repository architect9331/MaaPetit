"""Persistent single-direction forward reach measurements for inland casting.

A forward measurement is taken only after the camera has been turned to face a
fish: the reticle is swept forward from its anchor to the boundary.  The
result is one real radial reach band for the fish's pre-turn screen direction.
It is never synthesised from the legacy full-reach map or from built-in data.

Storage is intentionally independent from station, anchor, patrol state and
camera calibration.  A measured direction is immutable until the user deletes
the cache explicitly; a direction gets at most two real calibration attempts.
"""
from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass
from pathlib import Path
import tempfile
from typing import Any, Protocol

FORWARD_REACH_CACHE_VERSION = 1
FORWARD_REACH_CACHE_KIND = "reticle_forward_reach_v1"
CARDINAL_DIRECTIONS = ("up", "down", "left", "right")
MAX_DIRECTION_ATTEMPTS = 2
MIN_FORWARD_REACH_PX = 8.0
DEFAULT_PLAYER_CENTER = (640.0, 420.0)
MEASURED_SOURCE = "measured"

REACH_DIRECTION_LABELS = {
    "up": "上",
    "down": "下",
    "left": "左",
    "right": "右",
}

Point = tuple[float, float]


class CalibrationAuditSink(Protocol):
    def emit(self, event: str, /, **fields: object) -> None: ...


def direction_for_point(
    x: float,
    y: float,
    *,
    center: Point = DEFAULT_PLAYER_CENTER,
) -> str:
    """Return the screen-relative cardinal direction from the player."""
    dx = float(x) - float(center[0])
    dy = float(y) - float(center[1])
    if abs(dx) >= abs(dy):
        return "right" if dx > 0.0 else "left"
    return "down" if dy > 0.0 else "up"


def _finite_point(point: object, *, label: str) -> Point:
    if not isinstance(point, (tuple, list)) or len(point) != 2:
        raise ValueError(f"{label} must be a pair of coordinates")
    raw_point: Any = point
    try:
        x = float(raw_point[0])
        y = float(raw_point[1])
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label} must contain finite numbers") from exc
    if not (math.isfinite(x) and math.isfinite(y)):
        raise ValueError(f"{label} must contain finite numbers")
    return (x, y)


def _radius(point: Point, center: Point) -> float:
    return math.hypot(point[0] - center[0], point[1] - center[1])


@dataclass(frozen=True)
class ForwardReachMeasurement:
    """One real, forward-swept reach band measured for a screen direction."""

    direction: str
    anchor: Point
    endpoint: Point
    player_center: Point = DEFAULT_PLAYER_CENTER
    source: str = MEASURED_SOURCE

    def __post_init__(self) -> None:
        if self.direction not in CARDINAL_DIRECTIONS:
            raise ValueError(f"Unsupported reach direction: {self.direction!r}")
        if self.source != MEASURED_SOURCE:
            raise ValueError("forward reach accepts real measured data only")
        anchor = _finite_point(self.anchor, label="anchor")
        endpoint = _finite_point(self.endpoint, label="endpoint")
        center = _finite_point(self.player_center, label="player_center")
        inner = _radius(anchor, center)
        outer = _radius(endpoint, center)
        if outer < MIN_FORWARD_REACH_PX:
            raise ValueError("forward reach endpoint is too close to the player")
        if outer <= inner + 1.0:
            raise ValueError("forward reach endpoint is not beyond the anchor")
        object.__setattr__(self, "anchor", anchor)
        object.__setattr__(self, "endpoint", endpoint)
        object.__setattr__(self, "player_center", center)

    @property
    def inner_radius(self) -> float:
        return _radius(self.anchor, self.player_center)

    @property
    def outer_radius(self) -> float:
        return _radius(self.endpoint, self.player_center)

    def is_reachable(self, x: float, y: float, *, margin_px: float = 0.0) -> bool:
        """Judge a fresh fish point in the same view as the measured turn.

        ``margin_px`` mirrors the old reach filter's tolerance: a slightly
        farther fish is accepted after pulling it toward the player by that
        margin.  It can never make a point inside the measured inner hole
        reachable.
        """
        try:
            px = float(x)
            py = float(y)
        except (TypeError, ValueError):
            return False
        if not (math.isfinite(px) and math.isfinite(py)):
            return False
        radius = math.hypot(
            px - self.player_center[0], py - self.player_center[1]
        )
        inner = self.inner_radius
        outer = self.outer_radius
        if inner <= radius <= outer:
            return True
        margin = max(0.0, float(margin_px))
        if margin <= 0.0 or radius <= outer:
            return False
        return inner <= max(0.0, radius - margin) <= outer

    def is_beyond_reach(self, x: float, y: float, *, margin_px: float = 0.0) -> bool:
        """Return True only when a point lies past the measured outer reach.

        Unlike :meth:`is_reachable`, this never rejects points inside the
        measured inner hole: a fish that walked closer than the anchor radius
        is still castable with a short flick, so a post-approach target switch
        must only guard against targets beyond the maximum cast radius.
        """
        try:
            px = float(x)
            py = float(y)
        except (TypeError, ValueError):
            return True
        if not (math.isfinite(px) and math.isfinite(py)):
            return True
        radius = math.hypot(
            px - self.player_center[0], py - self.player_center[1]
        )
        return radius > self.outer_radius + max(0.0, float(margin_px))

    def to_dict(self) -> dict[str, object]:
        return {
            "direction": self.direction,
            "anchor": [self.anchor[0], self.anchor[1]],
            "endpoint": [self.endpoint[0], self.endpoint[1]],
            "player_center": [self.player_center[0], self.player_center[1]],
            "source": self.source,
        }

    @classmethod
    def from_dict(cls, raw: object, *, expected_direction: str) -> ForwardReachMeasurement:
        if not isinstance(raw, dict):
            raise ValueError("forward reach measurement must be an object")
        if raw.get("direction") != expected_direction:
            raise ValueError("forward reach direction mismatch")
        if raw.get("source") != MEASURED_SOURCE:
            raise ValueError("forward reach source must be measured")
        return cls(
            direction=expected_direction,
            anchor=_finite_point(raw.get("anchor"), label="anchor"),
            endpoint=_finite_point(raw.get("endpoint"), label="endpoint"),
            player_center=_finite_point(
                raw.get("player_center", DEFAULT_PLAYER_CENTER),
                label="player_center",
            ),
            source=MEASURED_SOURCE,
        )


def _default_cache_path(mode: str, content_size: tuple[int, int]) -> Path:
    from maapetit.agent.runtime_paths import data_directory
    from maapetit.paths import app_root

    width, height = int(content_size[0]), int(content_size[1])
    return (
        data_directory(app_root())
        / "config"
        / "cast_aim_v2"
        / f"forward-reach-{mode}-{width}x{height}.json"
    )


class ForwardReachStore:
    """Global per-direction measured forward reach store (never auto-reset)."""

    def __init__(
        self,
        mode: str,
        content_size: tuple[int, int],
        *,
        path: Path | None = None,
        audit: CalibrationAuditSink | None = None,
    ) -> None:
        if mode not in ("coastal", "pond"):
            raise ValueError(f"Unsupported cast-aim reach mode: {mode}")
        width, height = content_size
        if width <= 0 or height <= 0:
            raise ValueError("cast-aim content size must be positive")
        self.mode = mode
        self.content_size = (int(width), int(height))
        self.path = Path(path) if path is not None else _default_cache_path(mode, self.content_size)
        self._audit = audit
        self._measurements: dict[str, ForwardReachMeasurement] = {}
        self._failures: dict[str, int] = {}
        self.last_load_error: str | None = None

    @property
    def measurements(self) -> dict[str, ForwardReachMeasurement]:
        return dict(self._measurements)

    @property
    def failures(self) -> dict[str, int]:
        return dict(self._failures)

    def measurement(self, direction: str) -> ForwardReachMeasurement | None:
        return self._measurements.get(direction)

    def measured_directions(self) -> tuple[str, ...]:
        return tuple(d for d in CARDINAL_DIRECTIONS if d in self._measurements)

    def failure_count(self, direction: str) -> int:
        if direction in self._measurements:
            return 0
        return min(MAX_DIRECTION_ATTEMPTS, int(self._failures.get(direction, 0)))

    def can_attempt(self, direction: str) -> bool:
        if direction not in CARDINAL_DIRECTIONS:
            return False
        return direction not in self._measurements and self.failure_count(direction) < MAX_DIRECTION_ATTEMPTS

    def _emit(self, event: str, **fields: object) -> None:
        if self._audit is not None:
            self._audit.emit(event, **fields)

    def _payload(self) -> dict[str, object]:
        return {
            "version": FORWARD_REACH_CACHE_VERSION,
            "kind": FORWARD_REACH_CACHE_KIND,
            "mode": self.mode,
            "content_size": [self.content_size[0], self.content_size[1]],
            "measurements": {
                direction: self._measurements[direction].to_dict()
                for direction in CARDINAL_DIRECTIONS
                if direction in self._measurements
            },
            "failures": {
                direction: self.failure_count(direction)
                for direction in CARDINAL_DIRECTIONS
                if self.failure_count(direction) > 0
            },
        }

    def _parse(self, raw: object) -> None:
        if not isinstance(raw, dict):
            raise ValueError("cache root must be an object")
        if raw.get("version") != FORWARD_REACH_CACHE_VERSION:
            raise ValueError("cache version mismatch")
        if raw.get("kind") != FORWARD_REACH_CACHE_KIND:
            raise ValueError("cache kind mismatch")
        if raw.get("mode") != self.mode:
            raise ValueError("cache mode mismatch")
        size = raw.get("content_size")
        if not isinstance(size, list) or size != [self.content_size[0], self.content_size[1]]:
            raise ValueError("cache size mismatch")
        measurements_raw = raw.get("measurements", {})
        failures_raw = raw.get("failures", {})
        if not isinstance(measurements_raw, dict) or not isinstance(failures_raw, dict):
            raise ValueError("cache sections must be objects")
        parsed: dict[str, ForwardReachMeasurement] = {}
        for direction, item in measurements_raw.items():
            if not isinstance(direction, str) or direction not in CARDINAL_DIRECTIONS:
                raise ValueError("cache has an unsupported direction")
            parsed[direction] = ForwardReachMeasurement.from_dict(
                item, expected_direction=direction
            )
        failures: dict[str, int] = {}
        for direction, count in failures_raw.items():
            if not isinstance(direction, str) or direction not in CARDINAL_DIRECTIONS:
                raise ValueError("failure has an unsupported direction")
            if isinstance(count, bool) or not isinstance(count, int):
                raise ValueError("failure count must be an integer")
            if direction in parsed:
                continue
            failures[direction] = max(0, min(MAX_DIRECTION_ATTEMPTS, int(count)))
        self._measurements = parsed
        self._failures = failures

    def load(self) -> bool:
        self.last_load_error = None
        try:
            text = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            self.last_load_error = "missing"
            return False
        except (OSError, ValueError, RecursionError) as exc:
            self.last_load_error = type(exc).__name__
            self._emit("forward_reach_load", ok=False, reason=self.last_load_error)
            return False
        try:
            raw = json.loads(text)
            self._parse(raw)
        except (ValueError, TypeError, RecursionError) as exc:
            self.last_load_error = type(exc).__name__
            self._measurements = {}
            self._failures = {}
            self._emit("forward_reach_load", ok=False, reason=self.last_load_error)
            return False
        self._emit(
            "forward_reach_load",
            ok=True,
            measured=list(self.measured_directions()),
            failures={d: self.failure_count(d) for d in CARDINAL_DIRECTIONS if self.failure_count(d)},
        )
        return True

    def save(self) -> bool:
        tmp: Path | None = None
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(
                dir=self.path.parent,
                mode="w",
                encoding="utf-8",
                delete=False,
            ) as stream:
                tmp = Path(stream.name)
                json.dump(self._payload(), stream, ensure_ascii=False, allow_nan=False)
            os.replace(tmp, self.path)
            tmp = None
            self._emit(
                "forward_reach_save",
                ok=True,
                measured=list(self.measured_directions()),
                failures={d: self.failure_count(d) for d in CARDINAL_DIRECTIONS if self.failure_count(d)},
            )
            return True
        except (OSError, ValueError, TypeError) as exc:
            self._emit("forward_reach_save", ok=False, reason=type(exc).__name__)
            return False
        finally:
            if tmp is not None:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass

    def mark_measured(
        self,
        direction: str,
        *,
        anchor: object,
        endpoint: object,
        player_center: object = DEFAULT_PLAYER_CENTER,
    ) -> ForwardReachMeasurement:
        """Persist one measurement; an existing direction is never overwritten."""
        if direction not in CARDINAL_DIRECTIONS:
            raise ValueError(f"Unsupported reach direction: {direction!r}")
        existing = self._measurements.get(direction)
        if existing is not None:
            return existing
        measurement = ForwardReachMeasurement(
            direction=direction,
            anchor=_finite_point(anchor, label="anchor"),
            endpoint=_finite_point(endpoint, label="endpoint"),
            player_center=_finite_point(player_center, label="player_center"),
        )
        previous_failure = self._failures.get(direction)
        self._measurements[direction] = measurement
        self._failures.pop(direction, None)
        if not self.save():
            self._measurements.pop(direction, None)
            if previous_failure is not None:
                self._failures[direction] = previous_failure
            raise OSError("forward reach measurement could not be persisted")
        return measurement

    def replace_measured(
        self,
        direction: str,
        *,
        anchor: object,
        endpoint: object,
        player_center: object = DEFAULT_PLAYER_CENTER,
    ) -> ForwardReachMeasurement:
        """Replace an existing measurement with new real evidence.

        Used by verified-catch reach learning.  The previous measurement is
        restored when the atomic save fails, so memory never outruns disk.
        """
        if direction not in CARDINAL_DIRECTIONS:
            raise ValueError(f"Unsupported reach direction: {direction!r}")
        existing = self._measurements.get(direction)
        if existing is None:
            raise ValueError("forward reach direction is not measured")
        measurement = ForwardReachMeasurement(
            direction=direction,
            anchor=_finite_point(anchor, label="anchor"),
            endpoint=_finite_point(endpoint, label="endpoint"),
            player_center=_finite_point(player_center, label="player_center"),
        )
        self._measurements[direction] = measurement
        if not self.save():
            self._measurements[direction] = existing
            raise OSError("forward reach measurement could not be persisted")
        return measurement

    def mark_failure(self, direction: str, *, reason: str = "") -> int:
        """Record one failed calibration attempt, even when it cannot persist."""
        if direction not in CARDINAL_DIRECTIONS:
            raise ValueError(f"Unsupported reach direction: {direction!r}")
        if direction in self._measurements:
            return 0
        count = min(MAX_DIRECTION_ATTEMPTS, self.failure_count(direction) + 1)
        self._failures[direction] = count
        persisted = self.save()
        self._emit(
            "forward_reach_failure",
            direction=direction,
            attempts=count,
            max_attempts=MAX_DIRECTION_ATTEMPTS,
            reason=reason,
            persisted=persisted,
        )
        return count

    def judge(self, direction: str, x: float, y: float, *, margin_px: float = 0.0) -> bool | None:
        """Return True/False for a measured direction, None when unfiltered."""
        measurement = self._measurements.get(direction)
        if measurement is None:
            return None
        return measurement.is_reachable(x, y, margin_px=margin_px)

    def is_beyond_reach(
        self, direction: str, x: float, y: float, *, margin_px: float = 0.0
    ) -> bool | None:
        """Return True when past the measured outer reach, None without data."""
        measurement = self._measurements.get(direction)
        if measurement is None:
            return None
        return measurement.is_beyond_reach(x, y, margin_px=margin_px)
