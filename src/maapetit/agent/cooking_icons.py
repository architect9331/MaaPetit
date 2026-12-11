"""Offline ingredient-icon matcher for the explore screen's picker.

The game never opens an item's tooltip for synthetic pointer movement, so an
icon is identified by matching it against the icon library built from the game
data dump (``resource/data/ingredient_icons.json`` + ``ingredient_icons/*.png``).

Only the item's picture is compared: the icon is cropped to its visible pixels,
composited on the plate colour sampled from the cell, and matched with a
Laplacian edge map, which ignores the flat plate and the panel behind it.  The
item's height is measured from the dark outline inside the cell, so the icon is
compared at the size it is drawn.

Every quality variant of a dish (瘦小番茄 / 丰硕番茄 / 晴蓝果王番茄 ...) is the
same ingredient with different art: they are grouped into one family, and the
quality itself is read separately from the plate's coloured ring.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

# Quality prefixes on an item's name; the art differs, the ingredient does not.
_PREFIX = re.compile(r"^(?:瘦小|奇异|丰硕|[^果]{1,6}果王)")
CELL_HALF = 24
# Items are drawn at different sizes in the grid (a cob fills its plate, a grain
# sits in the middle), so every icon is tried at a range of heights.
# The game draws an item to fit its plate, so the icon is scaled by its longer
# side: a tall cob and a wide steak both end up inside the same box.
SIZE_SWEEP = (34, 38, 42, 46)
SCORE_ACCEPT = 0.45
SCORE_MARGIN = 0.04


@dataclass(frozen=True)
class IconMatch:
    """The best family for one cell, with the margin over the runner-up."""

    name: str
    score: float
    runner_up: float

    @property
    def accepted(self) -> bool:
        """True when the icon matched well enough to act on it.

        The margin only matters when several ingredients could be meant; a
        caller that asked for one particular family can accept on the score
        alone.
        """
        return bool(self.name) and self.score >= SCORE_ACCEPT


def family_of(name: str) -> str:
    """The ingredient behind a quality-variant name (``丰硕番茄`` -> ``番茄``)."""
    stripped = _PREFIX.sub("", name or "")
    return stripped or (name or "")


def _edges(image) -> np.ndarray:
    grey = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if image.ndim == 3 else image
    return cv2.Laplacian(cv2.GaussianBlur(grey, (3, 3), 0), cv2.CV_32F, ksize=3)


class IngredientIcons:
    """The icon library, loaded once per process."""

    def __init__(self, path: Path | None = None):
        self._families: dict[str, list[np.ndarray]] = {}
        if path is None or not path.is_file():
            return
        try:
            entries = json.loads(path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            return
        if not isinstance(entries, dict):
            return
        root = path.parent
        for name, entry in entries.items():
            icon = self._load(root / str(entry.get("icon") or ""))
            if icon is None:
                continue
            self._families.setdefault(family_of(name), []).append(icon)

    @staticmethod
    def _load(path: Path):
        try:
            data = np.fromfile(str(path), dtype=np.uint8)
        except OSError:
            return None
        image = cv2.imdecode(data, cv2.IMREAD_UNCHANGED)
        if image is None or image.ndim != 3 or image.shape[2] != 4:
            return None
        ys, xs = np.nonzero(image[:, :, 3] > 40)
        if len(xs) == 0:
            return None
        return image[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]

    def __len__(self) -> int:
        return len(self._families)

    def names(self) -> tuple[str, ...]:
        return tuple(self._families)

    def match(self, frame, x: int, y: int, names=None) -> IconMatch:
        """Match the item in one picker cell against the named families (all when None)."""
        patch = frame[y - CELL_HALF : y + CELL_HALF, x - CELL_HALF : x + CELL_HALF]
        if patch.shape[:2] != (CELL_HALF * 2, CELL_HALF * 2):
            return IconMatch("", 0.0, 0.0)
        candidates = self._families if names is None else {name: self._families[name] for name in names if name in self._families}
        if not candidates:
            return IconMatch("", 0.0, 0.0)
        background = self._plate_colour(patch)
        patch_edges = _edges(patch)
        scored = sorted(
            ((self._score(patch_edges, background, icons), name) for name, icons in candidates.items()),
            reverse=True,
        )
        if not scored:
            return IconMatch("", 0.0, 0.0)
        best = scored[0]
        runner_up = scored[1][0] if len(scored) > 1 else 0.0
        return IconMatch(best[1], float(best[0]), float(runner_up))

    @staticmethod
    def _plate_colour(patch) -> np.ndarray:
        hsv = cv2.cvtColor(patch.reshape(-1, 1, 3), cv2.COLOR_BGR2HSV).reshape(-1, 3)
        pale = patch.reshape(-1, 3)[hsv[:, 1] < 55]
        return pale.mean(axis=0) if len(pale) > 30 else np.array([200, 205, 210], dtype=np.float32)

    @staticmethod
    def _score(patch_edges, background, icons, sizes=SIZE_SWEEP) -> float:
        best = 0.0
        for icon in icons:
            long_side = max(icon.shape[:2])
            for size in sizes:
                if size < 10 or size > 46:
                    continue
                factor = size / long_side
                height = max(1, round(icon.shape[0] * factor))
                width = max(1, round(icon.shape[1] * factor))
                if width > CELL_HALF * 2 - 2 or height > CELL_HALF * 2 - 2:
                    continue
                rgb = cv2.resize(icon[:, :, :3][:, :, ::-1].astype(np.float32), (width, height))
                alpha = cv2.resize((icon[:, :, 3] / 255.0).astype(np.float32), (width, height)).reshape(height, width, 1)
                canvas = np.tile(background.astype(np.float32), (height, width, 1))
                template = (rgb * alpha + canvas * (1 - alpha)).astype(np.uint8)
                result = cv2.matchTemplate(patch_edges, _edges(template), cv2.TM_CCOEFF_NORMED)
                best = max(best, float(np.nanmax(result)))
        return best
