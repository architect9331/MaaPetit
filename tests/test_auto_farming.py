"""Offline regression tests for Phase 2 `auto_farming` and shared `farming_grid`."""
from __future__ import annotations

import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch

try:
    from tests._support import ROOT, ensure_runtime_stubs
except ImportError:
    from _support import ROOT, ensure_runtime_stubs

ensure_runtime_stubs()
from action import auto_farming as af_mod  # noqa: E402
import farming_grid as fg_mod  # noqa: E402
from food_vision import FoodStatus  # noqa: E402


class _FakeAdapter:
    def __init__(self):
        self.holds: list[tuple[str, float]] = []
        self.mouse_clicks: list[tuple[int, float]] = []
        self.mouse_downs: list[int] = []
        self.released_mouse: list[int] = []
        self.waits: list[float] = []
        self.buttons: set[int] = set()
        self.release_all_calls = 0

    def check(self):
        pass

    def release(self):
        self.release_all_calls += 1
        self.buttons.clear()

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


class TestFarmingGridCornersAndParams(unittest.TestCase):
    def test_serpentine_starts_cleanly_from_every_corner(self) -> None:
        all_tiles = {(r, c) for r in range(2) for c in range(3)}
        for sr in (0, 1):
            for sc in (0, 2):
                plan = fg_mod.build_serpentine_plan(2, 3, start_row=sr, start_col=sc)
                coords = [(s.row, s.col) for s in plan]
                self.assertEqual(coords[0], (sr, sc))
                self.assertEqual(plan[0].move_key, None)
                self.assertEqual(set(coords), all_tiles)
                self.assertEqual(len(coords), 6)
                # Every adjacent step moves by Manhattan distance 1.
                for a, b in zip(coords, coords[1:]):
                    self.assertEqual(abs(a[0] - b[0]) + abs(a[1] - b[1]), 1)

    def test_parse_farming_params_and_enabled_stages(self) -> None:
        dp = af_mod.parse_farming_params(None)
        self.assertEqual(af_mod.enabled_stages(dp), ["harvest"])
        self.assertEqual((dp.rows, dp.cols, dp.harvest_mode, dp.sow_input), (5, 5, "smart_interact", "mouse_left"))
        self.assertEqual(dp.stage_switch_wait_s, 4.0)

        cp = af_mod.parse_farming_params({
            "rows": 30,
            "cols": 0,
            "harvest": True,
            "till": True,
            "sow": True,
            "water": True,
            "harvest_mode": "ALWAYS_INTERACT",
            "sow_input": "INTERACT",
            "stage_switch_wait_s": 99,
            "auto_eat": False,
        })
        self.assertEqual((cp.rows, cp.cols), (12, 1))
        self.assertEqual(af_mod.enabled_stages(cp), ["harvest", "till", "sow", "water"])
        self.assertEqual(cp.harvest_mode, "always_interact")
        self.assertEqual(cp.sow_input, "interact")
        self.assertEqual(cp.stage_switch_wait_s, 15.0)
        self.assertFalse(cp.auto_eat)


class TestAutoFarmingActionLoop(unittest.TestCase):
    def _run_action(
        self,
        params: dict,
        *,
        pickup_seq: list[bool] | None = None,
        statuses: list[FoodStatus] | None = None,
        ocr_hits: list[str | None] | None = None,
        saw_hidden_seq: list[bool] | None = None,
        eat_results: list[tuple[bool, int, object]] | None = None,
        stop_on_sleep_count: int | None = None,
    ):
        adapter = _FakeAdapter()
        logs: list[str] = []
        pressed: list[str] = []
        sleeps: list[float] = []
        rois: list[object] = []
        metrics: dict = {}

        p_iter = iter(pickup_seq or [])
        s_iter = iter(statuses or [])
        last_st = FoodStatus(hud_visible=True, hunger_zero=False, food_configured=True)
        o_iter = iter(ocr_hits or [])
        h_iter = iter(saw_hidden_seq or [])
        e_iter = iter(eat_results or [(True, 1, "post_eat")])

        class _FakeRuntime:
            def __init__(self, _ctx):
                self.stopped = False

            def _foreground_input(self):
                return adapter

            def capture(self):
                return "frame"

            def sleep(self, sec):
                sleeps.append(round(float(sec), 3))
                if stop_on_sleep_count is not None and len(sleeps) >= stop_on_sleep_count:
                    self.stopped = True

            def press_key(self, key, post_delay=0.0):
                pressed.append(str(key))

            def find_text(self, texts, roi=None, frame=None):
                rois.append(roi)
                hit = next(o_iter, None)
                if hit is not None and any(kw in hit for kw in texts):
                    return SimpleNamespace(text=hit)
                return None

            def log(self, msg, **kw):
                logs.append(msg)

        class _FakeToolVision:
            def __init__(self, spec):
                self.spec = spec
                self.tool_tab_ready = True
                self.action_ready = False

            def is_tool_visible(self, _f):
                return True

            def wait_for_tool_idle(self, _rt, **_kw):
                return (True, next(h_iter, True), "post_frame")

        class _FakeFoodVision:
            ready = True

            def inspect(self, _f):
                nonlocal last_st
                nxt = next(s_iter, None)
                if nxt is not None:
                    last_st = nxt
                return last_st

        class _FakeDialogue:
            def detect(self, _f):
                return None

        class _FakePickup:
            def __init__(self, **_kw):
                pass

            def detect(self, _f, runtime=None):
                return SimpleNamespace(text="收获") if next(p_iter, False) else None

        argv = SimpleNamespace(
            node_name="MaaPetit_AutoFarming",
            custom_action_param=json.dumps(params),
        )
        raw_run = getattr(af_mod.AutoFarmingAction.run, "__wrapped__", af_mod.AutoFarmingAction.run)
        with (
            patch.object(af_mod, "Runtime", _FakeRuntime),
            patch.object(af_mod, "ToolVision", _FakeToolVision),
            patch.object(af_mod, "FoodVision", _FakeFoodVision),
            patch.object(af_mod, "DialogueDetector", _FakeDialogue),
            patch.object(af_mod, "PickupDetector", _FakePickup),
            patch.object(af_mod, "perform_safe_eat", side_effect=lambda *_a, **_kw: next(e_iter)),
            patch("telemetry.record_task_metrics", side_effect=lambda **kw: metrics.update(kw)),
        ):
            ok = raw_run(af_mod.AutoFarmingAction(), object(), argv)
        return ok, adapter, pressed, sleeps, rois, logs, metrics

    def test_no_stages_enabled_exits_false_without_moving(self) -> None:
        ok, adapter, pressed, _, _, logs, _ = self._run_action({
            "harvest": False,
            "till": False,
            "sow": False,
            "water": False,
        })
        self.assertFalse(ok)
        self.assertEqual(adapter.holds, [])
        self.assertEqual(pressed, [])
        self.assertTrue(any("未启用任何种菜阶段" in m for m in logs))

    def test_smart_harvest_skips_unripe_and_double_taps_multi_drop(self) -> None:
        # 2x2: tile(0,0) has 2 drops, (0,1) unripe, (1,1) 1 drop, (1,0) unripe.
        ok, adapter, pressed, _, rois, _, metrics = self._run_action(
            {"rows": 2, "cols": 2, "harvest": True, "harvest_mode": "smart_interact"},
            pickup_seq=[True, True, False, True, False, False],
        )
        self.assertTrue(ok)
        self.assertEqual([k for k, _ in adapter.holds], ["right", "forward", "left"])
        self.assertEqual(pressed, ["interact", "interact", "interact"])
        self.assertEqual(metrics["harvested"], 2)
        self.assertTrue(all(r == fg_mod.CENTER_TOAST_ROI for r in rois))

    def test_harvest_bag_full_toast_stops_safely(self) -> None:
        ok, _, pressed, _, rois, logs, metrics = self._run_action(
            {"rows": 1, "cols": 3, "harvest": True, "harvest_mode": "always_interact"},
            ocr_hits=["背包已满"],
        )
        self.assertTrue(ok)
        self.assertEqual(pressed, ["interact"])
        self.assertEqual(rois, [fg_mod.CENTER_TOAST_ROI])
        self.assertEqual(metrics["stop_reason"], "bag_full")
        self.assertTrue(any("背包已满" in m for m in logs))

    def test_four_stage_chaining_reverses_corners_and_pauses_between_uncalibrated_stages(self) -> None:
        ok, adapter, pressed, _, _, _, metrics = self._run_action({
            "rows": 2,
            "cols": 2,
            "harvest": True,
            "harvest_mode": "always_interact",
            "till": True,
            "sow": True,
            "sow_input": "interact",
            "water": True,
            "step_hold_s": 0.30,
            "stage_switch_wait_s": 0.5,
        })
        self.assertTrue(ok)
        # Harvest: (0,0)->(0,1)->(1,1)->(1,0)  [right, forward, left]
        # Till:    (1,0)->(1,1)->(0,1)->(0,0)  [right, backward, left]
        # Sow:     (0,0)->(0,1)->(1,1)->(1,0)  [right, forward, left]
        # Water:   (1,0)->(1,1)->(0,1)->(0,0)  [right, backward, left]
        self.assertEqual(
            [k for k, _ in adapter.holds],
            [
                "right", "forward", "left",
                "right", "backward", "left",
                "right", "forward", "left",
                "right", "backward", "left",
            ],
        )
        self.assertEqual(metrics["harvested"], 4)
        self.assertEqual(metrics["tilled"], 4)
        self.assertEqual(metrics["sowed"], 4)
        self.assertEqual(metrics["watered"], 4)
        self.assertEqual(metrics["manual_wait_stages"], 3)  # till, sow, water (not harvest)
        self.assertEqual(len(adapter.mouse_clicks), 8)     # 4 till + 4 water
        self.assertEqual(len(pressed), 8)                  # 4 harvest + 4 sow(interact)
        self.assertEqual(adapter.release_all_calls, 1)

    def test_single_stage_till_has_zero_switch_wait_and_retries_low_stamina(self) -> None:
        normal = FoodStatus(hud_visible=True, hunger_zero=False, food_configured=True)
        toast = FoodStatus(hud_visible=True, hunger_zero=False, food_configured=True, low_stamina_toast=True)
        ok, adapter, _, _, _, _, metrics = self._run_action(
            {"rows": 1, "cols": 1, "harvest": False, "till": True, "stage_switch_wait_s": 8.0},
            statuses=[normal, toast, toast, normal, normal, normal],
            eat_results=[(True, 1, "after_eat")],
        )
        self.assertTrue(ok)
        self.assertEqual(metrics["manual_wait_stages"], 0)
        self.assertEqual(metrics["eats"], 1)
        self.assertEqual(metrics["retries"], 1)
        self.assertEqual(metrics["tilled"], 1)
        self.assertEqual(len(adapter.mouse_clicks), 2)

    def test_sow_seed_empty_toast_stops_safely(self) -> None:
        ok, adapter, _, _, rois, logs, metrics = self._run_action(
            {"rows": 1, "cols": 3, "harvest": False, "sow": True, "sow_input": "mouse_left"},
            saw_hidden_seq=[False],
            ocr_hits=["种子不足"],
        )
        self.assertTrue(ok)
        self.assertEqual(len(adapter.mouse_clicks), 1)
        self.assertEqual(rois, [fg_mod.CENTER_TOAST_ROI])
        self.assertEqual(metrics["stop_reason"], "seed_empty")
        self.assertTrue(any("种子不足" in m for m in logs))

    def test_stop_interrupts_stage_switch_wait_cleanly(self) -> None:
        ok, adapter, _, sleeps, _, _, metrics = self._run_action(
            {
                "rows": 1,
                "cols": 1,
                "harvest": True,
                "harvest_mode": "always_interact",
                "till": True,
                "stage_switch_wait_s": 10.0,
            },
            stop_on_sleep_count=2,
        )
        self.assertFalse(ok)
        self.assertEqual(metrics["stop_reason"], "stopped")
        self.assertEqual(len(sleeps), 2)  # interrupted well before 10s (40 x 0.25s slices)
        self.assertEqual(adapter.release_all_calls, 1)


class TestAutoFarmingConfigWiring(unittest.TestCase):
    def test_farming_task_and_registration_free_grid_module(self) -> None:
        farming = json.loads((ROOT / "tasks" / "Farming.json").read_text(encoding="utf-8-sig"))
        tasks = {t["name"]: t for t in farming["task"]}
        self.assertIn("auto_farming", tasks)
        tdef = tasks["auto_farming"]
        self.assertEqual(tdef["entry"], "MaaPetit_AutoFarming")
        self.assertEqual(tdef["group"], ["farming"])
        for opt_name in tdef["option"]:
            self.assertIn(opt_name, farming["option"])

        common = json.loads((ROOT / "resource" / "pipeline" / "common.json").read_text(encoding="utf-8-sig"))
        self.assertIn("MaaPetit_AutoFarming", common)
        self.assertEqual(common["MaaPetit_AutoFarming"]["custom_action"], "maapetit.auto_farming")

        main_src = (ROOT / "agent" / "main.py").read_text(encoding="utf-8")
        self.assertIn("import agent.action.auto_farming", main_src)

        import ast

        grid_tree = ast.parse((ROOT / "agent" / "farming_grid.py").read_text(encoding="utf-8"))
        for node in ast.walk(grid_tree):
            if isinstance(node, ast.ImportFrom):
                self.assertNotEqual(node.module, "registration")
            elif isinstance(node, ast.ClassDef):
                for dec in node.decorator_list:
                    self.assertNotIn("agent_action", ast.dump(dec))


if __name__ == "__main__":
    unittest.main()
