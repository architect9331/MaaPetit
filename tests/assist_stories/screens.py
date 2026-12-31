"""What a picture of the game shows, as far as the resident assist can tell. The stories make them up."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace

import cv2
import numpy as np

type Box = tuple[int, int, int, int]

SIZE = 1280, 720


@dataclass(frozen=True)
class Talk:
    """A dialogue. ``waits`` says for what: "typing" for the rest of the line, "teardrop" for a key, "waiting" (``○ ○ ○``) for
    nothing, since it goes on by itself, "choice" for an answer. None: the bubble is still there and nothing else of it."""

    waits: str | None = None
    line: int = 1  # which words stand in the bubble
    answers: tuple[Box, ...] = ()  # where the answers are
    words: tuple[str, ...] = ()  # what OCR reads there
    faded: int = 0


@dataclass(frozen=True)
class Screen:
    """As it stands: a picture on which nobody recognises anything."""

    tab: bool = False  # the `Tab` badge of the tool: the player stands in the world with nothing open
    talk: Talk | None = None
    prompt: str | None = None  # the words beside `[F]`
    other_prompt: bool = False  # some `[F]` in the world, as the recognition of dialogues sees it
    jump: bool = False  # the yellow jump prompt
    running: bool | None = None  # the button at the lower right: lit, not lit, not there
    yellow: str | None = None  # the prompt of the "tongs", of the "net", of "both", or a yellow flower: "neither"
    bite: bool = False  # the icon of a bite
    line_out: bool = False  # the line is in the water
    hungry: bool = False  # the strength shows 0
    food: bool = True  # there is something to eat in the quick slot
    too_weak: bool = False  # 没有力气, after a tool
    not_now: bool = False  # 当前状态无法打开界面, after a key
    eats_anyway: bool = False  # the question before a meal nobody needs
    bag: bool = False  # the player looks into his food bag
    covered: str | None = None  # a "map", a "call" or a "popup" over the world
    stove: str | None = None  # "menu", "skip", "title", "reward", "question"
    bench: str | None = None  # "menu", "skip", "complete"
    gifts: str | None = None  # gift badges on the "footprints", in the "album", or on "both"
    title: str = ""  # of the page that is open
    head: int = 0  # how the title looks
    page: int = 0  # how the rest of the page looks
    song: str | None = None  # the banner of the rhythm challenge: "LISTEN", "PLAY"
    song_card: bool = False
    fertilizer: bool = False  # the page of the fertilizer box
    gain: bool = False  # a fish, a shell or an insect was caught

    def but(self, **other: object) -> Screen:
        return replace(self, **other)


WORLD = Screen(tab=True)


def says(waits: str, line: int = 1) -> Screen:
    return Screen(talk=Talk(waits, line))


def closing(line: int = 1) -> Screen:
    """The dialogue is over and its bubble fades away. It still looks like a line that is being written."""
    return says("typing", line)


def asks(*answers: str, line: int = 1, sliding: int = 0) -> Screen:
    """``sliding``: the answers come in from the right and have so far to go."""
    boxes = tuple((882 + sliding, 398 + 51 * row, 130, 42) for row in range(len(answers)))
    return Screen(talk=Talk("choice", line, boxes, answers))


def steps[T](changes: Mapping[float, T]) -> Callable[[float], T]:
    """What there is at a time, from the times at which it changes."""
    times = sorted(changes)

    def at(time: float) -> T:
        return changes[max((t for t in times if t <= time + 1e-6), default=times[0])]

    return at


# ── the pixels ──────────────────────────────────────────────────────────
# Most of what is on a picture is told to the recognisers. The words of a dialogue the assist compares by itself, so they are
# drawn, and so is the number of the picture, by which the recognisers know which one they are shown.
_DRAWN: dict[object, np.ndarray] = {}


def draw(screen: Screen, size: tuple[int, int], number: int) -> np.ndarray:
    key = screen.talk, size
    if key not in _DRAWN:
        if len(_DRAWN) > 300:
            _DRAWN.clear()
        _DRAWN[key] = _drawn(screen.talk, size)
    picture = _DRAWN[key].copy()
    high, wide = picture.shape[:2]
    picture[round(high * 0.93) : round(high * 0.985), round(wide * 0.015) : round(wide * 0.05)] = number & 255, number >> 8 & 255, number >> 16
    return picture


def number_of(picture: np.ndarray) -> int:
    low, middle, high = (int(part) for part in picture[690, 40])
    return low | middle << 8 | high << 16


def _drawn(talk: Talk | None, size: tuple[int, int]) -> np.ndarray:
    picture = np.full((720, 1280, 3), (80, 110, 90), dtype=np.uint8)
    if talk is not None:
        picture[520:685, 350:938] = 212, 234, 236
        y, x = 556 + talk.line % 4 * 26, 400 + talk.line % 5 * 60
        picture[y : y + 18, x : x + 160 + 10 * talk.line] = 55, 60, 72
        if talk.faded:
            left = 0.04 * talk.faded
            picture[520:685, 350:938] = (picture[520:685, 350:938] * (1 - left) + 90 * left).astype(np.uint8)
        for bx, by, bw, bh in talk.answers:
            picture[by : by + bh, bx : bx + bw] = 42, 46, 53
            picture[by + 14 : by + 28, bx + 20 : bx + 90] = 235, 235, 235
    return picture if size == SIZE else cv2.resize(picture, size, interpolation=cv2.INTER_AREA)
