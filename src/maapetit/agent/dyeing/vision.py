"""What the furniture dyeing screens show, read from one uniform picture.

Nothing in here clicks, remembers or waits: every function takes one picture in the coordinates of
``Observation.uniform()`` and says what is on it. The L2 layer (``dyeing.l2.dye``) reads the pictures and
turns what is found here into clicks.

On that picture one unit is the same length both ways, and the width is 1280 on a 16:9 window and on a
16:10 fullscreen alike; the height is 720 or 794. The game keeps its panels at the same pixel size on
both, so sizes are pixels of a 1280-wide picture, and anything that sits inside a panel (the colour
blocks) is placed from the panel's own box, never from the edge of the screen.

The screens:

- The *dye screen* has a golden background and, on the right, a dark rounded panel with up to eight
  paint-drop colour blocks in two rows of four; some furniture shows fewer (``present_blocks`` tells
  which are there). The block chosen now has a thick golden outline and a check mark. Below the panel
  are a small round refresh button and the 确认 capsule. A dark toast pill may slide in at the top
  centre saying why a click did nothing, such as 当前色彩罐头数量不足 when the dye coins ran out.
- The *confirmation modal* is a cream card in the middle with a dark title strip and two dark capsules
  at its foot: 取消 on the left, 应用 on the right.
- The *result page* is all gold again, without the dark panel, with the 收下 capsule at the bottom right.
- The *backpack* shows the furniture grid on the right (round cards of any quality, four columns;
  ``shared.backpack_grid`` finds them); a chosen furniture opens a cream detail card with the dark
  染色 capsule lit by a golden rim.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np

from maapetit.agent.img_types import Frame

# The dark colour panel and its blocks, measured on a 1280-wide uniform picture.
PANEL_WIDTH, PANEL_HEIGHT = 328, 510
BLOCK_COLUMNS, BLOCK_ROWS = 4, 2
BLOCK_COUNT = BLOCK_COLUMNS * BLOCK_ROWS
BLOCK_X = (55.0, 127.0, 199.0, 271.0)  # from the left edge of the panel
BLOCK_Y = (53.0, 134.0)  # from the top edge of the panel
BLOCK_HALF_X, BLOCK_HALF_Y = 34.0, 40.0  # the square around a block its golden outline lies in

# A block chosen shows as bright yellow (OpenCV hue 0..179): the outline and its check mark.
GOLD_HUE = (20, 32)
GOLD_SATURATION = 90
GOLD_VALUE = 190
GOLD_PIXELS = 400  # a chosen block has about 1400; every other block has none

# The golden background of the dye screen and the result page.
BACKDROP_HUE = (12, 32)
BACKDROP_SHARE = 0.85  # the result page has 0.97, the dye screen 0.77, a cutscene at most 0.21
# The result page has no dark panel on its right (a dye screen sliding out still has one for a while).
RESULT_SIDE_LEFT = 0.66  # from the left edge, share of the width
RESULT_SIDE_DOWN = 0.65  # from the top, share of the height
RESULT_DARK_SHARE = 0.02  # of that right-hand area; the result page has 0, a half slid-out panel far more

PAPER = 205  # the cream confirmation card is at least this bright in every channel...
PAPER_SPREAD = 35  # ...and its channels differ by less than this
PAPER_MIN_AREA = 20000
DARK = 80  # capsules and the panel's text are darker than this
PANEL_DARK = 125

# The toast pill at the top centre of the dye screen: dark brown, wider than tall, filling its box well
# (the white words leave holes in the dark mask, about three quarters of the box stays dark). Its width
# follows the words, which in longer languages reach 462 pixels and more (stamina/vision.py).
TOAST_LEFT, TOAST_RIGHT = 0.20, 0.80  # the part of the width it is looked for in
TOAST_MIN_WIDTH, TOAST_MAX_WIDTH = 150, 640
TOAST_MIN_HEIGHT, TOAST_MAX_HEIGHT = 28, 66
TOAST_GRAY = 105  # every channel of the pill is below this on the golden backdrop
TOAST_FILL = 0.55  # dark pixels / box area; the measured pill has 0.73
TOAST_AREA = 3500  # dark pixels; the measured pill has about 7700
TOAST_CENTER_SHARE = 0.12  # its centre lies within this share of the width from the middle

# Colour blocks that are there: a paint drop differs from the plain panel around it; an empty slot
# does not (measured: present blocks have 0.61..0.95 of the cell differing, empty panel 0.00..0.07).
BLOCK_COLUMN_SHARE = 0.30
BLOCK_SAMPLE = (25, 30)  # half width, half height of the cell part looked at


@dataclass(frozen=True)
class Box:
    x: int
    y: int
    w: int
    h: int

    @property
    def center(self) -> tuple[int, int]:
        return self.x + self.w // 2, self.y + self.h // 2

    @property
    def right(self) -> int:
        return self.x + self.w

    @property
    def bottom(self) -> int:
        return self.y + self.h


@dataclass(frozen=True)
class Panel:
    """The dark colour panel of the dye screen."""

    box: Box

    def block(self, index: int) -> tuple[int, int]:
        """Centre of colour block ``index`` (0..7, row by row from the top left)."""
        column, row = index % BLOCK_COLUMNS, index // BLOCK_COLUMNS
        x = self.box.x + round(self.box.w * BLOCK_X[column] / PANEL_WIDTH)
        y = self.box.y + round(self.box.h * BLOCK_Y[row] / PANEL_HEIGHT)
        return x, y

    def cell(self, index: int) -> Box:
        """The square around a block in which its golden outline is looked for."""
        cx, cy = self.block(index)
        half_w = round(self.box.w * BLOCK_HALF_X / PANEL_WIDTH)
        half_h = round(self.box.h * BLOCK_HALF_Y / PANEL_HEIGHT)
        return Box(cx - half_w, cy - half_h, 2 * half_w, 2 * half_h)


@dataclass(frozen=True)
class Modal:
    """The confirmation card, and where its 应用 capsule is."""

    box: Box
    apply: tuple[int, int]


@dataclass(frozen=True)
class Button:
    """A dark capsule to click."""

    box: Box

    @property
    def center(self) -> tuple[int, int]:
        return self.box.center


def _gray(frame: Frame) -> np.ndarray[Any, Any]:
    return cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)


def _hsv(frame: Frame) -> np.ndarray[Any, Any]:
    return cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)


def _boxes(mask: np.ndarray[Any, Any], min_area: int) -> list[tuple[int, int, int, int, int]]:
    """``(x, y, w, h, area)`` of every connected blob of ``mask`` with at least ``min_area`` pixels."""
    count, _, stats, _ = cv2.connectedComponentsWithStats(np.ascontiguousarray(mask, dtype=np.uint8))
    return [(int(x), int(y), int(w), int(h), int(area))
            for x, y, w, h, area in stats[1:count].tolist() if area >= min_area]


def _closed(mask: np.ndarray[Any, Any], size: int) -> np.ndarray[Any, Any]:
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (size, size))
    return cv2.morphologyEx(np.ascontiguousarray(mask, dtype=np.uint8), cv2.MORPH_CLOSE, kernel)


def _yellow(hsv: np.ndarray[Any, Any], low: tuple[int, int, int], high: tuple[int, int, int]) -> np.ndarray[Any, Any]:
    """Pixels whose hue, saturation and value lie within ``low`` and ``high`` (each: hue, saturation, value)."""
    hue, saturation, value = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    return ((hue >= low[0]) & (hue <= high[0]) & (saturation >= low[1]) & (saturation <= high[1])
            & (value >= low[2]) & (value <= high[2]))


def golden_share(frame: Frame) -> float:
    """How much of the picture is the golden backdrop of the dye screen and the result page."""
    golden = _yellow(_hsv(frame), (BACKDROP_HUE[0], 70, 150), (BACKDROP_HUE[1], 255, 255))
    return float(np.count_nonzero(golden)) / golden.size


def find_panel(frame: Frame) -> Panel | None:
    """The dark colour panel on the right of the dye screen; None when it is not there (or still sliding in)."""
    height, width = frame.shape[:2]
    dark = (_gray(frame) < PANEL_DARK).astype(np.uint8)
    dark[:, : int(width * 0.66)] = 0
    dark[:40] = 0
    found = [box for box in _boxes(dark, 40000)
             if 280 <= box[2] <= 380 and 430 <= box[3] <= 560 and box[0] + box[2] >= width - 90]
    if not found:
        return None
    x, y, w, h, _ = max(found, key=lambda box: box[4])
    return Panel(Box(x, y, w, h))


def selected_block(frame: Frame, panel: Panel) -> int | None:
    """Which colour block has the golden outline and check mark now, or None when none does."""
    hsv = _hsv(frame)
    gold = _yellow(hsv, (GOLD_HUE[0], GOLD_SATURATION, GOLD_VALUE), (GOLD_HUE[1], 255, 255))
    best, most = None, 0
    for index in range(BLOCK_COUNT):
        cell = panel.cell(index)
        count = int(np.count_nonzero(gold[max(0, cell.y):cell.bottom, max(0, cell.x):cell.right]))
        if count > most:
            best, most = index, count
    return best if most >= GOLD_PIXELS else None


def find_confirm(frame: Frame, panel: Panel) -> Button | None:
    """The 确认 capsule below the colour panel."""
    height, width = frame.shape[:2]
    dark = (_gray(frame) < 90).astype(np.uint8)
    found = []
    for x, y, w, h, area in _boxes(dark, 5000):
        cx, cy = x + w / 2, y + h / 2
        if not (panel.box.x - 30 <= cx <= panel.box.right + 30 and cy >= panel.box.bottom - 6):
            continue
        if not (150 <= w <= 320 and 35 <= h <= 70 and cy <= height):
            continue
        found.append((area, Box(x, y, w, h)))
    return Button(max(found, key=lambda item: item[0])[1]) if found else None


def present_blocks(frame: Frame, panel: Panel) -> tuple[int, ...]:
    """The colour blocks that are actually there (0..7, row by row from the top left); some furniture has fewer than eight."""
    height, width = frame.shape[:2]
    low_x, high_x = panel.box.x + 40, min(width, panel.box.right - 40)
    low_y, high_y = panel.box.y + 220, min(height, panel.box.y + 460)
    if high_x - low_x >= 20 and high_y - low_y >= 20:
        plain = np.median(frame[low_y:high_y, low_x:high_x].reshape(-1, 3), axis=0)
    else:
        plain = np.array((60, 65, 64), np.float64)
    half_w, half_h = BLOCK_SAMPLE
    there = []
    for index in range(BLOCK_COUNT):
        cx, cy = panel.block(index)
        x1, x2 = max(0, cx - half_w), min(width, cx + half_w)
        y1, y2 = max(0, cy - half_h), min(height, cy + half_h)
        if x2 <= x1 or y2 <= y1:
            continue
        cell = frame[y1:y2, x1:x2].astype(np.int16)
        differs = np.abs(cell - plain).max(axis=2) > 12
        if float(np.mean(differs)) >= BLOCK_COLUMN_SHARE:
            there.append(index)
    return tuple(there)


def find_toast(frame: Frame) -> Box | None:
    """The dark toast pill at the top centre of the dye screen, or None when none shows."""
    height, width = frame.shape[:2]
    left, right = round(width * TOAST_LEFT), round(width * TOAST_RIGHT)
    top, bottom = 100, min(height, 300)
    if right <= left or bottom <= top:
        return None
    dark = (_gray(frame)[top:bottom, left:right] < TOAST_GRAY).astype(np.uint8)
    found = []
    for x, y, w, h, area in _boxes(dark, TOAST_AREA):
        if not (TOAST_MIN_WIDTH <= w <= TOAST_MAX_WIDTH and TOAST_MIN_HEIGHT <= h <= TOAST_MAX_HEIGHT):
            continue
        if area < TOAST_FILL * w * h:
            continue
        if abs(left + x + w / 2 - width / 2) > width * TOAST_CENTER_SHARE:
            continue
        found.append((area, Box(left + x, top + y, w, h)))
    return max(found, key=lambda item: item[0])[1] if found else None


def find_modal(frame: Frame) -> Modal | None:
    """The 是否应用当前染色方案？ card in the middle, once both of its capsules are on it."""
    height, width = frame.shape[:2]
    if height <= 0 or width <= 0:
        return None
    blue, green, red = (frame[:, :, i].astype(np.int16) for i in range(3))  # OpenCV pictures are BGR
    lowest = np.minimum(np.minimum(red, green), blue)
    highest = np.maximum(np.maximum(red, green), blue)
    paper = ((lowest >= PAPER) & (highest - lowest <= PAPER_SPREAD)).astype(np.uint8)
    found = []
    for x, y, w, h, area in _boxes(_closed(paper, 9), PAPER_MIN_AREA):
        if not (360 <= w <= 640 and 140 <= h <= 360 and abs(x + w / 2 - width / 2) <= width * 0.04):
            continue
        found.append((area, Box(x, y, w, h)))
    if not found:
        return None
    box = max(found, key=lambda item: item[0])[1]
    dark = (_gray(frame) < DARK).astype(np.uint8)
    capsules = []
    for x, y, w, h, area in _boxes(dark, 3000):
        if not (box.x - 4 <= x and x + w <= box.right + 4 and box.y + box.h // 2 <= y and y + h <= box.bottom + 4):
            continue
        if 150 <= w <= 290 and 28 <= h <= 72:
            capsules.append(Box(x, y, w, h))
    # Both capsules (取消 on the left, 应用 on the right) have to show in one row: one alone is
    # never taken for 应用, least of all the single 染色 capsule of the backpack's detail card.
    pairs = [(left, right) for left in capsules for right in capsules
             if right.x >= left.x + left.w + 10
             and abs(right.center[1] - left.center[1]) <= 12
             and abs(right.w - left.w) <= 40 and abs(right.h - left.h) <= 16]
    if not pairs:
        return None
    _, apply = max(pairs, key=lambda pair: pair[0].w * pair[0].h + pair[1].w * pair[1].h)
    return Modal(box, apply.center)


def find_dye_button(frame: Frame) -> Button | None:
    """The lit 染色 capsule of the chosen furniture's detail card: dark, with a golden rim around it."""
    height, width = frame.shape[:2]
    dark = (_gray(frame) < DARK).astype(np.uint8)
    rim = _yellow(_hsv(frame), (18, 80, 180), (34, 255, 255))
    for x, y, w, h, area in _boxes(dark, 1500):
        cx, cy = x + w / 2, y + h / 2
        if not (150 <= w <= 320 and 35 <= h <= 75):
            continue
        if not (0.35 * width <= cx <= 0.72 * width and 0.55 * height <= cy <= 0.82 * height):
            continue
        x1, y1, x2, y2 = max(0, x - 8), max(0, y - 8), min(width, x + w + 8), min(height, y + h + 8)
        if int(np.count_nonzero(rim[y1:y2, x1:x2])) >= 400:
            return Button(Box(x, y, w, h))
    return None


def find_result_button(frame: Frame) -> Button | None:
    """The 收下 capsule at the bottom right of the all-gold result page, once the dye screen's panel is gone."""
    if golden_share(frame) < BACKDROP_SHARE:
        return None
    height, width = frame.shape[:2]
    gray = _gray(frame)
    side = gray[40:int(height * RESULT_SIDE_DOWN), int(width * RESULT_SIDE_LEFT):]
    if side.size == 0 or float(np.count_nonzero(side < 90)) / side.size > RESULT_DARK_SHARE:
        return None
    dark = (gray < 75).astype(np.uint8)
    for x, y, w, h, area in _boxes(dark, 5000):
        cx, cy = x + w / 2, y + h / 2
        if 170 <= w <= 320 and 35 <= h <= 70 and cx > 0.55 * width and cy > 0.72 * height:
            return Button(Box(x, y, w, h))
    return None
