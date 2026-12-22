"""Self-learning of the forward reach outer boundary from verified catches.

The forward reach measurement (``cast_aim_forward_reach``) is the real
per-direction "max cast range" used by the inland turn gate.  Only a verified
catch (``CastCaught``) outside the current outer boundary of the fish's own
pre-turn direction may extend that one direction.  Other directions are never
touched, and unmeasured directions are never synthesised.

Tolerance rule
--------------
The tolerance starts at 10 px.  It is the minimum overshoot beyond the current
outer boundary needed to trigger an update: evidence within the tolerance is
counted (attempts) but never applied.  After every committed update the
tolerance shrinks by 2 px and stabilises at 3 px, so later updates react to
smaller overshoots and the final boundary settles within 3 px.

Formula (R = current outer radius, t = tolerance, r = verified catch radius,
r > R + t)::

    R' = max(R, min(r, R + MAX_GROWTH_PER_UPDATE_PX, MAX_OUTER_RADIUS_PX))
    t' = max(3, t - 2)

Consecutive beyond-tolerance catches each commit an update.  The endpoint
keeps the measured anchor and lies on the ray from player_center through the
fish at radius R'.  The reticle reach map's centre hole is not changed here.

The learning state is persisted next to the forward reach cache as
``reach-max-learning-{mode}-{width}x{height}.json``.  That file is also the
read-only JSON consumed by the website: it contains each direction's original
outer radius, current outer radius, delta, tolerance, counts and history.
"""
from __future__ import annotations

import json
import math
import os
import tempfile
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, cast

from maapetit.agent.cast_aim_forward_reach import (
    CARDINAL_DIRECTIONS,
    DEFAULT_PLAYER_CENTER,
    REACH_DIRECTION_LABELS,
    CalibrationAuditSink,
    ForwardReachMeasurement,
    ForwardReachStore,
    Point,
)

LEARNING_INITIAL_TOLERANCE_PX = 10.0
LEARNING_MIN_TOLERANCE_PX = 3.0
LEARNING_TOLERANCE_STEP_PX = 2.0
MAX_GROWTH_PER_UPDATE_PX = 60.0
MAX_OUTER_RADIUS_PX = 2000.0
LEARNING_EXPORT_VERSION = 1
LEARNING_EXPORT_KIND = "reticle_forward_reach_learning_v1"
LEARNING_SOURCE = "verified_catch"
LEARNING_HISTORY_LIMIT = 20


def _timestamp(now: datetime | None) -> str:
    moment = now if now is not None else datetime.now(timezone.utc)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc).isoformat(timespec="seconds")


def _finite(value: object) -> float | None:
    if isinstance(value, bool):
        return None
    try:
        number = float(cast(Any, value))
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _bounded(value: object, *, default: float, minimum: float, maximum: float) -> float:
    number = _finite(value)
    if number is None:
        return default
    return max(minimum, min(maximum, number))


def _count(value: object) -> int:
    if isinstance(value, bool):
        return 0
    if isinstance(value, int):
        return max(0, value)
    number = _finite(value)
    if number is None or number < 0.0:
        return 0
    return int(number)


def next_tolerance(current: float) -> float:
    """Tolerance shrinks by 2 px per committed update and stops at 3 px."""
    return max(LEARNING_MIN_TOLERANCE_PX, float(current) - LEARNING_TOLERANCE_STEP_PX)


def _sanitize_history_entry(raw: object) -> dict[str, object] | None:
    if not isinstance(raw, dict):
        return None
    entry: dict[str, object] = {}
    for key in ("at", "source"):
        value = raw.get(key)
        if isinstance(value, str):
            entry[key] = value
    for key in (
        "before_outer_px",
        "after_outer_px",
        "delta_px",
        "evidence_px",
        "tolerance_before_px",
        "tolerance_after_px",
    ):
        number = _finite(raw.get(key))
        if number is not None:
            entry[key] = round(number, 1)
    return entry or None


@dataclass(frozen=True)
class ReachLearningState:
    """Persistent per-direction learning state."""

    direction: str
    tolerance_px: float = LEARNING_INITIAL_TOLERANCE_PX
    updates: int = 0
    attempts: int = 0
    original_outer_px: float | None = None
    last_evidence_px: float | None = None
    last_update_at: str = ""
    history: tuple[dict[str, object], ...] = ()

    def to_dict(self) -> dict[str, object]:
        return {
            "direction": self.direction,
            "tolerance_px": self.tolerance_px,
            "updates": self.updates,
            "attempts": self.attempts,
            "original_outer_px": self.original_outer_px,
            "last_evidence_px": self.last_evidence_px,
            "last_update_at": self.last_update_at,
            "source": LEARNING_SOURCE,
            "history": [dict(item) for item in self.history],
        }

    @classmethod
    def from_dict(cls, direction: str, raw: object) -> "ReachLearningState":
        if not isinstance(raw, dict):
            return cls(direction)
        original = _finite(raw.get("original_outer_px"))
        last_evidence = _finite(raw.get("last_evidence_px"))
        history_raw = raw.get("history", [])
        history: list[dict[str, object]] = []
        if isinstance(history_raw, list):
            for item in history_raw[-LEARNING_HISTORY_LIMIT:]:
                clean = _sanitize_history_entry(item)
                if clean is not None:
                    history.append(clean)
        last_update_at = raw.get("last_update_at")
        return cls(
            direction=direction,
            tolerance_px=_bounded(
                raw.get("tolerance_px"),
                default=LEARNING_INITIAL_TOLERANCE_PX,
                minimum=LEARNING_MIN_TOLERANCE_PX,
                maximum=LEARNING_INITIAL_TOLERANCE_PX,
            ),
            updates=_count(raw.get("updates", 0)),
            attempts=_count(raw.get("attempts", 0)),
            original_outer_px=(
                round(original, 1) if original is not None and original > 0.0 else None
            ),
            last_evidence_px=(
                round(last_evidence, 1)
                if last_evidence is not None and last_evidence >= 0.0
                else None
            ),
            last_update_at=last_update_at if isinstance(last_update_at, str) else "",
            history=tuple(history),
        )


@dataclass(frozen=True)
class ReachLearningUpdate:
    """Outcome of one verified catch, suitable for logs and audit."""

    direction: str
    changed: bool
    reason: str
    before_outer_px: float | None = None
    after_outer_px: float | None = None
    delta_px: float = 0.0
    evidence_radius_px: float | None = None
    tolerance_before_px: float | None = None
    tolerance_after_px: float | None = None
    attempts: int = 0
    updated_at: str = ""
    source: str = LEARNING_SOURCE

    def to_dict(self) -> dict[str, object]:
        return {
            "direction": self.direction,
            "changed": self.changed,
            "reason": self.reason,
            "before_outer_px": (
                round(self.before_outer_px, 1) if self.before_outer_px is not None else None
            ),
            "after_outer_px": (
                round(self.after_outer_px, 1) if self.after_outer_px is not None else None
            ),
            "delta_px": round(self.delta_px, 1),
            "evidence_radius_px": (
                round(self.evidence_radius_px, 1)
                if self.evidence_radius_px is not None
                else None
            ),
            "tolerance_before_px": self.tolerance_before_px,
            "tolerance_after_px": self.tolerance_after_px,
            "attempts": self.attempts,
            "updated_at": self.updated_at,
            "source": self.source,
        }


def describe_learning_update(update: ReachLearningUpdate) -> str:
    """Human-readable Chinese log line; empty when nothing worth logging."""
    label = REACH_DIRECTION_LABELS.get(update.direction, update.direction or "?")
    if update.changed:
        return (
            f"前向可达自学习[{label}]：外边界 {update.before_outer_px:.1f}px → "
            f"{update.after_outer_px:.1f}px（+{update.delta_px:.1f}px），"
            f"容差 {update.tolerance_before_px:.0f}px → {update.tolerance_after_px:.0f}px，"
            f"实测半径 {update.evidence_radius_px:.1f}px。"
        )
    if update.reason == "within-tolerance":
        return (
            f"前向可达自学习[{label}]：实测半径 {update.evidence_radius_px:.1f}px "
            f"未超过当前边界+容差（{update.before_outer_px:.1f}+"
            f"{update.tolerance_before_px:.0f}px），本次不更新。"
        )
    if update.reason == "save-failed":
        return f"前向可达自学习[{label}]写入失败，内存边界保持不变。"
    return ""


def learning_path_for_store(store: ForwardReachStore) -> Path:
    """The website JSON lives next to the forward reach cache."""
    width, height = store.content_size
    return store.path.parent / f"reach-max-learning-{store.mode}-{width}x{height}.json"


def _default_learning_path(mode: str, content_size: tuple[int, int]) -> Path:
    from maapetit.agent.runtime_paths import data_directory
    from maapetit.paths import app_root

    width, height = int(content_size[0]), int(content_size[1])
    return (
        data_directory(app_root())
        / "config"
        / "cast_aim_v2"
        / f"reach-max-learning-{mode}-{width}x{height}.json"
    )


class ReachLearningStore:
    """Persistent per-direction learning state plus website-readable export."""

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
        self.path = (
            Path(path)
            if path is not None
            else _default_learning_path(mode, self.content_size)
        )
        self._audit = audit
        self._states = {
            direction: ReachLearningState(direction) for direction in CARDINAL_DIRECTIONS
        }
        self.last_load_error: str | None = None
        self.load()

    @property
    def states(self) -> dict[str, ReachLearningState]:
        return dict(self._states)

    def _emit(self, event: str, **fields: object) -> None:
        if self._audit is not None:
            self._audit.emit(event, **fields)

    def load(self) -> bool:
        self.last_load_error = None
        try:
            text = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            self.last_load_error = "missing"
            return False
        except (OSError, ValueError, RecursionError) as exc:
            self.last_load_error = type(exc).__name__
            self._emit("reach_learning_load", ok=False, reason=self.last_load_error)
            return False
        try:
            states = self._parse(json.loads(text))
        except (ValueError, TypeError, RecursionError) as exc:
            self.last_load_error = type(exc).__name__
            self._emit("reach_learning_load", ok=False, reason=self.last_load_error)
            return False
        self._states = states
        self._emit(
            "reach_learning_load",
            ok=True,
            tolerance={d: self._states[d].tolerance_px for d in CARDINAL_DIRECTIONS},
            updates={d: self._states[d].updates for d in CARDINAL_DIRECTIONS},
        )
        return True

    def _parse(self, raw: object) -> dict[str, ReachLearningState]:
        if not isinstance(raw, dict):
            raise ValueError("learning root must be an object")
        if raw.get("version") != LEARNING_EXPORT_VERSION:
            raise ValueError("learning version mismatch")
        if raw.get("kind") != LEARNING_EXPORT_KIND:
            raise ValueError("learning kind mismatch")
        if raw.get("mode") != self.mode:
            raise ValueError("learning mode mismatch")
        size = raw.get("content_size")
        if not isinstance(size, list) or size != [
            self.content_size[0],
            self.content_size[1],
        ]:
            raise ValueError("learning size mismatch")
        directions_raw = raw.get("directions", {})
        if not isinstance(directions_raw, dict):
            raise ValueError("learning directions must be an object")
        directions_map = cast(dict[str, object], directions_raw)
        states = {
            direction: ReachLearningState(direction) for direction in CARDINAL_DIRECTIONS
        }
        for direction in CARDINAL_DIRECTIONS:
            if direction in directions_map:
                states[direction] = ReachLearningState.from_dict(
                    direction, directions_map[direction]
                )
        return states

    def _direction_payload(
        self,
        store: ForwardReachStore,
        direction: str,
        override: tuple[ReachLearningState, ForwardReachMeasurement] | None = None,
    ) -> dict[str, object]:
        if override is not None:
            state, measurement = override
        else:
            state = self._states[direction]
            measurement = store.measurement(direction)
        current = measurement.outer_radius if measurement is not None else None
        original = state.original_outer_px
        if original is None:
            original = current
        delta = (
            current - original if current is not None and original is not None else None
        )
        return {
            "measured": measurement is not None,
            "original_outer_px": round(original, 1) if original is not None else None,
            "current_outer_px": round(current, 1) if current is not None else None,
            "delta_px": round(delta, 1) if delta is not None else None,
            "tolerance_px": round(state.tolerance_px, 1),
            "updates": state.updates,
            "attempts": state.attempts,
            "last_update_at": state.last_update_at,
            "last_evidence_px": (
                round(state.last_evidence_px, 1)
                if state.last_evidence_px is not None
                else None
            ),
            "source": LEARNING_SOURCE,
            "history": [dict(item) for item in state.history],
            "inner_px": (
                round(measurement.inner_radius, 1)
                if measurement is not None
                else None
            ),
            "anchor": list(measurement.anchor) if measurement is not None else None,
            "endpoint": list(measurement.endpoint) if measurement is not None else None,
            "player_center": (
                list(measurement.player_center)
                if measurement is not None
                else list(DEFAULT_PLAYER_CENTER)
            ),
        }

    def _payload(
        self,
        store: ForwardReachStore,
        *,
        override_direction: str = "",
        override: tuple[ReachLearningState, ForwardReachMeasurement] | None = None,
        updated_at: str | None = None,
    ) -> dict[str, object]:
        directions: dict[str, object] = {}
        for direction in CARDINAL_DIRECTIONS:
            item_override = override if direction == override_direction else None
            directions[direction] = self._direction_payload(store, direction, item_override)
        player_center: list[float] = list(DEFAULT_PLAYER_CENTER)
        for measurement in store.measurements.values():
            player_center = list(measurement.player_center)
            break
        return {
            "version": LEARNING_EXPORT_VERSION,
            "kind": LEARNING_EXPORT_KIND,
            "mode": self.mode,
            "content_size": [self.content_size[0], self.content_size[1]],
            "updated_at": updated_at or _timestamp(None),
            "player_center": player_center,
            "rules": {
                "initial_tolerance_px": LEARNING_INITIAL_TOLERANCE_PX,
                "min_tolerance_px": LEARNING_MIN_TOLERANCE_PX,
                "tolerance_step_px": LEARNING_TOLERANCE_STEP_PX,
                "max_growth_per_update_px": MAX_GROWTH_PER_UPDATE_PX,
                "max_outer_radius_px": MAX_OUTER_RADIUS_PX,
                "source": LEARNING_SOURCE,
            },
            "directions": directions,
        }

    def _write(self, payload: dict[str, object]) -> bool:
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
                json.dump(payload, stream, ensure_ascii=False, allow_nan=False)
            os.replace(tmp, self.path)
            tmp = None
            self._emit("reach_learning_save", ok=True, file=self.path.name)
            return True
        except (OSError, ValueError, TypeError) as exc:
            self._emit("reach_learning_save", ok=False, reason=type(exc).__name__)
            return False
        finally:
            if tmp is not None:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass

    def sync_export(self, store: ForwardReachStore) -> bool:
        """Refresh the website JSON without changing any learned state."""
        return self._write(self._payload(store))

    def _commit_state(
        self,
        store: ForwardReachStore,
        direction: str,
        state: ReachLearningState,
        *,
        updated_at: str,
    ) -> bool:
        measurement = store.measurement(direction)
        if measurement is None:
            return False
        payload = self._payload(
            store,
            override_direction=direction,
            override=(state, measurement),
            updated_at=updated_at,
        )
        if not self._write(payload):
            return False
        self._states[direction] = state
        return True

    def learn(
        self,
        store: ForwardReachStore,
        direction: str,
        fish_xy: Point | list[float],
        *,
        now: datetime | None = None,
    ) -> ReachLearningUpdate:
        """Apply one verified catch to exactly one direction's outer boundary."""
        timestamp = _timestamp(now)
        if direction not in CARDINAL_DIRECTIONS:
            return ReachLearningUpdate("", False, "invalid-direction", updated_at=timestamp)
        measurement = store.measurement(direction)
        if measurement is None:
            return ReachLearningUpdate(direction, False, "unmeasured", updated_at=timestamp)
        if not isinstance(fish_xy, (tuple, list)) or len(fish_xy) != 2:
            return ReachLearningUpdate(direction, False, "invalid", updated_at=timestamp)
        fx = _finite(fish_xy[0])
        fy = _finite(fish_xy[1])
        if fx is None or fy is None:
            return ReachLearningUpdate(direction, False, "invalid", updated_at=timestamp)
        center = measurement.player_center
        radius = math.hypot(fx - center[0], fy - center[1])
        outer = measurement.outer_radius
        state = self._states[direction]
        tolerance = state.tolerance_px
        if radius <= measurement.inner_radius or radius <= outer:
            return ReachLearningUpdate(
                direction,
                False,
                "inside",
                before_outer_px=outer,
                after_outer_px=outer,
                evidence_radius_px=radius,
                tolerance_before_px=tolerance,
                tolerance_after_px=tolerance,
                attempts=state.attempts,
                updated_at=timestamp,
            )
        attempts = state.attempts + 1
        if radius <= outer + tolerance or outer >= MAX_OUTER_RADIUS_PX:
            reason = (
                "within-tolerance"
                if radius <= outer + tolerance
                else "max-outer"
            )
            next_state = replace(
                state, attempts=attempts, last_evidence_px=round(radius, 1)
            )
            if not self._commit_state(store, direction, next_state, updated_at=timestamp):
                return ReachLearningUpdate(
                    direction,
                    False,
                    "save-failed",
                    before_outer_px=outer,
                    after_outer_px=outer,
                    evidence_radius_px=radius,
                    tolerance_before_px=tolerance,
                    tolerance_after_px=tolerance,
                    attempts=state.attempts,
                    updated_at=timestamp,
                )
            self._emit(
                "forward_reach_learn",
                direction=direction,
                accepted=False,
                reason=reason,
                fish_radius_px=round(radius, 1),
                outer_px=round(outer, 1),
                tolerance_px=tolerance,
                attempts=attempts,
                source=LEARNING_SOURCE,
            )
            return ReachLearningUpdate(
                direction,
                False,
                reason,
                before_outer_px=outer,
                after_outer_px=outer,
                evidence_radius_px=radius,
                tolerance_before_px=tolerance,
                tolerance_after_px=tolerance,
                attempts=attempts,
                updated_at=timestamp,
            )
        target_radius = min(
            radius, outer + MAX_GROWTH_PER_UPDATE_PX, MAX_OUTER_RADIUS_PX
        )
        if target_radius <= outer + 0.05:
            next_state = replace(
                state, attempts=attempts, last_evidence_px=round(radius, 1)
            )
            if not self._commit_state(store, direction, next_state, updated_at=timestamp):
                return ReachLearningUpdate(
                    direction,
                    False,
                    "save-failed",
                    before_outer_px=outer,
                    after_outer_px=outer,
                    evidence_radius_px=radius,
                    tolerance_before_px=tolerance,
                    tolerance_after_px=tolerance,
                    attempts=state.attempts,
                    updated_at=timestamp,
                )
            return ReachLearningUpdate(
                direction,
                False,
                "no-growth",
                before_outer_px=outer,
                after_outer_px=outer,
                evidence_radius_px=radius,
                tolerance_before_px=tolerance,
                tolerance_after_px=tolerance,
                attempts=attempts,
                updated_at=timestamp,
            )
        endpoint = (
            center[0] + (fx - center[0]) / radius * target_radius,
            center[1] + (fy - center[1]) / radius * target_radius,
        )
        candidate = ForwardReachMeasurement(
            direction=direction,
            anchor=measurement.anchor,
            endpoint=endpoint,
            player_center=center,
            source=measurement.source,
        )
        new_tolerance = next_tolerance(tolerance)
        delta = target_radius - outer
        history_entry: dict[str, object] = {
            "at": timestamp,
            "before_outer_px": round(outer, 1),
            "after_outer_px": round(target_radius, 1),
            "delta_px": round(delta, 1),
            "evidence_px": round(radius, 1),
            "tolerance_before_px": round(tolerance, 1),
            "tolerance_after_px": round(new_tolerance, 1),
            "source": LEARNING_SOURCE,
        }
        next_state = replace(
            state,
            tolerance_px=new_tolerance,
            updates=state.updates + 1,
            attempts=attempts,
            original_outer_px=(
                state.original_outer_px
                if state.original_outer_px is not None
                else round(outer, 1)
            ),
            last_evidence_px=round(radius, 1),
            last_update_at=timestamp,
            history=(state.history + (history_entry,))[-LEARNING_HISTORY_LIMIT:],
        )
        payload = self._payload(
            store,
            override_direction=direction,
            override=(next_state, candidate),
            updated_at=timestamp,
        )
        if not self._write(payload):
            return ReachLearningUpdate(
                direction,
                False,
                "save-failed",
                before_outer_px=outer,
                after_outer_px=outer,
                evidence_radius_px=radius,
                tolerance_before_px=tolerance,
                tolerance_after_px=tolerance,
                attempts=state.attempts,
                updated_at=timestamp,
            )
        try:
            store.replace_measured(
                direction,
                anchor=measurement.anchor,
                endpoint=endpoint,
                player_center=center,
            )
        except (OSError, ValueError):
            # The forward cache kept its previous value; restore the export too.
            self._write(self._payload(store, updated_at=timestamp))
            return ReachLearningUpdate(
                direction,
                False,
                "save-failed",
                before_outer_px=outer,
                after_outer_px=outer,
                evidence_radius_px=radius,
                tolerance_before_px=tolerance,
                tolerance_after_px=tolerance,
                attempts=state.attempts,
                updated_at=timestamp,
            )
        self._states[direction] = next_state
        self._emit(
            "forward_reach_learn",
            direction=direction,
            accepted=True,
            reason="updated",
            fish_radius_px=round(radius, 1),
            before_outer_px=round(outer, 1),
            after_outer_px=round(target_radius, 1),
            delta_px=round(delta, 1),
            tolerance_before_px=tolerance,
            tolerance_after_px=new_tolerance,
            attempts=attempts,
            updates=next_state.updates,
            source=LEARNING_SOURCE,
        )
        return ReachLearningUpdate(
            direction,
            True,
            "updated",
            before_outer_px=outer,
            after_outer_px=target_radius,
            delta_px=delta,
            evidence_radius_px=radius,
            tolerance_before_px=tolerance,
            tolerance_after_px=new_tolerance,
            attempts=attempts,
            updated_at=timestamp,
        )


def learning_store_for(
    store: ForwardReachStore,
    *,
    audit: CalibrationAuditSink | None = None,
) -> ReachLearningStore:
    """Open the learning state that belongs to a forward reach cache."""
    return ReachLearningStore(
        store.mode,
        store.content_size,
        path=learning_path_for_store(store),
        audit=audit,
    )


def sync_learning_export(
    store: ForwardReachStore,
    *,
    audit: CalibrationAuditSink | None = None,
) -> bool:
    """Best-effort refresh for the website JSON; never raises on I/O failure."""
    if not isinstance(store, ForwardReachStore):
        return False
    try:
        learning = learning_store_for(store, audit=audit)
    except (OSError, ValueError):
        return False
    return learning.sync_export(store)


def learn_from_verified_catch(
    store: ForwardReachStore,
    direction: str,
    fish_xy: Point | list[float],
    *,
    audit: CalibrationAuditSink | None = None,
    now: datetime | None = None,
    learning_store: ReachLearningStore | None = None,
) -> ReachLearningUpdate:
    """Apply one verified catch to exactly one direction's outer boundary."""
    if not isinstance(store, ForwardReachStore):
        return ReachLearningUpdate(
            direction, False, "unsupported-store", updated_at=_timestamp(now)
        )
    learning = (
        learning_store
        if learning_store is not None
        else learning_store_for(store, audit=audit)
    )
    return learning.learn(store, direction, fish_xy, now=now)
