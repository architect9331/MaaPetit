"""Offline regression tests for the conditional row tree-chopping action."""
from __future__ import annotations

from dataclasses import dataclass
import unittest
from unittest import mock

import numpy as np

from maapetit.agent.action import tree_chopping


@dataclass
class _FakeFoodStatus:
    should_eat: bool = False


class _FakeAdapter:
    def __init__(self) -> None:
        self.released = 0

    def release(self) -> None:
        self.released += 1


class _FakeRuntime:
    """Deterministic runtime double that simulates drop prompts per tree."""

    def __init__(self, *, drop_after_swings: int | None = None, stop_after_swings: int | None = None):
        self.drop_after_swings = drop_after_swings
        self.stop_after_swings = stop_after_swings
        self.swings = 0
        self.drop_visible = False
        self.stopped = False
        self.actions: list[tuple[str, object]] = []
        self.logs: list[str] = []
        self.adapter = _FakeAdapter()

    def capture(self):
        return np.zeros((720, 1280, 3), dtype=np.uint8)

    def sleep(self, _seconds: float) -> None:
        return None

    def hold_key(self, target: str, seconds: float) -> bool:
        self.actions.append((target, seconds))
        if target == "primary_action":
            self.swings += 1
            if self.drop_after_swings is not None and self.swings >= self.drop_after_swings:
                self.drop_visible = True
            if self.stop_after_swings is not None and self.swings >= self.stop_after_swings:
                self.stopped = True
        elif target == "interact":
            self.drop_visible = False
            self.swings = 0
        return True

    def press_key(self, target: str, *, post_delay: float = 0.0) -> bool:
        del post_delay
        self.actions.append((target, 0.0))
        return True

    def log(self, text: str, *, detail: bool = False) -> None:
        del detail
        self.logs.append(text)

    def find_text(self, *_args, **_kwargs):
        return None

    def _foreground_input(self):
        return self.adapter


class _FakePickupDetector:
    ready = True
    _f_tpl = object()
    _pickup_tpl = object()

    def detect(self, _frame, runtime=None):
        if runtime is not None and runtime.drop_visible:
            return object()
        return None


class _FakeFoodVision:
    ready = True

    def __init__(self, *, hungry_once: bool = False):
        self.hungry_once = hungry_once
        self.inspected = 0

    def inspect(self, _frame):
        self.inspected += 1
        if self.hungry_once and self.inspected == 1:
            return _FakeFoodStatus(should_eat=True)
        return _FakeFoodStatus(should_eat=False)


class _FakeDialogueDetector:
    def detect(self, _frame):
        return None


class TreeChopParamsTest(unittest.TestCase):
    def test_defaults_match_lua_macro(self) -> None:
        params = tree_chopping.parse_tree_chop_params({})
        self.assertEqual(params.tree_count, 10)
        self.assertEqual(params.chop_mode, "until_drop")
        self.assertEqual(params.chop_count, 3)
        self.assertEqual(params.direction, "left")
        self.assertEqual(params.step_count, 4)
        self.assertAlmostEqual(params.click_hold_s, 0.20)
        self.assertAlmostEqual(params.chop_period_s, 3.0)
        self.assertAlmostEqual(params.pickup_hold_s, 3.0)

    def test_invalid_values_are_clamped_and_fall_back(self) -> None:
        params = tree_chopping.parse_tree_chop_params(
            {
                "tree_count": -3,
                "chop_mode": "unknown",
                "direction": "diagonal",
                "chop_count": 999,
                "max_chops": 0,
                "step_count": -1,
                "click_hold_s": 9,
                "chop_period_s": 0.1,
                "auto_eat": "no",
                "auto_pickup": "yes",
            }
        )
        self.assertEqual(params.tree_count, 1)
        self.assertEqual(params.chop_mode, "until_drop")
        self.assertEqual(params.direction, "left")
        self.assertEqual(params.chop_count, 30)
        self.assertEqual(params.max_chops, 1)
        self.assertEqual(params.step_count, 0)
        self.assertLessEqual(params.click_hold_s, 1.0)
        self.assertGreaterEqual(params.chop_period_s, params.click_hold_s + 0.05)
        self.assertFalse(params.auto_eat)
        self.assertTrue(params.auto_pickup)


class TreeChopActionTest(unittest.TestCase):
    def _run(self, fake_runtime: _FakeRuntime, *, params: dict | None = None, food=None, eat=None):
        param = {
            "tree_count": 2,
            "chop_mode": "until_drop",
            "max_chops": 4,
            "pickup_timeout_s": 0.01,
            "pickup_sweeps": 1,
            "direction": "left",
            "step_count": 2,
            "step_gap_s": 0.01,
            "face_wait_s": 0.01,
        }
        if params:
            param.update(params)
        with mock.patch.object(tree_chopping, "Runtime", return_value=fake_runtime), \
             mock.patch.object(tree_chopping, "FoodVision", return_value=food or _FakeFoodVision()), \
             mock.patch.object(tree_chopping, "PickupDetector", return_value=_FakePickupDetector()), \
             mock.patch.object(tree_chopping, "DialogueDetector", return_value=_FakeDialogueDetector()), \
             mock.patch.object(tree_chopping, "perform_safe_eat", eat or mock.Mock(return_value=(True, 0, None))), \
             mock.patch.object(tree_chopping, "record_task_metrics"):
            return tree_chopping.run_tree_chop_row(object(), type("Argv", (), {"custom_action_param": param})())

    def test_until_drop_chops_each_tree_until_prompt_then_picks_up_and_moves(self) -> None:
        runtime = _FakeRuntime(drop_after_swings=2)
        ok = self._run(runtime)
        self.assertTrue(ok)
        primary = [a for a in runtime.actions if a[0] == "primary_action"]
        interacts = [a for a in runtime.actions if a[0] == "interact"]
        left = [a for a in runtime.actions if a[0] == "left"]
        forward = [a for a in runtime.actions if a[0] == "forward"]
        self.assertEqual(len(primary), 4)  # 2 swings per tree
        self.assertEqual(len(interacts), 2)  # one pickup per tree
        self.assertEqual(len(left), 2)  # 2 steps between the two trees
        self.assertEqual(len(forward), 1)  # face tap before the second tree
        self.assertEqual(runtime.adapter.released, 1)

    def test_missing_drop_ends_the_row_without_marching_through_empty_slots(self) -> None:
        runtime = _FakeRuntime(drop_after_swings=None)
        ok = self._run(runtime, params={"tree_count": 5, "max_chops": 2})
        self.assertTrue(ok)
        primary = [a for a in runtime.actions if a[0] == "primary_action"]
        self.assertEqual(len(primary), 2)  # first tree max_chops, then stop
        self.assertFalse(any(a[0] in ("interact", "left", "forward") for a in runtime.actions))
        self.assertTrue(any("按条件结束" in line for line in runtime.logs))

    def test_fixed_mode_uses_exact_lua_chop_count(self) -> None:
        runtime = _FakeRuntime(drop_after_swings=1)
        ok = self._run(runtime, params={"tree_count": 1, "chop_mode": "fixed", "chop_count": 3})
        self.assertTrue(ok)
        primary = [a for a in runtime.actions if a[0] == "primary_action"]
        self.assertEqual(len(primary), 3)
        self.assertEqual(len([a for a in runtime.actions if a[0] == "interact"]), 1)

    def test_low_stamina_triggers_safe_eat_before_swinging(self) -> None:
        runtime = _FakeRuntime(drop_after_swings=1)
        eat = mock.Mock(return_value=(True, 1, None))
        food = _FakeFoodVision(hungry_once=True)
        ok = self._run(runtime, params={"tree_count": 1}, food=food, eat=eat)
        self.assertTrue(ok)
        eat.assert_called_once()
        self.assertGreaterEqual(len([a for a in runtime.actions if a[0] == "primary_action"]), 1)

    def test_pickup_disabled_stops_before_pressing_f(self) -> None:
        runtime = _FakeRuntime(drop_after_swings=1)
        ok = self._run(runtime, params={"tree_count": 1, "auto_pickup": False})
        self.assertFalse(ok)
        self.assertFalse(any(a[0] == "interact" for a in runtime.actions))
        self.assertTrue(any("未开启自动拾取" in line for line in runtime.logs))

    def test_manual_stop_propagates_as_task_stopped(self) -> None:
        runtime = _FakeRuntime(drop_after_swings=None, stop_after_swings=1)
        with self.assertRaises(tree_chopping.TaskStopped):
            self._run(runtime, params={"tree_count": 1, "max_chops": 3})

    def test_stop_without_drop_disabled_advances_even_when_slot_is_empty(self) -> None:
        runtime = _FakeRuntime(drop_after_swings=None)
        ok = self._run(
            runtime,
            params={
                "tree_count": 2,
                "max_chops": 1,
                "stop_without_drop": False,
            },
        )
        self.assertTrue(ok)
        self.assertEqual(len([a for a in runtime.actions if a[0] == "primary_action"]), 2)
        self.assertEqual(len([a for a in runtime.actions if a[0] == "left"]), 2)
        self.assertEqual(runtime.adapter.released, 1)


if __name__ == "__main__":
    unittest.main()
