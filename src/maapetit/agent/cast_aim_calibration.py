"""Private persistence for the independent cast-aim entry.

The legacy flick cache is deliberately never written here.  A new entry can
read the legacy cache as a one-time seed, but all values learned by the new
entry live under ``config/cast_aim_v2``.
"""
from __future__ import annotations

import math
import time
import uuid

from dataclasses import dataclass
from datetime import datetime
import json
import os
from pathlib import Path
import tempfile
from typing import Literal, Protocol

from maapetit.agent.flick_calibration import FlickCalibration
from maapetit.paths import app_root

CastAimMode = Literal["coastal", "pond"]
AimGainCacheKey = (
    tuple[CastAimMode, int, int] | tuple[CastAimMode, int, int, str]
)
# Mouse counts per reticle screen pixel depend on the player's DPI, in-game
# sensitivity and display scaling. The legacy flick cache stays capped at 10,
# but the independent entry must accept high-DPI setups too.
CAST_AIM_GAIN_MIN = 0.5
CAST_AIM_GAIN_MAX = 40.0


class AimGainCache(Protocol):
    """Per-mode cache adapter used by the shared per-cast trial lifecycle."""

    @property
    def key(self) -> AimGainCacheKey: ...

    def save(self, gain: tuple[float, float], observed: tuple[bool, bool]) -> bool: ...


def normalize_cast_aim_mode(mode: str) -> CastAimMode:
    if mode not in ("coastal", "pond"):
        raise ValueError(f"Unsupported cast-aim calibration mode: {mode}")
    return mode

CACHE_VERSION = 1
OBSERVER_VERSION = "cast_reticle_v1"


def _audit_value(value: object, depth: int = 0) -> object:
    """Normalize one audit field for compact, JSON-safe logging."""
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            return str(value)
        return round(value, 4)
    if isinstance(value, str):
        return value[:160]
    if isinstance(value, Path):
        return value.name
    if depth >= 3:
        return "..."
    if isinstance(value, (list, tuple)):
        return [_audit_value(item, depth + 1) for item in value]
    if isinstance(value, dict):
        normalized: dict[str, object] = {}
        for key, item in value.items():
            if not isinstance(key, str):
                key = str(key)
            converted = _audit_value(item, depth + 1)
            if converted is not None:
                normalized[key] = converted
        return normalized
    return str(value)[:160]


class CalibrationAudit:
    """Calibration-scoped structured audit sink (one JSON line per event).

    ``emit`` never raises: logging errors cannot alter calibration, cache or
    fishing behavior.  Events share one session id and a monotonic sequence.
    """

    def __init__(self, runtime: object, *, sid: str | None = None) -> None:
        self.runtime = runtime
        self.sid = sid or f"{os.getpid()}-{int(time.time() * 1000):x}-{uuid.uuid4().hex[:6]}"
        self.seq = 0

    def emit(self, event: str, **fields: object) -> None:
        try:
            log = getattr(self.runtime, "log", None)
            if not callable(log):
                return
            self.seq += 1
            record: dict[str, object] = {
                "ev": event,
                "t": datetime.now().astimezone().isoformat(timespec="milliseconds"),
                "seq": self.seq,
                "sid": self.sid,
            }
            for key, value in fields.items():
                normalized = _audit_value(value)
                if normalized is not None:
                    record[key] = normalized
            payload = json.dumps(
                record, ensure_ascii=False, separators=(",", ":"), allow_nan=False
            )
            log(f"[audit][calib] {payload}", detail=True)
        except Exception:
            return


@dataclass(frozen=True)
class GainSeed:
    x: float
    y: float
    observed_x: bool
    observed_y: bool
    source: str


@dataclass(frozen=True)
class GainCacheState:
    x: float | None
    y: float | None
    observed_x: bool
    observed_y: bool
    needs_local: bool = True

    @property
    def complete(self) -> bool:
        """A production-ready cache needs both axes; one-axis fallback is not ready."""
        return self.x is not None and self.y is not None


def merge_gain_cache_states(
    base: GainCacheState | None,
    view: GainCacheState | None,
) -> GainCacheState | None:
    """Merge base and view caches one axis at a time.

    An axis learned for the current fish direction wins; an axis that the
    view has not observed keeps the base value.  ``None`` never becomes zero,
    and the local-gain policy stays conservative so a view cache cannot
    re-enable local gain after the base disabled it.
    """
    if base is None:
        return view
    if view is None:
        return base
    if view.x is not None:
        x, observed_x = view.x, view.observed_x
    else:
        x = base.x
        observed_x = base.observed_x if x is not None else False
    if view.y is not None:
        y, observed_y = view.y, view.observed_y
    else:
        y = base.y
        observed_y = base.observed_y if y is not None else False
    return GainCacheState(
        x=x,
        y=y,
        observed_x=observed_x,
        observed_y=observed_y,
        needs_local=view.needs_local and base.needs_local,
    )


def gain_seed_from_state(state: GainCacheState | None) -> GainSeed | None:
    """Convert a merged cache state into the tracker's initial gain seed."""
    if state is None:
        return None
    return GainSeed(
        state.x if state.x is not None else 3.2,
        state.y if state.y is not None else 3.2,
        state.observed_x,
        state.observed_y,
        "cast_aim_v2",
    )


class CastAimGainStore:
    """Atomic per-mode/viewport gain storage for the new production entry."""

    def __init__(
        self,
        mode: CastAimMode,
        content_size: tuple[int, int],
        *,
        path: Path | None = None,
    ) -> None:
        width, height = content_size
        if mode not in ("coastal", "pond"):
            raise ValueError(f"Unsupported cast-aim calibration mode: {mode}")
        if width <= 0 or height <= 0:
            raise ValueError("cast-aim content size must be positive")
        self.mode = mode
        self.content_size = (int(width), int(height))
        if path is None:
            from maapetit.agent.runtime_paths import data_directory

            path = (
                data_directory(app_root())
                / "config"
                / "cast_aim_v2"
                / f"{mode}-{int(width)}x{int(height)}.json"
            )
        self.path = Path(path)
        self._saved: tuple[float | None, float | None] | None = None
        self._saved_observed: tuple[bool, bool] = (False, False)
        self._saved_needs_local = True

    def _audit_load(
        self,
        audit: CalibrationAudit | None,
        ok: bool,
        reason: str,
        **fields: object,
    ) -> None:
        if audit is not None:
            audit.emit(
                "gain_cache_load",
                ok=ok,
                reason=reason,
                key=self.path.name,
                mode=self.mode,
                res=list(self.content_size),
                **fields,
            )

    def load_state(self, *, audit: CalibrationAudit | None = None) -> GainCacheState | None:
        self._saved = None
        self._saved_observed = (False, False)
        self._saved_needs_local = True
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                self._audit_load(audit, False, "not_dict")
                return None
            if type(data.get("version")) is not int or data.get("version") != CACHE_VERSION:
                self._audit_load(audit, False, "bad_version")
                return None
            if data.get("observer") != OBSERVER_VERSION:
                self._audit_load(audit, False, "bad_observer")
                return None
            if data.get("mode") not in (None, self.mode):
                self._audit_load(audit, False, "bad_mode")
                return None
            if data.get("content_size") not in (None, list(self.content_size)):
                self._audit_load(audit, False, "bad_size")
                return None
            x, y = data.get("x"), data.get("y")
            observed = data.get("observed", [True, True])
            if not isinstance(observed, list) or len(observed) != 2:
                observed = [True, True]
            observed_x, observed_y = bool(observed[0]), bool(observed[1])
            needs_local = data.get("needs_local", True)
            if not isinstance(needs_local, bool):
                needs_local = True
            for axis, value in (("x", x), ("y", y)):
                if value is not None and (
                    type(value) not in (int, float)
                    or not CAST_AIM_GAIN_MIN <= float(value) <= CAST_AIM_GAIN_MAX
                ):
                    self._audit_load(audit, False, "bad_value", axis=axis)
                    return None
            if x is None and y is None:
                self._audit_load(audit, False, "empty")
                return None
            self._saved = (None if x is None else float(x), None if y is None else float(y))
            self._saved_observed = (observed_x, observed_y)
            self._saved_needs_local = needs_local
            state = GainCacheState(
                self._saved[0], self._saved[1], observed_x, observed_y, needs_local
            )
            self._audit_load(
                audit,
                True,
                "hit",
                src="cast_aim_v2",
                x=state.x,
                y=state.y,
                observed=[observed_x, observed_y],
                needs_local=needs_local,
                complete=state.complete,
            )
            return state
        except FileNotFoundError:
            self._audit_load(audit, False, "missing")
            return None
        except PermissionError:
            self._audit_load(audit, False, "unreadable")
            return None
        except OSError:
            self._audit_load(audit, False, "unreadable")
            return None
        except RecursionError:
            self._audit_load(audit, False, "bad_json")
            return None
        except ValueError:
            self._audit_load(audit, False, "bad_json")
            return None
        except KeyError:
            self._audit_load(audit, False, "bad_structure")
            return None

    def load(self, *, audit: CalibrationAudit | None = None) -> tuple[float, float] | None:
        """Load complete cached gains; partial caches are reported by load_state."""
        state = self.load_state(audit=audit)
        if state is None or state.x is None or state.y is None:
            return None
        return (state.x, state.y)

    def _audit_legacy(
        self,
        audit: CalibrationAudit | None,
        ok: bool,
        reason: str,
        **fields: object,
    ) -> None:
        if audit is not None:
            audit.emit(
                "gain_cache_legacy",
                ok=ok,
                reason=reason,
                mode=self.mode,
                res=list(self.content_size),
                src="legacy_flick_readonly",
                **fields,
            )

    def load_legacy_seed(self, *, audit: CalibrationAudit | None = None) -> GainSeed | None:
        """Read the legacy flick cache without importing or changing its state."""
        try:
            legacy = FlickCalibration((self.mode, *self.content_size)).load()
        except (OSError, ValueError, KeyError) as exc:
            self._audit_legacy(audit, False, "error", exc=type(exc).__name__)
            return None
        if legacy is None:
            self._audit_legacy(audit, False, "missing")
            return None
        if isinstance(legacy, tuple):
            x, y = legacy
        else:
            trial = legacy.snapshot()
            try:
                x, y = trial.gain(0), trial.gain(1)
            except (ArithmeticError, IndexError, AttributeError):
                self._audit_legacy(audit, False, "invalid", axis="values")
                return None
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
            self._audit_legacy(audit, False, "invalid", axis="type")
            return None
        x_value, y_value = float(x), float(y)
        if not (math.isfinite(x_value) and math.isfinite(y_value)):
            self._audit_legacy(audit, False, "non_finite", gain=[x_value, y_value])
            return None
        if not (0.5 <= x_value <= 10.0 and 0.5 <= y_value <= 10.0):
            self._audit_legacy(audit, False, "out_of_range", gain=[x_value, y_value])
            return None
        self._audit_legacy(
            audit,
            True,
            "hit",
            gain=[x_value, y_value],
            observed=[True, True],
            complete=True,
        )
        return GainSeed(x_value, y_value, True, True, "legacy_flick_readonly")

    def load_seed(self, *, audit: CalibrationAudit | None = None) -> GainSeed | None:
        state = self.load_state(audit=audit)
        if state is not None:
            return gain_seed_from_state(state)
        return self.load_legacy_seed(audit=audit)

    def _audit_save(
        self,
        audit: CalibrationAudit | None,
        ok: bool,
        reason: str,
        **fields: object,
    ) -> None:
        if audit is not None:
            audit.emit(
                "gain_cache_save",
                ok=ok,
                reason=reason,
                key=self.path.name,
                mode=self.mode,
                res=list(self.content_size),
                **fields,
            )

    def save(
        self,
        gain: tuple[float, float],
        *,
        observed: tuple[bool, bool] = (True, True),
        needs_local: bool | None = None,
        audit: CalibrationAudit | None = None,
    ) -> bool:
        if self._saved is None:
            self.load_state()
            if (
                self._saved is None
                and self.path.exists()
                and not (observed[0] and observed[1])
            ):
                # Never overwrite an unreadable existing cache with a one-axis
                # merge that has no loaded value to preserve.
                self._audit_save(audit, False, "unreadable_existing_single_axis")
                return False
        previous = self._saved or (None, None)
        previous_observed = self._saved_observed
        local_expected = self._saved_needs_local if needs_local is None else bool(needs_local)
        x = float(gain[0]) if observed[0] else previous[0]
        y = float(gain[1]) if observed[1] else previous[1]
        observed_x = bool(observed[0]) or (previous[0] is not None and previous_observed[0])
        observed_y = bool(observed[1]) or (previous[1] is not None and previous_observed[1])
        audit_fields: dict[str, object] = {
            "x": x,
            "y": y,
            "observed": [observed_x, observed_y],
            "needs_local": local_expected,
        }
        if x is not None and not (CAST_AIM_GAIN_MIN <= x <= CAST_AIM_GAIN_MAX):
            self._audit_save(audit, False, "x_out_of_range", **audit_fields)
            return False
        if y is not None and not (CAST_AIM_GAIN_MIN <= y <= CAST_AIM_GAIN_MAX):
            self._audit_save(audit, False, "y_out_of_range", **audit_fields)
            return False
        if x is None and y is None:
            self._audit_save(audit, False, "empty", **audit_fields)
            return False
        if (
            self._saved == (x, y)
            and self._saved_observed == (observed_x, observed_y)
            and self._saved_needs_local == local_expected
        ):
            self._audit_save(audit, True, "deduped", written=False, **audit_fields)
            return True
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
                        "x": x,
                        "y": y,
                        "observed": [observed_x, observed_y],
                        "needs_local": local_expected,
                    },
                    stream,
                    allow_nan=False,
                )
            os.replace(tmp, self.path)
            tmp = None
            self._saved = (x, y)
            self._saved_observed = (observed_x, observed_y)
            self._saved_needs_local = local_expected
            self._audit_save(audit, True, "written", written=True, **audit_fields)
            return True
        except OSError as exc:
            self._audit_save(
                audit, False, "os_error", written=False, exc=type(exc).__name__, **audit_fields
            )
            return False
        except ValueError as exc:
            self._audit_save(
                audit, False, "value_error", written=False, exc=type(exc).__name__, **audit_fields
            )
            return False
        finally:
            if tmp is not None:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass
