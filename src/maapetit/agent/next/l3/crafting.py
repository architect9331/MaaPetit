"""L3 macros for 手工图桌: find a piece in the list, and make some of it."""

from __future__ import annotations

from dataclasses import dataclass
from difflib import SequenceMatcher

from maapetit.agent.next.l2 import (
    CraftDetail,
    CraftingVision,
    CraftList,
    CraftMaterial,
    CraftResult,
    DetectionFailed,
    Observation,
)
from maapetit.agent.next.l2.crafting import ALL, MAX_COUNT, ROW_PITCH

from .cooking import MacroFailed

MAX_DRAGS = 220
END_REPEATS = 2      # drags in a row that move nothing: an end of the list
FAR_ROWS = 3         # rows known to lie ahead for a long drag
RESEMBLES = 0.6
RESULT_SECONDS = 30.0
NO_ANSWER_SECONDS = 8.0


@dataclass(frozen=True)
class Crafted:
    """One go at making a piece."""

    made: int
    materials: tuple[CraftMaterial, ...]  # as they were before


class CraftMacros:
    """L3 for the crafting table. Remembers which row of the list every name seen is in, so a second
    piece is found without going through the list again."""

    def __init__(self, vision: CraftingVision):
        self._vision = vision
        self._rows: dict[str, int] = {}
        self._ends = {True: False, False: False}  # whether the top (True) and the foot were reached
        self._unread: set[str] = set()
        self._crafted: set[str] = set()
        self._carried: set[str] = set()
        self._list: tuple[Observation, CraftList] | None = None
        self._result: tuple[Observation, CraftResult] | None = None
        self.awaiting = False  # 确认制作 was pressed, and what came of it is not known

    # ── passthroughs for the layer above ────────────────────────────────
    @property
    def stopped(self) -> bool:
        return self._vision.stopped

    def log(self, text: str) -> None:
        self._vision.log(text)

    @property
    def crafted(self) -> frozenset[str]:
        """The pieces whose card showed that they were made before. Only cards that came into view."""
        return frozenset(self._crafted)

    @property
    def carried(self) -> frozenset[str]:
        """The pieces whose card showed that some are in the backpack. Only cards that came into view."""
        return frozenset(self._carried)

    def resembling(self, name: str) -> str | None:
        """What the list said that is no known name but much like ``name``, which was not found."""
        alike = {text: SequenceMatcher(None, text, name).ratio() for text in self._unread}
        text = max(alike, key=lambda text: alike[text], default=None)
        return text if text is not None and alike[text] >= RESEMBLES else None

    # ── macros ──────────────────────────────────────────────────────────
    def start(self) -> None:
        """From any page of the crafting table to its whole list."""
        vision = self._vision
        try:
            observation, page = vision.find_page()
            if isinstance(page, CraftResult):
                observation, page = vision.make_more(observation, page)
            elif isinstance(page, CraftDetail):
                observation, page = vision.leave_detail(observation, page)
            if not isinstance(page, CraftList):
                raise MacroFailed("没有看到手工图桌。请先走到手工图桌前选「制作」，打开家具列表，再开始。")
            if page.tab != ALL:
                observation, page = vision.open_all(observation, page)
            self._see(observation, page)
            if not page.cards:
                raise MacroFailed("列表里没有读到家具名字。请关闭「按套组查看」和筛选，确认游戏使用简体中文后重试。")
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error

    def find(self, name: str) -> bool:
        """Bring the card of ``name`` into view. False when the whole list does not have it."""
        still = 0
        for _ in range(MAX_DRAGS):
            observation, page = self._open_list()
            if page.card(name) is not None:
                return True
            shown = [self._rows[card.name] for card in page.cards if card.name in self._rows]
            if not shown:
                raise MacroFailed("列表里的名字读不出来，请确认手工图桌没有被别的窗口挡住。")
            upward = self._way(name, min(shown), max(shown))
            if upward is None:
                return False
            known = self._rows.get(name, min(self._rows.values()) if upward else max(self._rows.values()))
            far = (min(shown) - known if upward else known - max(shown)) > FAR_ROWS
            if self._turn_page(observation, page, upward=upward, far=far):
                still = 0
                continue
            still += 1
            if still == END_REPEATS:
                still = 0
                if name in self._rows:
                    self._forget()  # it should have been here: the list is in another order now
                    self._see(*self._open_list())
                else:
                    self._ends[upward] = True
        raise MacroFailed(f"翻了很久还没有翻完列表，没有找到「{name}」。")

    def _way(self, name: str, first: int, last: int) -> bool | None:
        """Which way to go on: True up, False down, None when there is nothing left to look at."""
        row = self._rows.get(name)
        if row is not None:
            return row < (first + last) / 2
        if not self._ends[False]:
            return False
        return None if self._ends[True] else True

    def make(self, name: str, want: int) -> Crafted:
        """Make up to ``want`` of the piece ``find`` brought into view, at most what the game makes at
        once and the materials are enough for. The page is left on the result; ``back`` goes on.

        When this ends with ``awaiting`` set, something may have been made and nothing says how many."""
        vision = self._vision
        observation, page = self._open_list()
        card = page.card(name)
        if card is None:
            raise MacroFailed(f"「{name}」不在画面里。")
        try:
            self._list = None
            observation, detail = vision.open_card(observation, page, card)
            if detail.name != name:
                self._leave(observation, detail)
                raise MacroFailed(f"点开的是「{detail.name}」，不是「{name}」，没有制作。")
            target = min(want, MAX_COUNT, detail.limit)
            if target < 1:
                self._leave(observation, detail)
                return Crafted(0, detail.materials)
            made = self._confirm(detail, target)
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error
        return Crafted(made, detail.materials)

    def back(self) -> None:
        """From the result page back to the list."""
        if self._result is None:
            return
        try:
            seen = self._vision.make_more(*self._result)
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error
        self._result = None
        self._see(*seen)

    # ── steps ───────────────────────────────────────────────────────────
    def _confirm(self, detail: CraftDetail, target: int) -> int:
        """Set the quantity, press 确认制作 once, and return how many were made: the number that was set,
        once the result says the same. Anything else leaves ``awaiting`` set."""
        vision = self._vision
        for _ in range(3):
            observation, count = vision.set_count(detail, target)
            if count is None and target == detail.limit == 1 and not vision.has_bar(observation, detail):
                count = 1  # enough for one only, and nothing to choose
            if count is None or count > target:
                vision.keep("count_unread", observation, {"name": detail.name, "target": target, "count": count})
                self._leave(*vision.find_page(CraftDetail))
                raise MacroFailed(f"「{detail.name}」的制作数量没有读清，没有制作。")
            if count < target:
                self.log(f"「{detail.name}」只能调到 {count} 件，按 {count} 件制作。")
            self.awaiting = True
            command = vision.confirm(observation, detail)
            self.awaiting = not (command.stale or command.not_sent)
            if command.stale:
                continue  # nothing was sent: read the number again first
            if command.not_sent:
                raise MacroFailed("点击「确认制作」失败，没有制作。请确认游戏窗口在前台。")
            result = self._await_result(detail)
            if result.name != detail.name or result.count is None:
                raise MacroFailed(f"「{detail.name}」点了确认制作，但结果没有读清，已停下。")
            if result.count != count:
                vision.keep("count_differs", self._result[0] if self._result else observation,
                            {"name": detail.name, "count": count, "said": result.count})
                raise MacroFailed(f"「{detail.name}」选了 {count} 件，结果却读到 {result.count} 件，"
                                  "不确定做了几件，已停下。")
            self.awaiting = False
            return count
        raise MacroFailed("画面一再变化，没有点击「确认制作」。请保持游戏在前台后重试。")

    def _await_result(self, detail: CraftDetail) -> CraftResult:
        """Skip the animation and wait for the result. 确认制作 is not pressed again."""
        vision = self._vision
        began, left = vision.now(), False
        last: CraftResult | None = None
        observation = vision.observe()
        while (waited := vision.now() - began) < RESULT_SECONDS:
            if vision.cutscene(observation):
                vision.skip()
                left, last = True, None
            else:
                page = vision.page(observation)
                if isinstance(page, CraftResult):
                    said = page.name, page.count
                    if last is not None and None not in said and said == (last.name, last.count):
                        self._result = observation, page
                        return page
                    last, left = page, True
                elif isinstance(page, CraftDetail) and not left and waited > NO_ANSWER_SECONDS:
                    break
                vision.wait(0.12)
            observation = vision.observe()
        vision.keep("no_result", observation, {"name": detail.name})
        raise MacroFailed(f"「{detail.name}」点了确认制作，但没有看到「制作完成」，不确定做没做成，已停下。")

    def _leave(self, observation: Observation, detail: object) -> None:
        if isinstance(detail, CraftDetail):
            self._see(*self._vision.leave_detail(observation, detail))

    def _open_list(self) -> tuple[Observation, CraftList]:
        if self._list is None:
            raise MacroFailed("手工图桌的列表没有打开。")
        return self._list

    def _turn_page(self, observation: Observation, page: CraftList, *, upward: bool, far: bool) -> bool:
        """Drag once and read the list again. Whether it moved."""
        try:
            self._vision.scroll(observation, page, upward=upward, far=far)
            self._vision.settle()
            latest, seen = self._vision.find_page(CraftList)
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error
        if not isinstance(seen, CraftList):
            self._vision.keep("list_lost", latest, {})
            raise MacroFailed("手工图桌的列表不见了，已停下。")
        self._see(latest, seen)
        places = {card.name: card.y for card in page.cards}
        return not any(abs(places[card.name] - card.y) < 5 for card in seen.cards if card.name in places)

    def _forget(self) -> None:
        self._rows.clear()
        self._ends = {True: False, False: False}

    def _see(self, observation: Observation, page: CraftList) -> None:
        """Take over the list as it shows now, and note which rows its names are in. Pages follow each
        other with a row in common, which tells how they join."""
        self._list = observation, page
        self._unread.update(page.unread)
        self._crafted.update(card.name for card in page.cards if card.crafted)
        self._carried.update(card.name for card in page.cards if card.carried)
        if not page.cards:
            return
        top = min(card.y for card in page.cards)
        local = {card.name: round((card.y - top) / ROW_PITCH) for card in page.cards}
        shifts = {self._rows[name] - row for name, row in local.items() if name in self._rows}
        if len(shifts) != 1:
            if self._rows:
                self._forget()  # another order, or a jump: start over from here
            shifts = {0}
        shift = shifts.pop()
        self._rows.update((name, row + shift) for name, row in local.items())
