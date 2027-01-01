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
    """Whether a live window's class/title match the saved manual selection."""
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

    When the saved HWND is still alive and matches, accept it even if the class
    has changed. Otherwise accept a window whose class/title match the saved
    identity (HWND may have changed after a restart).
    """
    value = selected_window()
    if not value:
        return False
    saved_handle = value.get("handle")
    if type(hwnd) is int and type(saved_handle) is int and hwnd == saved_handle:
        return True
    return matches_selected_class_title(class_name, title)


def _has_identity(value: dict[str, Any]) -> bool:
    saved_title = value.get("windowName")
    saved_class = value.get("className")
    return bool(
        (isinstance(saved_title, str) and saved_title.strip())
        or (isinstance(saved_class, str) and saved_class.strip())
    )


def identity_score(class_name: object, title: object, value: dict[str, Any]) -> int:
    """Mirror of the Rust client's scoring: title (4) beats class (2)."""
    score = 0
    saved_title = value.get("windowName")
    saved_class = value.get("className")
    if isinstance(saved_title, str) and saved_title.strip():
        if _normalize_title(saved_title) == _normalize_title(title):
            score += 4
    if isinstance(saved_class, str) and saved_class.strip():
        if saved_class.strip().casefold() == str(class_name or "").strip().casefold():
            score += 2
    return score


def best_window_match(
    windows: list[tuple[int, str, str]],
    value: dict[str, Any] | None = None,
) -> tuple[int, str] | None:
    """Pick the manually selected window from ``(hwnd, class_name, title)`` rows.

    The saved HWND is preferred while it still exists and its identity matches
    (or no identity was saved). Otherwise the best title/class match is used,
    which is how the window is found again after Moonlight/game restarts.
    """
    selected = value if value is not None else selected_window()
    if not selected:
        return None
    has_identity = _has_identity(selected)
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
