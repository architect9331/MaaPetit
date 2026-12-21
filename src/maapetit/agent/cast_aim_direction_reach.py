"""Per-direction reach measurements for the lazy four-direction filter gate.

The independent cast reticle is not reliable enough to model a whole fan from a
single mirrored map.  This module records what was actually measured for each
cardinal direction (``up``/``down``/``left``/``right``), remembers that a
direction has no water, and only builds a reach map when all four directions
are resolved *and* the saved group belongs to the current station.

A group is scoped by mode, resolution, a coarse water-mask signature and the
measured anchor.  Measurements are grouped by anchor; a group whose anchor or
station no longer matches is discarded instead of being mixed with the new
place.  Cached values are always written with ``source="measured"`` and a load
rejects any other source, so a builtin/mirrored/legacy map can never be
promoted to a real four-direction group.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import json
import math
import os
from pathlib import Path
import tempfile
import time
from typing import Any, Iterable, cast

import numpy as np

from maapetit.agent.cast_aim_reach import CastAimReachMap, reach_from_calibration

DIRECTION_REACH_CACHE_VERSION = 1
DIRECTION_REACH_CACHE_KIND = "reticle_direction_reach_v1"
CARDINAL_DIRECTIONS: tuple[str, ...] = ("up", "down", "left", "right")
_CARDINAL_SET = frozenset(CARDINAL_DIRECTIONS)

STATION_GRID = (8, 6)
STATION_MAX_MEAN_DIFF = 20.0
ANCHOR_TOLERANCE_PX = 24.0
MIN_MEASURED_RANGE_PX = 1.0
FAILURE_BASE_DELAY_S = 15.0
FAILURE_MAX_DELAY_S = 300.0
DEFAULT_PLAYER_CENTER = (640.0, 420.0)
MEASURED_SOURCE = "measured"

Point = tuple[float, float]
StationSignature = tuple[int, ...]


def _finite_point(value: object) -> Point | None:
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        return None
    try:
        x = float(cast(Any, value[0]))
        y = float(cast(Any, value[1]))
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(x) and math.isfinite(y)):
        return None
    return (x, y)


def _json_int(value: object) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    if not math.isfinite(number) or number != int(number):
        return None
    return int(number)


def _now(value: float | None) -> float:
    return time.time() if value is None else float(value)


def direction_for_point(
    x: float,
    y: float,
    *,
    center: Point = DEFAULT_PLAYER_CENTER,
) -> str:
    """Classify a fish somewhere on the four cardinal cast half-axes.

    Ties go to the horizontal axis; the exact centre point is treated as
    ``left`` so callers always receive a valid direction name.
    """
    dx = float(x) - center[0]
    dy = float(y) - center[1]
    if abs(dx) >= abs(dy):
        return "right" if dx > 0.0 else "left"
    return "down" if dy > 0.0 else "up"


def parse_direction_names(raw: object) -> tuple[str, ...]:
    """Parse a config value such as ``"up, left"`` or a list of names."""
    if raw is None:
        return ()
    if isinstance(raw, str):
        parts = [
            token.strip().lower()
            for chunk in raw.replace("，", ",").replace(";", ",").split(",")
            for token in chunk.split()
        ]
    elif isinstance(raw, (list, tuple, set, frozenset)):
        parts = []
        for item in raw:
            if not isinstance(item, str):
                raise ValueError("direction names must be strings")
            parts.append(item.strip().lower())
    else:
        raise ValueError("direction names must be a string or a list of strings")
    names: list[str] = []
    for name in parts:
        if not name:
            continue
        if name not in _CARDINAL_SET:
            raise ValueError(f"unsupported reach direction: {name!r}")
        if name not in names:
            names.append(name)
    return tuple(names)


def station_signature(
    water_mask: object,
    *,
    grid: tuple[int, int] = STATION_GRID,
) -> StationSignature | None:
    """Coarse water occupancy signature used to recognise the current station.

    The mask is sampled on a fixed normalised grid, so the same water layout at
    a different capture resolution yields the same signature.  A station move
    (or a different water body) changes enough cells to fail the tolerance in
    :func:`stations_match`.
    """
    cols, rows = int(grid[0]), int(grid[1])
    if cols <= 0 or rows <= 0 or water_mask is None:
        return None
    try:
        arr = np.asarray(water_mask)
    except (TypeError, ValueError):
        return None
    if arr.ndim != 2 or arr.size == 0:
        return None
    height, width = arr.shape
    if width < cols or height < rows:
        return None
    cells: list[int] = []
    for row in range(rows):
        y0 = row * height // rows
        y1 = (row + 1) * height // rows
        for col in range(cols):
            x0 = col * width // cols
            x1 = (col + 1) * width // cols
            cell = arr[y0:y1, x0:x1]
            if cell.size == 0:
                return None
            try:
                filled = int(np.count_nonzero(cell))
            except (TypeError, ValueError):
                return None
            cells.append(int(round(100.0 * filled / cell.size)))
    return tuple(cells)


def stations_match(
    left: object,
    right: object,
    *,
    max_mean_diff: float = STATION_MAX_MEAN_DIFF,
) -> bool:
    """Compare two station signatures with a bounded mean-occupancy tolerance."""
    if left is None or right is None:
        return False
    if not isinstance(left, (list, tuple)) or not isinstance(right, (list, tuple)):
        return False
    if len(left) != len(right) or not left:
        return False
    try:
        left_values = [int(cast(Any, value)) for value in left]
        right_values = [int(cast(Any, value)) for value in right]
    except (TypeError, ValueError):
        return False
    if any(value < 0 or value > 100 for value in left_values + right_values):
        return False
    total = sum(abs(a - b) for a, b in zip(left_values, right_values))
    return total / len(left_values) <= max_mean_diff


@dataclass(frozen=True)
class DirectionMeasurement:
    state: str
    endpoint: Point | None = None
    source: str = ""

    @property
    def resolved(self) -> bool:
        return self.state in ("measured", "no_water")


@dataclass
class DirectionReachGroup:
    station: StationSignature | None
    anchor: Point | None = None
    measurements: dict[str, DirectionMeasurement] = field(default_factory=dict)
    failures: dict[str, int] = field(default_factory=dict)
    retry_after: dict[str, float] = field(default_factory=dict)


class DirectionReachStore:
    """Persist and gate the four cardinal reach measurements for one station."""

    def __init__(
        self,
        mode: str,
        content_size: tuple[int, int],
        *,
        path: Path | None = None,
    ) -> None:
        if mode not in ("coastal", "pond"):
            raise ValueError(f"Unsupported cast-aim direction mode: {mode}")
        width, height = content_size
        if width <= 0 or height <= 0:
            raise ValueError("cast-aim content size must be positive")
        self.mode = mode
        self.content_size = (int(width), int(height))
        if path is None:
            from maapetit.agent.runtime_paths import data_directory
            from maapetit.paths import app_root

            path = (
                data_directory(app_root())
                / "config"
                / "cast_aim_v2"
                / f"direction-reach-{mode}-{int(width)}x{int(height)}.json"
            )
        self.path = Path(path)
        self.group: DirectionReachGroup | None = None
        self.last_load_error: str | None = None
        self._dirty = False
        self._station_verified = False
        self._revision = 0
        self._filter_cache_key: tuple[int, bool, bool] | None = None
        self._filter_cache: CastAimReachMap | None = None

    # ------------------------------------------------------------------
    # Persistence
    # ------------------------------------------------------------------
    def _validate_station(self, station: object) -> StationSignature:
        if not isinstance(station, (list, tuple)):
            raise ValueError("station signature must be a sequence of 0..100 integers")
        if len(station) != STATION_GRID[0] * STATION_GRID[1]:
            raise ValueError("station signature has the wrong cell count")
        values: list[int] = []
        for value in station:
            if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 100:
                raise ValueError("station signature values must be integers in 0..100")
            values.append(int(value))
        return tuple(values)

    def _point_in_bounds(self, point: Point, *, what: str) -> Point:
        width, height = self.content_size
        if not (0.0 <= point[0] <= width and 0.0 <= point[1] <= height):
            raise ValueError(f"{what} is outside cast-aim content bounds")
        return point

    def _validate_direction(self, direction: object) -> str:
        if direction not in _CARDINAL_SET:
            raise ValueError(f"Unsupported reach direction: {direction!r}")
        return str(direction)

    def _group_to_dict(self) -> dict[str, object]:
        assert self.group is not None
        group = self.group
        directions: dict[str, object] = {}
        for name in CARDINAL_DIRECTIONS:
            measurement = group.measurements.get(name)
            if measurement is None:
                continue
            if measurement.state == "measured":
                assert measurement.endpoint is not None
                directions[name] = {
                    "state": "measured",
                    "endpoint": [measurement.endpoint[0], measurement.endpoint[1]],
                    "source": MEASURED_SOURCE,
                }
            elif measurement.state == "no_water":
                directions[name] = {"state": "no_water"}
        failures: dict[str, object] = {}
        for name in CARDINAL_DIRECTIONS:
            measurement = group.measurements.get(name)
            if measurement is not None and measurement.resolved:
                continue
            if name not in group.failures:
                continue
            failures[name] = {
                "count": int(group.failures[name]),
                "retry_after": float(group.retry_after.get(name, 0.0)),
            }
        return {
            "version": DIRECTION_REACH_CACHE_VERSION,
            "kind": DIRECTION_REACH_CACHE_KIND,
            "mode": self.mode,
            "content_size": [self.content_size[0], self.content_size[1]],
            "station": None if group.station is None else list(group.station),
            "anchor": None if group.anchor is None else [group.anchor[0], group.anchor[1]],
            "directions": directions,
            "failures": failures,
        }

    def save(self) -> bool:
        """Persist pending changes atomically and report whether disk succeeded."""
        if self.group is None:
            return False
        if not self._dirty:
            return True
        tmp: Path | None = None
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(
                dir=self.path.parent, mode="w", encoding="utf-8", delete=False
            ) as stream:
                tmp = Path(stream.name)
                json.dump(self._group_to_dict(), stream, ensure_ascii=False, allow_nan=False)
            os.replace(tmp, self.path)
            tmp = None
            self._dirty = False
            return True
        except (OSError, ValueError, TypeError):
            return False
        finally:
            if tmp is not None:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass

    def _parse_group(
        self, raw: object
    ) -> tuple[DirectionReachGroup | None, str]:
        if not isinstance(raw, dict):
            return None, "not_dict"
        if (
            raw.get("version") != DIRECTION_REACH_CACHE_VERSION
            or raw.get("kind") != DIRECTION_REACH_CACHE_KIND
        ):
            return None, "bad_header"
        if raw.get("mode") != self.mode:
            return None, "mode_mismatch"
        raw_size = raw.get("content_size")
        if not isinstance(raw_size, list) or len(raw_size) != 2:
            return None, "bad_content_size"
        size = (_json_int(raw_size[0]), _json_int(raw_size[1]))
        if size != self.content_size:
            return None, "size_mismatch"

        raw_station = raw.get("station")
        station: StationSignature | None
        if raw_station is None:
            station = None
        else:
            if not isinstance(raw_station, list) or len(raw_station) != STATION_GRID[0] * STATION_GRID[1]:
                return None, "bad_station"
            values: list[int] = []
            for item in raw_station:
                value = _json_int(item)
                if value is None or not 0 <= value <= 100:
                    return None, "bad_station"
                values.append(value)
            station = tuple(values)

        anchor: Point | None = None
        raw_anchor = raw.get("anchor")
        if raw_anchor is not None:
            anchor = _finite_point(raw_anchor)
            if anchor is None:
                return None, "bad_anchor"
            if not (
                0.0 <= anchor[0] <= self.content_size[0]
                and 0.0 <= anchor[1] <= self.content_size[1]
            ):
                return None, "anchor_out_of_bounds"

        raw_directions = raw.get("directions")
        if not isinstance(raw_directions, dict):
            return None, "bad_directions"
        measurements: dict[str, DirectionMeasurement] = {}
        for name, item in raw_directions.items():
            if not isinstance(name, str) or name not in _CARDINAL_SET:
                return None, "unknown_direction"
            if not isinstance(item, dict):
                return None, "bad_direction_entry"
            state = item.get("state")
            if state == "no_water":
                measurements[name] = DirectionMeasurement(state="no_water")
                continue
            if state != "measured":
                return None, "bad_direction_state"
            if item.get("source", MEASURED_SOURCE) != MEASURED_SOURCE:
                return None, "unmeasured_source"
            endpoint = _finite_point(item.get("endpoint"))
            if endpoint is None:
                return None, "bad_endpoint"
            if not (
                0.0 <= endpoint[0] <= self.content_size[0]
                and 0.0 <= endpoint[1] <= self.content_size[1]
            ):
                return None, "endpoint_out_of_bounds"
            if anchor is None:
                return None, "anchor_missing"
            if math.hypot(endpoint[0] - anchor[0], endpoint[1] - anchor[1]) < MIN_MEASURED_RANGE_PX:
                return None, "endpoint_too_close"
            measurements[name] = DirectionMeasurement(
                state="measured", endpoint=endpoint, source=MEASURED_SOURCE
            )

        raw_failures = raw.get("failures", {})
        if not isinstance(raw_failures, dict):
            return None, "bad_failures"
        failures: dict[str, int] = {}
        retry_after: dict[str, float] = {}
        for name, item in raw_failures.items():
            if not isinstance(name, str) or name not in _CARDINAL_SET:
                return None, "unknown_failure_direction"
            resolved = measurements.get(name)
            if resolved is not None and resolved.resolved:
                continue
            if not isinstance(item, dict):
                return None, "bad_failure_entry"
            count = _json_int(item.get("count"))
            if count is None or count < 0:
                return None, "bad_failure_count"
            retry = item.get("retry_after")
            if isinstance(retry, bool) or not isinstance(retry, (int, float)):
                return None, "bad_retry_after"
            retry_value = float(retry)
            if not math.isfinite(retry_value):
                return None, "bad_retry_after"
            failures[name] = count
            retry_after[name] = retry_value

        return (
            DirectionReachGroup(
                station=station,
                anchor=anchor,
                measurements=measurements,
                failures=failures,
                retry_after=retry_after,
            ),
            "ok",
        )

    def reset_group(self) -> bool:
        """Discard the whole four-direction group and persist the empty state.

        Used after a full recalibration so the filter only comes back once a new
        station group has all four directions resolved again.  The empty group
        is written atomically (rather than only cleared in memory), so a later
        run cannot resurrect the pre-recalibration measurements.
        """
        self.group = DirectionReachGroup(station=None)
        self._dirty = True
        self._station_verified = False
        self._invalidate_filter()
        return self.save()

    def load(self) -> bool:
        """Load a saved group; loaded state still requires a matching station."""
        self.group = None
        self._dirty = False
        self._station_verified = False
        self._revision += 1
        try:
            text = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            self.last_load_error = "missing"
            return False
        except OSError:
            self.last_load_error = "unreadable"
            return False
        except RecursionError:
            self.last_load_error = "recursion"
            return False
        except ValueError:
            self.last_load_error = "bad_encoding"
            return False
        try:
            raw = json.loads(text)
        except (ValueError, RecursionError):
            self.last_load_error = "bad_json"
            return False
        group, reason = self._parse_group(raw)
        if group is None:
            self.last_load_error = reason
            return False
        self.group = group
        self.last_load_error = None
        return True

    # ------------------------------------------------------------------
    # Group / station state
    # ------------------------------------------------------------------
    @staticmethod
    def _has_content(group: DirectionReachGroup) -> bool:
        return bool(group.measurements or group.failures or group.anchor is not None)

    def _invalidate_filter(self) -> None:
        self._revision += 1

    def _reset_group(self, station: StationSignature) -> None:
        self.group = DirectionReachGroup(station=station)
        self._dirty = True
        self._station_verified = True
        self._invalidate_filter()

    def _ensure_group_for_station(self, station: StationSignature) -> None:
        if self.group is None:
            self._reset_group(station)
            return
        group = self.group
        if group.station is None:
            if self._has_content(group):
                self._reset_group(station)
            else:
                group.station = station
                self._station_verified = True
                self._invalidate_filter()
            return
        if not stations_match(group.station, station):
            self._reset_group(station)
            return
        self._station_verified = True

    def observe_station(self, station: StationSignature | None) -> str:
        """Register the current station and invalidate a mismatched old group.

        Returns ``"ignored"`` when no mask is available, ``"created"`` for a
        fresh empty group, ``"unchanged"`` for the same station, and ``"reset"``
        when a previously measured group was discarded.
        """
        if station is None:
            self._station_verified = False
            return "ignored"
        verified_station = self._validate_station(station)
        if self.group is None:
            self.group = DirectionReachGroup(station=verified_station)
            self._station_verified = True
            self._invalidate_filter()
            return "created"
        group = self.group
        if group.station is None:
            if self._has_content(group):
                self._reset_group(verified_station)
                self.save()
                return "reset"
            group.station = verified_station
            self._station_verified = True
            self._invalidate_filter()
            return "created"
        if stations_match(group.station, verified_station):
            self._station_verified = True
            if self._dirty:
                # A previous save failed; retrying here also lets the gate open
                # again once the disk problem is resolved.
                self.save()
            return "unchanged"
        if not self._has_content(group):
            self.group = DirectionReachGroup(station=verified_station)
            self._station_verified = True
            self._invalidate_filter()
            return "created"
        self._reset_group(verified_station)
        self.save()
        return "reset"

    # ------------------------------------------------------------------
    # Measurements / failures
    # ------------------------------------------------------------------
    def _ensure_for_station(self, station: object) -> None:
        verified_station = self._validate_station(station)
        self._ensure_group_for_station(verified_station)

    def mark_measured(
        self,
        direction: str,
        *,
        endpoint: Point,
        anchor: Point,
        station: StationSignature,
        source: str = MEASURED_SOURCE,
    ) -> bool:
        """Store a real calibration endpoint for one direction.

        Only ``source="measured"`` is accepted.  The method returns the result
        of the atomic save; a failed save still leaves the in-memory group
        incomplete for filtering until a later save succeeds.
        """
        name = self._validate_direction(direction)
        if source != MEASURED_SOURCE:
            raise ValueError("only real measured endpoints may be stored")
        endpoint_value = _finite_point(endpoint)
        anchor_value = _finite_point(anchor)
        if endpoint_value is None or anchor_value is None:
            raise ValueError("measured endpoints must be finite points")
        endpoint_value = self._point_in_bounds(endpoint_value, what="endpoint")
        anchor_value = self._point_in_bounds(anchor_value, what="anchor")
        if math.hypot(
            endpoint_value[0] - anchor_value[0], endpoint_value[1] - anchor_value[1]
        ) < MIN_MEASURED_RANGE_PX:
            raise ValueError("measured endpoint is too close to its anchor")
        self._ensure_for_station(station)
        group = self.group
        assert group is not None
        if group.anchor is None:
            group.anchor = anchor_value
        elif math.hypot(
            anchor_value[0] - group.anchor[0], anchor_value[1] - group.anchor[1]
        ) > ANCHOR_TOLERANCE_PX:
            # A different anchor is a different calibration group; never mix
            # old endpoints with the newly measured boundary.
            group.measurements.clear()
            group.failures.clear()
            group.retry_after.clear()
            group.anchor = anchor_value
        group.measurements[name] = DirectionMeasurement(
            state="measured", endpoint=endpoint_value, source=MEASURED_SOURCE
        )
        group.failures.pop(name, None)
        group.retry_after.pop(name, None)
        self._dirty = True
        self._invalidate_filter()
        return self.save()

    def mark_no_water(self, direction: str, *, station: StationSignature) -> bool:
        """Mark one direction as no-water/not-applicable, never as a boundary."""
        name = self._validate_direction(direction)
        self._ensure_for_station(station)
        group = self.group
        assert group is not None
        group.measurements[name] = DirectionMeasurement(state="no_water")
        group.failures.pop(name, None)
        group.retry_after.pop(name, None)
        self._dirty = True
        self._invalidate_filter()
        return self.save()

    def configure_no_water(
        self, directions: Iterable[str], *, station: StationSignature
    ) -> bool:
        """Apply configured no-water directions without overwriting measurements."""
        names = list(dict.fromkeys(self._validate_direction(name) for name in directions))
        if not names:
            return True
        verified_station = self._validate_station(station)
        self._ensure_group_for_station(verified_station)
        group = self.group
        assert group is not None
        changed = False
        for name in names:
            measurement = group.measurements.get(name)
            if measurement is not None and measurement.resolved:
                continue
            group.measurements[name] = DirectionMeasurement(state="no_water")
            group.failures.pop(name, None)
            group.retry_after.pop(name, None)
            changed = True
        if not changed:
            return True
        self._dirty = True
        self._invalidate_filter()
        return self.save()

    def mark_failure(
        self,
        direction: str,
        *,
        station: StationSignature,
        now: float | None = None,
    ) -> bool:
        """Record a failed attempt and set an exponential retry cooldown."""
        name = self._validate_direction(direction)
        self._ensure_for_station(station)
        group = self.group
        assert group is not None
        measurement = group.measurements.get(name)
        if measurement is not None and measurement.resolved:
            return True
        count = int(group.failures.get(name, 0)) + 1
        delay = min(
            FAILURE_BASE_DELAY_S * (2 ** min(count - 1, 16)),
            FAILURE_MAX_DELAY_S,
        )
        group.failures[name] = count
        group.retry_after[name] = _now(now) + delay
        self._dirty = True
        self._invalidate_filter()
        return self.save()

    def can_attempt(self, direction: str, *, now: float | None = None) -> bool:
        name = self._validate_direction(direction)
        group = self.group
        if group is None:
            return True
        measurement = group.measurements.get(name)
        if measurement is not None and measurement.resolved:
            return False
        if name not in group.failures:
            return True
        return _now(now) >= float(group.retry_after.get(name, 0.0))

    def failure_count(self, direction: str) -> int:
        name = self._validate_direction(direction)
        if self.group is None:
            return 0
        return int(self.group.failures.get(name, 0))

    def retry_after(self, direction: str) -> float:
        name = self._validate_direction(direction)
        if self.group is None:
            return 0.0
        return float(self.group.retry_after.get(name, 0.0))

    # ------------------------------------------------------------------
    # Read-only gate helpers
    # ------------------------------------------------------------------
    def state(self, direction: str) -> str:
        name = self._validate_direction(direction)
        if self.group is not None:
            measurement = self.group.measurements.get(name)
            if measurement is not None:
                return measurement.state
        return "pending"

    def direction_states(self) -> dict[str, str]:
        return {name: self.state(name) for name in CARDINAL_DIRECTIONS}

    @property
    def unresolved_directions(self) -> tuple[str, ...]:
        return tuple(name for name in CARDINAL_DIRECTIONS if self.state(name) == "pending")

    @property
    def is_complete(self) -> bool:
        return not self.unresolved_directions

    @property
    def anchor(self) -> Point | None:
        return None if self.group is None else self.group.anchor

    @property
    def station(self) -> StationSignature | None:
        return None if self.group is None else self.group.station

    @property
    def persisted(self) -> bool:
        return not self._dirty

    def _build_filter_map(self) -> CastAimReachMap | None:
        group = self.group
        if group is None:
            return None
        if not self._station_verified or self._dirty:
            return None
        if self.unresolved_directions:
            return None
        if group.anchor is None:
            return None
        measured = [
            (name, group.measurements[name].endpoint)
            for name in CARDINAL_DIRECTIONS
            if name in group.measurements
            and group.measurements[name].state == "measured"
            and group.measurements[name].endpoint is not None
        ]
        if len(measured) < 3:
            return None
        return reach_from_calibration(
            self.mode,
            self.content_size,
            group.anchor,
            [(name, endpoint[0], endpoint[1]) for name, endpoint in measured if endpoint is not None],
            source=MEASURED_SOURCE,
        )

    def filter_map(self) -> CastAimReachMap | None:
        """Return the measured four-direction map, or ``None`` while gated off.

        The map is enabled only when all four directions are resolved, the
        on-disk group is current, and the group's station matched this
        runtime.  A direction resolved as no-water contributes no synthetic
        endpoint; fewer than three real endpoints simply leave the filter off.
        """
        key = (self._revision, self._station_verified, self._dirty)
        if key != self._filter_cache_key:
            self._filter_cache = self._build_filter_map()
            self._filter_cache_key = key
        return self._filter_cache
