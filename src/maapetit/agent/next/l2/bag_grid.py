"""L2 for the grid of the open backpack: where its cells are, and the pages of a tab joined to one list.

Four columns of discs follow a shallow curve. Everything is measured on the *uniform* picture
(``album.uniform_picture``); the panel hangs on its right edge, and the curve is centred on the height.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import cv2
import numpy as np

from maapetit.agent.img_types import Frame

from .cooking_inventory import DetectionFailed
from .item_pictures import CELL, SHIMMER, cell_disc, has_ears, softened

COLUMNS = (919.1, 988.1, 1058.1, 1128.4)  # disc centres halfway down
CURVE, SLANT = 2.03e-4, -0.0123           # how they move with the height, from halfway down
GRID = (850, 1190)                        # left and right
GRID_TOP, GRID_FOOT = 45, 80              # from the top, from the bottom
# Where the first row rests with the list at its top, and the last one, from the bottom, with a
# longer list at its end. The list fades out at both edges: nearer to them than ``FADES`` (from the
# top, from the bottom) a disc has lost some of its height.
REST_TOP, REST_FOOT = 102, 112.4
REST_DELTA = 2.5
FADES = 71, 98
WHOLE_TOP, WHOLE_FOOT = 96, 106  # centres of discs that can be read
ROW_PITCH = 68.8
DISC_SIZE = (52, 68)
PANEL = (205, 225, 230)
PANEL_DELTA = 9
STABLE_DELTA = 1.2  # of a list that stands still
# One cell in two pictures, both softened (a cell moves by parts of a pixel): the middle difference
# was 6 at most, of two different cells 26 or more.
SOFTEN = 2.0
SAME_CELL = 12.0
MIN_SHARED = 5  # cells two pages must share
MIN_AGREE = 0.7
SPRING = 2      # rows a page may start above the one before

_y, _x = np.mgrid[-CELL // 2:CELL // 2, -CELL // 2:CELL // 2]
_far = _x ** 2 + _y ** 2
_DISC = _far < 26 ** 2
_RING = (_far < 28 ** 2) & (_far > 24 ** 2)


@dataclass(frozen=True, eq=False)
class BagRow:
    """One row of the grid as one picture shows it."""

    y: float
    cells: dict[int, Frame]  # column -> 64x64 picture with the disc in the middle
    centres: dict[int, tuple[int, int]]  # column -> its place on the uniform picture


def for_neighbor(cell: Frame) -> bool:
    """Whether a cell shows the version of an outfit that neighbors wear. It has the name and the picture
    of the player's own, on a disc with ears.

    Never on the shimmering disc: it can have the colour of the panel, and no such outfit has one."""
    quality, colour = cell_disc(cell)
    return quality != SHIMMER and has_ears(cell, colour)


# ── pictures ────────────────────────────────────────────────────────────
def column_x(column: int, y: float, size: tuple[int, int]) -> float:
    """The centre of a column at the height ``y`` of a uniform picture of ``size`` (height, width)."""
    height, width = size
    down = y - height / 2
    return width - 1280 + COLUMNS[column] + CURVE * down * down + SLANT * down


def _discs(picture: Frame) -> tuple[list[tuple[float, float]], Frame]:
    """The centres of the discs that stand apart, and the colour of the panel behind them."""
    height, width = picture.shape[:2]
    left, top = GRID[0] + width - 1280, GRID_TOP
    area = picture[top:height - GRID_FOOT, left:GRID[1] + width - 1280].astype(np.int16)
    sample = area[::7, ::7].reshape(-1, 3)
    near = sample[np.abs(sample - np.array(PANEL, np.int16)).max(axis=1) < 14]
    panel = np.median(near, axis=0) if len(near) else np.array(PANEL, np.float64)
    other = (np.abs(area - panel).max(axis=2) > PANEL_DELTA).astype(np.uint8)
    other = cv2.morphologyEx(other, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    found = []
    for outline in cv2.findContours(other, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]:
        x, y, w, h = cv2.boundingRect(outline)
        if DISC_SIZE[0] <= w <= DISC_SIZE[1] and DISC_SIZE[0] <= h <= DISC_SIZE[1]:
            middle = top + y + h / 2
            if top + y + h > height - FADES[1]:  # placed by its upper edge
                middle = top + y + w / 2
            elif top + y < FADES[0]:             # by its lower one
                middle = top + y + h - w / 2
            found.append((left + x + w / 2, middle))
    return found, panel


def bag_rows(picture: Frame) -> list[BagRow]:
    """The rows that show whole, top to bottom.

    Discs that stand apart place the rows. The other cells of a row follow from its height, so a
    badge or the cursor over the edge of a disc does not lose it."""
    size = picture.shape[0], picture.shape[1]
    discs, panel = _discs(picture)
    known: list[tuple[float, float, int]] = []
    for x, y in discs:
        offsets = [x - column_x(column, y, size) for column in range(len(COLUMNS))]
        column = min(range(len(offsets)), key=lambda index: abs(offsets[index]))
        if abs(offsets[column]) <= 12:
            known.append((x, y, column))
    if not known:
        return []
    slip = float(np.median([x - column_x(column, y, size) for x, y, column in known]))
    heights: list[list[float]] = []
    for y in sorted(y for _, y, _ in known):
        if heights and y - heights[-1][-1] < 14:
            heights[-1].append(y)
        else:
            heights.append([y])
    rows = [float(np.mean(group)) for group in heights]
    for above, below in zip(rows[:], rows[1:]):
        missed = round((below - above) / ROW_PITCH) - 1
        rows += [above + (below - above) * step / (missed + 1) for step in range(1, missed + 1)]

    half = CELL // 2
    result = []
    for row in sorted(rows):
        if not WHOLE_TOP <= row <= size[0] - WHOLE_FOOT:
            continue
        cells, centres = {}, {}
        for column in range(len(COLUMNS)):
            own = [(x, y) for x, y, at in known if at == column and abs(y - row) < 14]
            x, y = own[0] if own else (column_x(column, row, size) + slip, row)
            cx, cy = round(x), round(y)
            cell = picture[cy - half:cy + half, cx - half:cx + half]
            if cell.shape[:2] != (CELL, CELL):
                continue
            if not own and np.mean(np.abs(cell[_RING] - panel).max(axis=1) > PANEL_DELTA) < 0.6:
                continue  # nothing but the panel: the list ends before this cell
            cells[column], centres[column] = cell.copy(), (cx, cy)
        if cells:
            result.append(BagRow(row, cells, centres))
    return result


def rest_at_end(rows: Sequence[BagRow], height: int, *, top: bool) -> bool:
    """Whether ``rows`` stand as they do with the list at its top, or at its end, on a picture of
    ``height``. A list in the middle can stand so by chance, and a short one never does at its end."""
    if not rows:
        return False
    off = rows[0].y - REST_TOP if top else height - rows[-1].y - REST_FOOT
    return abs(off) <= REST_DELTA


def stands_still(before: Frame, after: Frame) -> bool:
    """Whether the grid is the same on two uniform pictures of one size."""
    right = after.shape[1] - 1280
    area = slice(GRID_TOP, after.shape[0] - GRID_FOOT), slice(GRID[0] + 30 + right, GRID[1] + right)
    return float(cv2.absdiff(before[area], after[area]).mean()) < STABLE_DELTA


def cell_difference(a: Frame, b: Frame) -> float:
    soft = [softened(cell, SOFTEN)[_DISC] for cell in (a, b)]
    return float(np.abs(soft[0] - soft[1]).mean())


def same_place(before: Sequence[BagRow], after: Sequence[BagRow]) -> bool:
    """Whether the grid did not move between two pictures."""
    if len(before) != len(after) or any(abs(a.y - b.y) > 3 for a, b in zip(before, after)):
        return False
    agree = _agreement([row.cells for row in before], [row.cells for row in after])
    return agree is None or agree[0] >= MIN_AGREE


def _agreement(a: Sequence[dict[int, Frame]], b: Sequence[dict[int, Frame]]) -> tuple[float, float, int] | None:
    """How many of the cells two runs of rows share look the same, how different the middle one
    is, and how many they share. None when they share none."""
    differences = [cell_difference(one[column], other[column])
                   for one, other in zip(a, b) for column in one.keys() & other.keys()]
    if not differences:
        return None
    return float(np.mean(np.array(differences) <= SAME_CELL)), float(np.median(differences)), len(differences)


def _nearest_the_middle(views: Sequence[Frame]) -> Frame:
    middle = np.median(np.stack(views), axis=0)
    return min(views, key=lambda view: float(np.abs(view - middle).mean()))


class BagList:
    """The rows of one tab, joined from its pages top to bottom; every cell keeps each picture of it."""

    def __init__(self) -> None:
        self._rows: list[dict[int, list[Frame]]] = []
        self._top = 0  # the row the last page started with

    def __len__(self) -> int:
        return sum(len(row) for row in self._rows)

    def add(self, page: Sequence[BagRow]) -> None:
        """Add the next page further down. The rows it shares with the ones before place it; a page
        may start a little above the last one, when the list springs back."""
        if not page:
            return
        start = self._place(page, max(0, self._top - SPRING), len(self._rows)) if self._rows else 0
        self._top = start
        for index, row in enumerate(page):
            if start + index == len(self._rows):
                self._rows.append({})
            for column, cell in row.cells.items():
                self._rows[start + index].setdefault(column, []).append(cell)

    def _place(self, page: Sequence[BagRow], first: int, end: int) -> int:
        """The row, from ``first`` up to ``end``, that ``page`` starts with."""
        latest = [{column: views[-1] for column, views in row.items()} for row in self._rows]
        cells = [row.cells for row in page]
        fits = []
        for offset in range(first, end):
            agree = _agreement(latest[offset:], cells)
            if agree is not None and agree[2] >= min(MIN_SHARED, len(self)) and agree[0] >= MIN_AGREE:
                fits.append((agree[1], offset))
        if not fits:
            raise DetectionFailed("背包两屏之间接不上，请不要操作游戏，保持窗口大小不变后重试。")
        return min(fits)[1]

    def find_above(self, page: Sequence[BagRow]) -> int:
        """The row ``page`` starts with, on the way back up the list."""
        self._top = self._place(page, max(0, self._top - len(page)), min(self._top + SPRING, len(self._rows)))
        return self._top

    def views(self, place: tuple[int, int]) -> list[Frame]:
        """Every picture taken of the cell at (row, column)."""
        row, column = place
        return self._rows[row][column]

    def cells(self) -> dict[tuple[int, int], Frame]:
        """One picture per cell by its (row, column), in the order of the list: of those taken of it
        the one nearest to their middle. The middle itself would be blurred, for a cell never stands
        twice at the same part of a pixel."""
        return {(index, column): _nearest_the_middle(row[column])
                for index, row in enumerate(self._rows) for column in sorted(row)}
