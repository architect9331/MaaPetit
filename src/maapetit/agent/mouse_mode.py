"""Moonlight mouse-mode detection and switching for the game tasks.

The Moonlight client (also the V+ build) has two pointer modes. ``absolute``
(remote-desktop pointer) lets shop/cooking screens be clicked, while the 3D
camera cannot be turned; ``relative`` locks the cursor so camera steering works
and, on the V+ build, clicks work too. Which mode is active is switched at
runtime by Moonlight's Ctrl+Alt+Shift+M hotkey and the V+ build persists it in
its ini (``mouseMode``). Detection reads ``GetClipCursor``: a window-sized clip
means absolute, a 1x1 lock means relative, and the whole desktop means no active
capture (left unknown). Only the connected window is inspected; other streaming
clients are left alone.

Normal task completion leaves the client in ``relative`` mode: the player
needs relative mouse to turn the camera once automation is done. On user
cancellation, a brief best-effort restore is attempted so stopping stays responsive.
"""

from __future__ import annotations

from collections.abc import Callable
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
import ctypes
import time
from typing import Any

ABSOLUTE = "absolute"
RELATIVE = "relative"
_MODE_LABEL = {ABSOLUTE: "绝对", RELATIVE: "相对"}

MOONLIGHT_TITLE = "moonlight"
MOONLIGHT_CLASS = "SDL_app"

_VK_CONTROL = 0x11
_VK_MENU = 0x12
_VK_SHIFT = 0x10
_VK_M = 0x4D
_KEYEVENTF_KEYUP = 0x0002

TOGGLE_HOLD_SEC = 0.05
MODE_CONFIRM_TIMEOUT_SEC = 2.0
MODE_CONFIRM_POLL_SEC = 0.15
MODE_READ_TIMEOUT_SEC = 0.5
TOGGLE_ATTEMPTS = 2
STOP_FOCUS_TIMEOUT_SEC = 0.35
STOP_RESTORE_TIMEOUT_SEC = 0.25


@dataclass
class ModeSwitch:
    """Outcome of one mouse-mode change.

    ``changed`` says this call toggled the mode; ``before`` is the mode that was
    detected first and the one ``restore_mode`` turns back to. ``skipped`` means the
    connected window is not Moonlight or its mode cannot be observed here, so this
    build leaves the mode alone (the caller may still run)."""

    ok: bool
    before: str | None = None
    after: str | None = None
    changed: bool = False
    skipped: bool = False
    detail: str = ""


_SKIPPED = ModeSwitch(ok=True, skipped=True)


def _log(runtime: Any, text: str) -> None:
    log = getattr(runtime, "log", None)
    if callable(log):
        try:
            log(text)
        except Exception:
            pass


def _runtime_stopped(runtime: Any) -> bool:
    try:
        return bool(getattr(runtime, "stopped", False))
    except Exception:
        return False


def _clip_covers_screen(
    rect: tuple[int, int, int, int],
    screen: tuple[int, int] | None,
) -> bool:
    if screen is None:
        return False
    try:
        left, top, right, bottom = (int(v) for v in rect)
        sw, sh = (int(v) for v in screen)
    except (TypeError, ValueError):
        return False
    return sw > 0 and sh > 0 and left <= 0 and top <= 0 and right >= sw and bottom >= sh


def classify_clip(
    rect: tuple[int, int, int, int] | None,
    screen: tuple[int, int] | None = None,
) -> str | None:
    """Absolute for a window-sized clip, relative for a 1x1 lock rect.

    A clip equal to the whole desktop means no capture is active (another app is
    in front, or the clip has not settled yet): return None instead of guessing
    absolute.
    """
    if rect is None:
        return None
    if _clip_covers_screen(rect, screen):
        return None
    try:
        left, top, right, bottom = (int(v) for v in rect)
    except (TypeError, ValueError):
        return None
    width, height = right - left, bottom - top
    if width <= 1 and height <= 1:
        return RELATIVE
    if width >= 320 and height >= 240:
        return ABSOLUTE
    return None


def _screen_size(user32: Any) -> tuple[int, int] | None:
    try:
        getter = getattr(user32, "GetSystemMetrics", None)
        if getter is None:
            return None
        width = int(getter(0))
        height = int(getter(1))
    except Exception:
        return None
    return (width, height) if width > 0 and height > 0 else None


def _window_title_and_class(user32: Any, hwnd: Any) -> tuple[str, str] | None:
    try:
        length = int(user32.GetWindowTextLengthW(hwnd))
        title = ""
        if 0 < length <= 512:
            buf = ctypes.create_unicode_buffer(length + 1)
            if user32.GetWindowTextW(hwnd, buf, len(buf)):
                title = str(buf.value)
        cls = ctypes.create_unicode_buffer(257)
        class_name = ""
        if user32.GetClassNameW(hwnd, cls, len(cls)):
            class_name = str(cls.value)
    except Exception:
        return None
    return title, class_name


def is_moonlight(adapter: Any) -> bool:
    """True only for the Moonlight client window (title keyword or SDL_app class)."""
    user32 = getattr(adapter, "user32", None)
    hwnd = getattr(adapter, "hwnd", None)
    if user32 is None or not hwnd:
        return False
    info = _window_title_and_class(user32, hwnd)
    if info is None:
        return False
    title, class_name = info
    return MOONLIGHT_TITLE in title.casefold() or class_name == MOONLIGHT_CLASS


def _read_clip_rect(adapter: Any) -> tuple[int, int, int, int] | None:
    user32 = getattr(adapter, "user32", None)
    if user32 is None or not hasattr(user32, "GetClipCursor"):
        return None
    try:
        from ctypes import wintypes

        rect = wintypes.RECT()
        if not user32.GetClipCursor(ctypes.byref(rect)):
            return None
        return (int(rect.left), int(rect.top), int(rect.right), int(rect.bottom))
    except Exception:
        return None


def _desktop_clip(adapter: Any) -> bool:
    rect = _read_clip_rect(adapter)
    if rect is None:
        return False
    return _clip_covers_screen(rect, _screen_size(getattr(adapter, "user32", None)))


def detect_mode(adapter: Any, *, desktop_is_absolute: bool = False) -> str | None:
    """The current mouse mode by the cursor clip; None when it cannot be read.

    Moonlight V+ in windowed absolute mode may leave Windows' desktop-wide default
    clip instead of confining the pointer to the video. After a toggle, while
    Moonlight is known to be foreground, that clip is a valid absolute-mode result.
    """
    rect = _read_clip_rect(adapter)
    if rect is None:
        return None
    screen = _screen_size(getattr(adapter, "user32", None))
    mode = classify_clip(rect, screen)
    if mode is None and desktop_is_absolute and _clip_covers_screen(rect, screen):
        return ABSOLUTE
    return mode


def _adapter(runtime: Any) -> Any | None:
    getter = getattr(runtime, "_foreground_input", None)
    if not callable(getter):
        return None
    try:
        return getter()
    except Exception:
        return None


def _ensure_foreground(runtime: Any, adapter: Any) -> bool:
    try:
        if adapter.foreground():
            return True
    except Exception:
        return False
    hwnd = getattr(adapter, "hwnd", None)
    try:
        from maapetit.agent.start_game import focus_window

        if focus_window(hwnd, sleep=time.sleep, stopped=lambda: _runtime_stopped(runtime)):
            return bool(adapter.foreground())
    except Exception:
        pass
    if _runtime_stopped(runtime):
        return False
    try:
        if adapter.activate() and adapter.foreground():
            return True
    except Exception:
        pass
    return False


def _foreground_hwnd(adapter: Any) -> int:
    user32 = getattr(adapter, "user32", None)
    if user32 is None:
        return 0
    try:
        return int(user32.GetForegroundWindow() or 0)
    except Exception:
        return 0


def _brief_focus(hwnd: Any, *, timeout: float) -> bool:
    if not hwnd:
        return False
    try:
        from maapetit.agent.start_game import focus_window

        return bool(focus_window(int(hwnd), sleep=time.sleep, timeout=timeout, settle=0.0))
    except Exception:
        return False


def _restore_relative_after_stop(
    runtime: Any,
    adapter: Any,
    want: str,
    *,
    announce: bool,
) -> ModeSwitch:
    """Best-effort relative restore after stop: brief focus, one toggle, no polling."""
    if want != RELATIVE:
        return ModeSwitch(ok=False, detail="任务已停止")
    if _KNOWN_MODE.get() == RELATIVE:
        return ModeSwitch(ok=True, before=RELATIVE, after=RELATIVE)
    moon_hwnd = int(getattr(adapter, "hwnd", 0) or 0)
    previous_fg = _foreground_hwnd(adapter)
    changed_focus = False
    try:
        if not _is_foreground(adapter):
            if not _brief_focus(moon_hwnd, timeout=STOP_FOCUS_TIMEOUT_SEC):
                return ModeSwitch(ok=False, detail="任务已停止")
            changed_focus = True
        before = detect_mode(adapter)
        if before == RELATIVE:
            _KNOWN_MODE.set(RELATIVE)
            return ModeSwitch(ok=True, before=RELATIVE, after=RELATIVE)
        if before == ABSOLUTE or (
            before is None
            and _is_foreground(adapter)
            and (_KNOWN_MODE.get() == ABSOLUTE or _desktop_clip(adapter))
        ):
            _send_toggle(adapter.user32)
            _KNOWN_MODE.set(RELATIVE)
            if announce:
                _log(runtime, f"鼠标模式已切换为{_MODE_LABEL[RELATIVE]}。")
            return ModeSwitch(ok=True, before=before, after=RELATIVE, changed=True)
        return ModeSwitch(ok=False, before=before, detail="任务已停止")
    except Exception as error:
        return ModeSwitch(ok=False, detail=str(error))
    finally:
        if changed_focus and previous_fg and previous_fg != moon_hwnd:
            _brief_focus(previous_fg, timeout=STOP_RESTORE_TIMEOUT_SEC)


def _send_toggle(user32: Any) -> None:
    """Moonlight's Ctrl+Alt+Shift+M combo: modifiers down, M tap, modifiers up."""
    for vk in (_VK_CONTROL, _VK_MENU, _VK_SHIFT):
        user32.keybd_event(vk, 0, 0, 0)
    time.sleep(TOGGLE_HOLD_SEC)
    user32.keybd_event(_VK_M, 0, 0, 0)
    time.sleep(TOGGLE_HOLD_SEC)
    user32.keybd_event(_VK_M, 0, _KEYEVENTF_KEYUP, 0)
    for vk in (_VK_SHIFT, _VK_MENU, _VK_CONTROL):
        user32.keybd_event(vk, 0, _KEYEVENTF_KEYUP, 0)


def _is_foreground(adapter: Any) -> bool:
    try:
        return bool(adapter.foreground())
    except Exception:
        return False


def _wait_for_mode(
    adapter: Any,
    want: str,
    timeout: float | None = None,
    *,
    desktop_is_absolute: bool = False,
    stop_requested: Callable[[], bool] | None = None,
) -> str | None:
    timeout = MODE_CONFIRM_TIMEOUT_SEC if timeout is None else float(timeout)
    deadline = time.monotonic() + max(0.0, timeout)
    allow_desktop = desktop_is_absolute and _is_foreground(adapter)
    seen = detect_mode(adapter, desktop_is_absolute=allow_desktop)
    while (
        seen != want
        and time.monotonic() < deadline
        and not (stop_requested is not None and stop_requested())
    ):
        time.sleep(MODE_CONFIRM_POLL_SEC)
        allow_desktop = desktop_is_absolute and _is_foreground(adapter)
        seen = detect_mode(adapter, desktop_is_absolute=allow_desktop)
    return seen


def _readable_mode(
    adapter: Any,
    timeout: float | None = None,
    *,
    stop_requested: Callable[[], bool] | None = None,
) -> str | None:
    """Wait briefly for the cursor clip to settle after the window is foregrounded.

    Right after foregrounding, Windows keeps reporting the desktop clip for a few
    hundred milliseconds; polling until the clip classifies avoids a wrong guess.
    """
    timeout = MODE_READ_TIMEOUT_SEC if timeout is None else float(timeout)
    deadline = time.monotonic() + max(0.0, timeout)
    seen = detect_mode(adapter)
    while (
        seen is None
        and time.monotonic() < deadline
        and not (stop_requested is not None and stop_requested())
    ):
        time.sleep(MODE_CONFIRM_POLL_SEC)
        seen = detect_mode(adapter)
    return seen


def ensure_mode(
    runtime: Any,
    want: str,
    *,
    attempts: int = TOGGLE_ATTEMPTS,
    announce: bool = True,
    allow_stopped: bool = False,
    activate: bool = True,
) -> ModeSwitch:
    """Make the Moonlight client's mouse mode ``want``; never touch other clients.

    ``activate=False`` leaves a background window alone instead of bringing it forward.
    """
    if want not in (ABSOLUTE, RELATIVE):
        raise ValueError(f"unknown mouse mode {want!r}")
    if not allow_stopped and getattr(runtime, "stopped", False):
        return _SKIPPED
    adapter = _adapter(runtime)
    if adapter is None or not is_moonlight(adapter):
        return _SKIPPED

    def stop_requested() -> bool:
        return _runtime_stopped(runtime)

    if allow_stopped and stop_requested():
        return _restore_relative_after_stop(runtime, adapter, want, announce=announce)
    if (
        want == ABSOLUTE
        and _KNOWN_MODE.get() == ABSOLUTE
        and bool(_ACTION_SCOPE.get())
        and _is_foreground(adapter)
        and _desktop_clip(adapter)
    ):
        return ModeSwitch(ok=True, before=ABSOLUTE, after=ABSOLUTE)
    # The clip read is only meaningful while Moonlight owns the cursor: in the
    # background Windows reports the whole desktop, which looks like absolute.
    # Bring the window forward first so the mode detection is trustworthy.
    if activate:
        if not _ensure_foreground(runtime, adapter):
            if stop_requested():
                return ModeSwitch(ok=False, detail="任务已停止")
            return ModeSwitch(ok=False, detail="Moonlight 窗口不在前台")
    elif not _is_foreground(adapter):
        return ModeSwitch(ok=False, detail="Moonlight 窗口不在前台")
    before = _readable_mode(adapter, stop_requested=stop_requested)
    if stop_requested():
        if before == want:
            _KNOWN_MODE.set(want)
            return ModeSwitch(ok=True, before=before, after=before)
        return ModeSwitch(ok=False, before=before, detail="任务已停止")
    if before == want:
        _KNOWN_MODE.set(want)
        return ModeSwitch(ok=True, before=before, after=before)
    # ``before`` may be None: windowed V+ absolute mode can leave the desktop-wide
    # clip, and relative mode before capture settles reports the same thing. Toggle
    # anyway: after a toggle to absolute while Moonlight is foreground, the
    # desktop-wide clip is a valid confirmation; a second attempt undoes a wrong guess.
    after = before
    for _ in range(max(1, int(attempts))):
        if stop_requested():
            return ModeSwitch(ok=False, before=before, after=after, detail="任务已停止")
        if not _is_foreground(adapter):
            break
        _send_toggle(adapter.user32)
        after = _wait_for_mode(
            adapter,
            want,
            desktop_is_absolute=want == ABSOLUTE,
            stop_requested=stop_requested,
        )
        if after == want:
            _KNOWN_MODE.set(want)
            if announce:
                _log(runtime, f"鼠标模式已切换为{_MODE_LABEL[want]}。")
            return ModeSwitch(ok=True, before=before, after=after, changed=True)
        if stop_requested():
            return ModeSwitch(ok=False, before=before, after=after, detail="任务已停止")
    _KNOWN_MODE.set(None)
    if announce:
        _log(runtime, f"鼠标模式未能切换为{_MODE_LABEL[want]}，请在 Moonlight 中确认。")
    return ModeSwitch(ok=False, before=before, after=after, detail="切换后仍未确认鼠标模式")


def leave_relative(runtime: Any, *, announce: bool = False) -> ModeSwitch:
    """End a task in ``relative`` mode; the player then turns the camera with the mouse.

    Never returns the window to a previous absolute mode on purpose. A client that
    is not Moonlight (or whose mode cannot be read) is left untouched.
    """
    try:
        return ensure_mode(runtime, RELATIVE, announce=announce, allow_stopped=True)
    except Exception as error:  # never let the clean-up replace the task result
        return ModeSwitch(ok=False, detail=str(error))


def restore_mode(runtime: Any, switch: ModeSwitch | None) -> None:
    """Retained for callers of the old API: always leave the client in relative mode."""
    del switch
    leave_relative(runtime, announce=True)


# Actions whose clicks/swipes land by cursor position: they need the absolute pointer.
# Camera actions and everything else stay relative. Names are the ``@agent_action``
# names registered by ``registration.agent_action``. Nested helper actions (message
# logging, settings carriers, key taps) never switch on their own: the outermost
# action decides, and every action leaves the client in relative mode.
ABSOLUTE_ACTIONS = frozenset(
    {
        "DailyRoutineAction",
        "maapetit.auto_navigate",
        "maapetit.claim_encyclopedia",
        "maapetit.claim_events",
        "maapetit.claim_footprints",
        "maapetit.claim_mail",
        "maapetit.click_recognized",
        "maapetit.craft_queue",
        "maapetit.daily_module",
        "maapetit.exploration",
        "maapetit.flower_placement",
        "maapetit.footprint_scan",
        "maapetit.glen_auto_select_daily_fish",
        "maapetit.glenn_food",
        "maapetit.map_player_locate",
        "maapetit.neighbor_scan",
        "maapetit.npc_chat",
        "maapetit.npc_visit",
        "maapetit.next.album_scan",
        "maapetit.next.auto_cook",
        "maapetit.next.bag_scan",
        "maapetit.next.cooking_inventory_scan",
        "maapetit.next.cooking_recipe_scan",
        "maapetit.next.value_cook",
        "maapetit.open_meteors",
        "maapetit.recipe_explore",
        "maapetit.redeem_codes",
        "maapetit.shop_bulk_buy",
        "maapetit.shop_item_scan",
        "maapetit.star_visit",
        "maapetit.start_game",
    }
)

# Inert helper actions: no pointer input, or a key tap that works in either mode.
_SKIP_ACTIONS = frozenset(
    {
        "InspectUIAction",
        "LogMessageAction",
        "PressConfiguredKeyAction",
        "maapetit.close_game",
        "maapetit.custom_movement",
        "maapetit.feature_settings",
        "maapetit.game_key",
        "maapetit.music_play",
        "maapetit.recipe_hint",
    }
)

# Stack of active guarded-action scopes. True = this invocation is the outermost one
# and therefore owns the mode switch and the restore to relative.
_ACTION_SCOPE = ContextVar[tuple[bool, ...]]("mouse_mode_action_scope", default=())
_KNOWN_MODE = ContextVar[str | None]("mouse_mode_known_mode", default=None)


def action_mode(name: str) -> str:
    """The mouse mode an action starts in; every action ends in relative."""
    return ABSOLUTE if name in ABSOLUTE_ACTIONS else RELATIVE


def _action_runtime(context: Any):
    from maapetit.agent.daily.runtime import Runtime

    return Runtime(context, allow_background=False)


def begin_action_mode(context: Any, name: str, session: Any = None) -> ModeSwitch | None:
    """Put the client in the mode ``name`` needs; never raise, never block the action.

    Nested guarded actions (a task action that runs another custom action through
    ``run_task``) share the outermost action's mode: they neither switch nor
    restore it. Inert helper actions push a scope that does nothing, so nested
    work under a helper keeps the mode the player chose.
    """
    scope = _ACTION_SCOPE.get()
    if scope:
        _ACTION_SCOPE.set(scope + (False,))
        return None
    if name in _SKIP_ACTIONS:
        _KNOWN_MODE.set(None)
        _ACTION_SCOPE.set((False,))
        return None
    _KNOWN_MODE.set(None)
    _ACTION_SCOPE.set((True,))
    try:
        if session is not None:
            try:
                if session.stopped():
                    return None
            except Exception:
                pass
        want = action_mode(name)
        if want == RELATIVE:
            # Camera and 3D tasks always start in relative mode.
            runtime = _action_runtime(context)
            return ensure_mode(runtime, RELATIVE, announce=True)
        runtime = _action_runtime(context)
        return ensure_mode(runtime, ABSOLUTE, announce=True)
    except Exception as error:  # a mode problem must never fail the action
        return ModeSwitch(ok=False, detail=str(error))


def end_action_mode(context: Any) -> None:
    """Leave the client in relative mode when an action ends (success, failure or stop)."""
    scope = _ACTION_SCOPE.get()
    if not scope:
        return
    owns_mode = scope[-1]
    _ACTION_SCOPE.set(scope[:-1])
    if not owns_mode:
        return
    try:
        runtime = _action_runtime(context)
        leave_relative(runtime, announce=True)
    except Exception:
        pass
    finally:
        _KNOWN_MODE.set(None)


@contextmanager
def hold_mode(runtime: Any, want: str):
    """A block during which the window is in ``want`` mode; relative afterwards."""
    switch = ensure_mode(runtime, want)
    try:
        yield switch
    finally:
        leave_relative(runtime, announce=False)


@contextmanager
def absolute_for_map(runtime: Any):
    """Hold absolute mode for map UI, then restore relative before 3D navigation."""
    try:
        switch = ensure_mode(runtime, ABSOLUTE, announce=True)
    except Exception:
        switch = None
    try:
        yield switch
    finally:
        leave_relative(runtime, announce=True)
