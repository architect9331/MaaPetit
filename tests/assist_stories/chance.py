"""Stories by chance, each known by its number: the same number is always the same story.

One in three has any kinds of help on, everything there is to see, and a player who comes and goes. The other two look closely
at a pair of kinds, one pair after the other, with much for these two to see and little else: what one leaves for the other
only shows when they meet within a few looks. From ``BLINKS`` on they are about moments that are over before the next look: a
window that is away for a blink, pictures that fail one by one.

Nothing here is random but the first throw: all else follows from the number of the story and from the time.
"""

from __future__ import annotations

import bisect
from collections.abc import Callable
from itertools import combinations
import math
from random import Random

from tests.assist_stories.game import CODES, SIZE, Claim, Luck, Reel, Song, Story, Takes
from tests.assist_stories.screens import Screen, Talk

SWITCHES = (
    "Dialogue", "PlanetGift", "Pickup", "Fishing", "AutoEat", "AutoJump", "AutoSprint", "AutoCatch", "AutoBug", "Rhythm", "Cooking", "Crafting",
    "Footprints", "Encyclopedia", "HarvestStats", "FertilizerReminder", "ItemLabels", "FlowerPairs",
)
PAIRS = tuple(combinations(SWITCHES, 2))
BLINKS = 100_000
TAKES = Takes(picture=0.012, key=0.03, click=0.05, move=0.005, reading=0.06, line=0.02, ledger=0.06)


class _Chance(Luck):
    """How a long thing turns out goes by the story and the time at which it begins."""

    def __init__(self, number: int, lasts: tuple[float, ...]) -> None:
        self.number, self.lasts = number, lasts

    def _dice(self, what: str, time: float) -> Random:
        return Random(f"{self.number} {what} {time:.4f}")

    def reel(self, time: float) -> Reel:
        dice = self._dice("reel", time)
        return Reel(
            lasts=dice.choice(self.lasts), outcome=dice.choice(("caught", "caught", "new_catch", "line_snapped", "timeout", "focus_lost")),
            red=dice.randint(0, 3), toast=dice.random() < 0.5, dialogue=dice.random() < 0.5, fish=dice.choice(("红鲑", None)),
            radiant=dice.random() < 0.3, new=dice.random() < 0.5, unreadable=dice.random() < 0.1)

    def song(self, time: float) -> Song:
        dice = self._dice("song", time)
        return Song(
            lasts=dice.choice(self.lasts), outcome=dice.choice(("completed", "stopped", "window_lost")), rounds=dice.randint(0, 5),
            notes=dice.randint(0, 40), bar=dice.choice((0.0, 1.9)), went_wrong=dice.random() < 0.7)

    def claim(self, what: str, time: float) -> Claim:
        dice = self._dice(what, time)
        got = dice.choice((0, 0, 2))
        return Claim(dice.choice((0.2, 1.0, 3.0)), got, dice.choice((0, 3)) if got else 0,
                     tuple(dice.choice(("click", "wheel", "drag", "key")) for _ in range(dice.randint(0, 3))))

    def meal(self, time: float) -> str:
        return self._dice("meal", time).choices(("eats", "nothing", "bag"), (6, 2, 2))[0]

    def card_unreadable(self, time: float) -> bool:
        return self._dice("card", time).random() < 0.05

    def event_sent(self, time: float) -> bool:
        return self._dice("event", time).random() < 0.8


def _steps[T](
    dice: Random, end: float, draw: Callable[[T | None], T], lasts: float | Callable[[T], float], spread: float = 0.9,
) -> Callable[[float], T]:
    """Something that changes from time to time: into what ``draw`` makes of what it was, for about so long."""
    times: list[float] = []
    values: list[T] = []
    time, value = 0.0, None
    while time < end:
        value = draw(value)
        times.append(time)
        values.append(value)
        time += max(0.02, dice.lognormvariate(math.log(lasts(value) if callable(lasts) else lasts), spread))
    return lambda at: values[max(0, bisect.bisect_right(times, at) - 1)]


def _talks(dice: Random, end: float, share: float) -> Callable[[float], Talk | None]:
    """Lines of a dialogue one after the other, as they come in the game."""
    times: list[float] = []
    values: list[Talk | None] = []
    time = 0.0

    def put(lasts: float, talk: Talk | None) -> None:
        nonlocal time
        times.append(time)
        values.append(talk)
        time += max(0.02, dice.lognormvariate(math.log(lasts), 0.7))

    while time < end:
        if share == 0 or dice.random() > share:
            put(2.0, None)
            continue
        line = 0
        for _ in range(dice.randint(1, 5)):
            line = dice.randint(0, 6)
            if dice.random() < 0.8:
                put(0.3, Talk("typing", line))
            if dice.random() < 0.3:
                put(0.25, Talk("waiting", line))
                if dice.random() < 0.5:
                    put(0.06, Talk("typing", line))
            if dice.random() < 0.85:
                put(dice.choice((0.15, 0.5, 1.6)), Talk("teardrop", line))
            if dice.random() < 0.3:
                rows = dice.randint(1, 3)
                words = dice.choice((("好的",), ("聊一聊",), (), ("我想买点什么", "再见"), ("出发",)))
                if dice.random() < 0.6:
                    put(0.08, Talk("choice", line, tuple((900 - 9 * row, 398 + 51 * row, 130, 42) for row in range(max(1, rows - 1))), words))
                there = tuple((882, 398 + 51 * row, 130, 42) for row in range(rows))
                if dice.random() < 0.3:
                    put(0.1, Talk("choice", line, there))
                put(dice.choice((0.3, 1.5)), Talk("choice", line, there, words))
            if dice.random() < 0.1:
                put(0.08, None)
        put(0.4, Talk("typing" if dice.random() < 0.7 else None, line, faded=dice.randint(0, 2)))
        put(1.0, Talk(None, line) if dice.random() < 0.1 else None)
    return lambda at: values[max(0, bisect.bisect_right(times, at) - 1)]


def _pages(dice: Random, end: float, order: tuple[str | None, ...], lasts: float) -> Callable[[float], str | None]:
    """One page after the other, and now and then any."""
    times: list[float] = []
    values: list[str | None] = []
    time, place = 0.0, dice.randrange(len(order))
    while time < end:
        times.append(time)
        values.append(order[place % len(order)])
        time += max(0.03, dice.lognormvariate(math.log(lasts), 0.8))
        place = place + 1 if dice.random() < 0.8 else dice.randrange(len(order))
    return lambda at: values[max(0, bisect.bisect_right(times, at) - 1)]


def story(number: int) -> Story:
    dice = Random(number)
    blinks = number >= BLINKS
    near = blinks or number % 3 != 0
    until = 24.0 if near else dice.choice((6.0, 15.0, 30.0, 45.0))
    end = until + 60.0

    if blinks:
        on = {"AutoJump", SWITCHES[number % len(SWITCHES)]}
    elif near:
        on = {*PAIRS[(number - number // 3) % len(PAIRS)], *([dice.choice(SWITCHES)] if dice.random() < 0.3 else [])}
    else:
        on = dice.choice(({dice.choice(SWITCHES)}, set(SWITCHES), set(dice.sample(SWITCHES, dice.randint(2, 5))),
                          {name for name in SWITCHES if dice.random() < 0.6}, {name for name in SWITCHES if dice.random() < 0.6}))
    settings = {
        "Rhythm_Audio": {"value": dice.random() < 0.6},
        "DialogueChoice": {"mode": dice.choice(("first", "first", "single", "pause")), "skip_npc_menu": dice.random() < 0.8,
                           "blacklist": dice.choice(("", "", "再见 告别", "好的"))},
        "PickupFilter": {"mode": dice.choice(("tap", "tap", "hold", "step_forward")), "allow_pick": dice.random() < 0.9,
                         "allow_harvest": dice.random() < 0.5, "allow_snowball": dice.random() < 0.3, "allow_open": dice.random() < 0.3,
                         "blacklist": dice.choice(("", "雪球")), "whitelist": dice.choice(("", "宝箱"))},
    }
    keys = {"skip": dice.choice(("F", "F", "Space", "MouseLeft")), "jump": dice.choice(("Space", "Space", "MouseRight")),
            "interact": dice.choice(("F", "F", "MouseLeft")), "forward": dice.choice(("W", "W", "W", "MouseRight"))}
    files = () if near else (
        "dialogue", "pickup", "bite", "tab", "rod", "food", "tongs", "net", "rhythm", "charts", "card", "audio", "cooking", "skip", "crafting",
        "badge", "reticle",
    )
    missing = frozenset(name for name in files if dice.random() < 0.02)
    if "tab" in missing:
        missing -= {"bite"}  # one file has both

    def rate(*shares: float) -> float:
        """How much there is of something differs from story to story, or what there is of one thing would hide all else."""
        return dice.choice(shares[-1:] if near else shares)

    def now_and_then(share: float, lasts: float) -> Callable[[float], bool]:
        return _steps(dice, end, lambda _: dice.random() < share, lasts)

    def one_of(what: tuple[object, ...], shares: tuple[float, ...], lasts: float) -> Callable[[float], object]:
        return _steps(dice, end, lambda _: dice.choices(what, shares)[0], lasts)

    # The window and the computer
    away, small, blurred = dice.random() < 0.6, dice.random() < 0.3, dice.random() < 0.4
    if blinks:
        in_front = _steps(dice, end, lambda was: not was if was is not None else True, lambda is_so: 0.4 if is_so else 0.04, 0.5)
        minimized = _steps(dice, end, lambda _: False, 100.0)
        camera = _steps(dice, end, lambda was: "failed" if was == "ok" else "ok", lambda how: 0.4 if how == "ok" else 0.04, 0.5)
    else:
        front_for, away_for = (1.5, 0.3) if near else (6.0, 2.0)
        in_front = _steps(dice, end, lambda was: not was if was is not None else dice.random() < 0.85,
                          lambda is_so: (front_for if away else 200.0) if is_so else (away_for if away else 1.0))
        large_for = 1.5 if near and small else 12.0 if away and not near else 400.0
        minimized = _steps(dice, end, lambda was: not was if was is not None else False,
                           lambda is_so: (0.3 if near else 0.6) if is_so else large_for)
        camera = _steps(dice, end, lambda _: dice.choices(("ok", "failed", "empty", "size"), (30, 1, 1, 0.3))[0],
                        lambda how: (0.6 if near and blurred else 3.0) if how == "ok" else 0.15)

    # What there is to see
    if near:
        talk = _talks(dice, end, dice.choice((0.5, 0.9) if "Dialogue" in on else (0.0, 0.0, 0.4)))
    else:
        talk = _talks(dice, end, rate(0.0, 0.15, 0.5, 0.9))
    calm = 0.6 if near else 1.0
    see = {
        "tab": now_and_then(dice.choice((0.1, 0.5, 0.9)), 1.5),
        "other_prompt": now_and_then(0.08, 0.6),
        "running": one_of((False, True, None), (6, 2, 1), 0.9),
        "jump": now_and_then(rate(0.05, 0.5), 0.1 if blinks else 0.15 if near else 0.35),
        "prompt": one_of((None, "拾取", "采摘", "拾取雪球", "打开", "宝箱"), (rate(8, 2), 3, 1, 1, 1, 1), 0.7),
        "yellow": one_of((None, "tongs", "net", "both", "neither"), (1 / rate(0.1, 0.5), 1, 1, 1, 0.5), 0.5),
        "bite": now_and_then(rate(0.02, 0.1, 0.25), 0.5 * calm),
        "line_out": now_and_then(0.2, 1.2),
        "covered": one_of((None, "map", "call", "popup"), (12, 1, 1, 1), 1.0),
        "hungry": now_and_then(rate(0.1, 0.5), 2.5),
        "food": now_and_then(0.9, 4.0),
        "too_weak": now_and_then(0.1, 0.8),
        "not_now": now_and_then(0.15, 0.6),
        "eats_anyway": now_and_then(0.1, 0.8),
        "stove": _pages(dice, end, ("menu", None, "skip", None, "show", "title", "reward", "question"), rate(1.5, 0.4)),
        "bench": _pages(dice, end, ("menu", None, "skip", None, "complete", "complete"), rate(1.5, 0.4)),
        "gifts": one_of((None, "footprints", "album", "both"), (1 / rate(0.1, 0.5), 1, 1, 1), 1.6),
        "title": one_of(("足迹手册", "万象收藏", "收藏值", "植物", "背包"), (1, 1, 1, 1, 1), 1.8 * calm),
        "head": one_of((0, 1, 2, 3), (1, 1, 1, 1), 1.8),
        "page": one_of((0, 1, 2, 3), (1, 1, 1, 1), 2.5),
        "song": one_of((None, "LISTEN", "PLAY"), (2 / rate(0.01, 0.06, 0.2) - 2, 1, 1), 0.3 if near else 0.8),
        "song_card": now_and_then(0.05, 0.8),
        "fertilizer": now_and_then(0.3, 1.2),
        "gain": now_and_then(0.15, 0.6),
    }

    def pressed(_: frozenset[int] | None) -> frozenset[int]:
        """Mostly the player walks, and at times he runs already with the Shift that is common to both."""
        if dice.random() < 0.3:
            return frozenset()
        return frozenset(dice.sample([CODES[name] for name in "WASD"], dice.randint(1, 2)) + ([16] if dice.random() < 0.1 else []))

    return Story(
        on=frozenset(on), shows=lambda at: Screen(talk=talk(at), **{name: what(at) for name, what in see.items()}), until=until,
        settings=settings, keys=keys, missing=missing, size=dice.choices((SIZE, (1280, 800), (1720, 720)), (16, 1, 1))[0], takes=TAKES,
        luck=_Chance(number, (0.15, 0.4, 1.0) if near else (0.4, 1.5, 6.0, 19.0)), in_front=in_front, minimized=minimized,
        holds=_steps(dice, end, pressed, 2.0), closed=dice.uniform(1.0, until) if dice.random() < 0.05 else math.inf,
        seen_behind=dice.random() < 0.65, capturable=now_and_then(0.9, 5.0), camera=camera, goes_out=now_and_then(0.93, 2.0),
        session=dice.random() < 0.9)
