"""The window the user manually selected in the client's 画面与窗口采集 card.

When set, it is authoritative: the client and therefore the connected controller
point at exactly this window, which may be a streaming host (e.g. Moonlight with
class ``SDL_app`` and title ``PetitPlanet - Moonlight``) rather than the game's
own ``UnityWndClass`` window. Class/title safety checks must accept it.

Source order:
1. ``PI_MAAPETIT_SELECTED_WINDOW`` (JSON injected by the client, authoritative);
2. ``settings.selectedWindow`` in ``config/mxu-*.json`` (fallback for launches
   that did not pass the environment, e.g. start_game bootstrap).
"""
from __future__ import annotations

import json
import os
import sys
from typing import Any

ENV_KEY = "PI_MAAPETIT_SELECTED_WINDOW"
ENV_HWAIT = "PI_MAAPETIT_SELECTED_HWND"


def _parse(raw: object) -> dict[str, Any] | None:
    if isinstance(raw, dict):
        value = raw
    elif isinstance(raw, str) and raw.strip():
        try:
            value = json.loads(raw)
        except (ValueError, TypeError):
            return None
    else:
        return None
    if not isinstance(value, dict):
        return None
    if not (value.get("handle") or value.get("windowName")):
        return None
    return value


def _from_config() -> dict[str, Any] | None:
    try:
        from maapetit.agent.client_config import mxu_config
        from maapetit.paths import app_root

        config = mxu_config(app_root()) or {}
        return _parse((config.get("settings") or {}).get("selectedWindow"))
    except (OSError, ValueError, TypeError, AttributeError, ImportError):
        return None


def selected_window() -> dict[str, Any] | None:
    """Return the manually selected window identity, or ``None`` for auto mode."""
    value = _parse(os.environ.get(ENV_KEY))
    if value is not None:
        return value
    if sys.platform == "darwin" or os.name == "nt":
        return _from_config()
    return None


def selected_handle() -> int | None:
    value = selected_window()
    if not value:
        return None
    handle = value.get("handle")
    if type(handle) is int and handle > 0:
        return handle
    env = os.environ.get(ENV_HWAIT, "").strip()
    return int(env) if env.isdigit() and int(env) > 0 else None


def _normalize_title(title: object) -> str:
    return "".join(str(title or "").split()).lower()


def matches_selected_class_title(class_name: object, title: object) -> bool:
    """Whether a live window's class/title match the saved manual selection.

    Every identity field that was saved (title and/or class name) must match.
    A saved title/class pair must both still be equal, so a parent/menu window
    of the same streaming application does not count as the selected window.
    """
    value = selected_window()
    if not value:
        return False
    saved_title = value.get("windowName")
    saved_class = value.get("className")
    if isinstance(saved_title, str) and saved_title.strip():
        if _normalize_title(saved_title) != _normalize_title(title):
            return False
    if isinstance(saved_class, str) and saved_class.strip():
        if sys.platform == "win32" and not str(class_name or "").strip():
            return False
        if saved_class.strip().casefold() != str(class_name or "").strip().casefold():
            return False
    return bool(
        (isinstance(saved_title, str) and saved_title.strip())
        or (isinstance(saved_class, str) and saved_class.strip())
    )


def accepts_window(hwnd: object, class_name: object, title: object) -> bool:
    """True when the connected window is the manual selection.

    A saved HWND is not accepted on its own because a closed window's HWND can
    be reused by a different window (such as a parent/menu window). Without any
    saved title/class identity, only the saved HWND is used, which keeps an
    older handle-only selection valid.
    """
    value = selected_window()
    if not value:
        return False
    if not _has_identity(value):
        saved_handle = value.get("handle")
        return type(hwnd) is int and type(saved_handle) is int and hwnd == saved_handle
    return matches_selected_class_title(class_name, title)


def _has_identity(value: dict[str, Any]) -> bool:
    saved_title = value.get("windowName")
    saved_class = value.get("className")
    return bool(
        (isinstance(saved_title, str) and saved_title.strip())
        or (isinstance(saved_class, str) and saved_class.strip())
    )


def identity_score(class_name: object, title: object, value: dict[str, Any]) -> int:
    """Mirror of the Rust client's scoring: every saved field must match."""
    saved_title = value.get("windowName")
    saved_class = value.get("className")
    has_title = isinstance(saved_title, str) and bool(saved_title.strip())
    has_class = isinstance(saved_class, str) and bool(saved_class.strip())
    if not has_title and not has_class:
        return 0
    if has_title and _normalize_title(saved_title) != _normalize_title(title):
        return 0
    if has_class and saved_class.strip().casefold() != str(class_name or "").strip().casefold():
        return 0
    return (4 if has_title else 0) + (2 if has_class else 0)


def best_window_match(
    windows: list[tuple[int, str, str]],
    value: dict[str, Any] | None = None,
) -> tuple[int, str] | None:
    """Pick the manually selected window from ``(hwnd, class_name, title)`` rows.

    The saved HWND is preferred while it still exists and its identity matches.
    Otherwise the best title/class match is used, which is how the window is
    found again after Moonlight/game restarts.
    """
    selected = value if value is not None else selected_window()
    if not selected:
        return None
    has_identity = bool(
        (
            isinstance(selected.get("windowName"), str)
            and selected["windowName"].strip()
        )
        or (
            isinstance(selected.get("className"), str)
            and selected["className"].strip()
        )
    )
    saved_handle = selected.get("handle")

    def score(row: tuple[int, str, str]) -> int:
        return identity_score(row[1], row[2], selected)

    if type(saved_handle) is int and saved_handle > 0:
        for row in windows:
            if row[0] == saved_handle and (not has_identity or score(row) > 0):
                return (row[0], row[1])

    if not has_identity:
        return None

    scored = [(score(row), row) for row in windows]
    top = max((item for item in scored), default=None, key=lambda item: item[0])
    if top is None or top[0] <= 0:
        return None
    best = top[0]
    winners = [row for item_score, row in scored if item_score == best]
    if len(winners) == 1:
        return (winners[0][0], winners[0][1])
    for row in winners:
        if row[0] == saved_handle:
            return (row[0], row[1])
    return None
