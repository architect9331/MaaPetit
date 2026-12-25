"""L3 macros for the backpack: open it, read one tab from top to bottom, and look up on their cards
the names no picture could settle."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field

from maapetit.agent.img_types import Frame
from maapetit.agent.next.l2 import (
    BAG_TABS,
    BagList,
    BagNames,
    BagRow,
    BagTab,
    BagVision,
    DetectionFailed,
    ItemPicture,
    LivingItems,
    Observation,
    Place,
    same_place,
)

from .cooking import MacroFailed

__all__ = ["BAG_TABS", "BagItem", "BagMacros", "BagReading", "BagTab"]

MAX_MOVES = 120
END_REPEATS = 3   # moves in a row that change nothing: the end of the list
REST_REPEATS = 2  # the same, when the rows also stand as they do at an end
READ_STEP = 20    # cells between two progress notes
CARD_ZOOMS = (2.0, 3.0, 4.0)  # tried in turn until the card shows a known name
MAX_UNREAD = 4    # cards in a row without a name: the card is not where it is expected


@dataclass(frozen=True)
class BagItem:
    name: str
    count: int | None  # None when the number was not certain
    stars: int = 0     # of a creature; 0 when the tab shows none
    id: int | None = None  # the game's; None for furniture, clothing and goods no table here lists
    neighbor: bool = False  # the version of an outfit for neighbors, not the player's own


@dataclass
class BagReading:
    """One tab, read. Cells whose item stayed uncertain are only counted."""

    cells: int
    items: list[BagItem] = field(default_factory=list)
    unknown: int = 0
    opened: list[tuple[str, ItemPicture]] = field(default_factory=list)  # cells whose names were read on their cards


class BagMacros:
    """L3 for the backpack. Holds only an L2 vision, and the items each tab can show."""

    def __init__(self, bag: BagVision, items: Mapping[str, LivingItems]):
        self._bag = bag
        self._items = items

    # ── passthroughs for the layer above ────────────────────────────────
    @property
    def stopped(self) -> bool:
        return self._bag.stopped

    def log(self, text: str) -> None:
        self._bag.log(text)

    def account_key(self) -> str | None:
        """The account the game shows (``BagVision.account_key``)."""
        return self._bag.account_key()

    # ── macros ──────────────────────────────────────────────────────────
    def read_tab(self, tab: BagTab, album: Mapping[str, ItemPicture], opened: Sequence[tuple[str, ItemPicture]],
                 note: Callable[[str], None]) -> BagReading:
        """Open ``tab``, go through its whole list, then name and count every cell. The ones no
        picture settles are selected, and their names read on their cards.

        ``album``: the pictures the album scan kept, by name. ``opened``: those of cells whose cards
        were read in earlier scans, with their names. Neither is needed (``BagNames``)."""
        bag, items = self._bag, self._items[tab.key]
        try:
            observation = bag.open_tab(tab, bag.open())
            top = self._walk(tab, observation, note, None)
            listed = BagList()
            listed.add(bag.rows(top))
            end = self._walk(tab, top, note, listed)
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error
        cells = listed.cells()
        known = BagNames(items, album, opened, stacks=tab.stacks, versions=tab.versions)
        names, guesses = known.name(cells, bag.check)
        reading = BagReading(len(cells))
        unsure = {place: cell for place, cell in cells.items() if place not in names}
        if len(unsure) > READ_STEP and not items.ordered:
            note(f"{tab.title} · 有 {len(unsure)} 格要点开读名字，认过一次的下次大多不用再点")
        elif len(unsure) > READ_STEP and not items.complete:
            note(f"{tab.title} · 有 {len(unsure)} 格要点开读名字，先下载图标资源包会快很多")
        if unsure:
            names |= self._read_cards(tab, end, listed, unsure, known, reading.opened, note)
        uncounted = {}
        for index, (place, cell) in enumerate(cells.items(), start=1):
            bag.check()
            if index % READ_STEP == 0:
                note(f"{tab.title} · 正在读数量 {index}/{len(cells)}")
            if place not in names:
                continue
            # Without stacks every piece has a cell of its own, and no number.
            count = bag.count(cell, listed.views(place)) if tab.stacks else 1
            if count is None:
                uncounted[place] = names[place]
            reading.items.append(BagItem(names[place], count, bag.stars(cell) if tab.stars else 0,
                                         items.number(names[place], bag.quality(cell)),
                                         tab.versions and bag.for_neighbor(cell)))
        bag.check()
        unnamed = {place: guesses[place] for place in cells if place not in names}
        reading.unknown = len(unnamed)
        self._keep(tab, "背包里没认准的格子", "guesses", cells, unnamed)
        self._keep(tab, "背包里没看清数量的格子", "names", cells, uncounted)
        return reading

    def _keep(self, tab: BagTab, reason: str, what: str, cells: Mapping[Place, Frame], about: Mapping[Place, str]) -> None:
        """Keep the pictures of the cells ``about`` tells something of, for a later look at them."""
        if about:
            number = {place: index for index, place in enumerate(cells, start=1)}
            self._bag.keep_cells(reason, [cells[place] for place in about], {
                "tab": tab.key, "cells": len(cells), what: [f"{number[place]}: {text}" for place, text in about.items()]})

    def _read_cards(self, tab: BagTab, observation: Observation, listed: BagList, unsure: Mapping[Place, Frame],
                    known: BagNames, opened: list[tuple[str, ItemPicture]], note: Callable[[str], None]) -> dict[Place, str]:
        """Go back up the list from its end and read the names of the ``unsure`` cells on their cards.
        Adds the pictures of the items to know next time to ``opened``. A cell that looks like one
        opened a moment ago is not opened.

        What goes wrong here costs only names: the list has been read, and a cell without a name
        is reported as one."""
        bag = self._bag
        left = dict(unsure)
        names: dict[Place, str] = {}
        tried = unread = still = 0
        before = -1
        try:
            for _ in range(MAX_MOVES):
                page = bag.rows(observation)
                if not page or not bag.shows(observation, tab):
                    raise DetectionFailed(f"背包已经不在「{tab.title}」。")
                start = listed.find_above(page)
                here = [((index, column), centre) for index, row in reversed(list(enumerate(page, start=start)))
                        for column, centre in row.centres.items()]
                for place, centre in here:
                    cell = left.pop(place, None)
                    if cell is None:
                        continue
                    name = known.opened_now(cell)
                    if name is None:
                        tried += 1
                        note(f"{tab.title} · 点开读名字 {tried}/{len(unsure)}")
                        name = self._read_card(tab, place, centre, cell, known)
                        unread = unread + 1 if name is None else 0
                        if unread == MAX_UNREAD:
                            raise DetectionFailed("点开物品后读不到名字。")
                        if name is not None and (picture := known.learn(name, cell)) is not None:
                            opened.append((name, picture))
                    if name is not None:
                        names[place] = name
                if not left or start == 0:
                    break
                still = still + 1 if start == before else 0
                if still == END_REPEATS:
                    raise DetectionFailed("背包翻不动了。")
                before = start
                bag.scroll(observation, upward=True, other_way=still == 1)
                observation = bag.settle()
        except DetectionFailed as error:
            note(f"{tab.title} · 没有点开全部认不准的格子：{error}")
        return names

    def _read_card(self, tab: BagTab, place: Place, centre: tuple[int, int], cell: Frame, known: BagNames) -> str | None:
        """Open one cell and read its name on the card, larger and larger until it is known."""
        cards: list[tuple[str, ...]] = []
        for zoom in CARD_ZOOMS:
            cards.append(self._bag.read_card(centre, cell, zoom))
            name = known.on_card(cell, cards[-1])
            if name is not None:
                return name
            if not cards[-1]:
                break
        name = known.unlisted(cards)
        if name is not None:
            self._bag.log(f"{tab.title} · 「{name}」不在程序的物品名单里，按说明里的名字记下")
        else:
            row, column = place
            self._bag.log(f"{tab.title}第 {row + 1} 行第 {column + 1} 格点开后没读到认识的名字：{'、'.join(cards[-1]) or '没有文字'}")
        return name

    def _walk(self, tab: BagTab, observation: Observation, note: Callable[[str], None],
              cells: BagList | None) -> Observation:
        """Move the list to its top, or with ``cells`` to its end, adding every page.

        An end is three moves in a row that change nothing, or two when the rows stand as they do
        at an end. The second one goes the other way about it (the wheel instead of a drag), in
        case the first way does not work here."""
        bag = self._bag
        way = "回到顶部" if cells is None else "下翻"
        latest, rows = observation, bag.rows(observation)
        still = 0
        for step in range(MAX_MOVES):
            other_way = still == 1
            bag.scroll(latest, upward=cells is None, other_way=other_way)
            latest = bag.settle()
            page = bag.rows(latest)
            if same_place(rows, page):
                still += 1
                if still == END_REPEATS or still == REST_REPEATS and bag.at_rest(latest, page, top=cells is None):
                    return latest
                continue
            if not bag.shows(latest, tab):
                raise MacroFailed(f"背包已经不在「{tab.title}」，请不要操作游戏，重新扫描。")
            if other_way:
                bag.prefer_other_way()
            still = 0
            if cells is not None:
                self._add(cells, page)
            rows = page
            if step % 3 == 0:
                note(f"{tab.title} · {way} {step + 1}")
        raise MacroFailed(f"背包的「{tab.title}」翻不到头。")

    def _add(self, cells: BagList, page: Sequence[BagRow]) -> None:
        try:
            cells.add(page)
        except DetectionFailed:
            cells.add(self._bag.rows(self._bag.settle()))  # caught in the middle of a movement
