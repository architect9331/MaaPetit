from __future__ import annotations

from pathlib import Path
import sys
import unittest
from types import SimpleNamespace

SRC = Path(__file__).resolve().parents[1] / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from maapetit.agent.navigation.android_control import (  # noqa: E402
    AndroidControlSession,
    AndroidTouchLayout,
    android_platform_mode,
    load_android_touch_layout,
    scale_to_reference,
)
from maapetit.agent.navigation.mumu_android import MuMuAndroidForegroundInput  # noqa: E402


class _FakeAdapter:
    platform_mode = "mumu_adb"

    def __init__(self):
        self.released = 0
        self.swipes = []
        self.buttons = []

    def release(self):
        self.released += 1

    def swipe_window_pos(self, begin, end, **kwargs):
        self.swipes.append((begin, end, kwargs))
        return True

    def mouse_down(self, button=0):
        self.buttons.append(("down", button))

    def mouse_up(self, button=0):
        self.buttons.append(("up", button))

    def release_mouse(self, button=0):
        self.buttons.append(("release", button))

    def click_mouse(self, button=0, seconds=0.05):
        self.buttons.append(("click", button, seconds))
        return True

    def aim_drag(self, dx, dy):
        self.buttons.append(("aim_drag", dx, dy))


class _FakeRuntime:
    def __init__(self):
        self.adapter = _FakeAdapter()
        self.clicks = []
        self.keys = []

    def _foreground_input(self):
        return self.adapter

    def click(self, x, y, *, post_delay=0.45):
        self.clicks.append((x, y, post_delay))
        return True

    def press_key(self, name, *, post_delay=0.0):
        self.keys.append((name, post_delay))
        return True

    def capture(self, *, stop_on_bad_frame=True):
        return ("frame", stop_on_bad_frame)


class AndroidControlFoundationTests(unittest.TestCase):
    def test_reference_scale_from_1080p(self):
        self.assertEqual(scale_to_reference(960, 540, 1920, 1080), (640, 360))
        with self.assertRaises(ValueError):
            scale_to_reference(1, 1, 0, 1080)

    def test_layout_override_and_validation(self):
        import json
        path = SRC.parent / "tests" / "_layout_test_tmp.json"
        try:
            path.write_text(
                json.dumps({
                    "interact_button": [100, 200],
                    "joystick_radius": 120,
                    "key_targets": {"backpack": [1208, 50]},
                }),
                encoding="utf-8",
            )
            layout = load_android_touch_layout(path)
            self.assertEqual(layout.interact_button, (100, 200))
            self.assertEqual(layout.joystick_radius, 120)
            self.assertEqual(layout.key_targets["backpack"], (1208, 50))
            # A partial override merges over the verified defaults rather than
            # replacing the whole key_targets table.
            self.assertEqual(layout.key_targets["events"], (800, 50))
            self.assertEqual(layout.key_targets["phone"], (61, 49))
            self.assertEqual(layout.action_button, AndroidTouchLayout().action_button)
            ad = object.__new__(MuMuAndroidForegroundInput)
            ad.touch_layout = layout
            self.assertEqual(ad._screen_target("backpack"), (1208, 50))
            self.assertEqual(ad._screen_target("tool_ring"), layout.tool_ring_button)
            self.assertTrue(ad._has_screen_target("backpack"))
            path.write_text('{"unknown_key": 1}', encoding="utf-8")
            with self.assertRaises(ValueError):
                load_android_touch_layout(path)
            path.write_text('{"interact_button": [9999, 1]}', encoding="utf-8")
            with self.assertRaises(ValueError):
                load_android_touch_layout(path)
        finally:
            path.unlink(missing_ok=True)

    def test_verified_hud_defaults(self):
        targets = AndroidTouchLayout().key_targets
        self.assertEqual(targets["backpack"], (1212, 55))
        self.assertEqual(targets["events"], (800, 50))
        self.assertEqual(targets["star_bay"], (970, 50))
        self.assertEqual(targets["gacha"], (879, 49))
        self.assertEqual(targets["footprints"], (1032, 51))
        self.assertEqual(targets["phone"], (61, 49))
        self.assertEqual(targets["camera"], (125, 659))
        self.assertEqual(targets["emote"], targets["action_wheel"])

    def test_android_main_hud_topbar_is_not_phone_open(self):
        from maapetit.agent.daily.ui import GameUI, PHONE_APPS_ROI

        topbar = [SimpleNamespace(text=t) for t in ("活动中心", "星湾", "络米足迹", "星球建设")]

        class MainHudRuntime:
            def ocr(self, *, frame=None, roi=None):
                # The top bar is outside the phone-overlay ROI.
                return [] if tuple(roi) == tuple(PHONE_APPS_ROI) else topbar

        class PhoneRuntime:
            def ocr(self, *, frame=None, roi=None):
                return [SimpleNamespace(text=t) for t in ("活动中心", "星湾", "小街角", "星订单")]

        self.assertFalse(GameUI(MainHudRuntime()).is_phone_open())
        self.assertTrue(GameUI(PhoneRuntime()).is_phone_open())

    def test_android_platform_detection_and_facade(self):
        runtime = _FakeRuntime()
        self.assertTrue(android_platform_mode(runtime))
        with AndroidControlSession.from_runtime(runtime) as control:
            self.assertEqual(control.capture(), ("frame", True))
            self.assertTrue(control.tap(640.2, 360.8))
            self.assertTrue(control.press_key("interact", post_delay=0.1))
            self.assertTrue(control.swipe((600, 360), (700, 360)))
            control.pointer_down(0)
            control.aim_drag(12, -8)
            control.pointer_up(0)
            control.click_pointer(0, seconds=0.08)
            self.assertEqual(runtime.clicks[-1][:2], (640, 361))
            self.assertEqual(runtime.keys[-1], ("interact", 0.1))
            self.assertEqual(runtime.adapter.buttons[:3], [("down", 0), ("aim_drag", 12, -8), ("up", 0)])
        self.assertEqual(runtime.adapter.released, 1)

    def test_non_android_runtime_returns_none(self):
        class DesktopAdapter:
            platform_mode = "win32"
            def release(self):
                pass
        class DesktopRuntime(_FakeRuntime):
            def _foreground_input(self):
                return DesktopAdapter()
        self.assertIsNone(AndroidControlSession.from_runtime(DesktopRuntime()))

    def test_release_also_lifts_continuous_aim_joystick(self):
        touched = []
        class Job:
            def wait(self):
                return self
        class Ctl:
            def post_touch_up(self, contact):
                touched.append(contact)
                return Job()
        obj = object.__new__(MuMuAndroidForegroundInput)
        obj.controller = Ctl()
        obj.stopped = lambda: False
        obj.held = set()
        obj.buttons = set()
        obj._move_held = set()
        obj._joystick_active = True
        obj.release()
        self.assertIn(1, touched)
        self.assertFalse(obj._joystick_active)


if __name__ == "__main__":
    unittest.main()
