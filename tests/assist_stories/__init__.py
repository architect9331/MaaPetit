"""What the resident assist does while somebody plays: stories, each a stretch of a made-up game and what is sent to it when.

``test_assist_stories.py`` has the written ones, named after what the player sees:

    play("AutoJump", {0: WORLD, 1: WORLD.but(jump=True), 3: WORLD}).sent == ["1.00 Space"]

``screens`` has what a picture can show, ``game`` the window, the clock and the record of what is done, ``outside`` the
stand-ins for the recognisers and everything else outside of the assist. ``chance`` makes stories by the thousand, to hold one
version of the assist against another: ``python -m tests.assist_stories --help``.

They do not show whether the recognition is right on real pictures, nor how Windows times an input, nor the thread that
watches the mouse for the fertilizer box: these have tests of their own.
"""

from __future__ import annotations

from collections.abc import Mapping
import math
from typing import Any

from tests.assist_stories.game import CODES, Claim, Luck, Played, Reel, Song, Story, Takes, play_story
from tests.assist_stories.outside import stand_ins
from tests.assist_stories.screens import WORLD, Screen, asks, closing, says, steps

__all__ = ["WORLD", "Claim", "Luck", "Played", "Reel", "Screen", "Song", "Takes", "asks", "closing", "play", "says", "stand_ins"]


def play(
    on: str, shows: Screen | Mapping[float, Screen], *, until: float | None = None,
    settings: Mapping[str, Mapping[str, object]] | None = None, keys: Mapping[str, str] | None = None, holds: str | Mapping[float, str] = "",
    in_front: Mapping[float, bool] | None = None, minimized: Mapping[float, bool] | None = None, closed: float = math.inf,
    seen_behind: bool = True, camera: Mapping[float, str] | None = None, goes_out: Mapping[float, bool] | None = None, **more: Any,
) -> Played:
    """``on`` names the switches, ``shows`` what is on the screen from which time on. Whatever changes on the way is given in
    the same manner: ``in_front={0: True, 2: False}``. Unless ``until`` says when, the player stops the assist a second after
    the last change. Nothing takes any time but what ``Reel``, ``Song`` and ``Claim`` say."""
    shown = shows if isinstance(shows, Mapping) else {0.0: shows}
    held = holds if isinstance(holds, Mapping) else {0.0: holds}
    changes = [shown, held, *(change for change in (in_front, minimized, camera, goes_out) if change is not None)]
    luck = {name: more.pop(name) for name in ("reel", "song", "claim", "meal", "event_sent") if name in more}
    return play_story(Story(
        on=frozenset(on.split()), shows=steps(shown), until=max(map(max, changes)) + 1 if until is None else until,
        settings=settings or {}, keys=keys or {}, luck=Luck(**luck),
        holds=steps({time: frozenset(CODES[name] for name in names.split()) for time, names in held.items()}),
        in_front=steps(in_front or {0.0: True}), minimized=steps(minimized or {0.0: False}), closed=closed, seen_behind=seen_behind,
        camera=steps(camera or {0.0: "ok"}), goes_out=steps(goes_out or {0.0: True}), **more))
