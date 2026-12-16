"""Private persistence for the independent cast-aim entry.

The legacy flick cache is deliberately never written here.  A new entry can
read the legacy cache as a one-time seed, but all values learned by the new
entry live under ``config/cast_aim_v2``.
"""
from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import tempfile
from typing import Literal

from maapetit.agent.flick_calibration import FlickCalibration
from maapetit.paths import app_root

CACHE_VERSION = 1
OBSERVER_VERSION = "cast_reticle_v1"


@dataclass(frozen=True)
class GainSeed:
    x: float
    y: float
    source: str


class CastAimGainStore:
    """Atomic per-mode/viewport gain storage for the new production entry."""

    def __init__(
        self,
        mode: Literal["coastal", "pond"],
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
        self._saved: tuple[float, float] | None = None

    def load(self) -> tuple[float, float] | None:
        """Load this entry's own cache. Invalid data is treated as absent."""
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                return None
            if data.get("version") != CACHE_VERSION:
                return None
            if data.get("observer") != OBSERVER_VERSION:
                return None
            if data.get("mode") not in (None, self.mode):
                return None
            if data.get("content_size") not in (None, list(self.content_size)):
                return None
            x, y = data["x"], data["y"]
            for value in (x, y):
                if type(value) not in (int, float) or not 0.5 <= float(value) <= 10.0:
                    return None
            self._saved = (float(x), float(y))
            return self._saved
        except (OSError, ValueError, KeyError, RecursionError):
            return None

    def load_legacy_seed(self) -> GainSeed | None:
        """Read the legacy flick cache without importing or changing its state."""
        try:
            legacy = FlickCalibration((self.mode, *self.content_size)).load()
        except (OSError, ValueError, KeyError):
            return None
        if legacy is None or legacy == (None, None):
            return None
        x, y = legacy
        if x is None or y is None:
            return None
        if not (0.5 <= float(x) <= 10.0 and 0.5 <= float(y) <= 10.0):
            return None
        return GainSeed(float(x), float(y), "legacy_flick_readonly")

    def load_seed(self) -> GainSeed | None:
        own = self.load()
        if own is not None:
            return GainSeed(own[0], own[1], "cast_aim_v2")
        return self.load_legacy_seed()

    def save(self, gain: tuple[float, float]) -> bool:
        x, y = (float(gain[0]), float(gain[1]))
        if not (0.5 <= x <= 10.0 and 0.5 <= y <= 10.0):
            return False
        if self._saved == (x, y):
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
                    },
                    stream,
                    allow_nan=False,
                )
            os.replace(tmp, self.path)
            tmp = None
            self._saved = (x, y)
            return True
        except (OSError, ValueError):
            return False
        finally:
            if tmp is not None:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass
