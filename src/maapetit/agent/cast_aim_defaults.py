"""Built-in fallbacks for the independent cast-aim calibration.

The values are a snapshot from the maintainer's 1280x720 setup.  They are only
used when a fresh calibration cannot be completed (or when a cache has no
reachable-range record yet); a successful calibration always takes precedence.
The reachable endpoints come from that setup's measured fan, and the local
points let the coastal aim keep its per-position mouse gains even without a
local cache file.
"""
from __future__ import annotations

from typing import Literal

CastAimMode = Literal["coastal", "pond"]
ContentSize = tuple[int, int]

# mouse counts per reference screen pixel (the "global gain")
DEFAULT_GAINS: dict[tuple[CastAimMode, ContentSize], tuple[float, float]] = {
    ("pond", (1280, 720)): (5.6249, 7.0055),
    ("coastal", (1280, 720)): (6.4323, 7.75),
}

# (x, y, mouse_per_screen_px_x, mouse_per_screen_px_y, confidence, samples)
DEFAULT_LOCAL_POINTS: dict[tuple[CastAimMode, ContentSize], tuple[tuple[float, ...], ...]] = {
    ("coastal", (1280, 720)): (
        (436.0, 364.0, 6.190476190476191, 8.88888888888889, 0.8, 4.0),
        (453.0, 307.0, 6.666666666666667, 7.636363636363637, 0.8, 4.0),
        (490.0, 333.0, 6.153846153846154, 8.0, 0.8, 4.0),
        (559.0, 276.0, 5.714285714285714, 8.0, 0.8, 4.0),
        (657.0, 285.0, 5.934065934065934, 8.0, 0.8, 4.0),
        (659.0, 283.0, 6.410256410256411, 9.444444444444445, 0.8, 4.0),
    ),
}

# A fan measured around the player's centre.  `anchor` also lies on the
# measured inner edge, which is used to exclude the unreachable centre hole.
DEFAULT_REACH: dict[tuple[CastAimMode, ContentSize], dict[str, object]] = {
    ("pond", (1280, 720)): {
        "player_center": (640.0, 420.0),
        "anchor": (646.0, 284.0),
        "endpoints": (
            ("up", 641.0, 210.0),
            ("up_right", 834.0, 259.0),
            ("right", 961.0, 416.0),
            ("left", 317.0, 417.0),
            ("up_left", 443.0, 261.0),
        ),
        "source": "builtin-maintainer-pond",
    },
    ("coastal", (1280, 720)): {
        "player_center": (640.0, 420.0),
        "anchor": (638.0, 283.0),
        "endpoints": (
            ("up", 641.0, 210.0),
            ("up_right", 834.0, 259.0),
            ("right", 960.0, 411.0),
            ("left", 322.0, 410.0),
            ("up_left", 442.0, 262.0),
        ),
        "source": "builtin-maintainer-coastal",
    },
}


def default_gain(mode: str, content_size: tuple[int, int] | None) -> tuple[float, float] | None:
    if content_size is None or mode not in ("coastal", "pond"):
        return None
    return DEFAULT_GAINS.get((mode, content_size))


def default_local_points(
    mode: str, content_size: tuple[int, int] | None
) -> tuple[tuple[float, ...], ...]:
    if content_size is None:
        return ()
    return DEFAULT_LOCAL_POINTS.get((mode, content_size), ())


def default_reach_spec(mode: str, content_size: tuple[int, int] | None) -> dict[str, object] | None:
    if content_size is None or mode not in ("coastal", "pond"):
        return None
    return DEFAULT_REACH.get((mode, content_size))
