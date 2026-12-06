"""Offline regression tests for Phase 3 `auto_gathering` (chopping / shaking / mining)."""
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
from action import auto_gathering as ag_mod  # noqa: E402
from farming_grid import CENTER_TOAST_ROI  # noqa: E402
from food_vision import FoodStatus  # noqa: E402


class _FakeAdapter:
    def __init__(self):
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


class TestGatheringParams(unittest.TestCase):
    def test_chopping_and_mining_param_defaults_and_clamping(self) -> None:
        cp = ag_mod.parse_gathering_params(None, ag_mod.CHOPPING_PROFILE)
        self.assertEqual((cp.mode, cp.input_method, cp.max_swings, cp.max_idle_swings), ("chop", "mouse_left", 6, 3))
        self.assertTrue(cp.auto_pickup)
        self.assertFalse(cp.pickup_after_each)
        self.assertTrue(cp.auto_eat)

        sp = ag_mod.parse_gathering_params({"mode": "shake"}, ag_mod.CHOPPING_PROFILE)
        self.assertEqual((sp.mode, sp.input_method), ("shake", "interact"))

        # Mining rejects unknown/shake mode and clamps bounds cleanly.
        mp = ag_mod.parse_gathering_params(
            {"mode": "shake", "max_swings": 999, "swing_hold_s": 5.0, "max_idle_swings": -5},
            ag_mod.MINING_PROFILE,
        )
        self.assertEqual(mp.mode, "mine")
        self.assertEqual(mp.max_swings, 100)
        self.assertEqual(mp.swing_hold_s, 2.0)
        self.assertEqual(mp.max_idle_swings, 0)


class TestAutoGatheringLoop(unittest.TestCase):
    def _run(
        self,
        action_cls,
        params: dict,
        *,
        saw_hidden_seq: list[bool] | None = None,
        pickup_seq: list[bool] | None = None,
        statuses: list[FoodStatus] | None = None,
        ocr_hits: list[str | None] | None = None,
        eat_results: list[tuple[bool, int, object]] | None = None,
        stop_after_swings: int | None = None,
    ):
        adapter = _FakeAdapter()
        pressed: list[str] = []
        logs: list[str] = []
        rois: list[object] = []
        metrics: dict = {}
        equip_calls: list[str] = []

        h_iter = iter(saw_hidden_seq or [])
        p_iter = iter(pickup_seq or [])
        s_iter = iter(statuses or [])
        last_st = FoodStatus(hud_visible=True, hunger_zero=False, food_configured=True)
        o_iter = iter(ocr_hits or [])
        e_iter = iter(eat_results or [(True, 1, "post_eat")])

        class _FakeRuntime:
            def __init__(self, _ctx):
                self.stopped = False
                self.swings = 0

            def _foreground_input(self):
                return adapter

            def capture(self):
                return "frame"

            def sleep(self, _s):
                pass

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

        rt_holder: list[_FakeRuntime] = []
        orig_click = adapter.click_mouse

        def _counting_click(btn, seconds=0.05):
            r = orig_click(btn, seconds=seconds)
            if rt_holder:
                rt_holder[0].swings += 1
                if stop_after_swings is not None and rt_holder[0].swings >= stop_after_swings:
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
                return SimpleNamespace(text="拾取") if next(p_iter, False) else None

        orig_equip = ag_mod.ensure_tool_equipped

        def _track_equip(rt, ad, tv, **kw):
            equip_calls.append(tv.spec.key)
            return orig_equip(rt, ad, tv, **kw)

        argv = SimpleNamespace(
            node_name="MaaPetit_TestGathering",
            custom_action_param=json.dumps(params),
        )
        raw_run = getattr(action_cls.run, "__wrapped__", action_cls.run)
        with (
            patch.object(ag_mod, "Runtime", side_effect=_make_rt),
            patch.object(ag_mod, "ToolVision", _FakeToolVision),
            patch.object(ag_mod, "FoodVision", _FakeFoodVision),
            patch.object(ag_mod, "DialogueDetector", _FakeDialogue),
            patch.object(ag_mod, "PickupDetector", _FakePickup),
            patch.object(ag_mod, "ensure_tool_equipped", side_effect=_track_equip),
            patch.object(ag_mod, "perform_safe_eat", side_effect=lambda *_a, **_kw: next(e_iter)),
            patch("telemetry.record_task_metrics", side_effect=lambda **kw: metrics.update(kw)),
        ):
            ok = raw_run(action_cls(), object(), argv)
        return ok, adapter, pressed, rois, logs, metrics, equip_calls

    def test_chopping_happy_path_collects_drops_at_end(self) -> None:
        ok, adapter, pressed, rois, logs, metrics, equips = self._run(
            ag_mod.AutoChoppingAction,
            {"mode": "chop", "max_swings": 3, "auto_pickup": True},
            pickup_seq=[True, True, False],
        )
        self.assertTrue(ok)
        self.assertEqual(equips, ["axe"])
        self.assertEqual(len(adapter.mouse_clicks), 3)
        self.assertEqual(pressed, ["interact", "interact"])
        self.assertEqual(metrics["mode"], "auto_chopping")
        self.assertEqual(metrics["swings"], 3)
        self.assertEqual(metrics["pickups"], 2)
        self.assertEqual(metrics["stop_reason"], "completed")
        self.assertTrue(all(r == CENTER_TOAST_ROI for r in rois))
        self.assertEqual(adapter.release_all_calls, 1)
        self.assertTrue(any("3/3 次" in m for m in logs))

    def test_tree_shake_mode_skips_axe_equip_and_uses_interact(self) -> None:
        ok, adapter, pressed, _, _, metrics, equips = self._run(
            ag_mod.AutoChoppingAction,
            {"mode": "shake", "max_swings": 2, "auto_pickup": False},
        )
        self.assertTrue(ok)
        self.assertEqual(equips, [])
        self.assertEqual(adapter.mouse_clicks, [])
        self.assertEqual(pressed, ["interact", "interact"])
        self.assertEqual(metrics["sub_mode"], "shake")
        self.assertEqual(metrics["swings"], 2)

    def test_mining_charged_strike_uses_mouse_down_and_releases(self) -> None:
        ok, adapter, _, _, _, metrics, equips = self._run(
            ag_mod.AutoMiningAction,
            {"mode": "mine", "max_swings": 2, "swing_hold_s": 0.55, "auto_pickup": False},
        )
        self.assertTrue(ok)
        self.assertEqual(equips, ["pickaxe"])
        self.assertEqual(adapter.mouse_clicks, [])
        self.assertEqual(adapter.mouse_downs, [0, 0])
        self.assertEqual(adapter.released_mouse, [0, 0])
        self.assertEqual(adapter.waits, [0.55, 0.55])
        self.assertEqual(metrics["mode"], "auto_mining")

    def test_consecutive_no_animation_stops_early_and_sweeps_drops(self) -> None:
        ok, adapter, pressed, rois, _, metrics, _ = self._run(
            ag_mod.AutoMiningAction,
            {"max_swings": 10, "max_idle_swings": 2, "auto_pickup": True},
            saw_hidden_seq=[True, False, False, True],
            pickup_seq=[True, False],
        )
        self.assertTrue(ok)
        self.assertEqual(len(adapter.mouse_clicks), 3)  # 1 animated + 2 idle -> early stop
        self.assertEqual(pressed, ["interact"])         # end sweep still picks up drops
        self.assertEqual(metrics["stop_reason"], "no_animation_depleted")
        self.assertTrue(all(r == CENTER_TOAST_ROI for r in rois))

    def test_pickup_after_each_stops_on_bag_full(self) -> None:
        ok, adapter, pressed, rois, _, metrics, _ = self._run(
            ag_mod.AutoChoppingAction,
            {"max_swings": 5, "auto_pickup": True, "pickup_after_each": True},
            pickup_seq=[True, False],
            ocr_hits=["背包已满"],
        )
        self.assertTrue(ok)
        self.assertEqual(len(adapter.mouse_clicks), 1)
        self.assertEqual(pressed, ["interact"])
        self.assertEqual(rois, [CENTER_TOAST_ROI])
        self.assertEqual(metrics["stop_reason"], "bag_full")

    def test_low_stamina_toast_eats_and_retries_swing_once(self) -> None:
        normal = FoodStatus(hud_visible=True, hunger_zero=False, food_configured=True)
        toast = FoodStatus(hud_visible=True, hunger_zero=False, food_configured=True, low_stamina_toast=True)
        ok, adapter, _, rois, _, metrics, _ = self._run(
            ag_mod.AutoMiningAction,
            {"max_swings": 1, "auto_pickup": False, "auto_eat": True},
            statuses=[normal, toast, toast, normal, normal, normal],
            eat_results=[(True, 1, "after_eat")],
        )
        self.assertTrue(ok)
        self.assertEqual(len(adapter.mouse_clicks), 2)
        self.assertEqual(metrics["eats"], 1)
        self.assertEqual(metrics["retries"], 1)
        self.assertEqual(metrics["swings"], 1)
        self.assertTrue(all(r == CENTER_TOAST_ROI for r in rois))

    def test_tool_broken_toast_scoped_to_center_toast_roi_stops_and_sweeps(self) -> None:
        ok, adapter, pressed, rois, logs, metrics, _ = self._run(
            ag_mod.AutoChoppingAction,
            {"max_swings": 6, "auto_pickup": True},
            saw_hidden_seq=[False],
            ocr_hits=["斧头损坏"],
            pickup_seq=[True, False],
        )
        self.assertTrue(ok)
        self.assertEqual(len(adapter.mouse_clicks), 1)
        self.assertEqual(pressed, ["interact"])
        self.assertTrue(all(r == CENTER_TOAST_ROI for r in rois))
        self.assertEqual(metrics["stop_reason"], "target_or_tool_toast")
        self.assertTrue(any("安全停止" in m for m in logs))

    def test_manual_stop_returns_false_and_releases_adapter(self) -> None:
        ok, adapter, _, _, _, metrics, _ = self._run(
            ag_mod.AutoMiningAction,
            {"max_swings": 6, "auto_pickup": True},
            stop_after_swings=2,
        )
        self.assertFalse(ok)
        self.assertEqual(len(adapter.mouse_clicks), 2)
        self.assertEqual(metrics["stop_reason"], "stopped")
        self.assertEqual(adapter.release_all_calls, 1)


class TestGatheringConfigWiring(unittest.TestCase):
    def test_gathering_tasks_pipeline_and_imports_wired(self) -> None:
        interface = json.loads((ROOT / "interface.json").read_text(encoding="utf-8-sig"))
        self.assertIn("tasks/Gathering.json", interface["import"])

        gathering = json.loads((ROOT / "tasks" / "Gathering.json").read_text(encoding="utf-8-sig"))
        tasks = {t["name"]: t for t in gathering["task"]}
        common = json.loads((ROOT / "resource" / "pipeline" / "common.json").read_text(encoding="utf-8-sig"))
        for tname, entry, action_id in (
            ("auto_chopping", "MaaPetit_AutoChopping", "maapetit.auto_chopping"),
            ("auto_mining", "MaaPetit_AutoMining", "maapetit.auto_mining"),
        ):
            self.assertIn(tname, tasks)
            self.assertEqual(tasks[tname]["entry"], entry)
            self.assertEqual(tasks[tname]["group"], ["farming"])
            for opt in tasks[tname]["option"]:
                self.assertIn(opt, gathering["option"])
            self.assertIn(entry, common)
            self.assertEqual(common[entry]["custom_action"], action_id)

        main_src = (ROOT / "agent" / "main.py").read_text(encoding="utf-8")
        self.assertIn("import agent.action.auto_gathering", main_src)


if __name__ == "__main__":
    unittest.main()
