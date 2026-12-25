"""L3 macros for the neighbors' pages: go through all neighbors and tell what the player has found out."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field

from maapetit.agent.next.l2 import DetectionFailed, Gifts, Mark, NeighborGifts, NeighborVision, Profile

from .cooking import MacroFailed


@dataclass(frozen=True)
class NeighborReading:
    """One neighbor, read. ``found`` says of the things and tags of each kind whether the player has found
    them out; what is not certain is not in it."""

    name: str
    id: str | None = None  # None for a neighbor the program does not know
    found: Mapping[str, Mapping[str, bool]] = field(default_factory=dict)
    settled: bool | None = None  # whether they moved in; None when that is not certain
    odd: tuple[str, ...] = ()  # what the page shows and the list does not have, "" for a picture not told


def found_out(marks: Sequence[Mark], listed: Gifts) -> tuple[dict[str, bool], list[str]]:
    """Which of ``listed`` the marks show, and what they show besides.

    The page does not say what is behind a question mark. That everything listed and not shown is still
    hidden follows only when there are as many marks as things, or tags, on the list, and all that are
    shown are on it. Their order says nothing: it is not always that of the list."""
    known: dict[str, bool] = {}
    odd: list[str] = []
    for item, names in ((True, listed.items), (False, listed.tags)):
        own = [mark.name for mark in marks if mark.item is item]
        shown = [name for name in own if name is not None]
        right = set(shown) & set(names)
        known |= dict.fromkeys(sorted(right), True)
        odd += [name for name in shown if name not in right]
        if len(own) == len(names) and len(right) == len(shown):
            known |= {name: False for name in names if name not in right}
    return known, odd


class NeighborMacros:
    """L3 for the neighbors' pages. Holds an L2 vision, what every neighbor thinks of gifts, and who was
    read last."""

    def __init__(self, vision: NeighborVision, neighbors: Mapping[str, NeighborGifts]):
        self._vision = vision
        self._neighbors = neighbors
        self._read: list[str] = []

    # ── passthroughs for the layer above ────────────────────────────────
    @property
    def stopped(self) -> bool:
        return self._vision.stopped

    def log(self, text: str) -> None:
        self._vision.log(text)

    def account_key(self) -> str | None:
        """The account the game shows (``NeighborVision.account_key``)."""
        return self._vision.account_key()

    # ── macros ──────────────────────────────────────────────────────────
    def first(self) -> NeighborReading:
        """Open 资料 of the first neighbor and read it."""
        try:
            self._vision.open()
            self._vision.to_first()
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error
        self._read.clear()
        reading = self._reading(self._vision.read())
        if reading is None:
            raise MacroFailed("没有读到友邻的喜好，请确认游戏使用简体中文，并保持资料页打开。")
        return reading

    def next(self) -> NeighborReading | None:
        """Go on to the next neighbor and read them. None after the last one."""
        try:
            if not self._vision.to_next():
                return None
            profile = self._vision.read(self._read[-1])
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error
        if profile is None:
            raise MacroFailed(f"「{self._read[-1]}」之后的友邻没有读到。")
        if profile.name in self._read:  # the faces moved another way than they should have
            raise MacroFailed(f"又回到了「{profile.name}」，后面的友邻可能没有读到。")
        return self._reading(profile)

    def _reading(self, profile: Profile | None) -> NeighborReading | None:
        if profile is None:
            return None
        self._read.append(profile.name)
        neighbor = self._neighbors.get(profile.name)
        if neighbor is None:
            return NeighborReading(profile.name)
        told = {kind: found_out(marks, neighbor.gifts[kind]) for kind, marks in profile.marks.items()}
        odd = tuple(name for _, names in told.values() for name in names)
        if odd:
            self._vision.keep(f"{profile.name}的资料里有没认准的喜好")
        found = {kind: known for kind, (known, _) in told.items()}
        return NeighborReading(profile.name, neighbor.id, found, self._vision.settled(), odd)


__all__ = ["NeighborMacros", "NeighborReading", "found_out"]
