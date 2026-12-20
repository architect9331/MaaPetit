"""L3 cooking macros: reach free cooking, open 全部, and walk the ingredient list page by page.

Each macro checks for a stop request before every input and re-observes after
it. A macro either finishes or raises ``MacroFailed`` with a user-facing reason;
it never guesses. Nothing here consumes ingredients.
"""

from __future__ import annotations

from collections.abc import Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from statistics import median

from maapetit.agent.next.l2 import Cell, CookingInventoryVision, DetectionFailed, Observation
from maapetit.agent.next.l2.cooking_inventory import COLUMN_X, FIRST_ROW_Y, ROW_PITCH, grid_column, grid_row
from maapetit.agent.task_control import TaskStopped

ALL_CATEGORY = "全部"
MAX_PAGES = 64
STALE_FAILURE = "切换烹饪模式时画面一再过期（游戏窗口失焦后恢复，或有别的操作），没有按旧画面继续操作。请保持游戏在前台后重试。"
LIST_COLUMNS = len(COLUMN_X)


class MacroFailed(RuntimeError):
    """A macro stopped short. The message says why, for the task log."""


@dataclass(frozen=True)
class PageReading:
    """The stacks a page shows whole, each at its place in the whole list.

    ``slots[i]`` is (row, column) of ``cells[i]``: row 0 is the top of the list, columns 0 to 3.
    A stack seen on two pages has the same slot on both.
    """

    page: int
    cells: tuple[Cell, ...]
    slots: tuple[tuple[int, int], ...] = ()


@dataclass(frozen=True)
class PageGrid:
    """One page's stacks on the list grid, rows counted from the page's top whole row."""

    reference: float  # y of row 0 on this page
    whole: dict[int, dict[int, Cell]]  # row -> column -> stack, stacks not cut by an edge
    clipped: tuple[tuple[int, int, Cell], ...]  # (row, column, stack) cut by an edge
    off_grid: int  # stacks that sit on no grid slot

    @classmethod
    def of(cls, cells: Sequence[Cell]) -> "PageGrid | None":
        """None when the page has no whole stack to measure rows from."""
        whole_cells = [cell for cell in cells if not cell.clipped]
        if not whole_cells:
            return None
        top = min(cell.center[1] for cell in whole_cells)
        reference = float(median(cell.center[1] for cell in whole_cells if cell.center[1] - top < ROW_PITCH / 3))
        whole: dict[int, dict[int, Cell]] = {}
        clipped: list[tuple[int, int, Cell]] = []
        off_grid = 0
        for cell in cells:
            column, row = grid_column(cell.center[0]), grid_row(cell.center[1], reference)
            if column is None or row is None or (not cell.clipped and column in whole.get(row, {})):
                off_grid += 1
                continue
            if cell.clipped:
                clipped.append((row, column, cell))
            else:
                whole.setdefault(row, {})[column] = cell
        return cls(reference, whole, tuple(clipped), off_grid)


def _agree(a: Cell, b: Cell) -> bool:
    """Two readings that can be the same stack: same background, stars and name.

    An unnamed stack fits any name, and no stars fit any stars: the star marks can be missed
    (the cursor or a moving frame), but two different star counts or names cannot both be right.
    """
    return (a.rank == b.rank and (not a.stars or not b.stars or a.stars == b.stars)
            and (a.name is None or b.name is None or a.name == b.name))


def row_offsets(before: PageGrid, after: PageGrid) -> list[int]:
    """Offsets k (row j of ``after`` is row j + k of ``before``) the stacks agree with.

    Rows whole on both pages are compared stack by stack; an offset needs at least one pair
    and no disagreement. A stack missing on one page decides nothing (it can be a missed ring).
    """
    found = []
    for k in range(0, max(before.whole) + 1):
        pairs, agree = 0, True
        for row, stacks in after.whole.items():
            other = before.whole.get(row + k)
            if other is None:
                continue
            for column, cell in stacks.items():
                if column in other:
                    if not _agree(other[column], cell):
                        agree = False
                        break
                    pairs += 1
            if not agree:
                break
        if agree and pairs:
            found.append(k)
    return found


@dataclass
class ShiftEstimate:
    """The thumb's word on how far a page moved, calibrated against pages placed without doubt.

    Until one page was placed, the proportion of thumb to track is trusted only roughly
    (``LOOSE``); after that, to within half a row.
    """

    LOOSE = 0.15

    factors: list[float] = field(default_factory=list)

    def window(self, raw: float) -> tuple[float, float]:
        if not self.factors:
            return raw * (1 - self.LOOSE), raw * (1 + self.LOOSE)
        guess = raw * median(self.factors)
        return guess - ROW_PITCH / 2, guess + ROW_PITCH / 2

    def learn(self, raw: float, actual: float) -> None:
        if raw > 0:
            self.factors.append(actual / raw)


def place(before: PageGrid, after: PageGrid, raw_shift: float, estimate: ShiftEstimate) -> int | None:
    """Rows between the tops of two pages, or None when the two kinds of evidence do not single one out.

    One kind is the stacks themselves (``row_offsets``); the other is the thumb's move. Each alone
    can be fooled: rows repeat (one fish at three star levels), and the thumb is coarse. An
    offset is taken only when it is the one both allow.
    """
    low, high = estimate.window(raw_shift)
    both = [k for k in row_offsets(before, after)
            if low <= before.reference + k * ROW_PITCH - after.reference <= high]
    if len(both) != 1:
        return None
    estimate.learn(raw_shift, before.reference + both[0] * ROW_PITCH - after.reference)
    return both[0]


class InventoryWalk:
    """Pages of the 全部 list from the top, each placed on the list grid, then how far the walk got.

    Iterate it for the pages. Afterwards ``complete`` says whether the pages cover the whole
    list, with positive evidence for both ends: the first page shows the first row whole where
    the list starts; the last page has the thumb at the bottom of its track, or the list has no
    scroll track and ``fits_one_screen``. When a page cannot be placed against the one before,
    the walk ends early. Either way ``reason`` says what is missing; the pages given stay valid,
    their slots counted from the first row the walk saw.
    """

    def __init__(self, vision: CookingInventoryVision):
        self._vision = vision
        self.complete = False
        self.reason: str | None = None

    def __iter__(self) -> Iterator[PageReading]:
        try:
            yield from self._walk()
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error

    def _rewind(self) -> Observation:
        observation = self._vision.observe()
        for _ in range(MAX_PAGES):
            rewound = self._vision.scroll(observation, upward=True)
            assert rewound is not None
            if rewound is observation:
                return observation
            observation = rewound
        raise MacroFailed("食材列表未能回到顶部。")

    def _read(self, observation: Observation) -> tuple[Cell, ...]:
        if self._vision.stopped:
            raise TaskStopped("任务已停止")
        if self._vision.mode(observation) != "free":
            raise MacroFailed("扫描期间离开了自由烹饪。")
        reading = self._vision.cells(observation)
        if reading.selected:
            raise MacroFailed("托盘里有已选的食材，数量会少算。请先清空托盘再扫描。")
        return reading.cells

    @staticmethod
    def _reading(page: int, grid: PageGrid, top: int, last: bool) -> PageReading:
        # A stack cut by the list edge shows whole on the next page, so read it there. The
        # top edge was read whole on the page before. Only the last page has no next one.
        placed = [(top + row, column, cell) for row, stacks in grid.whole.items() for column, cell in stacks.items()]
        if last:
            placed += [(top + row, column, cell) for row, column, cell in grid.clipped if cell.clipped == "bottom"]
        placed.sort(key=lambda item: (item[0], item[1]))
        return PageReading(page, tuple(cell for _, _, cell in placed),
                           tuple((row, column) for row, column, _ in placed))

    def _walk(self) -> Iterator[PageReading]:
        vision = self._vision
        observation = self._rewind()
        thumb = vision.thumb(observation)
        cells = self._read(observation)
        grid = PageGrid.of(cells)
        if thumb is None:
            # No scroll thumb: a short list, or a track we failed to see. Only the screen can tell.
            if grid is not None:
                yield self._reading(1, grid, 0, last=False)
            if vision.fits_one_screen(observation, cells):
                self.complete = True
            else:
                self.reason = "食材列表没有滚动条，也没看到列表在这一屏结束的证据（下方整行空白），无法确认是否已看完"
            return
        # The thumb near the top of its track is a few rows of content wide: the first row itself
        # must show whole where the list starts, or rows above it may never have been seen.
        at_top = (grid is not None and not any(cell.clipped == "top" for cell in cells)
                  and abs(grid.reference - FIRST_ROW_Y) <= ROW_PITCH / 3)
        estimate = ShiftEstimate()
        top = 0
        seen = False
        for page in range(1, MAX_PAGES + 1):
            following = vision.scroll(observation)
            last = following is None
            if grid is not None:
                reading = self._reading(page, grid, top, last)
                seen = seen or bool(reading.cells)
                yield reading
            if last:
                if not seen:
                    self.reason = "滚动条已到底，但整个列表没有看到一个完整的食材格子"
                elif not at_top:
                    self.reason = "食材列表没有确认回到顶部（第一屏最上面一行不完整），最上面的格子可能没有计入"
                else:
                    self.complete = True
                return
            after = None if following is None else vision.thumb(following)
            if following is None or thumb is None or after is None:  # scroll() returns only after seeing the thumb
                raise MacroFailed("翻页后没有看到食材滚动条，无法确认查找进度。")
            raw_shift = vision.content_shift(thumb, after)
            next_cells = self._read(following)
            next_grid = PageGrid.of(next_cells)
            offset = None if grid is None or next_grid is None else place(grid, next_grid, raw_shift, estimate)
            if offset is None:
                self.reason = f"第 {page + 1} 屏和上一屏对不上位置（没有唯一的重叠行），后面的格子没有计入"
                return
            top += offset
            observation, thumb, grid = following, after, next_grid
        raise MacroFailed("食材列表未到底，已达到翻页上限。")


class CookingMacros:
    """L3 for the cooking screens. Holds only the L2 ``CookingInventoryVision``."""

    def __init__(self, vision: CookingInventoryVision):
        self._vision = vision

    # ── passthroughs for the layer above ────────────────────────────────
    @property
    def stopped(self) -> bool:
        return self._vision.stopped

    def log(self, text: str) -> None:
        self._vision.log(text)

    def overlay(self):
        return self._vision.overlay()

    def expect_ingredients(self, candidates: Mapping[int, Collection[str]] | None) -> None:
        """Ingredient names a stack of each background rank can be, for a second look at unnamed icons."""
        self._vision.set_candidates(candidates)

    def read_count(self, image) -> int | None:
        """Second read of a stack OCR could not count, using digits this scan read cleanly."""
        return self._vision.read_count(image)

    # ── states ──────────────────────────────────────────────────────────
    def account_key(self) -> str | None:
        """``CN:<uid>`` read from the bottom-right HUD, or None. The UID is never logged."""
        return self._vision.account_key(self._vision.observe())

    # ── macros ──────────────────────────────────────────────────────────
    def enter_free_cooking(self) -> None:
        """From the recipe list or free cooking, end up in free cooking."""
        stale = False
        for _ in range(3):
            observation = self._vision.observe()
            mode = self._vision.mode(observation)
            if mode == "free":
                return
            stale = False
            if mode == "catalog":
                if self.stopped:
                    raise TaskStopped("任务已停止")
                if self._vision.toggle_mode(observation).stale:
                    stale = True
                    continue  # nothing was sent: the picture went out of date, so look again
                for _ in range(6):
                    self._vision.wait(0.4)
                    if self._vision.mode(self._vision.observe()) == "free":
                        return
                continue
            self._vision.wait(0.6)
        if stale:
            raise MacroFailed(STALE_FAILURE)
        raise MacroFailed("没有识别到烹饪界面。请先在灶台打开菜谱列表或自由烹饪，再开始扫描。")

    def open_all_category(self) -> None:
        try:
            self._vision.select_category(0, ALL_CATEGORY)
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error

    def inventory_pages(self) -> InventoryWalk:
        """Rewind the 全部 list to the top, then read it one page at a time down to the end.

        Iterate the result for the pages; then its ``complete`` and ``reason`` say whether the
        pages cover the whole list."""
        return InventoryWalk(self._vision)
