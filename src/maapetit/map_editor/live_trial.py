"""Desktop-only, supervised one-cell raise and rollback."""
from __future__ import annotations

import ctypes
import json
from pathlib import Path
import sys
import time
from types import SimpleNamespace

import cv2
import numpy as np

from maapetit.agent.file_io import process_file_lock, write_json
from maapetit.agent.img_types import Frame
from maapetit.paths import app_root
from .pond_anchor import locate_pond_cell
from .source import observe
from .terrain import inspect_design
from .workspace import read


def _difference(a: Frame, b: Frame) -> float:
    return float(cv2.absdiff(a, b).mean())


def _hud(frame: Frame, name: str, x: int, y: int) -> bool:
    ref = cv2.imread(str(app_root()/"resource"/"image"/"game"/f"terrain_trial_{name}.png"))
    if ref is None:
        return False
    h, w = ref.shape[:2]
    region = frame[y-2:y+h+2, x-2:x+w+2]
    return float(cv2.matchTemplate(region, ref, cv2.TM_CCOEFF_NORMED).max()) > .94


def _brush(frame: Frame, pointer: tuple[int, int]) -> tuple[int, int] | None:
    x, y = pointer
    if not (100 < x < 970 and 110 < y < 610):
        return None
    blue, green, red = cv2.split(frame[y-50:y+50, x-50:x+50].astype(np.int16))
    mask = ((green-red > 14) & (green-blue > 5)).astype(np.uint8)
    boxes = [(x-50+int(l+w//2), y-50+int(t+h//2))
             for l, t, w, h, area in cv2.connectedComponentsWithStats(mask)[2][1:]
             if 40 < w < 80 and 40 < h < 80 and area > 80]
    return boxes[0] if len(boxes) == 1 and max(abs(x-boxes[0][0]), abs(y-boxes[0][1])) < 16 else None


def _trial(doc, cell: int, journal: Path) -> str:
    from maapetit.agent.start_game import _configure_maafw_dir, game_window

    game = game_window() if sys.platform == "win32" else None
    if game is None:
        raise ValueError("trial_no_game")
    hwnd, _ = game
    user = ctypes.windll.user32
    user.GetForegroundWindow.restype = ctypes.c_void_p
    # Never elevate a child or silently send input to a higher-integrity game.
    if not ctypes.windll.shell32.IsUserAnAdmin():
        raise ValueError("trial_admin")
    _configure_maafw_dir()
    from maa.controller import Win32Controller
    from maa.define import LoggingLevelEnum, MaaWin32InputMethodEnum as Input, MaaWin32ScreencapMethodEnum as Capture
    from maa.tasker import Tasker
    from maapetit.agent.daily.runtime import Runtime
    from maapetit.agent.game_view import GameViewport
    from maapetit.agent.mouse_guard import is_any_key_down

    class TrialRuntime(Runtime):
        @property
        def stopped(self) -> bool:
            return int(user.GetForegroundWindow() or 0) != hwnd

    Tasker.set_stdout_level(LoggingLevelEnum.Off)
    Tasker.set_log_dir("")
    Tasker.set_save_on_error(False)
    controller = Win32Controller(hwnd, Capture.FramePool, Input.Seize, Input.Seize)
    controller.set_screenshot_target_short_side(720)
    if not controller.post_connection().wait().succeeded:
        raise ValueError("trial_no_game")
    rt = TrialRuntime(SimpleNamespace(tasker=SimpleNamespace(controller=controller), get_node_data=lambda _: None))

    def frame() -> Frame:
        rt.check_stopped()
        raw = controller.cached_image if controller.post_screencap().wait().succeeded else None
        if raw is None or raw.shape != (720, 1080, 3):
            raise ValueError("trial_camera")
        rt.frame_viewport = GameViewport((1080, 720), 0, 720)
        return raw.copy()

    def reference(point: tuple[int, int]) -> tuple[int, int]:
        return rt.viewport.to_reference(*point)

    def ready(z: Frame, undo: bool) -> bool:
        return (_hud(z, "mountain", 194, 19) and _hud(z, "raise", 29, 651)
                and _hud(z, "brush", 868, 640) and _hud(z, "undo_on" if undo else "undo_off", 1013, 262))

    target = cell % doc["width"], cell // doc["width"]

    def anchor(z: Frame, point: tuple[int, int]) -> tuple[int, int, int] | None:
        return locate_pond_cell(z, point, doc["elevations"], doc["width"], doc["height"])

    deadline = time.monotonic()+15
    while rt.stopped and time.monotonic() < deadline:
        rt.sleep(.1)
    if rt.stopped:
        raise ValueError("trial_focus")
    while True:
        before = frame()
        p = rt.cursor_position()
        point = _brush(before, rt.viewport.to_capture(*p)) if p is not None else None
        if point is not None and ready(before, False):
            alignment = anchor(before, point)
            if alignment is not None and alignment[:2] == target and alignment[2] in (0, 2):
                break
        if time.monotonic() >= deadline:
            raise ValueError("trial_brush")
        rt.sleep(.2)
    x, y = point
    area = np.s_[y-65:y+65, x-48:x+48]
    # Compare the same camera with the cursor parked outside the target patch.
    park = reference((970, 580))
    if not rt.move(*park):
        raise ValueError("trial_focus")
    rt.sleep(.35)
    baseline = frame()
    if not ready(baseline, False) or anchor(baseline, point) != alignment:
        raise ValueError("trial_camera")
    if not rt.move(*reference(point)):
        raise ValueError("trial_focus")
    rt.sleep(.35)
    check = frame()
    if (_brush(check, point) != point or not ready(check, False) or anchor(check, point) != alignment
            or _difference(check, before) > 4 or is_any_key_down((1, 2, 27)) is not False):
        raise ValueError("trial_brush")

    write_json(journal, {"state": "pending", "cell": cell, "revision": doc["revision"]})
    rt.check_stopped()
    pointer = rt.cursor_position()
    if (pointer is None or max(abs(a-b) for a, b in zip(pointer, reference(point))) > 4
            or not rt.click(*reference(point), post_delay=.85) or not rt.move(*park)):
        return "trial_review"
    rt.sleep(.35)
    raised = frame()
    if not ready(raised, True) or anchor(raised, point) != alignment or _difference(raised[area], baseline[area]) < 6:
        return "trial_review"
    # Outside the cell and HUD, require the scene to remain stable before undo.
    for xs in (slice(75, x-60), slice(x+60, 975)):
        if _difference(raised[120:600, xs], baseline[120:600, xs]) > 3:
            return "trial_review"
    rt.check_stopped()
    if not rt.click(*reference((1030, 278)), post_delay=.9) or not rt.move(*park):
        return "trial_review"
    rt.sleep(.35)
    restored = frame()
    if not ready(restored, False) or anchor(restored, point) != alignment or _difference(restored[area], baseline[area]) > 3:
        return "trial_review"
    write_json(journal, {"state": "restored", "cell": cell, "revision": doc["revision"]})
    return "trial_restored"


def test_raise(root: Path, revision: str) -> str:
    """Require one planned raise and retain evidence of any uncertain side effect."""
    from maapetit.agent.task_control import TaskStopped

    journal = root/"live-trial.json"
    with process_file_lock(root/"workspace.lock"):
        doc = read(root/"current.json")
        if revision != doc["revision"]:
            raise ValueError("stale")
        plan = inspect_design(doc)
        steps = plan["steps"]
        if doc["source"] == "sample" or plan["errors"] or len(steps) != 1 or steps[0][2] != "raise":
            raise ValueError("trial_plan")
        if journal.exists() and json.loads(journal.read_text(encoding="utf-8"))["state"] == "pending":
            return "trial_review"
        if observe(doc["source"])["version"] != doc["version"]:
            raise ValueError("source_changed")
        try:
            return _trial(doc, steps[0][1], journal)
        except (TaskStopped, ValueError, OSError) as exc:
            if journal.exists() and json.loads(journal.read_text(encoding="utf-8"))["state"] == "pending":
                return "trial_review"
            if isinstance(exc, TaskStopped):
                raise ValueError("trial_focus") from exc
            raise
