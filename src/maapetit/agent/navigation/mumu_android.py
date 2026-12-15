"""MuMu 12 Android input adapter for the experimental ring-pond task.

The normal MaaPetit input stack drives the Windows client with Win32 keyboard and
mouse events.  A MuMu instance is an Android device: screenshots can be obtained
very quickly through MaaFramework's EmulatorExtras, while PC key names must be
translated to touch gestures.

Only the touch surface needed by the ring-pond fishing loop is implemented here.
The coordinates mirror MuMu 12's shipped "Petit Planet" default key map, normalized
to MaaPetit's 1280x720 reference frame.  Users can start the task with their
character already holding a fishing rod; automatic tool-ring selection and other
PC-only helpers remain on the Windows path.
"""

from __future__ import annotations

import ctypes
import json
import math
import subprocess
import threading
import time as wall_time
from pathlib import Path
from typing import Any

from maapetit.agent.game_keys import DEFAULTS, Binding
from maapetit.agent.navigation.controller import ForegroundInput
from maapetit.agent.navigation.models import GameWindowClosed, NavigationError
from maapetit.agent.task_control import task_time as time
from .android_control import AndroidTouchLayout, is_android_adapter, load_android_touch_layout

_REF_W = 1280
_REF_H = 720

# MuMu 12's shipped "Petit Planet" key map, normalized for a 1280x720 capture.
_JOYSTICK_CENTER = (266, 521)
_JOYSTICK_RADIUS = 100
_STARING_CENTER = (930, 300)
_STARING_HALF_X = 260
_STARING_HALF_Y = 150
_ACTION_BUTTON = (1106, 524)
_SECONDARY_BUTTON = (969, 589)
_TOOL_RING_BUTTON = (113, 137)
_INTERACT_BUTTON = (819, 413)

_JOYSTICK_CONTACT = 1
_CAMERA_CONTACT = 2
_PRIMARY_CONTACT = 4
_SECONDARY_CONTACT = 5

_MOVE_NAMES = frozenset(("forward", "backward", "left", "right"))
_KEYBOARD_NAMES_WITH_SCREEN_TARGET = {
    "tool_ring": _TOOL_RING_BUTTON,
    "interact": _INTERACT_BUTTON,
}


def is_adb_controller(controller: Any) -> bool:
    """Return True for a MaaFramework ADB/Tasker controller proxy."""
    try:
        info = controller.info
    except Exception:
        return False
    return isinstance(info, dict) and str(info.get("type", "")).lower() == "adb"


def _job_ok(job: Any) -> bool:
    try:
        return bool(job.wait().succeeded)
    except Exception:
        return False


class MuMuAndroidForegroundInput(ForegroundInput):
    """Win32-keyboard semantics expressed as Android touch gestures on MuMu 12."""

    platform_mode = "mumu_adb"
    supports_background_window_messages = False
    capture_requires_foreground = False

    def __init__(self, controller, stopped, ready=lambda: True, bindings=None):
        super().__init__(controller, stopped, ready, bindings)
        self.touch_layout: AndroidTouchLayout = load_android_touch_layout()
        self._reverse_keys: dict[int, str] = {}
        for name in DEFAULTS:
            try:
                binding = self.bindings.get(name)
            except (KeyError, ValueError):
                continue
            if binding.kind == "key":
                self._reverse_keys[int(binding.code)] = name
        self._move_held: set[int] = set()
        self._joystick_active = False
        self._keyboard_touch: dict[int, int] = {}

    # ------------------------------------------------------------- reusable guard
    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        self.release()
        return False

    def release(self) -> None:
        """Release every Android pointer, including the continuous aim joystick.

        The base ForegroundInput.release() only tracks key/button sets.  The
        mobile aim-joystick API owns its own contact outside those sets, so a
        task-level error or stop could otherwise leave that finger down.
        """
        try:
            self.stop_aim_joystick()
        except Exception:
            pass
        try:
            super().release()
        except Exception:
            for contact in (
                _JOYSTICK_CONTACT, _CAMERA_CONTACT,
                _PRIMARY_CONTACT, _SECONDARY_CONTACT,
            ):
                try:
                    self.controller.post_touch_up(contact).wait()
                except Exception:
                    pass
            self._joystick_active = False
            raise

    # ------------------------------------------------------------------ lifecycle
    def window_alive(self) -> bool:
        try:
            return bool(self.controller.connected)
        except (OSError, RuntimeError, ValueError):
            return False

    def minimized(self) -> bool:
        return False

    def foreground(self) -> bool:
        return self.window_alive()

    def foreground_window_info(self) -> dict[str, object]:
        return {"platform": "mumu_adb", "connected": self.window_alive()}

    def capturable(self) -> bool:
        return self.window_alive()

    def check(self) -> None:
        if self.stopped():
            raise NavigationError("已停止导航。")
        from maapetit.agent.task_control import active_session

        session = active_session()
        if session is not None:
            session.wait(self, require_foreground=True)
        elif not self.window_alive():
            self.release()
            raise GameWindowClosed("连接的 MuMu 实例已断开，请重新连接。")

    def _require_ok(self, job: Any, message: str) -> None:
        if not _job_ok(job):
            raise NavigationError(message)

    # ------------------------------------------------------------------ joystick
    def _sync_joystick(self) -> None:
        names = {self._reverse_keys.get(code) for code in self._move_held}
        x = (1 if "right" in names else 0) - (1 if "left" in names else 0)
        y = (1 if "backward" in names else 0) - (1 if "forward" in names else 0)
        if x == 0 and y == 0:
            if self._joystick_active:
                self._joystick_active = False
                self._require_ok(
                    self.controller.post_touch_up(_JOYSTICK_CONTACT),
                    "MuMu 虚拟摇杆释放失败。",
                )
            return

        length = math.hypot(x, y)
        target = (
            round(self.touch_layout.joystick_center[0] + x / length * self.touch_layout.joystick_radius),
            round(self.touch_layout.joystick_center[1] + y / length * self.touch_layout.joystick_radius),
        )
        if not self._joystick_active:
            self._joystick_active = True
            self._require_ok(
                self.controller.post_touch_down(
                    self.touch_layout.joystick_center[0], self.touch_layout.joystick_center[1], _JOYSTICK_CONTACT
                ),
                "MuMu 虚拟摇杆按下失败。",
            )
        self._require_ok(
            self.controller.post_touch_move(target[0], target[1], _JOYSTICK_CONTACT),
            "MuMu 虚拟摇杆移动失败。",
        )

    def aim_joystick(self, x: float, y: float) -> None:
        """Deflect the continuous virtual joystick while the cast button is held.

        x/y are screen-style normalized directions (-1..1).  The joystick contact
        stays down between calls so the aim loop can adjust it without lifting.
        """
        magnitude = math.hypot(x, y)
        if magnitude < 0.04:
            self.stop_aim_joystick()
            return
        if magnitude > 1.0:
            x, y = x / magnitude, y / magnitude
        target = (
            round(self.touch_layout.joystick_center[0] + x * self.touch_layout.joystick_radius),
            round(self.touch_layout.joystick_center[1] + y * self.touch_layout.joystick_radius),
        )
        if not self._joystick_active:
            self._joystick_active = True
            self._require_ok(
                self.controller.post_touch_down(
                    self.touch_layout.joystick_center[0], self.touch_layout.joystick_center[1], _JOYSTICK_CONTACT
                ),
                "MuMu 瞄准摇杆按下失败。",
            )
        self._require_ok(
            self.controller.post_touch_move(target[0], target[1], _JOYSTICK_CONTACT),
            "MuMu 瞄准摇杆移动失败。",
        )

    def stop_aim_joystick(self) -> None:
        if not self._joystick_active:
            return
        self._joystick_active = False
        try:
            self.controller.post_touch_up(_JOYSTICK_CONTACT).wait()
        except Exception:
            pass

    def aim_drag(self, dx: int, dy: int) -> None:
        """Slide the held action-button aim joystick relative to its centre."""
        x = round(self.touch_layout.action_button[0] + int(dx))
        y = round(self.touch_layout.action_button[1] + int(dy))
        self._require_ok(
            self.controller.post_touch_move(x, y, _PRIMARY_CONTACT),
            "MuMu 瞄准摇杆拖动失败。",
        )

    # ------------------------------------------------------------------ keyboard
    def _screen_target(self, name: str) -> tuple[int, int]:
        if name in self.touch_layout.key_targets:
            return self.touch_layout.key_targets[name]
        if name == "tool_ring":
            return self.touch_layout.tool_ring_button
        if name == "interact":
            return self.touch_layout.interact_button
        raise KeyError(name)

    def _has_screen_target(self, name: str) -> bool:
        return name in self.touch_layout.key_targets or name in _KEYBOARD_NAMES_WITH_SCREEN_TARGET

    def _down(self, binding: Binding) -> None:
        self.check()
        if binding is None:
            raise NavigationError("MuMu 按键绑定无效。")
        if binding.kind == "mouse":
            if binding.code not in self.buttons:
                self.mouse_down(binding.code)
            return
        code = int(binding.code)
        if code in self.held:
            return
        name = self._reverse_keys.get(code)
        if name in _MOVE_NAMES:
            self.held.add(code)
            self._move_held.add(code)
            self._sync_joystick()
            return
        if self._has_screen_target(name):
            x, y = self._screen_target(name)
            self._require_ok(self.controller.post_click(x, y), "MuMu 场景按键点击失败。")
            self.held.add(code)
            return
        # Keys such as Escape, Tab, Space and letters can still be delivered as
        # Android key events.  Games are free to ignore them; that is not an input
        # transport failure.
        android_code = _win_vk_to_android_keycode(code)
        if android_code is not None:
            self._require_ok(
                self.controller.post_key_down(android_code), "MuMu 按键按下失败。"
            )
            self.held.add(code)

    def _up(self, binding: Binding) -> None:
        self.check()
        if binding.kind == "mouse":
            if binding.code in self.buttons:
                self.mouse_up(binding.code)
            return
        code = int(binding.code)
        if code not in self.held:
            return
        self.held.discard(code)
        if code in self._move_held:
            self._move_held.discard(code)
            self._sync_joystick()
            return
        android_code = _win_vk_to_android_keycode(code)
        if android_code is not None:
            try:
                self.controller.post_key_up(android_code).wait()
            except Exception:
                pass

    def release_key(self, key, *, strict: bool = False) -> None:
        code = int(key)
        if code not in self.held:
            return
        self.held.discard(code)
        if code in self._move_held:
            self._move_held.discard(code)
            try:
                self._sync_joystick()
            except NavigationError:
                pass
        else:
            android_code = _win_vk_to_android_keycode(code)
            if android_code is not None:
                try:
                    self.controller.post_key_up(android_code).wait()
                except Exception:
                    pass

    def force_key_up(self, key) -> None:
        self.release_key(key)

    def pulse_key_brief_focus(self, key: int) -> bool:
        if type(key) is not int or not 0 < key < 256 or self.stopped():
            return False
        return self.click_window_key(key)

    def click_window_key(self, key, pause=None, seconds=0.05) -> bool:
        if type(key) is not int or not 0 < key < 256 or not 0.01 <= seconds <= 1:
            raise NavigationError("MuMu 按键参数无效。")
        if self.stopped() or not self.capturable():
            return False
        name = self._reverse_keys.get(int(key))
        if self._has_screen_target(name):
            x, y = self._screen_target(name)
            if not _job_ok(self.controller.post_click(x, y)):
                return False
        else:
            android_code = _win_vk_to_android_keycode(int(key))
            if android_code is None:
                return False
            if not _job_ok(self.controller.post_click_key(android_code)):
                return False
        if pause is not None:
            return bool(pause(seconds))
        wall_time.sleep(seconds)
        return not self.stopped()

    # ------------------------------------------------------------------ mouse/touch
    def _button_state(self, button: int) -> tuple[int, tuple[int, int]] | None:
        if button == 0:
            return _PRIMARY_CONTACT, self.touch_layout.action_button
        if button == 1:
            return _SECONDARY_CONTACT, self.touch_layout.secondary_button
        return None

    def mouse_down(self, button=0) -> None:
        state = self._button_state(button)
        if state is None:
            raise NavigationError("MuMu 适配器只支持鼠标左键和右键。")
        if button in self.buttons:
            return
        self.check()
        contact, (x, y) = state
        self.buttons.add(button)
        try:
            self._require_ok(
                self.controller.post_touch_down(x, y, contact), "MuMu 按钮按下失败。"
            )
        except NavigationError:
            self.buttons.discard(button)
            raise

    def mouse_up(self, button=0) -> None:
        if button not in self.buttons:
            raise NavigationError("MuMu 鼠标按键尚未按下。")
        self.check()
        state = self._button_state(button)
        if state is not None:
            contact, _ = state
            self._require_ok(self.controller.post_touch_up(contact), "MuMu 按钮释放失败。")
        self.buttons.discard(button)

    def release_mouse(self, button) -> None:
        if button not in self.buttons:
            return
        state = self._button_state(button)
        self.buttons.discard(button)
        if state is not None:
            try:
                self.controller.post_touch_up(state[0]).wait()
            except Exception:
                pass

    def force_mouse_up(self, button) -> None:
        self.release_mouse(button)

    def click_mouse(self, button, seconds=0.05) -> bool:
        if button not in (0, 1) or not 0.01 <= seconds <= 1:
            raise NavigationError("MuMu 鼠标点击参数无效。")
        self.check()
        if button in self.buttons:
            raise NavigationError("该 MuMu 按钮正在按住，不能重复点击。")
        try:
            self.mouse_down(button)
            self.wait(seconds, restore=False)
            self.check()
            return True
        finally:
            self.release_mouse(button)

    def bg_left_down(self) -> bool:
        return False

    def bg_left_up(self) -> bool:
        return True

    def click_window_pos(
        self,
        x,
        y,
        pause=None,
        seconds=0.06,
        *,
        with_cursor_pos: bool = True,
        hold_alt: bool = False,
        ref_size: tuple[int, int] = (_REF_W, _REF_H),
    ) -> bool:
        del with_cursor_pos, hold_alt, ref_size
        if not 0.01 <= seconds <= 1 or self.stopped() or not self.capturable():
            return False
        cx = max(0, min(_REF_W - 1, int(round(x))))
        cy = max(0, min(_REF_H - 1, int(round(y))))
        if not _job_ok(self.controller.post_click(cx, cy)):
            return False
        if pause is not None:
            return bool(pause(seconds))
        wall_time.sleep(seconds)
        return not self.stopped()

    def swipe_window_pos(
        self,
        begin,
        end,
        duration_ms=160,
        *,
        end_hold_ms=0,
        ref_size: tuple[int, int] = (_REF_W, _REF_H),
    ) -> bool:
        del ref_size
        if self.stopped() or not self.capturable():
            return False
        duration = max(80, min(1500, int(duration_ms or 160)))
        x1, y1 = begin
        x2, y2 = end
        if not _job_ok(self.controller.post_swipe(int(x1), int(y1), int(x2), int(y2), duration)):
            return False
        if end_hold_ms > 0:
            wall_time.sleep(min(1.0, int(end_hold_ms) / 1000.0))
        return not self.stopped()

    def scroll_window_pos(self, *args, **kwargs) -> bool:
        return False

    # ------------------------------------------------------------------ camera
    def relative_move(self, dx: int, dy: int) -> bool:
        """Apply a relative camera turn as right-side touch drags.

        One gesture is limited so it never leaves MuMu's default ''Staring'' area.
        A large turn is split into several consecutive gestures, preserving its
        total displacement.  This is intentionally isolated in one method: touch
        camera sensitivity is the first value to calibrate when a device/firmware
        profile differs.
        """
        if not isinstance(dx, int) or not isinstance(dy, int):
            return False
        if dx == 0 and dy == 0:
            return True
        if self.stopped() or not self.capturable():
            return False
        remaining_x, remaining_y = dx, dy
        while remaining_x or remaining_y:
            step_x = max(-self.touch_layout.staring_half_x, min(self.touch_layout.staring_half_x, remaining_x))
            step_y = max(-self.touch_layout.staring_half_y, min(self.touch_layout.staring_half_y, remaining_y))
            start_x = self.touch_layout.staring_center[0] - step_x // 2
            start_y = self.touch_layout.staring_center[1] - step_y // 2
            end_x = start_x + step_x
            end_y = start_y + step_y
            try:
                if not _job_ok(
                    self.controller.post_touch_down(start_x, start_y, _CAMERA_CONTACT)
                ):
                    return False
                # Unity needs a drag that spans a few rendered frames.  A
                # down/move/up burst with no spacing is treated as a flick and
                # produces almost no camera turn.
                wall_time.sleep(0.018)
                steps = max(3, min(8, max(abs(step_x), abs(step_y)) // 24 + 1))
                for index in range(1, steps + 1):
                    fraction = index / steps
                    sx = round(start_x + step_x * fraction)
                    sy = round(start_y + step_y * fraction)
                    if not _job_ok(
                        self.controller.post_touch_move(sx, sy, _CAMERA_CONTACT)
                    ):
                        return False
                    wall_time.sleep(0.012)
                wall_time.sleep(0.018)
                if not _job_ok(self.controller.post_touch_up(_CAMERA_CONTACT)):
                    return False
            except Exception:
                try:
                    self.controller.post_touch_up(_CAMERA_CONTACT).wait()
                except Exception:
                    pass
                return False
            remaining_x -= step_x
            remaining_y -= step_y
            if remaining_x or remaining_y:
                wall_time.sleep(0.008)
        return True

    def _relative_move_fallback(self, dx: int, dy: int) -> bool:
        return self.relative_move(dx, dy)


_ANDROID_KEYCODES = {
    8: 67, 9: 61, 13: 66, 27: 111, 32: 62,
    16: 59, 160: 59, 17: 113, 162: 113, 18: 57, 164: 57,
    37: 21, 38: 19, 39: 22, 40: 20,
    112: 131, 113: 132, 114: 133, 115: 134, 116: 135,
    117: 136, 118: 137, 119: 138, 120: 139, 121: 140,
}
for _i in range(26):
    _ANDROID_KEYCODES[ord("A") + _i] = 29 + _i
for _i in range(10):
    _ANDROID_KEYCODES[ord("0") + _i] = 7 + _i


def _win_vk_to_android_keycode(vk: int) -> int | None:
    return _ANDROID_KEYCODES.get(int(vk))


def _mumu_root_from_controller(info: dict[str, Any]) -> Path | None:
    raw = info.get("adb_path")
    if not raw:
        return None
    adb_path = Path(str(raw))
    candidates = [adb_path.parent.parent, adb_path.parent]
    for candidate in candidates:
        if (
            (candidate / "nx_main" / "sdk" / "external_renderer_ipc.dll").is_file()
            or (candidate / "shell" / "sdk" / "external_renderer_ipc.dll").is_file()
        ):
            return candidate
    return None


def _mumu_index_for_address(root: Path, address: str) -> int | None:
    port: int | None = None
    try:
        port = int(str(address).rsplit(":", 1)[1])
    except (IndexError, ValueError):
        pass
    manager = root / "nx_main" / "MuMuManager.exe"
    if manager.is_file():
        try:
            proc = subprocess.run(
                [str(manager), "info", "-v", "all"],
                capture_output=True,
                timeout=5,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            data = json.loads(proc.stdout.decode("utf-8", "replace"))
            for key, value in data.items():
                if port is not None and str(value.get("adb_port", "")) == str(port):
                    return int(key)
        except Exception:
            pass
    if port is not None and port >= 16384 and (port - 16384) % 32 == 0:
        return (port - 16384) // 32
    return None


def create_mumu_controller(original_controller: Any):
    """Create a MaaFramework AdbController with fast MuMu EmulatorExtras.

    The controller created by the ProjectInterface device picker has an empty
    extras config, so it falls back to generic ADB screenshots.  The agent makes
    this second, dedicated connection with ``extras.mumu`` filled in and uses it
    only inside the ring-pond action.
    """
    from maa.controller import AdbController
    from maa.define import MaaAdbInputMethodEnum as InputMethod
    from maa.define import MaaAdbScreencapMethodEnum as ScreencapMethod

    info = original_controller.info
    if not isinstance(info, dict) or str(info.get("type", "")).lower() != "adb":
        raise RuntimeError("当前控制器不是 ADB 控制器。")
    adb_path = info.get("adb_path")
    address = info.get("adb_serial") or info.get("address")
    if not adb_path or not address:
        raise RuntimeError("ADB 控制器缺少 adb_path 或设备地址。")
    root = _mumu_root_from_controller(info)
    if root is None:
        raise RuntimeError("未找到 MuMu 12 安装目录，无法启用 EmulatorExtras。")
    index = _mumu_index_for_address(root, str(address))
    if index is None:
        raise RuntimeError("无法确定 MuMu 12 实例序号，无法启用 EmulatorExtras。")
    controller = AdbController(
        adb_path=str(adb_path),
        address=str(address),
        screencap_methods=int(ScreencapMethod.Default) | int(ScreencapMethod.EmulatorExtras),
        input_methods=int(InputMethod.Default) | int(InputMethod.EmulatorExtras),
        config={
            "extras": {
                "mumu": {
                    "enable": True,
                    "path": str(root),
                    "index": index,
                }
            }
        },
    )
    if not _job_ok(controller.post_connection()):
        raise RuntimeError("MuMu ADB 快速控制器连接失败。")
    try:
        controller.set_screenshot_target_short_side(720)
    except Exception:
        pass
    return controller


def prepare_mumu_runtime(runtime: Any) -> bool:
    """Enable the Android input adapter without creating a second controller.

    The ProjectInterface ADB controller created by the MaaPetit host already
    owns the MuMu external-renderer IPC session (creating another session from
    the agent process fails with ``MaaAgentServer Not implement this API`` and,
    while the host owns the renderer, another process cannot connect anyway).
    Reuse that controller and only install the touch-semantic adapter on top.
    """
    if not is_adb_controller(runtime.controller):
        return False
    runtime._input = None
    from maapetit.agent.task_control import active_session

    session = active_session()
    if session is not None:
        session._adapter = None
    return True


class MuMuIpcJob:
    """Tiny synchronous job compatible with the subset of MaaFramework's Job API we use."""

    __slots__ = ("succeeded", "_value")

    def __init__(self, succeeded: bool, value: Any = None):
        self.succeeded = bool(succeeded)
        self._value = value

    def wait(self, timeout: float | None = None) -> "MuMuIpcJob":
        del timeout
        return self

    def get(self, wait: bool = False) -> Any:
        del wait
        return self._value


class MuMuIpcController:
    """Direct MuMu 12 external-renderer IPC transport for the agent process.

    The MaaFramework Python package inside an AgentServer cannot call
    ``MaaAdbControllerCreate`` (the agent side intentionally exposes no such
    API).  However, MuMu's exported ``external_renderer_ipc.dll`` is an ordinary
    host DLL.  Calling it directly gives the same lossless screencap and touch
    injection as MaaFramework's EmulatorExtras, without a second ADB transport.
    """

    _ANDROID_TO_LINUX = {
        29: 30, 30: 48, 31: 46, 32: 32, 33: 18, 34: 33, 35: 34, 36: 35,
        37: 23, 38: 36, 39: 37, 40: 38, 41: 50, 42: 49, 43: 24, 44: 25,
        45: 16, 46: 19, 47: 31, 48: 20, 49: 22, 50: 47, 51: 17, 52: 45,
        53: 21, 54: 44,
        7: 11, 8: 2, 9: 3, 10: 4, 11: 5, 12: 6, 13: 7, 14: 8, 15: 9, 16: 10,
        19: 103, 20: 108, 21: 105, 22: 106, 23: 28,
        62: 57, 66: 28, 67: 14, 61: 15, 111: 1,
        59: 42, 60: 54, 113: 29, 114: 97, 57: 56, 58: 100,
        115: 58, 117: 125, 118: 126,
        131: 59, 132: 60, 133: 61, 134: 62, 135: 63, 136: 64,
        137: 65, 138: 66, 139: 67, 140: 68, 141: 87, 142: 88,
        4: 158, 3: 102, 82: 139, 84: 114,
        24: 115, 25: 114, 164: 113,
    }

    def __init__(self, info: dict[str, Any]):
        if not isinstance(info, dict):
            raise RuntimeError("MuMu 控制器信息无效。")
        root = _mumu_root_from_controller(info)
        if root is None:
            raise RuntimeError("未找到 MuMu 12 安装目录，无法加载 external_renderer_ipc.dll。")
        address = info.get("adb_serial") or info.get("address")
        index = _mumu_index_for_address(root, str(address or ""))
        if index is None:
            raise RuntimeError("无法确定 MuMu 12 实例序号。")
        self.info = dict(info)
        self._root = root
        self._index = index
        self._lock = threading.RLock()
        self._closed = False
        self._connected = False
        self._handle = 0
        self._display_id = 0
        self._raw_w = 0
        self._raw_h = 0
        self._buffer = None
        self._cached = None
        self._last_error: str | None = None
        self._load_library()

    def _load_library(self) -> None:
        candidates = [
            self._root / "nx_main" / "sdk" / "external_renderer_ipc.dll",
            self._root / "shell" / "sdk" / "external_renderer_ipc.dll",
        ]
        for child in sorted((self._root / "nx_device").glob("*/shell/sdk/external_renderer_ipc.dll")):
            candidates.append(child)
        dll = None
        for path in candidates:
            if path.is_file():
                try:
                    dll = ctypes.CDLL(str(path))
                    break
                except OSError:
                    continue
        if dll is None:
            raise RuntimeError("无法加载 MuMu external_renderer_ipc.dll。")
        self._lib = dll
        ctypes.c_int  # keep the ctypes import meaningful for static checkers
        lib = dll
        lib.nemu_connect.argtypes = [ctypes.c_wchar_p, ctypes.c_int]
        lib.nemu_connect.restype = ctypes.c_int
        lib.nemu_disconnect.argtypes = [ctypes.c_int]
        lib.nemu_disconnect.restype = ctypes.c_int
        lib.nemu_get_display_id.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
        lib.nemu_get_display_id.restype = ctypes.c_int
        lib.nemu_capture_display.argtypes = [
            ctypes.c_int, ctypes.c_int, ctypes.c_int,
            ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.c_void_p,
        ]
        lib.nemu_capture_display.restype = ctypes.c_int
        lib.nemu_input_event_finger_touch_down.argtypes = [
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
        ]
        lib.nemu_input_event_finger_touch_down.restype = ctypes.c_int
        lib.nemu_input_event_finger_touch_up.argtypes = [
            ctypes.c_int, ctypes.c_int, ctypes.c_int,
        ]
        lib.nemu_input_event_finger_touch_up.restype = ctypes.c_int
        for fn in (lib.nemu_input_event_key_down, lib.nemu_input_event_key_up):
            fn.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int]
            fn.restype = ctypes.c_int

        handle = int(lib.nemu_connect(str(self._root), int(self._index)))
        if not handle:
            raise RuntimeError("MuMu IPC 连接失败（实例可能未运行）。")
        self._handle = handle
        self._display_id = int(lib.nemu_get_display_id(handle, b"default", 0))
        if self._display_id < 0:
            self._display_id = 0
        self._connected = True
        self._get_resolution()

    def _get_resolution(self) -> None:
        width = ctypes.c_int(0)
        height = ctypes.c_int(0)
        ret = self._lib.nemu_capture_display(
            self._handle, self._display_id, 0,
            ctypes.byref(width), ctypes.byref(height), None,
        )
        if ret != 0 or width.value <= 0 or height.value <= 0:
            raise RuntimeError(f"MuMu 分辨率查询失败（{ret}）。")
        self._raw_w = int(width.value)
        self._raw_h = int(height.value)

    @property
    def connected(self) -> bool:
        return self._connected and not self._closed

    @property
    def resolution(self) -> tuple[int, int]:
        return self._raw_w, self._raw_h

    @property
    def cached_image(self):
        return self._cached

    def _capture(self):
        import cv2
        import numpy as np

        with self._lock:
            if not self.connected:
                return None
            if self._buffer is None:
                self._buffer = np.empty((self._raw_h, self._raw_w, 4), dtype=np.uint8)
            width = ctypes.c_int(self._raw_w)
            height = ctypes.c_int(self._raw_h)
            ret = self._lib.nemu_capture_display(
                self._handle, self._display_id, int(self._buffer.nbytes),
                ctypes.byref(width), ctypes.byref(height),
                ctypes.c_void_p(int(self._buffer.ctypes.data)),
            )
            if ret != 0:
                self._last_error = f"nemu_capture_display={ret}"
                return None
            if width.value != self._raw_w or height.value != self._raw_h:
                self._raw_w, self._raw_h = int(width.value), int(height.value)
                self._buffer = np.empty((self._raw_h, self._raw_w, 4), dtype=np.uint8)
                return self._capture()
            raw = self._buffer
            if raw.shape[2] == 4:
                bgr = cv2.cvtColor(raw, cv2.COLOR_RGBA2BGR)
            else:
                bgr = raw.copy()
            bgr = cv2.flip(bgr, 0)
            return cv2.resize(bgr, (_REF_W, _REF_H), interpolation=cv2.INTER_AREA)

    def post_connection(self) -> MuMuIpcJob:
        return MuMuIpcJob(self.connected)

    def post_inactive(self) -> MuMuIpcJob:
        return MuMuIpcJob(True)

    def post_screencap(self) -> MuMuIpcJob:
        try:
            frame = self._capture()
        except Exception as exc:
            self._last_error = str(exc)
            frame = None
        if frame is None:
            return MuMuIpcJob(False)
        self._cached = frame
        return MuMuIpcJob(True, frame)

    def _raw_xy(self, x: float, y: float) -> tuple[int, int]:
        return (
            max(0, min(self._raw_w - 1, round(float(x) * self._raw_w / _REF_W))),
            max(0, min(self._raw_h - 1, round(float(y) * self._raw_h / _REF_H))),
        )

    def _touch_down(self, x: int, y: int, contact: int) -> bool:
        with self._lock:
            ret = self._lib.nemu_input_event_finger_touch_down(
                self._handle, self._display_id, int(contact) + 1, int(x), int(y),
            )
        if ret != 0:
            self._last_error = f"touch_down={ret}"
        return ret == 0

    def _touch_up(self, contact: int) -> bool:
        with self._lock:
            ret = self._lib.nemu_input_event_finger_touch_up(
                self._handle, self._display_id, int(contact) + 1,
            )
        if ret != 0:
            self._last_error = f"touch_up={ret}"
        return ret == 0

    def post_touch_down(self, x: int, y: int, contact: int = 0, pressure: int = 1) -> MuMuIpcJob:
        del pressure
        rx, ry = self._raw_xy(x, y)
        return MuMuIpcJob(self._touch_down(rx, ry, contact))

    def post_touch_move(self, x: int, y: int, contact: int = 0, pressure: int = 1) -> MuMuIpcJob:
        del pressure
        rx, ry = self._raw_xy(x, y)
        return MuMuIpcJob(self._touch_down(rx, ry, contact))

    def post_touch_up(self, contact: int = 0) -> MuMuIpcJob:
        return MuMuIpcJob(self._touch_up(contact))

    def post_click(self, x: int, y: int, contact: int = 0, pressure: int = 1) -> MuMuIpcJob:
        del pressure
        rx, ry = self._raw_xy(x, y)
        ok = self._touch_down(rx, ry, contact)
        if ok:
            wall_time.sleep(0.035)
            ok = self._touch_up(contact)
        return MuMuIpcJob(ok)

    def post_swipe(
        self, x1: int, y1: int, x2: int, y2: int, duration: int,
        contact: int = 0, pressure: int = 1,
    ) -> MuMuIpcJob:
        del pressure
        duration = max(50, int(duration))
        steps = max(2, min(30, duration // 16))
        rx1, ry1 = self._raw_xy(x1, y1)
        if not self._touch_down(rx1, ry1, contact):
            return MuMuIpcJob(False)
        ok = True
        try:
            for index in range(1, steps + 1):
                fraction = index / steps
                rx, ry = self._raw_xy(x1 + (x2 - x1) * fraction, y1 + (y2 - y1) * fraction)
                ok = self._touch_down(rx, ry, contact)
                if not ok:
                    break
                wall_time.sleep(duration / 1000.0 / steps)
        finally:
            ok = self._touch_up(contact) and ok
        return MuMuIpcJob(ok)

    def post_click_key(self, key: int) -> MuMuIpcJob:
        return MuMuIpcJob(self._key_tap(int(key)))

    def post_key_down(self, key: int) -> MuMuIpcJob:
        return MuMuIpcJob(self._key(True, int(key)))

    def post_key_up(self, key: int) -> MuMuIpcJob:
        return MuMuIpcJob(self._key(False, int(key)))

    def _key(self, down: bool, android_keycode: int) -> bool:
        linux_code = self._ANDROID_TO_LINUX.get(android_keycode, android_keycode)
        fn = self._lib.nemu_input_event_key_down if down else self._lib.nemu_input_event_key_up
        with self._lock:
            ret = int(fn(self._handle, self._display_id, linux_code))
        return ret == 0

    def _key_tap(self, android_keycode: int) -> bool:
        if not self._key(True, android_keycode):
            return False
        wall_time.sleep(0.035)
        return self._key(False, android_keycode)

    def post_relative_move(self, dx: int, dy: int) -> MuMuIpcJob:
        del dx, dy
        return MuMuIpcJob(False)

    def post_scroll(self, dx: int, dy: int) -> MuMuIpcJob:
        del dx, dy
        return MuMuIpcJob(False)

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            self._connected = False
            if self._handle:
                try:
                    self._lib.nemu_disconnect(self._handle)
                except Exception:
                    pass
                self._handle = 0

    def __del__(self):
        try:
            self.close()
        except Exception:
            pass
