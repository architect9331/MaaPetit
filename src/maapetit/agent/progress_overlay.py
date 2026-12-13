"""Foreground-only read-only progress display shared by task actions."""
from contextlib import contextmanager
import sys


@contextmanager
def progress_overlay(runtime):
    info = runtime.controller.info
    hwnd = info.get("hwnd") if isinstance(info, dict) else None
    if sys.platform != "win32" or not hwnd:
        yield lambda text: None
        return

    from maapetit.agent.recipe_hint_window import (
        Overlay, configure_dpi, game_is_foreground, restore_dpi, service_messages,
    )

    prev_dpi = configure_dpi()
    overlay = None
    try:
        overlay = Overlay()

        def show(text):
            service_messages()
            if game_is_foreground(hwnd):
                overlay.display(hwnd, text)
            else:
                overlay.hide()

        yield show
    finally:
        if overlay is not None:
            overlay.close()
        restore_dpi(prev_dpi)
