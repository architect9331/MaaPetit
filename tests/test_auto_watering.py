"""Offline regression tests for shared `tool_vision` and Phase 1 `auto_watering`."""
from __future__ import annotations

import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np

try:
    from tests._support import ROOT, ensure_runtime_stubs
except ImportError:
    from _support import ROOT, ensure_runtime_stubs

ensure_runtime_stubs()
from action import auto_watering as aw_mod  # noqa: E402
from food_vision import FoodStatus  # noqa: E402
from game_keys import Binding  # noqa: E402
import tool_vision as tv_mod  # noqa: E402


class _FakeJob:
    def __init__(self, ok: bool = True):
        self.succeeded = ok

    def wait(self):
        return self


class _FakeController:
    def __init__(self):
        self.downs: list[int] = []
        self.clicks: list[int] = []
        self.moves: list[tuple[int, int]] = []

    def post_key_down(self, vk: int):
        self.downs.append(vk)
        return _FakeJob(True)

    def post_click_key(self, vk: int):
        self.clicks.append(vk)
        return _FakeJob(True)

    def post_move(self, x: int, y: int):
        self.moves.append((x, y))
        return _FakeJob(True)


class _FakeAdapter:
    def __init__(self, controller: _FakeController | None = None):
        self.controller = controller or _FakeController()
        self.held: set[int] = set()
        self.buttons: set[int] = set()
        self.released_keys: list[int] = []
        self.released_mouse: list[int] = []
        self.holds: list[tuple[str, float]] = []
        self.mouse_clicks: list[tuple[int, float]] = []
        self.mouse_downs: list[int] = []
        self.waits: list[float] = []
        self.release_all_calls = 0

    def check(self):
        pass

    def release(self):
        self.release_all_calls += 1
        self.held.clear()
        self.buttons.clear()

    def release_key(self, vk: int):
        self.held.discard(vk)
        self.released_keys.append(vk)

    def hold(self, key: str, seconds: float):
        self.holds.append((key, round(float(seconds), 4)))

    def click_mouse(self, button: int, seconds: float = 0.05):
        self.mouse_clicks.append((button, round(float(seconds), 4)))
        return True

    def mouse_down(self, button: int = 0):
        self.buttons.add(button)
        self.mouse_downs.append(button)

    def release_mouse(self, button: int):
        self.buttons.discard(button)
        self.released_mouse.append(button)

    def wait(self, seconds: float, *, restore: bool = True):
        self.waits.append(round(float(seconds), 4))


class TestSerpentinePlanAndParams(unittest.TestCase):
    def test_single_tile_plan(self) -> None:
        plan = aw_mod.build_serpentine_plan(1, 1)
        self.assertEqual(len(plan), 1)
        self.assertEqual((plan[0].pass_index, plan[0].row, plan[0].col, plan[0].move_key), (1, 0, 0, None))

    def test_serpentine_3x4_right_forward(self) -> None:
        plan = aw_mod.build_serpentine_plan(3, 4, first_direction="right", row_direction="forward")
        self.assertEqual(len(plan), 12)
        coords = [(s.row, s.col) for s in plan]
        self.assertEqual(
            coords,
            [
                (0, 0), (0, 1), (0, 2), (0, 3),
                (1, 3), (1, 2), (1, 1), (1, 0),
                (2, 0), (2, 1), (2, 2), (2, 3),
            ],
        )
        moves = [s.move_key for s in plan]
        self.assertEqual(
            moves,
            [
                None, "right", "right", "right",
                "forward", "left", "left", "left",
                "forward", "right", "right", "right",
            ],
        )

    def test_serpentine_two_passes_reverses_back_to_origin_without_deadheading(self) -> None:
        plan = aw_mod.build_serpentine_plan(2, 3, first_direction="left", row_direction="backward", passes=2)
        self.assertEqual(len(plan), 12)
        p1 = [(s.row, s.col) for s in plan if s.pass_index == 1]
        p2 = [(s.row, s.col) for s in plan if s.pass_index == 2]
        self.assertEqual(p1, [(0, 0), (0, 1), (0, 2), (1, 2), (1, 1), (1, 0)])
        # Pass 2 starts right where Pass 1 ended and walks cleanly back to (0, 0).
        self.assertEqual(p2[0], p1[-1])
        self.assertEqual(p2[-1], (0, 0))
        self.assertEqual(set(p2), set(p1))
        self.assertEqual(
            [s.move_key for s in plan[6:]],
            [None, "left", "left", "forward", "right", "right"],
        )

    def test_parse_watering_params_defaults_and_clamping(self) -> None:
        default_p = aw_mod.parse_watering_params(None)
        self.assertEqual((default_p.rows, default_p.cols, default_p.passes), (5, 5, 1))
        self.assertEqual(default_p.water_hold_s, 0.08)
        self.assertEqual(default_p.row_step_s, default_p.step_hold_s)
        self.assertTrue(default_p.auto_eat)

        custom_p = aw_mod.parse_watering_params({
            "rows": 99,
            "cols": -2,
            "first_direction": "LEFT",
            "row_direction": "backward",
            "water_mode": "charge_long",
            "step_hold_s": 0.45,
            "row_step_s": 0.60,
            "passes": 10,
            "auto_eat": False,
        })
        self.assertEqual((custom_p.rows, custom_p.cols, custom_p.passes), (12, 1, 5))
        self.assertEqual(custom_p.first_direction, "left")
        self.assertEqual(custom_p.row_direction, "backward")
        self.assertEqual(custom_p.water_hold_s, 0.95)
        self.assertEqual((custom_p.step_hold_s, custom_p.row_step_s), (0.45, 0.60))
        self.assertFalse(custom_p.auto_eat)

        override_p = aw_mod.parse_watering_params({"water_mode": "tap", "water_hold_s": 1.35})
        self.assertEqual(override_p.water_hold_s, 1.35)


class TestToolVisionAndSwitching(unittest.TestCase):
    def test_uncalibrated_tool_falls_back_to_manual_mode_honestly(self) -> None:
        self.assertIsNone(tv_mod.WATERING_CAN_SPEC.default_wheel_xy)
        vision = tv_mod.ToolVision(tv_mod.WATERING_CAN_SPEC)
        self.assertFalse(vision.action_ready)

        logs: list[str] = []
        rt = SimpleNamespace(stopped=False, capture=lambda: "frame0", log=lambda m, **kw: logs.append(m))
        res = tv_mod.ensure_tool_equipped(rt, _FakeAdapter(), vision, allow_uncalibrated_manual=True)
        self.assertTrue(res.ok)
        self.assertEqual(res.status, "manual_uncalibrated")
        self.assertTrue(any("水壶" in m for m in logs))

        strict_res = tv_mod.ensure_tool_equipped(rt, _FakeAdapter(), vision, allow_uncalibrated_manual=False)
        self.assertFalse(strict_res.ok)
        self.assertEqual(strict_res.status, "failed")

    def test_ensure_tool_equipped_uses_custom_key_and_releases_on_retry_without_esc(self) -> None:
        custom_vk = ord("Q")
        ctrl = _FakeController()
        adapter = _FakeAdapter(ctrl)
        pressed_keys: list[int] = []
        badge_hits = iter([True, True, True])
        equip_checks = iter([False, True])

        class _Rt:
            stopped = False
            controller = ctrl
            game_keys = SimpleNamespace(get=lambda name: Binding("key", custom_vk))

            def capture(self):
                return "img"

            def sleep(self, _s):
                pass

            def press_key(self, k, post_delay=0.0):
                pressed_keys.append(k)

            def find_text(self, texts, roi=None, frame=None):
                if "工具焕新" in texts:
                    return SimpleNamespace(text="工具焕新") if next(badge_hits, False) else None
                if "水壶" in texts:
                    return SimpleNamespace(text="水壶", box=(700, 260, 40, 20))
                return None

            def click(self, x, y, post_delay=0.0):
                return True

            def log(self, msg, **kw):
                pass

        vision = SimpleNamespace(
            spec=tv_mod.WATERING_CAN_SPEC,
            action_ready=True,
            tool_tab_ready=True,
            is_equipped=lambda _f: next(equip_checks, True),
            is_active=lambda _f: False,
            is_tool_visible=lambda _f: True,
            find_wheel_slot=lambda _f: None,
            is_wheel_slot_highlighted=lambda _f, _xy: True,
        )
        with patch("navigation.controller.relative_camera", return_value=True):
            res = tv_mod.ensure_tool_equipped(_Rt(), adapter, vision, max_attempts=2)
        self.assertTrue(res.ok)
        self.assertEqual(res.status, "switched")
        self.assertEqual(ctrl.downs, [custom_vk])
        self.assertEqual(adapter.released_keys, [custom_vk])
        self.assertNotIn(27, pressed_keys)
        self.assertFalse(adapter.held)

    def test_retry_never_presses_esc_when_tab_hud_visible(self) -> None:
        ctrl = _FakeController()
        adapter = _FakeAdapter(ctrl)
        pressed_keys: list[int] = []

        class _Rt:
            stopped = False
            controller = ctrl

            def capture(self):
                return "img"

            def sleep(self, _s):
                pass

            def press_key(self, k, post_delay=0.0):
                pressed_keys.append(k)

            def find_text(self, texts, roi=None, frame=None):
                return None

            def log(self, msg, **kw):
                pass

        vision = SimpleNamespace(
            spec=tv_mod.WATERING_CAN_SPEC,
            action_ready=True,
            tool_tab_ready=True,
            is_equipped=lambda _f: False,
            is_active=lambda _f: False,
            is_tool_visible=lambda _f: True,
            find_wheel_slot=lambda _f: None,
            is_wheel_slot_highlighted=lambda _f, _xy: False,
        )
        res = tv_mod.ensure_tool_equipped(_Rt(), adapter, vision, max_attempts=2)
        self.assertFalse(res.ok)
        self.assertEqual(res.status, "failed")
        self.assertEqual(pressed_keys, [])
        self.assertFalse(adapter.held)

    def test_real_opencv_white_silhouette_matches_idle_and_shifted_active_slots(self) -> None:
        if not hasattr(tv_mod.cv2, "cvtColor"):
            self.skipTest("requires real OpenCV runtime")
        rod_spec = tv_mod.ToolSpec(
            key="fishing_rod",
            display_name="钓竿",
            action_template="fishing/rod_action_icon.png",
            wheel_template="fishing/wheel_rod_icon.png",
            label_keywords=("钓竿", "鱼竿"),
        )
        vision = tv_mod.ToolVision(rod_spec)
        if not vision.action_ready or vision._action_mask is None:
            self.skipTest("rod action template missing")

        mask = vision._action_mask
        th, tw = mask.shape[:2]
        idle = np.zeros((720, 1280, 3), dtype=np.uint8)
        idle[648 : 648 + th, 1133 : 1133 + tw][mask > 0] = (248, 248, 248)
        self.assertTrue(vision.is_equipped(idle))
        self.assertFalse(vision.is_active(idle))

        active = np.zeros((720, 1280, 3), dtype=np.uint8)
        active[648 : 648 + th, 1203 : 1203 + tw][mask > 0] = (248, 248, 248)
        self.assertFalse(vision.is_equipped(active))
        self.assertTrue(vision.is_active(active))


class TestAutoWateringActionLoop(unittest.TestCase):
    def _run_action(
        self,
        params: dict,
        *,
        statuses: list[FoodStatus] | None = None,
        ocr_hits: list[str | None] | None = None,
        saw_hidden_seq: list[bool] | None = None,
        eat_results: list[tuple[bool, int, object]] | None = None,
        stop_after_waters: int | None = None,
    ):
        adapter = _FakeAdapter()
        logs: list[str] = []
        find_text_rois: list[object] = []
        st_iter = iter(statuses or [])
        last_st = FoodStatus(hud_visible=True, hunger_zero=False, food_configured=True)
        ocr_iter = iter(ocr_hits or [])
        hid_iter = iter(saw_hidden_seq or [])
        eat_iter = iter(eat_results or [(True, 1, "post_eat")])
        metrics_captured: dict = {}

        class _FakeRuntime:
            def __init__(self, _ctx):
                self.stopped = False
                self.water_count = 0

            def _foreground_input(self):
                return adapter

            def capture(self):
                return "frame"

            def sleep(self, _s):
                pass

            def press_key(self, _k, post_delay=0.0):
                pass

            def find_text(self, texts, roi=None, frame=None):
                find_text_rois.append(roi)
                hit = next(ocr_iter, None)
                if hit is not None and any(kw in hit for kw in texts):
                    return SimpleNamespace(text=hit)
                return None

            def log(self, msg, **kw):
                logs.append(msg)

        rt_holder: list[_FakeRuntime] = []
        orig_click = adapter.click_mouse

        def _counting_click(btn, seconds=0.05):
            r = orig_click(btn, seconds=seconds)
            if rt_holder:
                rt_holder[0].water_count += 1
                if stop_after_waters is not None and rt_holder[0].water_count >= stop_after_waters:
                    rt_holder[0].stopped = True
            return r

        adapter.click_mouse = _counting_click

        def _make_rt(ctx):
            inst = _FakeRuntime(ctx)
            rt_holder.append(inst)
            return inst

        class _FakeToolVision:
            def __init__(self, spec):
                self.spec = spec
                self.tool_tab_ready = True
                self.action_ready = False

            def is_tool_visible(self, _f):
                return True

            def wait_for_tool_idle(self, _rt, **_kw):
                return (True, next(hid_iter, True), "post_frame")

        class _FakeFoodVision:
            ready = True

            def inspect(self, _f):
                nonlocal last_st
                nxt = next(st_iter, None)
                if nxt is not None:
                    last_st = nxt
                return last_st

        class _FakeDialogue:
            def detect(self, _f):
                return None

        argv = SimpleNamespace(
            node_name="MaaPetit_AutoWatering",
            custom_action_param=json.dumps(params),
        )
        raw_run = getattr(aw_mod.AutoWateringAction.run, "__wrapped__", aw_mod.AutoWateringAction.run)
        with (
            patch.object(aw_mod, "Runtime", side_effect=_make_rt),
            patch.object(aw_mod, "ToolVision", _FakeToolVision),
            patch.object(aw_mod, "FoodVision", _FakeFoodVision),
            patch.object(aw_mod, "DialogueDetector", _FakeDialogue),
            patch.object(aw_mod, "perform_safe_eat", side_effect=lambda *_a, **_kw: next(eat_iter)),
            patch("telemetry.record_task_metrics", side_effect=lambda **kw: metrics_captured.update(kw)),
        ):
            ok = raw_run(aw_mod.AutoWateringAction(), object(), argv)
        return ok, adapter, logs, find_text_rois, metrics_captured

    def test_2x2_serpentine_watering_happy_path_zero_ocr(self) -> None:
        ok, adapter, logs, rois, metrics = self._run_action({
            "rows": 2,
            "cols": 2,
            "first_direction": "right",
            "step_hold_s": 0.30,
            "water_mode": "tap",
        })
        self.assertTrue(ok)
        self.assertEqual(adapter.holds, [("right", 0.3), ("forward", 0.3), ("left", 0.3)])
        self.assertEqual(len(adapter.mouse_clicks), 4)
        self.assertEqual(rois, [])  # 0 OCR calls when every tile animates cleanly
        self.assertEqual(adapter.release_all_calls, 1)
        self.assertEqual(metrics["watered_tiles"], 4)
        self.assertEqual(metrics["stop_reason"], "completed")
        self.assertTrue(any("4/4 格" in m for m in logs))

    def test_charge_hold_over_one_second_uses_mouse_down_and_releases(self) -> None:
        ok, adapter, _, _, metrics = self._run_action({
            "rows": 1,
            "cols": 2,
            "water_hold_s": 1.25,
        })
        self.assertTrue(ok)
        self.assertEqual(adapter.mouse_clicks, [])
        self.assertEqual(adapter.mouse_downs, [0, 0])
        self.assertEqual(adapter.released_mouse, [0, 0])
        self.assertEqual(adapter.waits, [1.25, 1.25])
        self.assertEqual(metrics["watered_tiles"], 2)

    def test_post_water_low_stamina_toast_eats_and_retries_same_tile_once(self) -> None:
        normal = FoodStatus(hud_visible=True, hunger_zero=False, food_configured=True)
        toast = FoodStatus(hud_visible=True, hunger_zero=False, food_configured=True, low_stamina_toast=True)
        # Tile 0 pre: normal -> water -> post: toast -> eat (st_now=toast) -> settle check: normal
        # Tile 0 retry pre: normal -> water -> post: normal
        ok, adapter, _, rois, metrics = self._run_action(
            {"rows": 1, "cols": 1, "auto_eat": True},
            statuses=[normal, toast, toast, normal, normal, normal],
            eat_results=[(True, 1, "after_eat")],
        )
        self.assertTrue(ok)
        self.assertEqual(len(adapter.mouse_clicks), 2)  # original + 1 retry
        self.assertEqual(metrics["eats"], 1)
        self.assertEqual(metrics["retries"], 1)
        self.assertEqual(metrics["watered_tiles"], 1)
        self.assertTrue(all(r == aw_mod.CENTER_TOAST_ROI for r in rois))

    def test_unconfigured_food_stops_safely_without_watering(self) -> None:
        empty_zero = FoodStatus(hud_visible=True, hunger_zero=True, food_configured=False)
        ok, adapter, logs, _, metrics = self._run_action(
            {"rows": 2, "cols": 2, "auto_eat": True},
            statuses=[empty_zero, empty_zero],
        )
        self.assertTrue(ok)
        self.assertEqual(adapter.mouse_clicks, [])
        self.assertEqual(metrics["stop_reason"], "food_unconfigured")
        self.assertEqual(adapter.release_all_calls, 1)
        self.assertTrue(any("未配置食物" in m for m in logs))

    def test_tool_durability_toast_ocr_scoped_to_center_toast_roi_stops_safely(self) -> None:
        ok, adapter, logs, rois, metrics = self._run_action(
            {"rows": 1, "cols": 3},
            saw_hidden_seq=[False],  # no animation dip triggers anomaly OCR
            ocr_hits=["水壶损坏"],
        )
        self.assertTrue(ok)
        self.assertEqual(len(adapter.mouse_clicks), 1)
        self.assertEqual(rois, [aw_mod.CENTER_TOAST_ROI])
        self.assertEqual(metrics["stop_reason"], "tool_or_bag_toast")
        self.assertTrue(any("安全停止" in m for m in logs))

    def test_manual_stop_mid_grid_returns_false_and_releases_adapter(self) -> None:
        ok, adapter, _, _, metrics = self._run_action(
            {"rows": 2, "cols": 2},
            stop_after_waters=2,
        )
        self.assertFalse(ok)
        self.assertEqual(len(adapter.mouse_clicks), 2)
        self.assertEqual(metrics["stop_reason"], "stopped")
        self.assertEqual(adapter.release_all_calls, 1)


class TestFarmingConfigWiring(unittest.TestCase):
    def test_farming_task_pipeline_and_import_wired(self) -> None:
        interface = json.loads((ROOT / "interface.json").read_text(encoding="utf-8-sig"))
        self.assertIn("tasks/Farming.json", interface["import"])
        group_names = {g["name"] for g in interface.get("group", [])}
        self.assertIn("farming", group_names)

        farming = json.loads((ROOT / "tasks" / "Farming.json").read_text(encoding="utf-8-sig"))
        tasks = {t["name"]: t for t in farming["task"]}
        self.assertIn("auto_watering", tasks)
        task_def = tasks["auto_watering"]
        self.assertEqual(task_def["entry"], "MaaPetit_AutoWatering")
        for opt_name in task_def["option"]:
            self.assertIn(opt_name, farming["option"])

        common = json.loads((ROOT / "resource" / "pipeline" / "common.json").read_text(encoding="utf-8-sig"))
        self.assertIn("MaaPetit_AutoWatering", common)
        self.assertEqual(common["MaaPetit_AutoWatering"]["custom_action"], "maapetit.auto_watering")

        main_src = (ROOT / "agent" / "main.py").read_text(encoding="utf-8")
        self.assertIn("import agent.action.auto_watering", main_src)


if __name__ == "__main__":
    unittest.main()
