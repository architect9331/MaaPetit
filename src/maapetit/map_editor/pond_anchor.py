"""Read-only absolute cell check for the calibrated overhead construction camera."""
from __future__ import annotations

import cv2
import numpy as np

from maapetit.agent.img_types import Frame


def locate_pond_cell(
    frame: Frame, center: tuple[int, int], elevations_cm: list[int | None], width: int, height: int,
) -> tuple[int, int, int] | None:
    """Return (column, row, quarter-turns) only for a distinct shoreline match.

    The pitch and perspective are measured for a 1080×720 frame at one zoom.
    The caller must independently check the camera and one-cell brush. Cache
    heights distinguish the pond from its bank here, not construction levels.
    """
    if frame.shape != (720, 1080, 3) or width < 14 or height < 14:
        return None
    xx, yy = np.meshgrid(np.arange(-6, 8), np.arange(-5, 5))
    blue, green, red = cv2.split(cv2.GaussianBlur(frame, (13, 13), 3).astype(np.int16))
    water_color = (red-green > 9) & (blue-green > 5)
    # The reverse view places a blue shadow over the back edge of the water.
    shadow = (blue-green > 27) & (green < 151) & (red-green > -25)
    heights = np.asarray(elevations_cm, dtype=np.float32).reshape(height, width)
    tiers = np.rint(heights/60)
    masks = [(tiers == level).astype(np.float32) for level in range(6)]
    anchor = np.zeros_like(xx, dtype=bool)
    anchor[5, 6] = True
    cx, cy = center
    matches = set()
    for pitch, perspective, color, reverse in (
        (61, .014, water_color, False), (56, .022, water_color | shadow, True),
    ):
        x = np.rint(cx + 60.5*xx/(1-perspective*yy)).astype(int)
        y = np.rint(cy + pitch*yy/(1-perspective*yy)).astype(int)
        valid = (x > 50) & (x < 971) & (y > 90) & (y < 637)
        seen = int(valid.sum())
        wet = color[y.clip(0, 719), x.clip(0, 1079)] & valid
        dry = valid & ~wet
        if seen < 110 or min(wet.sum(), dry.sum()) < 5:
            continue
        candidates = []
        for turn in range(4):
            water = np.rot90(wet, turn).astype(np.float32)
            bank = np.rot90(dry, turn).astype(np.float32)
            # Missing cache cells match neither bank nor water.
            best = np.maximum.reduce([
                cv2.matchTemplate(masks[level-1], water, cv2.TM_CCORR)
                + cv2.matchTemplate(masks[level], bank, cv2.TM_CCORR)
                for level in range(1, 6)
            ])
            dy, dx = np.argwhere(np.rot90(anchor, turn))[0]
            for i in np.argpartition(-best.ravel(), 1)[:2]:
                row, col = divmod(int(i), int(best.shape[1]))
                candidates.append((seen - round(float(best[row, col])), col+int(dx), row+int(dy), turn))
        candidates.sort()
        errors, col, row, turn = candidates[0]
        if errors <= 4 and (not reverse or turn == 2):
            if candidates[1][0]-errors < 3:
                return None
            matches.add((col, row, turn))
    return matches.pop() if len(matches) == 1 else None
