"""Window identity, geometry and focus without Win32 or implicit activation."""
from __future__ import annotations

import time

try:
    import Quartz
    import AppKit
    import ApplicationServices as AX
except ImportError:  # macOS dependencies are optional on Windows
    Quartz = AppKit = AX = None


def all_windows(*, onscreen=False) -> list[dict]:
    if Quartz is None:
        return []
    options = (Quartz.kCGWindowListOptionOnScreenOnly if onscreen
               else Quartz.kCGWindowListOptionAll)
    return list(Quartz.CGWindowListCopyWindowInfo(
        options | Quartz.kCGWindowListExcludeDesktopElements, Quartz.kCGNullWindowID) or [])


def window_info(window_id: int) -> dict | None:
    return next((w for w in all_windows() if int(w.get("kCGWindowNumber", 0)) == window_id), None)


def bounds(window_id: int) -> tuple[float, float, float, float] | None:
    info = window_info(window_id)
    rect = info.get("kCGWindowBounds", {}) if info else {}
    if not rect or rect.get("Width", 0) <= 0 or rect.get("Height", 0) <= 0:
        return None
    return tuple(float(rect[k]) for k in ("X", "Y", "Width", "Height"))


def on_screen(window_id: int) -> bool:
    info = window_info(window_id)
    return bool(info and info.get("kCGWindowIsOnscreen"))


# Normal desktop windows live at layer 0, while Wine/MacGacha borderless
# fullscreen game windows are elevated to NSMainMenuWindowLevel + 2 (layer 26)
# while active so they cover the menu bar and Dock.
GAME_WINDOW_MAX_LAYER = 30


def foreground(window_id: int) -> bool:
    """Require both keyboard ownership and the selected game window on top.

    A Wine process can own several windows. PID alone does not identify which
    window receives input. Window-server ordering keeps AX off the input path
    while accepting Wine's elevated fullscreen window layer (26) for the
    frontmost process.
    """
    if AppKit is None:
        return False
    app = AppKit.NSWorkspace.sharedWorkspace().frontmostApplication()
    if app is None:
        return False
    front_pid = app.processIdentifier()
    for item in all_windows(onscreen=True):
        layer = int(item.get("kCGWindowLayer", 0))
        pid = int(item.get("kCGWindowOwnerPID", 0))
        if layer == 0 or (pid == front_pid and 0 < layer <= GAME_WINDOW_MAX_LAYER):
            return int(item.get("kCGWindowNumber", 0)) == window_id and pid == front_pid
    return False


def _attribute(element, name):
    error, value = AX.AXUIElementCopyAttributeValue(element, name, None)
    return value if error == 0 else None


def _matches(element, info) -> bool:
    # AX has no public CGWindowID attribute. Match title and bounds, never raise
    # every window owned by the Wine process (launcher dialogs share its PID).
    title = _attribute(element, "AXTitle")
    if title != info.get("kCGWindowName"):
        return False
    position = _attribute(element, "AXPosition")
    size = _attribute(element, "AXSize")
    if position is None or size is None:
        return False
    ok_p, point = AX.AXValueGetValue(position, AX.kAXValueCGPointType, None)
    ok_s, extent = AX.AXValueGetValue(size, AX.kAXValueCGSizeType, None)
    rect = info.get("kCGWindowBounds", {})
    return bool(ok_p and ok_s and all(abs(a-b) <= 2 for a, b in (
        (point.x, rect.get("X", 0)), (point.y, rect.get("Y", 0)),
        (extent.width, rect.get("Width", 0)), (extent.height, rect.get("Height", 0)))))


def raise_window(window_id: int) -> bool:
    info = window_info(window_id)
    if AX is None or not info:
        return False
    app = AX.AXUIElementCreateApplication(int(info["kCGWindowOwnerPID"]))
    for element in _attribute(app, "AXWindows") or []:
        if not _matches(element, info):
            continue
        AX.AXUIElementSetAttributeValue(element, "AXMinimized", False)
        AX.AXUIElementPerformAction(element, "AXRaise")
        AX.AXUIElementSetAttributeValue(app, "AXFocusedWindow", element)
        AX.AXUIElementSetAttributeValue(app, "AXFrontmost", True)
        return True  # caller checks focus after the window server settles
    return False


def focus_window(window_id: int, timeout: float = 3.0) -> bool:
    if not foreground(window_id) and not raise_window(window_id):
        return False
    deadline = time.monotonic() + max(0.1, float(timeout))
    while time.monotonic() < deadline:
        if foreground(window_id):
            return True
        time.sleep(.05)
    return False


def close_window(window_id: int) -> bool:
    """Press AXCloseButton on the exact matched window without affecting sibling windows."""
    info = window_info(window_id)
    if AX is None or not info:
        return False
    app = AX.AXUIElementCreateApplication(int(info["kCGWindowOwnerPID"]))
    for element in _attribute(app, "AXWindows") or []:
        if not _matches(element, info):
            continue
        button = _attribute(element, "AXCloseButton")
        if button is None:
            return False
        return AX.AXUIElementPerformAction(button, "AXPress") == 0
    return False
