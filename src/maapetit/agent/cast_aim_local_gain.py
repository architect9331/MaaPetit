"""Optional local input-mapping table for the independent cast-aim entry.

The table stores absolute ``mouse counts / screen pixel`` values at measured
screen positions.  It is intentionally separate from the legacy flick cache and
from the new entry's global gain cache.  Only measured points belong here; the
shipped default rows are a read-only fallback in the entry and must never be
persisted as this user's calibration.  By default an absent, malformed, or
low-coverage table (fewer than two distinct measured points) does not enable a
persisted local gain table.  Sector-scoped tables may explicitly opt into a
one-point minimum so a sparse cold start survives between casts.
"""
from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
import json
import math
import os
from pathlib import Path
import tempfile

from maapetit.agent.cast_aim_calibration import CAST_AIM_GAIN_MAX, CAST_AIM_GAIN_MIN
from maapetit.agent.cast_aim_prediction import format_learning_audit

CACHE_VERSION = 1
OBSERVER_VERSION = "cast_reticle_v1"
MAX_QUERY_RADIUS_PX = 320.0
MIN_LOCAL_POINTS = 2
LOCAL_GAIN_UPDATE_WEIGHT = 0.35
LOCAL_GAIN_UPDATE_MAX_STEP_RATIO = 0.08
LOCAL_GAIN_OUTLIER_RATIO = 2.0
LOCAL_GAIN_POINT_MATCH_RADIUS_PX = 160.0
LOCAL_GAIN_MAX_POINTS = 64
LOCAL_GAIN_NEW_POINT_CONFIDENCE = 0.25


@dataclass(frozen=True)
class LocalGainPoint:
    x: float
    y: float
    mouse_per_screen_px_x: float
    mouse_per_screen_px_y: float
    confidence: float = 1.0
    samples: int = 1


@dataclass(frozen=True)
class LocalGainUpdate:
    previous: LocalGainPoint | None
    current: LocalGainPoint
    reason: str
    skipped: tuple[str | None, str | None] = (None, None)


def builtin_local_gain_points(
    mode: str, content_size: tuple[int, int] | None
) -> tuple[LocalGainPoint, ...]:
    """Convert the shipped default rows into the table's point type."""
    from maapetit.agent.cast_aim_defaults import default_local_points

    result: list[LocalGainPoint] = []
    for row in default_local_points(mode, content_size):
        try:
            x, y, gx, gy, confidence, samples = row
            result.append(LocalGainPoint(x, y, gx, gy, confidence, int(samples)))
        except (TypeError, ValueError):
            return ()
    return tuple(result)


def query_local_points(
    points: Sequence[LocalGainPoint], x: float, y: float
) -> tuple[float, float] | None:
    """Inverse-distance local gain query shared by the file table and built-in defaults."""
    if not points:
        return None
    nearest = sorted(
        ((math.hypot(p.x - x, p.y - y), p) for p in points),
        key=lambda item: item[0],
    )[:4]
    if not nearest or nearest[0][0] > MAX_QUERY_RADIUS_PX:
        return None
    weights: list[float] = []
    gx = gy = 0.0
    for distance, point in nearest:
        weight = (1.0 / (distance + 8.0)) * max(0.05, point.confidence)
        weights.append(weight)
        gx += point.mouse_per_screen_px_x * weight
        gy += point.mouse_per_screen_px_y * weight
    total = sum(weights)
    if total <= 0.0:
        return None
    return (gx / total, gy / total)


class CastAimLocalGainTable:
    """Atomic local-gain table with inverse-distance interpolation.

    ``min_persist_points`` is the minimum measured coverage required to load
    or save the table.  It defaults to ``MIN_LOCAL_POINTS`` (two) and is passed
    explicitly by sector-scoped callers that need one-point cold starts.
    """

    def __init__(
        self,
        mode: str,
        content_size: tuple[int, int],
        *,
        path: Path | None = None,
        audit: Callable[[str], None] | None = None,
        min_persist_points: int = MIN_LOCAL_POINTS,
    ) -> None:
        if mode not in ("coastal", "pond"):
            raise ValueError(f"Unsupported local-gain mode: {mode}")
        width, height = content_size
        if width <= 0 or height <= 0:
            raise ValueError("local-gain content size must be positive")
        if min_persist_points < 1:
            raise ValueError("local-gain min persist points must be at least 1")
        self.mode = mode
        self.content_size = (int(width), int(height))
        self.path = Path(path) if path is not None else None
        self._min_persist_points = int(min_persist_points)
        self._points: tuple[LocalGainPoint, ...] = ()
        self._last_observe_reason = ""
        self._dirty = False
        self._audit = audit
        self._audit_last_skip = ""

    def _audit_line(self, event: str, **fields: object) -> None:
        sink = self._audit
        if sink is None:
            return
        try:
            sink(format_learning_audit(event, fields))
        except Exception:
            pass

    @property
    def points(self) -> tuple[LocalGainPoint, ...]:
        return self._points

    @property
    def dirty(self) -> bool:
        """Whether in-memory observations still need an explicit flush."""
        return self._dirty

    @property
    def last_observe_reason(self) -> str:
        return self._last_observe_reason

    def set_points(self, points: Sequence[LocalGainPoint]) -> None:
        """Seed in-memory measured points without persisting them."""
        self._points = tuple(points)
        self._dirty = False

    def _can_persist(self, point_count: int) -> bool:
        return self.path is not None and point_count >= self._min_persist_points

    def _audit_observe(
        self,
        reason: str,
        *,
        x: object,
        y: object,
        gain_x: object,
        gain_y: object,
        skipped: Sequence[str | None],
        update: LocalGainUpdate | None = None,
    ) -> None:
        """Emit one structured local-table observation event (skip runs deduped)."""
        if self._audit is None:
            return
        if update is None:
            if reason == self._audit_last_skip:
                return
            self._audit_last_skip = reason
        else:
            self._audit_last_skip = ""
        previous = update.previous if update is not None else None
        current = update.current if update is not None else None
        self._audit_line(
            "local_gain",
            act="observe",
            result="updated" if update is not None else "skipped",
            reason=reason,
            x=x,
            y=y,
            gain_in_x=gain_x,
            gain_in_y=gain_y,
            skipped_x=skipped[0] if len(skipped) > 0 else None,
            skipped_y=skipped[1] if len(skipped) > 1 else None,
            prev_gx=previous.mouse_per_screen_px_x if previous is not None else None,
            prev_gy=previous.mouse_per_screen_px_y if previous is not None else None,
            cur_gx=current.mouse_per_screen_px_x if current is not None else None,
            cur_gy=current.mouse_per_screen_px_y if current is not None else None,
            confidence=current.confidence if current is not None else None,
            samples=current.samples if current is not None else None,
            points_n=len(self._points),
            dirty=self._dirty,
            path=str(self.path) if self.path is not None else "",
        )

    def flush(self) -> bool | None:
        """Persist pending observations once; return None when nothing is dirty."""
        if not self._dirty:
            return None
        saved = self.save(self._points)
        self._audit_line(
            "local_gain",
            act="flush",
            ok=bool(saved),
            points_n=len(self._points),
            path=str(self.path) if self.path is not None else "",
        )
        return saved

    def observe(
        self,
        x: float,
        y: float,
        *,
        gain_x: float | None = None,
        gain_y: float | None = None,
    ) -> LocalGainUpdate | None:
        """Apply one bounded local observation in memory for deferred persistence.

        An observation near an existing point updates that point's per-axis
        mouse/per-screen gain with a weighted EMA (capped at 8% of the current
        point value per axis).  Outside the nearest-point support radius a new
        low-confidence point is added only when both axes were measured and the
        table has room.  Invalid or wildly different samples are skipped instead
        of polluting the table.  Measured points stay in memory until the table
        reaches its configured minimum persisted coverage (two points by
        default); tables explicitly configured for partial coverage may mark a
        single measured point dirty.  Once covered, observations are written
        atomically by :meth:`flush`.
        """
        self._last_observe_reason = ""
        try:
            xf, yf = float(x), float(y)
        except (TypeError, ValueError):
            self._last_observe_reason = "invalid_position"
            self._audit_observe("invalid_position", x=x, y=y, gain_x=gain_x, gain_y=gain_y, skipped=(None, None))
            return None
        if (
            not math.isfinite(xf)
            or not math.isfinite(yf)
            or not (0.0 <= xf <= 1280.0 and 0.0 <= yf <= 720.0)
        ):
            self._last_observe_reason = "invalid_position"
            self._audit_observe("invalid_position", x=x, y=y, gain_x=gain_x, gain_y=gain_y, skipped=(None, None))
            return None
        values: list[float | None] = [None, None]
        skipped: list[str | None] = [None, None]
        for axis, raw in enumerate((gain_x, gain_y)):
            if raw is None:
                continue
            try:
                value = float(raw)
            except (TypeError, ValueError):
                skipped[axis] = "invalid_gain"
                continue
            if not math.isfinite(value) or not (
                CAST_AIM_GAIN_MIN <= value <= CAST_AIM_GAIN_MAX
            ):
                skipped[axis] = "axis_out_of_range"
                continue
            values[axis] = value
        if values[0] is None and values[1] is None:
            self._last_observe_reason = ",".join(item for item in skipped if item) or "no_observation"
            self._audit_observe(
                self._last_observe_reason,
                x=xf,
                y=yf,
                gain_x=gain_x,
                gain_y=gain_y,
                skipped=(skipped[0], skipped[1]),
            )
            return None

        nearest_index = -1
        nearest_distance = math.inf
        for index, point in enumerate(self._points):
            distance = math.hypot(point.x - xf, point.y - yf)
            if distance < nearest_distance:
                nearest_distance = distance
                nearest_index = index
        if nearest_index >= 0 and nearest_distance <= LOCAL_GAIN_POINT_MATCH_RADIUS_PX:
            old = self._points[nearest_index]
            proposed_axes = [
                old.mouse_per_screen_px_x,
                old.mouse_per_screen_px_y,
            ]
            changed = [False, False]
            for axis in (0, 1):
                value = values[axis]
                if value is None:
                    continue
                base = proposed_axes[axis]
                if (
                    not math.isfinite(base)
                    or base <= 0.0
                    or not math.isfinite(value / base)
                    or value / base < 1.0 / LOCAL_GAIN_OUTLIER_RATIO
                    or value / base > LOCAL_GAIN_OUTLIER_RATIO
                ):
                    skipped[axis] = "outlier_ratio"
                    continue
                delta = (value - base) * LOCAL_GAIN_UPDATE_WEIGHT
                max_step = base * LOCAL_GAIN_UPDATE_MAX_STEP_RATIO
                delta = max(-max_step, min(max_step, delta))
                proposed = round(
                    max(
                        CAST_AIM_GAIN_MIN,
                        min(CAST_AIM_GAIN_MAX, base + delta),
                    ),
                    4,
                )
                if abs(proposed - base) < 0.00005:
                    skipped[axis] = "no_change"
                    continue
                proposed_axes[axis] = proposed
                changed[axis] = True
            if not changed[0] and not changed[1]:
                self._last_observe_reason = (
                    "outlier_ratio"
                    if "outlier_ratio" in skipped
                    else "no_change"
                )
                self._audit_observe(
                    self._last_observe_reason,
                    x=xf,
                    y=yf,
                    gain_x=gain_x,
                    gain_y=gain_y,
                    skipped=(skipped[0], skipped[1]),
                )
                return None
            current = LocalGainPoint(
                x=old.x,
                y=old.y,
                mouse_per_screen_px_x=proposed_axes[0],
                mouse_per_screen_px_y=proposed_axes[1],
                confidence=old.confidence,
                samples=min(1_000_000, old.samples + 1),
            )
            updated = list(self._points)
            updated[nearest_index] = current
            updated = tuple(updated)
            self._points = updated
            if self._can_persist(len(updated)):
                self._dirty = True
            self._last_observe_reason = "ema_update"
            update = LocalGainUpdate(
                previous=old,
                current=current,
                reason="ema_update",
                skipped=(skipped[0], skipped[1]),
            )
            self._audit_observe(
                "ema_update",
                x=xf,
                y=yf,
                gain_x=gain_x,
                gain_y=gain_y,
                skipped=(skipped[0], skipped[1]),
                update=update,
            )
            return update

        if len(self._points) >= LOCAL_GAIN_MAX_POINTS:
            self._last_observe_reason = "point_limit"
            self._audit_observe(
                "point_limit",
                x=xf,
                y=yf,
                gain_x=gain_x,
                gain_y=gain_y,
                skipped=(skipped[0], skipped[1]),
            )
            return None
        if values[0] is None or values[1] is None:
            self._last_observe_reason = "new_point_requires_both_axes"
            self._audit_observe(
                "new_point_requires_both_axes",
                x=xf,
                y=yf,
                gain_x=gain_x,
                gain_y=gain_y,
                skipped=(skipped[0], skipped[1]),
            )
            return None
        current = LocalGainPoint(
            x=round(xf, 4),
            y=round(yf, 4),
            mouse_per_screen_px_x=round(float(values[0]), 4),
            mouse_per_screen_px_y=round(float(values[1]), 4),
            confidence=LOCAL_GAIN_NEW_POINT_CONFIDENCE,
            samples=1,
        )
        created = tuple(self._points) + (current,)
        self._points = created
        if self._can_persist(len(created)):
            self._dirty = True
        self._last_observe_reason = "created_point"
        update = LocalGainUpdate(
            previous=None,
            current=current,
            reason="created_point",
            skipped=(skipped[0], skipped[1]),
        )
        self._audit_observe(
            "created_point",
            x=xf,
            y=yf,
            gain_x=gain_x,
            gain_y=gain_y,
            skipped=(skipped[0], skipped[1]),
            update=update,
        )
        return update

    def load(self) -> bool:
        self._points = ()
        self._dirty = False
        ok = False
        reason = ""
        try:
            if self.path is None:
                reason = "no_path"
            else:
                data = json.loads(self.path.read_text(encoding="utf-8"))
                if not isinstance(data, dict):
                    reason = "invalid_payload"
                elif data.get("version") != CACHE_VERSION:
                    reason = "version_mismatch"
                elif data.get("observer") != OBSERVER_VERSION:
                    reason = "observer_mismatch"
                elif data.get("mode") not in (None, self.mode):
                    reason = "mode_mismatch"
                elif data.get("content_size") not in (None, list(self.content_size)):
                    reason = "resolution_mismatch"
                else:
                    raw_points = data.get("points")
                    points: list[LocalGainPoint] = []
                    if not isinstance(raw_points, list) or not raw_points:
                        reason = "invalid_points"
                    else:
                        valid = True
                        for raw in raw_points:
                            if not isinstance(raw, dict):
                                reason = "invalid_point"
                                valid = False
                                break
                            try:
                                x, y = float(raw["x"]), float(raw["y"])
                                gx, gy = float(raw["mouse_per_screen_px_x"]), float(raw["mouse_per_screen_px_y"])
                                if not (0.0 <= x <= 1280.0 and 0.0 <= y <= 720.0):
                                    reason = "invalid_point"
                                    valid = False
                                    break
                                if not (
                                    CAST_AIM_GAIN_MIN <= gx <= CAST_AIM_GAIN_MAX
                                    and CAST_AIM_GAIN_MIN <= gy <= CAST_AIM_GAIN_MAX
                                ):
                                    reason = "invalid_point"
                                    valid = False
                                    break
                                samples = int(raw.get("samples", 1))
                                if samples < 1:
                                    reason = "invalid_point"
                                    valid = False
                                    break
                                confidence = float(raw.get("confidence", 1.0))
                                if not (0.0 <= confidence <= 1.0):
                                    reason = "invalid_point"
                                    valid = False
                                    break
                                points.append(LocalGainPoint(x, y, gx, gy, confidence, samples))
                            except (KeyError, TypeError, ValueError):
                                reason = "invalid_point"
                                valid = False
                                break
                        if valid:
                            if len(points) < self._min_persist_points:
                                reason = "insufficient_points"
                            else:
                                self._points = tuple(points)
                                ok = True
                                reason = "loaded"
        except FileNotFoundError:
            reason = "missing"
        except ValueError:
            reason = "invalid_json"
        except OSError:
            reason = "read_error"
        except (KeyError, TypeError, RecursionError):
            reason = "invalid_payload"
        if not ok:
            self._points = ()
        self._audit_line(
            "local_gain",
            act="load",
            ok=ok,
            reason=reason,
            points_n=len(self._points),
            path=str(self.path) if self.path is not None else "",
            mode=self.mode,
            content_size=self.content_size,
        )
        return ok

    def query(self, x: float, y: float) -> tuple[float, float] | None:
        """Return local gain at (x,y), or None outside the calibrated support."""
        return query_local_points(self._points, x, y)

    def save(self, points: tuple[LocalGainPoint, ...]) -> bool:
        ok = False
        reason = ""
        if self.path is None or len(points) < self._min_persist_points:
            reason = "no_path" if self.path is None else "too_few_points"
        else:
            for point in points:
                if not (0.0 <= point.x <= 1280.0 and 0.0 <= point.y <= 720.0):
                    reason = "invalid_point"
                    break
                if not (
                    CAST_AIM_GAIN_MIN <= point.mouse_per_screen_px_x <= CAST_AIM_GAIN_MAX
                    and CAST_AIM_GAIN_MIN <= point.mouse_per_screen_px_y <= CAST_AIM_GAIN_MAX
                ):
                    reason = "invalid_point"
                    break
                if not (0.0 <= point.confidence <= 1.0) or point.samples < 1:
                    reason = "invalid_point"
                    break
            else:
                tmp: Path | None = None
                try:
                    self.path.parent.mkdir(parents=True, exist_ok=True)
                    with tempfile.NamedTemporaryFile(
                        dir=self.path.parent, mode="w", encoding="utf-8", delete=False,
                    ) as stream:
                        tmp = Path(stream.name)
                        json.dump(
                            {
                                "version": CACHE_VERSION,
                                "observer": OBSERVER_VERSION,
                                "mode": self.mode,
                                "content_size": list(self.content_size),
                                "points": [
                                    {
                                        "x": p.x,
                                        "y": p.y,
                                        "mouse_per_screen_px_x": p.mouse_per_screen_px_x,
                                        "mouse_per_screen_px_y": p.mouse_per_screen_px_y,
                                        "confidence": p.confidence,
                                        "samples": p.samples,
                                    }
                                    for p in points
                                ],
                            },
                            stream,
                            allow_nan=False,
                        )
                    os.replace(tmp, self.path)
                    tmp = None
                    self._points = tuple(points)
                    self._dirty = False
                    ok = True
                    reason = "saved"
                except ValueError:
                    reason = "invalid_json"
                except OSError:
                    reason = "write_error"
                finally:
                    if tmp is not None:
                        try:
                            tmp.unlink(missing_ok=True)
                        except OSError:
                            pass
        self._audit_line(
            "local_gain",
            act="save",
            ok=ok,
            reason=reason,
            points_n=len(points),
            path=str(self.path) if self.path is not None else "",
            dirty=self._dirty,
        )
        return ok
