"""Offline tests for the plan-driven auto-cooking queue."""
from __future__ import annotations

import json
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import numpy as np

from maapetit.agent.action.cooking import AutoCookResult
from maapetit.agent.action.cooking_plan import CookingPlan, run_cooking_plan_loop
from maapetit.agent.daily.runtime import OCRHit


class _Runtime:
    stopped = False

    def __init__(self, texts: list[str] | None = None):
        self.texts = list(texts or [])
        self.logs: list[str] = []
        self._captures = 0

    def capture(self):
        self._captures += 1
        return np.zeros((720, 1280, 3), dtype=np.uint8)

    def ocr(self, *, frame=None):
        del frame
        if not self.texts:
            return []
        return [OCRHit(self.texts.pop(0), (0, 0, 10, 10))]

    def log(self, text: str, *, detail: bool = False) -> None:
        del detail
        self.logs.append(text)


class TestCookingPlan(unittest.TestCase):
    def test_plan_from_dict_ignores_invalid_items(self) -> None:
        plan = CookingPlan.from_dict({"recipes": ["A", "", "B", 3], "ingredientCategories": ["x"]})
        self.assertEqual(plan.recipes, ("A", "B", "3"))
        self.assertEqual(plan.ingredient_categories, ("x",))

    def test_empty_plan_is_rejected(self) -> None:
        runtime = _Runtime()
        result = run_cooking_plan_loop(runtime, SimpleNamespace(auto_cook_ready=True), CookingPlan(()))
        self.assertFalse(result.succeeded)
        self.assertEqual(result.stop_reason, "empty_plan")

    def test_daily_full_moves_to_next_recipe(self) -> None:
        runtime = _Runtime(["简单", "开始烹饪", "开始烹饪"])
        calls: list[str] = []

        def _loop(_runtime, _vision, *, max_rounds=0, max_quality="blue", stop_when_daily_full=False):
            del _runtime, _vision, max_rounds, max_quality, stop_when_daily_full
            calls.append("call")
            if len(calls) == 1:
                return AutoCookResult(True, 2, "daily_proficiency_full", 0, 0)
            return AutoCookResult(True, 1, "max_rounds_reached", 0, 0)

        with (
            mock.patch("maapetit.agent.action.cooking_plan.select_cooking_recipe_by_grid", return_value=True),
            mock.patch("maapetit.agent.action.cooking_plan.run_auto_cook_loop", side_effect=_loop),
        ):
            result = run_cooking_plan_loop(runtime, SimpleNamespace(auto_cook_ready=True), CookingPlan(("A", "B")), max_rounds_per_dish=1)
        self.assertTrue(result.succeeded)
        self.assertEqual(result.recipes_done, 2)
        self.assertEqual(result.rounds, 3)
        self.assertEqual(result.stop_reason, "max_recipes_reached")

    def test_unlearned_recipe_is_skipped(self) -> None:
        runtime = _Runtime(["简单", "探索菜肴"])
        with mock.patch("maapetit.agent.action.cooking_plan.select_cooking_recipe_by_grid", return_value=True):
            result = run_cooking_plan_loop(runtime, SimpleNamespace(auto_cook_ready=True), CookingPlan(("A",)))
        self.assertTrue(result.succeeded)
        self.assertEqual(result.recipes_done, 0)
        self.assertEqual(result.skipped_unlearned, 1)


    def test_entry_and_unlock_tasks_are_wired(self) -> None:
        root = Path(__file__).resolve().parents[1]
        tasks = json.loads((root / "tasks" / "Cooking.json").read_text(encoding="utf-8-sig"))
        pipeline = json.loads((root / "resource" / "pipeline" / "common.json").read_text(encoding="utf-8-sig"))
        names = {item["name"] for item in tasks["task"]}
        self.assertTrue({"auto_cook_entry", "auto_cook_unlock"} <= names)
        self.assertEqual(pipeline["MaaPetit_AutoCookEntry"]["custom_action"], "maapetit.cook_entry")
        self.assertEqual(pipeline["MaaPetit_AutoCookUnlock"]["custom_action"], "maapetit.auto_cook_unlock")


if __name__ == "__main__":
    unittest.main()
