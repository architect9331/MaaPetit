"""Assembly and L1 semantics of the refactored edition (draft v1.2).

- Assembly only constructs: one L1 adapter per callback, shared by every component, and
  no screenshot, input or record write while assembling.
- L1 commands are not sent / sent / uncertain; anything but "not sent" makes earlier
  observations stale for every component over the same adapter, and so does a focus change.
- A stop raises ``TaskStopped`` before anything is sent.
"""

import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from maapetit.agent.next.l1 import Command, Observation, Sent
from maapetit.agent.next.l1 import runtime_adapter
from maapetit.agent.next.l1.runtime_adapter import RuntimeOps
from maapetit.agent.next.l2 import CookingCatalogVision, CookingInventoryVision, DetectionFailed
from maapetit.agent.next.l3.checkpoint import Requirement, checkpoint
from maapetit.agent.next.l3.cooking_stove import PREPARE_REQUIRES
from maapetit.agent.next.wiring import cooking_auto_cook, cooking_inventory_scan, cooking_recipe_scan
from maapetit.agent.task_control import TaskStopped

FRAME = np.zeros((720, 1280, 3), np.uint8)


class FakeRuntime:
    def __init__(self, *, click=True, stopped=False):
        self.result = click
        self.stopped = stopped
        self.sent = []

    def capture(self):
        return FRAME

    def click(self, x, y, *, post_delay=0.45):
        self.sent.append(("click", x, y))
        if isinstance(self.result, BaseException):
            raise self.result
        return self.result

    def scroll(self, x, y, **_):
        self.sent.append(("wheel", x, y))
        return True

    def press_key(self, key, **_):
        self.sent.append(("press", key))
        return True

    def sleep(self, seconds):
        pass

    def log(self, text):
        pass


class RecordingOps:
    """A fake L1 that fails the test on any use: assembly must only construct."""

    def __init__(self):
        self.used = []

    def __getattr__(self, name):
        def record(*args, **kwargs):
            self.used.append(name)
            raise AssertionError(f"assembly used L1: {name}")
        return record


def _adapters(root, seen=None, depth=0):
    """Every L1 adapter reachable from ``root`` through instance attributes."""
    seen = set() if seen is None else seen
    found = []
    if id(root) in seen or depth > 6:
        return found
    seen.add(id(root))
    if isinstance(root, RecordingOps):
        return [root]
    for value in vars(root).values() if hasattr(root, "__dict__") else ():
        if isinstance(value, RecordingOps):
            found.append(value)
        elif hasattr(value, "__dict__") and type(value).__module__.startswith("maapetit.agent.next"):
            found.extend(_adapters(value, seen, depth + 1))
    return found


class AssemblyTest(unittest.TestCase):
    ENTRIES = {
        "inventory scan": cooking_inventory_scan.assemble,
        "recipe scan": cooking_recipe_scan.assemble,
        "auto cook": cooking_auto_cook.assemble,
    }

    def test_each_callback_builds_one_adapter_and_uses_nothing_while_assembling(self):
        for name, assemble in self.ENTRIES.items():
            with self.subTest(name), patch.object(runtime_adapter, "runtime_ops") as factory, \
                    patch("maapetit.agent.cuisine_record.replace_inventory", side_effect=AssertionError), \
                    patch("maapetit.agent.cuisine_record.apply_recipe_scan", side_effect=AssertionError):
                ops = RecordingOps()
                factory.return_value = ops
                built = assemble(object())
                self.assertEqual(factory.call_count, 1)
                self.assertEqual(ops.used, [])
                adapters = _adapters(built)
                self.assertTrue(adapters)
                self.assertTrue(all(adapter is ops for adapter in adapters))

    def test_callbacks_do_not_share_adapters(self):
        with patch.object(runtime_adapter, "runtime_ops", side_effect=lambda context: RecordingOps()):
            first, second = cooking_recipe_scan.assemble(object()), cooking_recipe_scan.assemble(object())
        self.assertIsNot(_adapters(first)[0], _adapters(second)[0])


class CommandTest(unittest.TestCase):
    def test_three_states(self):
        sent = RuntimeOps(FakeRuntime(click=True)).click(1, 2)
        self.assertEqual(sent.state, Sent.SENT)
        self.assertTrue(sent.sent)
        uncertain = RuntimeOps(FakeRuntime(click=False)).click(1, 2)
        self.assertEqual(uncertain.state, Sent.UNCERTAIN)
        # It may have reached the game: callers look before retrying.
        self.assertEqual((uncertain.sent, uncertain.uncertain, uncertain.not_sent), (False, True, False))
        not_sent = RuntimeOps(SimpleNamespace(stopped=False)).drag((0, 0), (1, 1), duration_ms=100)
        self.assertEqual(not_sent.state, Sent.NOT_SENT)
        self.assertTrue(not_sent.not_sent)

    def test_a_drag_reports_its_release(self):
        runtime = SimpleNamespace(stopped=False, swipe=lambda *a, **k: True)
        self.assertIs(RuntimeOps(runtime).drag((0, 0), (1, 1), duration_ms=100).released, True)
        runtime.swipe = lambda *a, **k: False
        self.assertIsNone(RuntimeOps(runtime).drag((0, 0), (1, 1), duration_ms=100).released)

    def test_a_stop_raises_before_anything_is_sent(self):
        runtime = FakeRuntime(stopped=True)
        with self.assertRaises(TaskStopped):
            RuntimeOps(runtime).click(1, 2)
        self.assertEqual(runtime.sent, [])

    def test_a_command_that_raises_still_makes_observations_stale(self):
        ops = RuntimeOps(FakeRuntime(click=RuntimeError("lost")))
        observation = ops.observe()
        with self.assertRaises(RuntimeError):
            ops.click(1, 2)
        self.assertFalse(ops.is_current(observation))

    def test_command_values(self):
        self.assertTrue(Command(Sent.NOT_SENT).not_sent)
        self.assertTrue(Command(Sent.UNCERTAIN).uncertain)
        self.assertTrue(Command(Sent.SENT).sent)

    def test_a_command_has_no_truth_value(self):
        # "Uncertain" is neither yes nor no; a truth test would hide which one the caller meant.
        for state in Sent:
            with self.subTest(state), self.assertRaises(TypeError):
                bool(Command(state))


class FallbackTest(unittest.TestCase):
    """L2 fallbacks over the real adapter, where a refused input comes back uncertain."""

    def test_an_uncertain_drag_of_a_short_list_falls_back_to_the_foreground_wheel(self):
        wheel = []

        def native(rt, x, y, wheel_delta=0, **kwargs):
            wheel.append(kwargs.get("wheel", wheel_delta))
            return True

        runtime = FakeRuntime()
        runtime.swipe = lambda *args, **kwargs: False  # refused midway: uncertain
        catalog = CookingCatalogVision(RuntimeOps(runtime))
        moves = iter([False, False, True])  # the drag: two looks; then the wheel
        with patch("maapetit.agent.action.recipe_explore.native_inventory_input", side_effect=native), \
                patch("maapetit.agent.next.l2.cooking_catalog.catalog_thumb", return_value=None), \
                patch("maapetit.agent.next.l2.cooking_catalog.catalog_moved", side_effect=lambda *a: next(moves)):
            self.assertIsNotNone(catalog.scroll(catalog.observe()))
        self.assertEqual(wheel, [-480])

    def test_a_list_that_neither_way_moves_is_not_the_end(self):
        runtime = FakeRuntime()
        runtime.swipe = lambda *args, **kwargs: False
        catalog = CookingCatalogVision(RuntimeOps(runtime))
        with patch("maapetit.agent.action.recipe_explore.native_inventory_input", return_value=False), \
                patch("maapetit.agent.next.l2.cooking_catalog.catalog_thumb", return_value=(300, 360)), \
                patch("maapetit.agent.next.l2.cooking_catalog.catalog_moved", return_value=False):
            with self.assertRaises(DetectionFailed):
                catalog.scroll(catalog.observe())

    def test_an_uncertain_foreground_click_is_followed_by_a_click_only_if_nothing_changed(self):
        for header, clicks in ((["水果类"] * 4 + ["全部"], 2), (["水果类"] * 3 + ["全部"] * 2, 1)):
            with self.subTest(header=header):
                runtime = FakeRuntime()
                inventory = CookingInventoryVision(RuntimeOps(runtime), SimpleNamespace())  # type: ignore[arg-type]
                labels = iter(header)
                with patch("maapetit.agent.action.recipe_explore.native_inventory_input", return_value=False), \
                        patch.object(CookingInventoryVision, "category", side_effect=lambda *a: next(labels)), \
                        patch("maapetit.agent.next.l2.cooking_inventory.strip_position", return_value=(300, False)):
                    inventory.select_category(0, "全部")
                self.assertEqual([name for name, *_ in runtime.sent], ["click"] * clicks)


class ValidityTest(unittest.TestCase):
    def test_an_input_through_one_component_makes_the_others_observations_stale(self):
        ops = RuntimeOps(FakeRuntime())
        catalog = CookingCatalogVision(ops)
        inventory = CookingInventoryVision(ops, SimpleNamespace())  # type: ignore[arg-type]
        seen = catalog.observe()
        self.assertTrue(ops.is_current(seen))
        self.assertTrue(inventory.toggle_mode(seen).sent)  # 自由烹饪 toggle, through the inventory's L2
        self.assertFalse(ops.is_current(seen))
        self.assertTrue(ops.is_current(catalog.observe()))

    def test_not_sent_leaves_observations_current(self):
        ops = RuntimeOps(SimpleNamespace(stopped=False, capture=lambda: FRAME))
        seen = ops.observe()
        ops.drag((0, 0), (1, 1), duration_ms=100)
        ops.move(1, 1)
        self.assertTrue(ops.is_current(seen))

    def test_a_focus_change_makes_observations_stale(self):
        session = SimpleNamespace(generation=1)
        with patch.object(runtime_adapter, "active_session", return_value=session):
            ops = RuntimeOps(FakeRuntime())
            seen = ops.observe()
            session.generation = 2
            self.assertFalse(ops.is_current(seen))

    def test_unseen_work_and_foreign_observations_are_stale(self):
        ops = RuntimeOps(FakeRuntime())
        seen = ops.observe()
        ops.invalidate()
        self.assertFalse(ops.is_current(seen))
        self.assertFalse(ops.is_current(Observation(FRAME)))


class CheckpointTest(unittest.TestCase):
    REQUIRES = (Requirement("a", "甲", "no_a"), Requirement("b", "乙", "no_b"), Requirement("c", "丙", "no_c"))

    def test_evidence_is_asked_in_order_and_only_until_one_fails(self):
        asked = []

        def fact(name, value):
            return lambda: asked.append(name) or value

        verdict = checkpoint(self.REQUIRES, {"a": fact("a", True), "b": fact("b", False), "c": fact("c", True)})
        self.assertEqual((verdict.go, verdict.failed.reason if verdict.failed else None), (False, "no_b"))
        self.assertEqual(asked, ["a", "b"])  # the third check could not change the decision
        self.assertTrue(checkpoint(self.REQUIRES, {k: (lambda: True) for k in "abc"}).go)

    def test_not_enough_evidence_is_neither_go_nor_a_failure_reason_to_act_on(self):
        verdict = checkpoint(self.REQUIRES, {"a": lambda: None, "b": lambda: True, "c": lambda: True})
        self.assertFalse(verdict.go)
        self.assertTrue(verdict.unsure)

    def test_the_stove_declares_what_a_round_needs(self):
        self.assertEqual([r.reason for r in PREPARE_REQUIRES],
                         ["hq_warning_modal", "cooking_ui_closed", "ingredients_exhausted", "daily_proficiency_full"])


if __name__ == "__main__":
    unittest.main()
