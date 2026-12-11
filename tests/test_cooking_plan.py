"""Offline tests for the whole-cookbook auto-cooking task and its local recipe data.

Two tests replay recorded game frames (card/level pairing and the fish picker
page).  Point MAAPETIT_TEST_FRAMES at a folder holding s1_050.jpg and
preflight-now.png to run them; without it they are skipped.  The frames are
never committed, because they carry the player's UID.
"""
from __future__ import annotations

import json
import os
import unittest
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import cv2
import numpy as np

from maapetit.agent import cooking_research, cooking_scan
from maapetit.agent.action.cooking import AutoCookResult
from maapetit.agent.action.cooking_plan import (
    AFTER_FULL_DEFAULT,
    MAX_PASSES,
    PLAN_DEFAULT_QUALITY,
    AutoCookPlanResult,
    CookingPlan,
    _Cookbook,
    _in_scope,
    _resolve_plan,
    _split_names,
    _switch_to_unvisited_tab,
    load_cooking_plan,
    run_cooking_plan_loop,
)
from maapetit.agent.cooking_scan import DishReading
from maapetit.agent.recipe_data import (
    IngredientIndex,
    TIER_ORDER,
    item_preference,
    load_recipe_catalog,
    match_recipe_name,
    parse_ingredients,
)

ROOT = Path(__file__).resolve().parents[1]


def _load_frame(path: str):
    """A recorded frame, or None when it is not available (tests then skip)."""
    if not Path(path).is_file():
        return None
    return cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_COLOR)
# Recorded game frames are not part of the repository (they carry the player's
# UID).  Point MAAPETIT_TEST_FRAMES at a folder holding s1_050.jpg and
# preflight-now.png to run the two replay tests; without it they skip.
FRAME_DIR = Path(os.environ.get("MAAPETIT_TEST_FRAMES", "") or ".")
REAL_FRAME = str(FRAME_DIR / "s1_050.jpg")
LIVE_FISH_FRAME = str(FRAME_DIR / "preflight-now.png")


def _reading(name: str, state: str) -> DishReading:
    return DishReading(name, "", "", state)


def _item(name: str, tags, quality: int, *, low: bool = False) -> object:
    from maapetit.agent.recipe_data import Item

    tier = {3: "gold", 2: "purple", 1: "normal"}.get(quality, "low" if low else "normal")
    return Item(name, frozenset(tags), tier)


class _Runtime:
    stopped = False

    def __init__(self):
        self.logs: list[str] = []

    def capture(self):
        return np.zeros((720, 1280, 3), dtype=np.uint8)

    def ocr(self, *, roi=(0, 0, 1280, 720), expected=None, frame=None):
        del roi, expected, frame
        return []

    def find_text(self, patterns, **_kwargs):
        del patterns
        return None

    def sleep(self, seconds: float) -> None:
        del seconds

    def log(self, text: str, *, detail: bool = False, **_kwargs) -> None:
        del detail
        self.logs.append(text)


def _cookbook(recipes=(), **overrides) -> _Cookbook:
    catalog = {"A": {"name": "A"}, "B": {"name": "B"}}
    options = dict(
        max_rounds_per_dish=0,
        max_quality=PLAN_DEFAULT_QUALITY,
        recipes_by_name=catalog,
        allow_cook=True,
        allow_explore=True,
        visit_all_tabs=True,
        max_passes=1,
    )
    options.update(overrides)
    with mock.patch("maapetit.agent.action.cooking_plan.IngredientIndex"):
        return _Cookbook(_Runtime(), SimpleNamespace(auto_cook_ready=True), CookingPlan(tuple(recipes)), **options)


class _RibbonRuntime(_Runtime):
    """The difficulty ribbon as the game draws it: which x position opens which tab."""

    # The active tab is a banner over its own icon slot; clicking it changes nothing.
    ICONS = {
        "简单": {282: "招牌", 337: "宴客"},
        "招牌": {78: "简单", 337: "宴客"},
        "宴客": {78: "简单", 135: "招牌"},
    }

    def __init__(self, active: str = "宴客"):
        super().__init__()
        self.active = active
        self.clicks: list[int] = []

    def click(self, x: int, y: int, **_kwargs) -> None:
        del y
        self.clicks.append(x)
        self.active = self.ICONS[self.active].get(x, self.active)


def _picker_frame() -> np.ndarray:
    """A picker grid: three items of different quality in the first row, then an empty cell.

    ``cell_tier`` reads the ring drawn around a plate, ``_cell_filled`` the
    colour of the item itself.
    """
    frame = np.full((720, 1280, 3), 240, dtype=np.uint8)
    frame[:, :] = (235, 240, 240)  # cream panel
    rings = {
        136: (200, 100, 180),  # purple
        204: (230, 180, 60),  # normal / blue
        340: (30, 160, 230),  # gold
    }
    for x, ring in rings.items():
        cv2.circle(frame, (x, 243), 26, ring, -1)
        cv2.circle(frame, (x, 243), 20, (20, 60, 140), -1)
    return frame


class _PickerRuntime:
    """A picker that answers a click with a slot label, and a badge click that undoes it."""

    stopped = False

    def __init__(self, frame, answer):
        self.frame = frame
        self.answer = answer
        self.placed: str | None = None
        self.clicks: list[tuple[int, int]] = []
        self.logs: list[str] = []

    def capture(self):
        return self.frame

    def click(self, x: int, y: int, **_kwargs) -> bool:
        self.clicks.append((x, y))
        from maapetit.agent.cooking_research import BADGE_OFFSET

        if self.placed is None:
            self.placed = self.answer(x, y)
            if self.placed:
                # the game draws its picked-count badge above the cell
                dx, dy = BADGE_OFFSET
                cv2.circle(self.frame, (x + dx, y + dy), 10, (60, 120, 240), -1)
        else:
            self.placed = None
            cv2.circle(self.frame, (x + BADGE_OFFSET[0], y + BADGE_OFFSET[1]), 12, (235, 240, 240), -1)
        return True

    def ocr(self, *, roi=(0, 0, 1280, 720), expected=None, frame=None):
        del roi, expected, frame
        return [SimpleNamespace(text=self.placed or "???", box=(124, 93, 35, 19))]

    def sleep(self, _seconds: float) -> None:
        return None

    def move(self, _x: int, _y: int) -> bool:
        return True

    def swipe(self, *_args, **_kwargs) -> bool:
        return True

    def log(self, text: str, **_kwargs) -> None:
        self.logs.append(text)


class _StubIcons:
    """Stands in for the icon library: reports one fixed family for every cell."""

    def __init__(self, name: str = "蔬菜", names=None):
        self.family = name
        self.only = names
        self.calls = 0

    def __len__(self) -> int:
        return 1

    def names(self):
        return tuple(self.only) if self.only is not None else (self.family,)

    def match(self, _frame, _x, _y, wanted=None):
        from maapetit.agent.cooking_icons import IconMatch

        self.calls += 1
        if wanted is not None and self.family not in wanted:
            return IconMatch("", 0.0, 0.0)
        if self.only is not None and self.family not in self.only:
            return IconMatch("", 0.0, 0.0)
        return IconMatch(self.family, 0.9, 0.1)


class _TieIcons:
    """A real icon library whose match() reports a chosen score and runner-up."""

    def __init__(self, score: float, runner_up: float):
        from maapetit.agent.cooking_icons import IngredientIcons

        self._library = IngredientIcons(ROOT / "resource" / "data" / "ingredient_icons.json")
        self._score = score
        self._runner_up = runner_up

    def __len__(self) -> int:
        return len(self._library)

    def names(self):
        return self._library.names()

    def match(self, _frame, _x, _y, wanted=None):
        from maapetit.agent.cooking_icons import IconMatch

        if not wanted:
            return IconMatch("", 0.0, 0.0)
        return IconMatch(sorted(wanted)[0], self._score, self._runner_up)


class TestCookingPlan(unittest.TestCase):
    def test_plan_from_dict_ignores_invalid_items(self) -> None:
        plan = CookingPlan.from_dict({"recipes": ["A", "", "B", 3], "ingredientCategories": ["x"]})
        self.assertEqual(plan.recipes, ("A", "B", "3"))
        self.assertEqual(plan.ingredient_categories, ("x",))

    def test_missing_plan_file_means_whole_cookbook(self) -> None:
        plan = load_cooking_plan(ROOT / "tests" / "no-such-plan.json")
        self.assertEqual(plan.recipes, ())
        self.assertTrue(_in_scope(plan, "任何菜", None))

    def test_plan_names_limit_the_work(self) -> None:
        plan = CookingPlan(("A",))
        self.assertTrue(_in_scope(plan, "A", None))
        self.assertFalse(_in_scope(plan, "B", None))

    def test_hand_typed_names_are_matched_to_the_catalog(self) -> None:
        self.assertEqual(_split_names(" 菌菇汤, 和煦花果茶、海鲜粥 "), ("菌菇汤", "和煦花果茶", "海鲜粥"))
        plan = _resolve_plan(CookingPlan(("菌姑汤", "海鲜粥")), {"菌菇汤": {}, "海鲜粥": {}})
        self.assertEqual(plan.recipes, ("菌菇汤", "海鲜粥"))

    def test_plan_default_quality_is_purple(self) -> None:
        self.assertEqual(PLAN_DEFAULT_QUALITY, "purple")


class TestCookbookDecisions(unittest.TestCase):
    def test_full_and_sold_out_dishes_are_skipped(self) -> None:
        cookbook = _cookbook()
        with mock.patch("maapetit.agent.action.cooking_plan.run_auto_cook_loop") as cook:
            self.assertFalse(cookbook._act("A", _reading("A", "full"), {}, 0))
            self.assertFalse(cookbook._act("B", _reading("B", "no_ingredients"), {}, 0))
        cook.assert_not_called()
        self.assertEqual(cookbook.skipped, 2)
        self.assertEqual(set(cookbook.done), {"A", "B"})

    def test_cookable_dish_is_cooked_until_daily_full(self) -> None:
        cookbook = _cookbook()
        with mock.patch(
            "maapetit.agent.action.cooking_plan.run_auto_cook_loop",
            return_value=AutoCookResult(True, 4, "daily_proficiency_full", 0, 0),
        ) as cook:
            self.assertTrue(cookbook._act("A", _reading("A", "cookable"), {}, 0))
        cook.assert_called_once()
        self.assertTrue(cook.call_args.kwargs["stop_when_daily_full"])
        self.assertEqual((cookbook.recipes_done, cookbook.rounds), (1, 4))
        # handled afterwards: a second sighting does not cook it again
        self.assertFalse(cookbook._act("A", _reading("A", "cookable"), {}, 0))

    def test_ingredients_running_out_sends_the_scan_back_to_the_top(self) -> None:
        # The game re-sorts the list the moment a dish turns into 食材不足, so the
        # rows the scan was walking are stale: the tab has to be read again from
        # its first row instead of carrying on where it was.
        cookbook = _cookbook()
        with mock.patch(
            "maapetit.agent.action.cooking_plan.run_auto_cook_loop",
            return_value=AutoCookResult(True, 3, "ingredients_exhausted", 0, 0),
        ):
            self.assertTrue(cookbook._act("A", _reading("A", "cookable"), {}, 0))
        self.assertTrue(cookbook.rewind)
        self.assertIn("A", cookbook.done)

    def test_a_rewind_restarts_the_pass_from_the_first_row(self) -> None:
        cookbook = _cookbook(max_passes=1)
        pages: list[int] = []

        def fake_screen(final, label, pass_no, page):
            del final, label, pass_no
            pages.append(page)
            cookbook.rewind = len(pages) == 1  # only the first screen exhausts a dish
            return 1

        with (
            mock.patch.object(cookbook, "_handle_screen", side_effect=fake_screen),
            mock.patch.object(cookbook, "_unstick", return_value=False),
            mock.patch("maapetit.agent.action.cooking_plan.scan.fast_scroll_to_top") as rewind,
            mock.patch("maapetit.agent.action.cooking_plan.scan.scroll_page", return_value=0),
            mock.patch("maapetit.agent.action.cooking_plan.scan.has_row_below", return_value=False),
        ):
            actions = cookbook._scan_pass("简单", 1)
        rewind.assert_called_once()
        self.assertEqual(pages[:2], [1, 1])  # the pass started over at its first screen
        # first screen, the screen after the restart, and the same screen again
        # once its bottom edge proved to be the end of the list
        self.assertEqual(actions, 3)

    def test_dish_outside_the_plan_is_left_alone(self) -> None:
        cookbook = _cookbook(("B",))
        with mock.patch("maapetit.agent.action.cooking_plan.run_auto_cook_loop") as cook:
            self.assertFalse(cookbook._act("A", _reading("A", "cookable"), {}, 0))
        cook.assert_not_called()

    def test_locked_dish_is_explored_then_left_for_a_later_cook(self) -> None:
        cookbook = _cookbook()
        learned = SimpleNamespace(learned=True, reason="learned", detail="")
        with (
            mock.patch.object(cookbook, "ensure_menu", return_value=True),
            mock.patch("maapetit.agent.action.cooking_plan.run_research_recipe", return_value=learned) as research,
        ):
            self.assertTrue(cookbook._act("A", _reading("A", "unlearned"), {}, 0))
        research.assert_called_once()
        self.assertEqual(cookbook.explored, 1)
        self.assertNotIn("A", cookbook.done)
        # if it still shows up locked afterwards it is given up instead of retried
        self.assertFalse(cookbook._act("A", _reading("A", "unlearned"), {}, 0))
        self.assertIn("A", cookbook.done)

    def test_locked_dish_is_only_explored_when_allowed_and_known(self) -> None:
        learned = SimpleNamespace(learned=True, reason="learned", detail="")
        no_explore = _cookbook(allow_explore=False)
        with (
            mock.patch.object(no_explore, "ensure_menu", return_value=True),
            mock.patch("maapetit.agent.action.cooking_plan.run_research_recipe", return_value=learned) as research,
        ):
            self.assertFalse(no_explore._act("B", _reading("B", "unlearned"), {}, 0))
        research.assert_not_called()
        self.assertIn("B", no_explore.done)
        # a locked dish the recipe table knows nothing about cannot be filled
        no_data = _cookbook()
        with (
            mock.patch.object(no_data, "ensure_menu", return_value=True),
            mock.patch("maapetit.agent.action.cooking_plan.run_research_recipe", return_value=learned) as research,
        ):
            self.assertFalse(no_data._act("C", _reading("C", "unlearned"), {}, 0))
        research.assert_not_called()
        self.assertIn("C", no_data.done)

    def test_failed_exploration_is_not_retried(self) -> None:
        cookbook = _cookbook()
        failed = SimpleNamespace(learned=False, reason="missing_ingredient", detail="背包里没有符合「菠萝」的食材")
        with (
            mock.patch.object(cookbook, "ensure_menu", return_value=True),
            mock.patch("maapetit.agent.action.cooking_plan.run_research_recipe", return_value=failed),
        ):
            cookbook._act("A", _reading("A", "unlearned"), {}, 0)
        self.assertIn("A", cookbook.done)
        self.assertEqual(cookbook.skipped_unlearned, 1)
        self.assertTrue(any("菠萝" in line for line in cookbook.runtime.logs))

    def test_three_quality_blocks_in_a_row_stop_the_run(self) -> None:
        cookbook = _cookbook()
        blocked = AutoCookResult(True, 0, "hq_warning_modal", 1, 0)
        with mock.patch("maapetit.agent.action.cooking_plan.run_auto_cook_loop", return_value=blocked) as cook:
            for name in ("A", "B"):
                cookbook._act(name, _reading(name, "cookable"), {}, 0)
            self.assertEqual(cookbook.fatal, "")
            cookbook.runtime.selected = None
            cookbook.done.pop("B", None)
            cookbook._act("B", _reading("B", "cookable"), {}, 0)
        self.assertEqual(cook.call_count, 3)
        self.assertEqual(cookbook.fatal, "quality_blocked")

    def test_lost_menu_after_a_dish_stops_the_run(self) -> None:
        cookbook = _cookbook()
        with mock.patch(
            "maapetit.agent.action.cooking_plan.run_auto_cook_loop",
            return_value=AutoCookResult(True, 0, "cook_start_no_response", 0, 0),
        ):
            cookbook._act("A", _reading("A", "cookable"), {}, 0)
        # the fake screen answers nothing, so the menu is never found again
        self.assertEqual(cookbook.fatal, "not_cooking_menu")


class TestRunLoopGuards(unittest.TestCase):
    def test_missing_templates_is_reported(self) -> None:
        result = run_cooking_plan_loop(_Runtime(), SimpleNamespace(auto_cook_ready=False), CookingPlan(()))
        self.assertEqual(result.stop_reason, "missing_templates")
        self.assertFalse(result.succeeded)

    def test_run_refuses_to_start_off_the_cooking_menu(self) -> None:
        with (
            mock.patch("maapetit.agent.action.cooking_plan.IngredientIndex"),
            mock.patch("maapetit.agent.cooking_scan.looks_like_cooking_menu", return_value=False),
        ):
            result = run_cooking_plan_loop(_Runtime(), SimpleNamespace(auto_cook_ready=True), CookingPlan(()))
        self.assertEqual(result.stop_reason, "not_cooking_menu")
        self.assertFalse(result.succeeded)

    def test_everything_switched_off_does_nothing(self) -> None:
        result = run_cooking_plan_loop(
            _Runtime(), SimpleNamespace(auto_cook_ready=True), CookingPlan(()), allow_cook=False, allow_explore=False
        )
        self.assertEqual(result.stop_reason, "nothing_to_do")

    def test_max_passes_default_covers_newly_unlocked_dishes(self) -> None:
        self.assertGreaterEqual(MAX_PASSES, 2)


class TestTabSwitching(unittest.TestCase):
    @staticmethod
    def _switch(runtime: _RibbonRuntime, visited: set[str]) -> bool:
        with mock.patch(
            "maapetit.agent.action.cooking_plan.scan.read_tab_label", side_effect=lambda rt, frame=None: rt.active
        ):
            return _switch_to_unvisited_tab(runtime, visited)

    def test_every_other_tab_is_reached_from_any_starting_tab(self) -> None:
        # 宴客 active moves the collapsed icons onto positions that the 简单
        # banner covers, so fixed icon coordinates cannot reach them.
        for start in _RibbonRuntime.ICONS:
            with self.subTest(start=start):
                runtime = _RibbonRuntime(start)
                visited = {start}
                opened = []
                for _ in range(4):
                    if not self._switch(runtime, visited):
                        break
                    opened.append(runtime.active)
                self.assertEqual(set(opened), set(_RibbonRuntime.ICONS) - {start})
                self.assertEqual(len(opened), 2)
                # two switches plus one last search that finds nothing new
                self.assertLessEqual(len(runtime.clicks), 3 * len(cooking_scan.TAB_ICON_POINTS))

    def test_unreadable_tab_ends_the_switching(self) -> None:
        runtime = _RibbonRuntime("宴客")
        with mock.patch("maapetit.agent.action.cooking_plan.scan.read_tab_label", return_value=""):
            self.assertFalse(_switch_to_unvisited_tab(runtime, {"宴客"}))
        self.assertEqual(len(runtime.clicks), 1)
        self.assertIn("读不出切换后的页签", runtime.logs[-1])


class TestRecipeData(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.catalog = load_recipe_catalog()
        cls.index = IngredientIndex.load()

    def test_every_requirement_label_of_the_shipped_recipes_parses(self) -> None:
        labels = {
            entry["name"]
            for recipe in self.catalog.values()
            for entry in recipe.get("ingredients") or []
        }
        self.assertGreater(len(labels), 50)
        for label in sorted(labels):
            with self.subTest(label=label):
                slots = parse_ingredients([{"name": label, "count": 1}])
                self.assertTrue(slots and slots[0].alternatives, "unparsed requirement")

    def test_quality_suffix_and_alternatives(self) -> None:
        slot = parse_ingredients([{"name": "素食 (顶级)或荤菜 (顶级)", "count": 2}])[0]
        self.assertEqual(slot.count, 2)
        self.assertEqual([alt.min_tier for alt in slot.alternatives], ["gold", "gold"])
        purple = parse_ingredients([{"name": "水果类 (特优)", "count": 1}])[0]
        self.assertEqual(purple.alternatives[0].min_tier, "purple")
        self.assertEqual(purple.alternatives[0].tags, frozenset({"any_fruit"}))

    def test_item_preference_follows_tier_and_cap(self) -> None:
        plain = parse_ingredients([{"name": "小麦", "count": 1}])[0]
        special = parse_ingredients([{"name": "小麦 (特优)", "count": 1}])[0]
        purple_cap = TIER_ORDER["purple"]
        self.assertEqual(item_preference(plain, _item("小麦", ["wheat"], 1), purple_cap), 0)
        self.assertEqual(item_preference(plain, _item("丰硕小麦", ["wheat"], 2), purple_cap), 1)
        self.assertIsNone(item_preference(plain, _item("丰硕小麦", ["wheat"], 2), TIER_ORDER["normal"]))
        self.assertIsNone(item_preference(plain, _item("瘦小麦", ["wheat"], 0, low=True), purple_cap))
        self.assertIsNone(item_preference(plain, _item("奶", ["milk"], 1), purple_cap))
        self.assertEqual(item_preference(special, _item("丰硕小麦", ["wheat"], 2), purple_cap), 0)
        self.assertIsNone(item_preference(special, _item("小麦", ["wheat"], 1), purple_cap))

    def test_lookup_resolves_tooltip_names(self) -> None:
        self.assertEqual(self.index.lookup("丰硕甜瓜").tier, "purple")
        self.assertEqual(self.index.lookup("红石蟹").tags & {"crab"}, {"crab"})
        self.assertIsNone(self.index.lookup("???"))

    def test_match_recipe_name_accepts_exact_and_rejects_far_readings(self) -> None:
        names = tuple(self.catalog)
        self.assertEqual(match_recipe_name("菌菇汤", names), "菌菇汤")
        self.assertIsNone(match_recipe_name("", names))
        self.assertIsNone(match_recipe_name("探索菜肴", names))


class TestScreenReading(unittest.TestCase):
    def test_status_classification(self) -> None:
        # Only the action button decides what to do with a card: the detail
        # panel's 待掌握 tag may sit next to an active 开始烹饪 button.
        self.assertEqual(cooking_scan.classify_status("", "今日熟练度已满 开始烹饪"), "full")
        self.assertEqual(cooking_scan.classify_status("", "开始烹饪"), "cookable")
        self.assertEqual(cooking_scan.classify_status("", "食材不足"), "no_ingredients")
        self.assertEqual(cooking_scan.classify_status("", "探索菜肴"), "unlearned")
        self.assertEqual(cooking_scan.classify_status("待掌握", "开始烹饪"), "cookable")
        self.assertEqual(cooking_scan.classify_status("待掌握", "探索菜肴"), "unlearned")
        self.assertEqual(cooking_scan.classify_status("", ""), "unknown")

    def test_cards_need_a_real_frame(self) -> None:
        self.assertEqual(cooking_scan.find_cards(None), [])
        self.assertIsNone(cooking_scan.measure_scroll(None, np.zeros((720, 1280, 3), dtype=np.uint8)))

    @staticmethod
    def _card_frame(offset: int = 0) -> np.ndarray:
        """Cream cards with the game's row spacing on a dark background, shifted by ``offset`` px.

        Every row carries a dish picture of its own grey, as real rows differ
        only by what is on the plate.
        """
        frame = np.full((720, 1280, 3), 40, dtype=np.uint8)
        for row in range(6):
            for x0, x1 in cooking_scan.CARD_COLUMNS:
                top = 100 + row * 154 + offset
                cv2.rectangle(frame, (x0, top), (x1, top + 148), (215, 230, 235), -1)
                shade = 60 + row * 30
                cv2.circle(frame, ((x0 + x1) // 2, top + 74), 46, (shade, shade, shade), -1)
        return frame

    def test_rows_are_told_apart_across_their_narrow_gap(self) -> None:
        # The six dark rows between two cards used to be smeared away, which
        # merged the bottom two rows and dropped them from the list.
        self.assertEqual(sorted({card.top for card in cooking_scan.find_cards(self._card_frame())}), [100, 254, 408, 562])
        self.assertEqual(len(cooking_scan.clickable_cards(self._card_frame())), 12)

    def test_unchanged_list_is_told_from_a_moved_one(self) -> None:
        frame = self._card_frame()
        self.assertEqual(cooking_scan.measure_scroll(frame, frame, 384), (0, 1.0))
        self.assertEqual(cooking_scan.measure_scroll(frame, self._card_frame(offset=2), 384), (0, 1.0))
        moved = self._card_frame(offset=-330)
        self.assertFalse(cooking_scan.list_is_unchanged(frame, moved))
        self.assertEqual(cooking_scan.measure_scroll(frame, moved, 384)[0], 330)

    def test_tab_name_survives_noisy_banner_text(self) -> None:
        runtime = _Runtime()
        cases = [(["简单"], "简单"), (["上", "宴客"], "宴客"), (["苟单"], "简单"), (["未来"], "未来"), ([], "")]
        for hits, expected in cases:
            with self.subTest(hits=hits):
                runtime.ocr = lambda **_kwargs: [SimpleNamespace(text=text) for text in hits]
                self.assertEqual(cooking_scan.read_tab_label(runtime, frame=runtime.capture()), expected)


class TestExploreScreen(unittest.TestCase):
    """The explore screen's slot reader, tooltip card and category mapping."""

    @staticmethod
    def _hits(*items):
        return [SimpleNamespace(text=text, box=box) for text, box in items]

    def test_unknown_slots_are_read_in_recipe_order(self) -> None:
        runtime = _Runtime()
        runtime.ocr = lambda **_kwargs: self._hits(
            ("???", (124, 93, 35, 19)),
            ("???", (299, 93, 34, 19)),
            ("???", (123, 130, 37, 24)),
            ("2", (81, 92, 14, 17)),  # a slot's count badge
            ("?", (70, 95, 16, 23)),  # a slot's round icon
        )
        cells = cooking_research.slot_cells(runtime, runtime.capture())
        self.assertEqual([cell.index for cell in cells], [0, 1, 2])
        self.assertTrue(all(cell.unknown for cell in cells))

    def test_a_filled_slot_shows_its_category(self) -> None:
        runtime = _Runtime()
        runtime.ocr = lambda **_kwargs: self._hits(
            ("鱼类", (108, 86, 39, 21)),
            ("???", (286, 87, 36, 21)),
        )
        cells = cooking_research.slot_cells(runtime, runtime.capture())
        self.assertEqual([(cell.unknown, cell.label) for cell in cells], [(False, "鱼类"), (True, "unknown")])

    def test_known_slots_steer_the_pairing(self) -> None:
        slots = parse_ingredients([{"name": "鱼类"}, {"name": "菠萝"}])
        cells = [cooking_research.SlotCell(0, False, "鱼类"), cooking_research.SlotCell(1, True, "unknown")]
        pairing = cooking_research.assign_slots(cells, slots)
        self.assertEqual(pairing[0].label, "鱼类")
        self.assertEqual(pairing[1].label, "菠萝")

    def test_a_two_unit_ingredient_is_drawn_as_two_slots(self) -> None:
        # 炒鲜蔬 asks for 蔬菜类 x2; the screen shows two slots.
        slots = parse_ingredients([{"name": "蔬菜类", "count": 2}])
        cells = [cooking_research.SlotCell(0, True, "unknown"), cooking_research.SlotCell(1, True, "unknown")]
        pairing = cooking_research.assign_slots(cells, slots)
        self.assertEqual([pairing[index].label for index in (0, 1)], ["蔬菜类", "蔬菜类"])

    def test_two_different_ingredients_keep_their_order(self) -> None:
        # 甘蔬米酪: 稻米 + 蔬菜类; 握鱼大手卷: 海鱼 + 蔬菜类 + 稻米(特优).
        cases = (
            ([{"name": "稻米", "count": 1}, {"name": "蔬菜类", "count": 1}], ["稻米", "蔬菜类"]),
            (
                [{"name": "海鱼", "count": 1}, {"name": "蔬菜类", "count": 1}, {"name": "稻米 (特优)", "count": 1}],
                ["海鱼", "蔬菜类", "稻米(特优)"],
            ),
        )
        for raw, expected in cases:
            with self.subTest(raw=raw):
                slots = parse_ingredients(raw)
                cells = [cooking_research.SlotCell(i, True, "unknown") for i in range(len(expected))]
                pairing = cooking_research.assign_slots(cells, slots)
                self.assertEqual([pairing[i].label for i in range(len(expected))], expected)

    def test_slot_cells_land_on_the_right_column(self) -> None:
        # Label positions measured on live frames: 124 / 299, rows 93 / 130.
        self.assertEqual(cooking_research._slot_position((124, 93, 35, 19)), (0, 0))
        self.assertEqual(cooking_research._slot_position((299, 93, 34, 19)), (0, 1))
        self.assertEqual(cooking_research._slot_position((123, 130, 37, 24)), (1, 0))

    def test_pairing_falls_back_to_the_slot_order(self) -> None:
        slots = parse_ingredients([{"name": "谷物类"}, {"name": "稻米"}, {"name": "奶"}])
        cells = [cooking_research.SlotCell(index, True, "unknown") for index in range(3)]
        pairing = cooking_research.assign_slots(cells, slots)
        self.assertEqual([pairing[index].label for index in range(3)], ["谷物类", "稻米", "奶"])

    def test_category_axes_choose_the_narrowest_rail(self) -> None:
        cases = {
            "稻米": ("谷物", "全部"),
            "蔬菜类": ("蔬菜", "全部"),
            "水果类": ("水果", "全部"),
            "鱼类": ("水生生物", "全部"),
            "海鲜 (特优)": ("海岸生物", "全部"),
            "奶": ("全部",),
        }
        for label, expected in cases.items():
            with self.subTest(label=label):
                slot = parse_ingredients([{"name": label}])[0]
                self.assertEqual(cooking_research.picker_categories(slot), expected)

    def test_misread_category_labels_still_map_to_their_rail(self) -> None:
        self.assertEqual(cooking_research._rail_key("·水果类"), "水果")
        self.assertEqual(cooking_research._rail_key("金部"), "全部")
        self.assertEqual(cooking_research._rail_key("海鲜"), "海岸生物")
        self.assertEqual(cooking_research._rail_key("•水生生物"), "水生生物")
        self.assertEqual(cooking_research._rail_key("·海岸生物"), "海岸生物")

    def test_cells_are_told_apart_by_fill_and_ring_colour(self) -> None:
        frame = _picker_frame()
        self.assertTrue(cooking_research._cell_filled(frame, 136, 243))
        self.assertFalse(cooking_research._cell_filled(frame, 272, 243))
        self.assertEqual(cooking_research.cell_tier(frame, 136, 243), "purple")
        self.assertEqual(cooking_research.cell_tier(frame, 204, 243), "normal")
        self.assertEqual(cooking_research.cell_tier(frame, 340, 243), "gold")

    def test_only_named_categories_allow_any_item(self) -> None:
        category = parse_ingredients([{"name": "蔬菜类"}])[0]
        specific = parse_ingredients([{"name": "稻米"}])[0]
        self.assertTrue(cooking_research._category_slot(category))
        self.assertFalse(cooking_research._category_slot(specific))

    def test_gold_is_never_allowed_and_the_special_tier_needs_purple(self) -> None:
        plain = parse_ingredients([{"name": "蔬菜类"}])[0]
        special = parse_ingredients([{"name": "水果类 (特优)"}])[0]
        self.assertFalse(cooking_research._tier_allowed("gold", plain))
        self.assertTrue(cooking_research._tier_allowed("purple", plain))
        self.assertTrue(cooking_research._tier_allowed("normal", plain))
        self.assertTrue(cooking_research._tier_allowed("purple", special))
        self.assertFalse(cooking_research._tier_allowed("normal", special))

    def test_a_category_slot_takes_any_item_of_that_quality(self) -> None:
        # The picker is already filtered to the slot's category, so any item in
        # it fits as long as its ring quality is allowed (the gold one at 340
        # is not).
        slot = parse_ingredients([{"name": "蔬菜类"}])[0]
        runtime = _PickerRuntime(_picker_frame(), answer=lambda _x, _y: "???")
        found = cooking_research.find_item_cell(runtime, _StubIcons(), slot, IngredientIndex.load())
        self.assertEqual(found[0], 136)

    def test_a_specific_slot_is_only_filled_when_the_icon_matches(self) -> None:
        # 稻米 is one particular item: a grid whose icons are all "别的菜" must
        # leave the slot empty instead of guessing.
        slot = parse_ingredients([{"name": "稻米"}])[0]
        runtime = _PickerRuntime(_picker_frame(), answer=lambda _x, _y: "???")
        with (
            mock.patch("maapetit.agent.cooking_research.open_category", return_value=True),
            mock.patch("maapetit.agent.cooking_research.tray_placeholders", return_value=[]),
            mock.patch("maapetit.agent.cooking_research.on_explore_screen", return_value=True),
        ):
            outcome = cooking_research._fill_slot(runtime, 0, slot, IngredientIndex.load(), _StubIcons(names=("别的菜",)))
        self.assertIsNotNone(outcome)
        self.assertEqual(outcome.reason, "missing_ingredient")
        self.assertEqual(runtime.clicks, [(1204, 279)])  # only the tray slot was opened

    def test_a_specific_slot_is_filled_when_the_icon_matches(self) -> None:
        slot = parse_ingredients([{"name": "稻米"}])[0]
        runtime = _PickerRuntime(_picker_frame(), answer=lambda _x, _y: "???")
        with (
            mock.patch("maapetit.agent.cooking_research.open_category", return_value=True),
            mock.patch("maapetit.agent.cooking_research.tray_placeholders", return_value=[]),
            mock.patch("maapetit.agent.cooking_research.on_explore_screen", return_value=True),
        ):
            outcome = cooking_research._fill_slot(runtime, 0, slot, IngredientIndex.load(), _StubIcons(name="稻米"))
        self.assertIsNone(outcome)
        self.assertEqual(runtime.clicks[0], (1204, 279))
        self.assertEqual(runtime.clicks[1], (136, 240))  # the cell the icons claimed

    def test_a_category_page_takes_the_first_allowed_item_without_matching(self) -> None:
        # 蔬菜类 on the 蔬菜 page: the page is the filter, so no icon matching.
        slot = parse_ingredients([{"name": "蔬菜类"}])[0]
        runtime = _PickerRuntime(_picker_frame(), answer=lambda _x, _y: "蔬菜类")
        icons = _StubIcons(name="蔬菜")
        cell = cooking_research.find_item_cell(runtime, icons, slot, IngredientIndex.load(), "蔬菜")
        self.assertEqual(cell[0], 136)  # the purple one; the gold at 340 is skipped
        self.assertEqual(icons.calls, 0)

    def test_a_close_second_family_is_not_placed(self) -> None:
        # 海鲜 has dozens of candidate species; a winner that barely beats the
        # runner-up must not be clicked (it would put the wrong one in).
        from maapetit.agent.cooking_research import _fill_slot

        slot = parse_ingredients([{"name": "海鲜"}])[0]
        runtime = _PickerRuntime(_picker_frame(), answer=lambda _x, _y: "???")
        icons = _TieIcons(score=0.50, runner_up=0.48)
        with (
            mock.patch("maapetit.agent.cooking_research.open_category", return_value=True),
            mock.patch("maapetit.agent.cooking_research.tray_placeholders", return_value=[]),
            mock.patch("maapetit.agent.cooking_research.on_explore_screen", return_value=True),
            mock.patch("maapetit.agent.cooking_research.cell_tier", return_value="normal"),
        ):
            outcome = _fill_slot(runtime, 0, slot, IngredientIndex.load(), icons)
        self.assertIsNotNone(outcome)
        self.assertEqual(outcome.reason, "missing_ingredient")
        self.assertEqual(runtime.clicks, [(1204, 279)])

    def test_a_clear_winner_is_placed(self) -> None:
        from maapetit.agent.cooking_research import _fill_slot

        slot = parse_ingredients([{"name": "海鲜"}])[0]
        runtime = _PickerRuntime(_picker_frame(), answer=lambda _x, _y: "海鲜")
        icons = _TieIcons(score=0.62, runner_up=0.30)
        with (
            mock.patch("maapetit.agent.cooking_research.open_category", return_value=True),
            mock.patch("maapetit.agent.cooking_research.tray_placeholders", return_value=[]),
            mock.patch("maapetit.agent.cooking_research.on_explore_screen", return_value=True),
            mock.patch("maapetit.agent.cooking_research.cell_tier", return_value="normal"),
        ):
            outcome = _fill_slot(runtime, 0, slot, IngredientIndex.load(), icons)
        self.assertIsNone(outcome)

    def test_item_rows_are_located_after_the_picker_scrolled(self) -> None:
        # The picker scrolls freely, so a scrolled page no longer has its
        # circles on the grid the first page had; the rows are read from the
        # panel's own picture instead of assumed.
        def frame_with_rows(shift: int) -> np.ndarray:
            frame = np.full((720, 1280, 3), 240, dtype=np.uint8)
            frame[:, :] = (235, 240, 240)  # cream panel
            for row in range(7):
                for x in cooking_research.GRID_COLUMNS:
                    y = cooking_research.GRID_ROW0 + row * cooking_research.GRID_PITCH + shift
                    cv2.circle(frame, (x, y), 26, (150, 120, 90), -1)
            return frame

        # A few pixels of slack: a cell is 52 px tall, so the hover still lands
        # on the item even when the row is a little off.
        self.assertLessEqual(abs(cooking_research.grid_offset(frame_with_rows(0))), 6)
        self.assertLessEqual(abs(cooking_research.grid_offset(frame_with_rows(20)) - 20), 6)

    def test_tooltip_lines_tolerate_ocr_slips(self) -> None:
        index = IngredientIndex.load()
        self.assertEqual(index.match("红石蟹").name, "红石蟹")
        self.assertEqual(index.match("红石解").name, "红石蟹")
        self.assertIsNone(index.match("甲壳动物*蟹"))
        self.assertIsNone(index.match("???"))


class TestAfterFullModes(unittest.TestCase):
    """What happens once a dish reaches today's proficiency cap."""

    @staticmethod
    def _cards(count: int):
        return [SimpleNamespace(x=98 + 131 * (i % 3), y=170, top=92, bottom=240, column=i % 3) for i in range(count)]

    def test_top_mode_goes_back_to_the_first_row_after_every_handled_card(self) -> None:
        cookbook = _cookbook(after_full="top")
        cards = self._cards(3)
        with (
            mock.patch.object(cookbook, "_cards_in_frame", return_value=cards),
            mock.patch.object(cookbook, "_select", return_value=_reading("A", "cookable")),
            mock.patch.object(cookbook, "_act", return_value=True) as act,
            mock.patch("maapetit.agent.action.cooking_plan.scan.read_cooking_level", return_value=5),
            mock.patch("maapetit.agent.action.cooking_plan.scan.level_marks", return_value=[]),
        ):
            actions = cookbook._handle_screen(False, "简单", 1, 1)
        self.assertEqual(actions, 1)
        self.assertEqual(act.call_count, 1)
        self.assertTrue(cookbook.rewind)
        self.assertEqual(cookbook.rewind_reason, "mode")

    def test_top_mode_also_rewinds_after_a_skipped_dish(self) -> None:
        cookbook = _cookbook(after_full="top")
        cards = self._cards(3)

        def skip(name, reading, notes, index):
            del reading, notes, index
            cookbook.done[name] = "今日熟练度已满"
            return False

        with (
            mock.patch.object(cookbook, "_cards_in_frame", return_value=cards),
            mock.patch.object(cookbook, "_select", return_value=_reading("A", "full")),
            mock.patch.object(cookbook, "_act", side_effect=skip),
            mock.patch("maapetit.agent.action.cooking_plan.scan.read_cooking_level", return_value=5),
            mock.patch("maapetit.agent.action.cooking_plan.scan.level_marks", return_value=[]),
        ):
            actions = cookbook._handle_screen(False, "简单", 1, 1)
        self.assertEqual(actions, 0)
        self.assertTrue(cookbook.rewind)
        self.assertEqual(cookbook.rewind_reason, "mode")

    def test_in_place_mode_carries_on_without_rewinding(self) -> None:
        cookbook = _cookbook(after_full="in_place")
        cards = self._cards(2)

        def skip(name, reading, notes, index):
            del reading, notes, index
            cookbook.done[name] = "今日熟练度已满"
            return False

        with (
            mock.patch.object(cookbook, "_cards_in_frame", return_value=cards),
            mock.patch.object(
                cookbook, "_select", side_effect=lambda card: _reading("A" if card.x < 200 else "B", "full")
            ),
            mock.patch.object(cookbook, "_act", side_effect=skip),
            mock.patch.object(cookbook, "_visible_cards", return_value=cards),
            mock.patch("maapetit.agent.action.cooking_plan.scan.read_cooking_level", return_value=5),
            mock.patch("maapetit.agent.action.cooking_plan.scan.level_marks", return_value=[]),
        ):
            actions = cookbook._handle_screen(False, "简单", 1, 1)
        self.assertEqual(actions, 0)
        self.assertFalse(cookbook.rewind)
        self.assertEqual(set(cookbook.done), {"A", "B"})

    def test_default_mode_is_in_place(self) -> None:
        self.assertEqual(AFTER_FULL_DEFAULT, "in_place")
        self.assertEqual(_cookbook().after_full, "in_place")
        self.assertEqual(_cookbook(after_full="nonsense").after_full, "in_place")


class TestExploreIsSeparate(unittest.TestCase):
    def test_the_plan_skips_unlearned_dishes_and_never_explores(self) -> None:
        cookbook = _cookbook(allow_explore=False)
        with mock.patch("maapetit.agent.action.cooking_plan.run_research_recipe") as research:
            self.assertFalse(cookbook._act("B", _reading("B", "unlearned"), {}, 0))
        research.assert_not_called()
        self.assertIn("B", cookbook.done)
        self.assertTrue(any("未开启自动探索" in line for line in cookbook.runtime.logs))

    def test_the_plan_loop_does_not_explore_by_default(self) -> None:
        import inspect

        signature = inspect.signature(run_cooking_plan_loop)
        self.assertFalse(signature.parameters["allow_explore"].default)


class TestLevelLock(unittest.TestCase):
    def test_level_marks_pair_the_label_with_the_number_below(self) -> None:
        runtime = _Runtime()
        runtime.ocr = lambda **_kwargs: [
            SimpleNamespace(text="Lv.", box=(214, 484, 30, 23)),
            SimpleNamespace(text="6", box=(219, 499, 22, 28)),
            SimpleNamespace(text="待掌握", box=(54, 89, 60, 27)),
        ]
        marks = cooking_scan.level_marks(runtime, runtime.capture())
        self.assertEqual(marks, [(229, 495, 6)])
        card = SimpleNamespace(x=229, top=444, bottom=592, column=1, y=518)
        self.assertEqual(cooking_scan.card_level_mark(marks, card), 6)
        other = SimpleNamespace(x=98, top=92, bottom=240, column=0, y=166)
        self.assertEqual(cooking_scan.card_level_mark(marks, other), 0)

    def test_a_locked_card_is_never_opened(self) -> None:
        cookbook = _cookbook()
        cookbook.level = 5
        cards = [SimpleNamespace(x=229, y=518, top=444, bottom=592, column=1)]
        with (
            mock.patch.object(cookbook, "_cards_in_frame", return_value=cards),
            mock.patch("maapetit.agent.action.cooking_plan.scan.read_cooking_level", return_value=5),
            mock.patch("maapetit.agent.action.cooking_plan.scan.level_marks", return_value=[(229, 494, 7)]),
            mock.patch.object(cookbook, "_select") as select,
            mock.patch.object(cookbook, "_act") as act,
        ):
            actions = cookbook._handle_screen(False, "招牌", 1, 1)
        select.assert_not_called()
        act.assert_not_called()
        self.assertEqual(actions, 0)
        self.assertEqual(cookbook.locked, 1)
        self.assertTrue(any("等级未达" in line for line in cookbook.runtime.logs))

    def test_a_card_the_level_has_reached_is_opened(self) -> None:
        cookbook = _cookbook()
        cards = [SimpleNamespace(x=229, y=518, top=444, bottom=592, column=1)]
        with (
            mock.patch.object(cookbook, "_cards_in_frame", return_value=cards),
            mock.patch("maapetit.agent.action.cooking_plan.scan.read_cooking_level", return_value=6),
            mock.patch("maapetit.agent.action.cooking_plan.scan.level_marks", return_value=[(229, 494, 6)]),
            mock.patch.object(cookbook, "_select", return_value=_reading("A", "full")) as select,
            mock.patch.object(cookbook, "_act", return_value=False),
        ):
            cookbook._handle_screen(False, "招牌", 1, 1)
        select.assert_called_once()

    def test_the_banquet_tab_is_skipped_below_level_eight(self) -> None:
        cookbook = _cookbook()
        cookbook.level = 7
        with mock.patch.object(cookbook, "_scan_pass") as scan_pass:
            actions = cookbook._run_tab("宴客")
        scan_pass.assert_not_called()
        self.assertEqual(actions, 0)
        self.assertTrue(any("宴客" in line and "跳过" in line for line in cookbook.runtime.logs))

    def test_a_tab_that_shows_its_level_gate_is_skipped(self) -> None:
        cookbook = _cookbook()
        cookbook.level = 6
        with (
            mock.patch("maapetit.agent.action.cooking_plan.scan.tab_locked_notice", return_value=True),
            mock.patch.object(cookbook, "_scan_pass") as scan_pass,
        ):
            actions = cookbook._run_tab("宴客")
        scan_pass.assert_not_called()
        self.assertEqual(actions, 0)

    def test_a_round_without_actions_repeats_when_the_level_rose(self) -> None:
        cookbook = _cookbook()
        with (
            mock.patch.object(cookbook, "_sweep_tabs", return_value=0) as sweep,
            mock.patch.object(cookbook, "_refresh_level", side_effect=[5, 6, 6]),
        ):
            cookbook.run()
        self.assertEqual(sweep.call_count, 2)
        self.assertTrue(any("升到 6 级" in line for line in cookbook.runtime.logs))

    def test_a_round_with_actions_does_not_repeat(self) -> None:
        cookbook = _cookbook()
        with (
            mock.patch.object(cookbook, "_sweep_tabs", return_value=2) as sweep,
            mock.patch.object(cookbook, "_refresh_level", return_value=6),
        ):
            cookbook.run()
        self.assertEqual(sweep.call_count, 1)


class TestCandidateNames(unittest.TestCase):
    """The icon families a slot accepts must be derivable from its label alone."""

    @classmethod
    def setUpClass(cls) -> None:
        from maapetit.agent.cooking_icons import IngredientIcons

        cls.catalog = load_recipe_catalog()
        cls.index = IngredientIndex.load()
        cls.icons = IngredientIcons(ROOT / "resource" / "data" / "ingredient_icons.json")

    def _names(self, dish: str, position: int):
        slots = parse_ingredients(self.catalog[dish]["ingredients"])
        return cooking_research._candidate_names(slots[position], self.index, self.icons)

    @unittest.skipUnless((ROOT / "resource" / "data" / "ingredient_icons.json").is_file(), "icon library not built")
    def test_a_quality_suffix_is_not_part_of_the_icon_name(self) -> None:
        # 握鱼大手卷's third slot is 稻米 (特优): the family is 稻米, not 稻米特优.
        if "握鱼大手卷" not in self.catalog:
            self.skipTest("dish not in the catalog")
        names = self._names("握鱼大手卷", 2)
        self.assertIn("稻米", names)

    @unittest.skipUnless((ROOT / "resource" / "data" / "ingredient_icons.json").is_file(), "icon library not built")
    def test_a_fish_family_label_resolves_through_tags(self) -> None:
        # 汤汁番茄鱼 asks for 河鱼, which is no icon family of its own.
        if "汤汁番茄鱼" not in self.catalog:
            self.skipTest("dish not in the catalog")
        slots = parse_ingredients(self.catalog["汤汁番茄鱼"]["ingredients"])
        fish = [i for i, slot in enumerate(slots) if "鱼" in slot.label]
        self.assertTrue(fish)
        names = self._names("汤汁番茄鱼", fish[0])
        self.assertGreater(len(names), 20)
        self.assertNotIn("河鱼", names)

    @unittest.skipUnless((ROOT / "resource" / "data" / "ingredient_icons.json").is_file(), "icon library not built")
    def test_every_cooking_recipe_slot_has_candidates(self) -> None:
        if len(self.icons) == 0:
            self.skipTest("icon library not built")
        families = set(self.icons.names())
        empty = []
        for dish, recipe in self.catalog.items():
            for slot in parse_ingredients(recipe.get("ingredients")):
                names = cooking_research._candidate_names(slot, self.index, self.icons)
                if names is not None and not (set(names) & families):
                    empty.append((dish, slot.label))
        self.assertEqual(empty, [])

    def test_a_broad_category_slot_stays_open(self) -> None:
        names = self._names("炒鲜蔬", 0)
        self.assertIsNone(names)  # 蔬菜类: any item of the page fits


class _FishPage:
    """A 水生生物 list: cells in reading order, four per row, seven rows visible.

    Scrolling moves three rows at a time like the real picker, so a short list
    has nowhere to scroll and a long one must be walked page by page.
    """

    ROWS_PER_PAGE = 3

    def __init__(self, cells):
        self.cells = list(cells)
        self.page = 0
        self.scrolls = 0

    @property
    def rows(self) -> int:
        columns = len(cooking_research.GRID_COLUMNS)
        return -(-len(self.cells) // columns)

    @property
    def last_page(self) -> int:
        extra = self.rows - cooking_research.GRID_ROWS
        return 0 if extra <= 0 else -(-extra // self.ROWS_PER_PAGE)

    def frame(self) -> dict:
        visible = {}
        columns = cooking_research.GRID_COLUMNS
        for row in range(cooking_research.GRID_ROWS):
            first = (self.page * self.ROWS_PER_PAGE + row) * len(columns)
            for column, x in enumerate(columns):
                index = first + column
                if index < len(self.cells) and self.cells[index]:
                    y = cooking_research.GRID_ROW0 + row * cooking_research.GRID_PITCH
                    visible[(x, y)] = self.cells[index]
        return visible

    def scroll(self, *, up: bool) -> int:
        self.scrolls += 1
        target = max(0, self.page - 1) if up else min(self.last_page, self.page + 1)
        moved = 90 if target != self.page else 0
        self.page = target
        return moved


class _FishRuntime:
    """A picker window showing one page of a :class:`_FishPage`."""

    stopped = False

    def __init__(self, page):
        self.page = page
        self.logs: list[str] = []

    def capture(self):
        return self.page.frame()

    def sleep(self, _seconds) -> None:
        return None

    def log(self, message, **_kwargs) -> None:
        self.logs.append(message)


class TestFishOrder(unittest.TestCase):
    """A fish slot that names no fish is filled from where fish sit on the page.

    The page lists 顶级 -> 特优 -> 普通 from the top, and inside each quality the
    freshwater fish come before the sea fish, so the two ends of a quality band
    are the two water types.
    """

    # row0 gold gold purple purple / row1 purple normal normal normal /
    # row2 normal normal - -  (the user's last row: two fish, two empty cells)
    LIST = ("gold", "gold", "purple", "purple", "purple", "normal", "normal", "normal", "normal", "normal", "", "")

    def _slot(self, label: str):
        return parse_ingredients([{"name": label}])[0]

    def _run(self, slot, page, *, water=""):
        runtime = _FishRuntime(page)
        icons = mock.Mock()
        icons.names.return_value = ("甲鱼", "乙鱼")
        with (
            mock.patch.object(cooking_research, "grid_offset", return_value=0),
            mock.patch.object(cooking_research, "_fish_cell_filled", side_effect=lambda frame, x, y: (x, y) in frame),
            mock.patch.object(cooking_research, "_fish_ring_tier", side_effect=lambda frame, x, y: frame.get((x, y), "")),
            mock.patch.object(cooking_research, "_picker_page", side_effect=lambda _runtime, up: page.scroll(up=up)),
            mock.patch.object(cooking_research, "_water_of_cell", return_value=water),
        ):
            cell = cooking_research._fish_cell_by_order(runtime, slot, icons, IngredientIndex.load())
        return cell, runtime

    def test_the_six_quality_and_water_rules(self) -> None:
        # 淡水在前: 淡水/未说明 takes the first fish of the band, 海水 the last.
        cases = (
            ("淡水鱼(顶级)", (136, 243)),
            ("海鱼(顶级)", (204, 243)),
            ("淡水鱼(特优)", (272, 243)),
            ("海鱼(特优)", (136, 312)),
            ("鱼类", (204, 312)),
            ("海鱼", (204, 381)),
        )
        for label, expected in cases:
            with self.subTest(label=label):
                cell, _runtime = self._run(self._slot(label), _FishPage(self.LIST))
                self.assertEqual(cell, expected)

    def test_a_row_mixing_two_qualities_does_not_move_the_band(self) -> None:
        # Row 0 holds gold and purple side by side: the last gold is the second
        # cell, not something read from the row as a whole.
        cell, _runtime = self._run(self._slot("海鱼(顶级)"), _FishPage(self.LIST))
        self.assertEqual(cell, (204, 243))
        cell, _runtime = self._run(self._slot("淡水鱼(特优)"), _FishPage(self.LIST))
        self.assertEqual(cell, (272, 243))
        # ...and the last purple is the first cell of the next row.
        self.assertEqual(self._run(self._slot("海鱼(特优)"), _FishPage(self.LIST))[0], (136, 312))

    def test_the_last_row_of_two_fish_is_read_past_its_empty_cells(self) -> None:
        page = _FishPage(self.LIST)
        cell, _runtime = self._run(self._slot("海鱼"), page)
        self.assertEqual(cell, (204, 381))  # the second of the two, never the empty cells
        self.assertEqual(page.page, page.last_page)

    def test_a_missing_quality_band_reports_missing(self) -> None:
        cells = ("gold", "purple", "normal", "normal")
        cell, runtime = self._run(self._slot("淡水鱼(特优)"), _FishPage(cells))
        self.assertEqual(cell, (204, 243))  # the only purple
        cell, _runtime = self._run(self._slot("淡水鱼(顶级)"), _FishPage(("purple", "normal")))
        self.assertIsNone(cell)

    def test_a_band_without_its_sea_section_is_not_filled_with_a_fresh_fish(self) -> None:
        # Only freshwater fish left in 普通, but the slot asks for 海水.
        cell, runtime = self._run(self._slot("海鱼"), _FishPage(("gold", "normal", "normal", "normal")), water="fresh")
        self.assertIsNone(cell)
        self.assertTrue(any("另一种水域" in line for line in runtime.logs))

    def test_an_unclear_water_type_does_not_block_the_fish(self) -> None:
        # The matcher cannot always tell; a cell it cannot read is still used.
        cell, _runtime = self._run(self._slot("海鱼"), _FishPage(self.LIST), water="")
        self.assertEqual(cell, (204, 381))

    def test_short_list_does_not_scroll(self) -> None:
        page = _FishPage(("normal", "normal"))
        runtime = _FishRuntime(page)
        with (
            mock.patch.object(cooking_research, "grid_offset", return_value=0),
            mock.patch.object(cooking_research, "_fish_cell_filled", side_effect=lambda frame, x, y: (x, y) in frame),
            mock.patch.object(cooking_research, "_fish_ring_tier", side_effect=lambda frame, x, y: frame.get((x, y), "")),
            mock.patch.object(cooking_research, "_picker_page", side_effect=lambda _runtime, up: page.scroll(up=up)),
        ):
            cooking_research._picker_to_first_row(runtime)
            self.assertEqual(page.scrolls, 1)  # one try, then it is already at the top
            cooking_research._picker_last_row(runtime)
            self.assertEqual(page.scrolls, 2)  # one try, nothing below the first row

    def test_a_long_list_is_walked_to_its_end_and_then_stops(self) -> None:
        cells = ["normal"] * 60  # fifteen rows: more than one screenful
        page = _FishPage(cells)
        self.assertEqual(page.last_page, 3)
        runtime = _FishRuntime(page)
        with (
            mock.patch.object(cooking_research, "grid_offset", return_value=0),
            mock.patch.object(cooking_research, "_fish_cell_filled", side_effect=lambda frame, x, y: (x, y) in frame),
            mock.patch.object(cooking_research, "_fish_ring_tier", side_effect=lambda frame, x, y: frame.get((x, y), "")),
            mock.patch.object(cooking_research, "_picker_page", side_effect=lambda _runtime, up: page.scroll(up=up)),
        ):
            cooking_research._picker_last_row(runtime)
            self.assertEqual(page.page, page.last_page)
            self.assertEqual(page.scrolls, page.last_page + 1)  # the last try moves nothing
            cooking_research._picker_to_first_row(runtime)
            self.assertEqual(page.page, 0)
            self.assertEqual(page.scrolls, 2 * page.last_page + 2)

    def test_a_sea_fish_is_taken_from_the_last_page(self) -> None:
        cells = ["gold"] * 4 + ["normal"] * 56
        page = _FishPage(cells)
        cell, _runtime = self._run(self._slot("海鱼"), page)
        self.assertEqual(page.page, page.last_page)
        # The very last fish of the list, wherever the last page put it.
        row, column = divmod(len(cells) - 1, len(cooking_research.GRID_COLUMNS))
        y = cooking_research.GRID_ROW0 + (row - page.last_page * _FishPage.ROWS_PER_PAGE) * cooking_research.GRID_PITCH
        self.assertEqual(cell, (cooking_research.GRID_COLUMNS[column], y))

    def test_a_specific_fish_still_uses_the_icon_library(self) -> None:
        # 秋刀鱼 names one species, so the page order must not be used at all.
        from maapetit.agent.cooking_icons import IconMatch

        slot = self._slot("秋刀鱼")
        icons = mock.Mock()
        icons.names.return_value = ("秋刀鱼",)
        icons.match.return_value = IconMatch("秋刀鱼", 0.9, 0.1)
        runtime = _PickerRuntime(_picker_frame(), answer=lambda _x, _y: "秋刀鱼")
        order = mock.Mock(return_value=None)
        with (
            mock.patch.object(cooking_research, "_candidate_names", return_value=["秋刀鱼"]),
            mock.patch.object(cooking_research, "_fish_cell_by_order", new=order),
        ):
            cell = cooking_research.find_item_cell(runtime, icons, slot, IngredientIndex.load(), "水生生物")
        order.assert_not_called()
        icons.match.assert_called()
        self.assertIsNotNone(cell)

    def test_a_clearly_correct_fish_beats_the_first_unreadable_one(self) -> None:
        # 海鱼: the band's last cell cannot be read, the one before it is clearly
        # a sea fish — the page order alone would take the unreadable one.
        page = _FishPage(("gold", "normal", "normal", "normal"))
        runtime = _FishRuntime(page)
        icons = mock.Mock()
        icons.names.return_value = ("甲鱼", "乙鱼")
        waters = {(340, 243): "", (272, 243): "sea"}

        with (
            mock.patch.object(cooking_research, "grid_offset", return_value=0),
            mock.patch.object(cooking_research, "_fish_cell_filled", side_effect=lambda frame, x, y: (x, y) in frame),
            mock.patch.object(cooking_research, "_fish_ring_tier", side_effect=lambda frame, x, y: frame.get((x, y), "")),
            mock.patch.object(cooking_research, "_picker_page", side_effect=lambda _runtime, up: page.scroll(up=up)),
            mock.patch.object(
                cooking_research,
                "_water_of_cell",
                side_effect=lambda _icons, _frame, x, y, _index: waters.get((x, y), ""),
            ),
        ):
            cell = cooking_research._fish_cell_by_order(runtime, self._slot("海鱼"), icons, IngredientIndex.load())
        self.assertEqual(cell, (272, 243))

    def test_the_page_order_still_decides_when_no_water_can_be_read(self) -> None:
        page = _FishPage(("normal", "normal", "normal"))
        runtime = _FishRuntime(page)
        icons = mock.Mock()
        icons.names.return_value = ("甲鱼", "乙鱼")
        with (
            mock.patch.object(cooking_research, "grid_offset", return_value=0),
            mock.patch.object(cooking_research, "_fish_cell_filled", side_effect=lambda frame, x, y: (x, y) in frame),
            mock.patch.object(cooking_research, "_fish_ring_tier", side_effect=lambda frame, x, y: frame.get((x, y), "")),
            mock.patch.object(cooking_research, "_picker_page", side_effect=lambda _runtime, up: page.scroll(up=up)),
            mock.patch.object(cooking_research, "_water_of_cell", return_value=""),
        ):
            cell = cooking_research._fish_cell_by_order(runtime, self._slot("海鱼"), icons, IngredientIndex.load())
        self.assertEqual(cell, (272, 243))  # the last fish of the band
        self.assertTrue(any("按页序用格子" in line for line in runtime.logs))

    def test_a_scroll_that_measured_nothing_is_tried_again(self) -> None:
        # A failed template match must not be mistaken for the end of the list.
        runtime = _FishRuntime(_FishPage(("normal",)))
        with mock.patch.object(cooking_research, "_picker_swipe", side_effect=[0, 90]) as swipe:
            self.assertEqual(cooking_research._picker_page(runtime, up=False), 90)
        self.assertEqual(swipe.call_count, 2)
        self.assertTrue(any("再试一次" in line for line in runtime.logs))
        with mock.patch.object(cooking_research, "_picker_swipe", return_value=0) as swipe:
            self.assertEqual(cooking_research._picker_page(runtime, up=True), 0)
        self.assertEqual(swipe.call_count, 2)  # two tries, then it really is the end

    def test_a_weak_water_match_does_not_overrule_the_page_order(self) -> None:
        from maapetit.agent.cooking_icons import IconMatch

        index = IngredientIndex.load()
        sea_names = set(index.names_with_any_tag({"sea_fish"}))
        families = tuple(index.names_with_any_tag({"sea_fish", "freshwater_fish"}))
        frame = np.zeros((720, 1280, 3), np.uint8)

        class _Icons:
            def __init__(self, sea_score, fresh_score):
                self.sea_score = sea_score
                self.fresh_score = fresh_score

            def names(self):
                return families

            def match(self, _frame, _x, _y, wanted=None):
                name = sorted(wanted)[0] if wanted else ""
                score = self.sea_score if name in sea_names else self.fresh_score
                return IconMatch(name, score, score - 0.1)

        self.assertEqual(cooking_research._water_of_cell(_Icons(0.62, 0.30), frame, 136, 243, index), "sea")
        self.assertEqual(cooking_research._water_of_cell(_Icons(0.50, 0.30), frame, 136, 243, index), "")
        self.assertEqual(cooking_research._water_of_cell(_Icons(0.30, 0.64), frame, 136, 243, index), "fresh")

    @staticmethod
    def _bgr(hue: int, sat: int, value: int = 210):
        """A BGR colour from HSV, so the test uses the values measured on screen."""
        return tuple(int(v) for v in cv2.cvtColor(np.uint8([[[hue, sat, value]]]), cv2.COLOR_HSV2BGR)[0][0])

    def test_a_real_purple_fish_ring_is_only_read_by_the_fish_reader(self) -> None:
        # Measured on the user's screenshots: the 特优 fish ring is (H=144, S=49).
        # The generic reader needs S>=60 and therefore sees no ring at all; the
        # fish reader must still call it purple.
        frame = np.full((720, 1280, 3), 240, dtype=np.uint8)
        frame[:, :] = (235, 240, 240)  # cream panel
        ring = self._bgr(144, 49, 200)
        plate = self._bgr(110, 200, 140)
        cv2.circle(frame, (136, 243), 26, ring, -1)
        cv2.circle(frame, (136, 243), 12, plate, -1)
        self.assertEqual(cooking_research.cell_tier(frame, 136, 243), "")  # nothing to read
        self.assertEqual(cooking_research._fish_ring_tier(frame, 136, 243), "purple")

    def test_the_tan_top_ring_is_gold(self) -> None:
        # Measured: the first cell of the page is a tan ring (H=21, S=182); the
        # cream panel around it is H=27, S<=40, so only the saturation tells.
        frame = np.full((720, 1280, 3), 240, dtype=np.uint8)
        frame[:, :] = (235, 240, 240)
        cv2.circle(frame, (136, 243), 28, self._bgr(21, 182, 230), -1)
        cv2.circle(frame, (136, 243), 20, self._bgr(110, 200, 140), -1)
        self.assertEqual(cooking_research._fish_ring_tier(frame, 136, 243), "gold")
        self.assertEqual(cooking_research._fish_ring_tier(frame, 204, 243), "normal")  # plain plate

    def test_a_pale_fish_is_not_an_empty_cell(self) -> None:
        # A white fish: mean saturation ~30 over its middle, under the 80 floor
        # of the shared reader, but its eye/fin pixels reach 89-141 on screen.
        frame = np.full((720, 1280, 3), 240, dtype=np.uint8)
        frame[:, :] = (235, 240, 240)
        cv2.circle(frame, (136, 243), 24, self._bgr(30, 31, 235), -1)  # the pale body
        cv2.circle(frame, (141, 238), 3, self._bgr(10, 200, 150), -1)  # an eye
        self.assertFalse(cooking_research._cell_filled(frame, 136, 243))
        self.assertTrue(cooking_research._fish_cell_filled(frame, 136, 243))
        # ...while a real empty cell (uniform cream, max S about 28) stays empty.
        self.assertFalse(cooking_research._fish_cell_filled(frame, 204, 243))

    def test_the_live_fish_page_reads_as_special_then_normal(self) -> None:
        # A real 1280x720 frame of the 水生生物 page (kept outside the repo, in
        # .build).  On this geometry the ring sits 19-25 px from the cell
        # centre; sampling further out pulled the cream panel in and flipped
        # cells between purple and normal, so this is the regression that pins
        # the calibrated band.
        frame = _load_frame(LIVE_FISH_FRAME)
        if frame is None:
            self.skipTest("live fish frame not available")
        cells = cooking_research._fish_cells_on_screen(frame)
        self.assertGreaterEqual(len(cells), 24)  # the page is full, white fish included
        tiers = [tier for tier, _x, _y in cells]
        transitions = sum(1 for a, b in zip(tiers, tiers[1:]) if a != b)
        self.assertEqual(transitions, 1, tiers)  # one 特优 -> 普通 boundary, no flip-flop
        self.assertEqual(tiers[0], "purple")
        self.assertEqual(tiers[-1], "normal")
        self.assertNotIn("gold", tiers)  # the visible part of this page has no 顶级 cell

    def test_the_six_rules_on_a_painted_page(self) -> None:
        # Everything below goes through the real pixel readers (grid_offset,
        # _cell_filled, cell_tier); only the scroll is stubbed, because the
        # whole page fits on one screen.
        def painted() -> np.ndarray:
            frame = np.full((720, 1280, 3), 240, dtype=np.uint8)
            frame[:, :] = (235, 240, 240)  # cream panel
            rings = {
                "gold": (30, 160, 230),
                "purple": (200, 100, 180),
                "normal": (230, 180, 60),
            }
            layout = (
                ("gold", "gold", "purple", "purple"),
                ("purple", "normal", "normal", "normal"),
                ("normal", "normal", "", ""),
            )
            for row, tiers in enumerate(layout):
                for column, tier in enumerate(tiers):
                    if not tier:
                        continue
                    x = cooking_research.GRID_COLUMNS[column]
                    y = cooking_research.GRID_ROW0 + row * cooking_research.GRID_PITCH
                    cv2.circle(frame, (x, y), 26, rings[tier], -1)
                    cv2.circle(frame, (x, y), 20, (20, 60, 140), -1)
            return frame

        cases = (
            ("淡水鱼(顶级)", (0, 0)),
            ("海鱼(顶级)", (0, 1)),
            ("淡水鱼(特优)", (0, 2)),
            ("海鱼(特优)", (1, 0)),
            ("鱼类", (1, 1)),
            ("海鱼", (2, 1)),
        )
        frame = painted()
        offset = cooking_research.grid_offset(frame)  # the page's own row shift
        for label, (row, column) in cases:
            with self.subTest(label=label):
                runtime = _PickerRuntime(frame, answer=lambda _x, _y: "???")
                icons = mock.Mock()
                icons.names.return_value = ("甲鱼", "乙鱼")
                with mock.patch.object(cooking_research, "_picker_page", return_value=0):
                    cell = cooking_research._fish_cell_by_order(
                        runtime, self._slot(label), icons, IngredientIndex.load()
                    )
                self.assertEqual(cell[0], cooking_research.GRID_COLUMNS[column])
                self.assertLessEqual(
                    abs(cell[1] - (cooking_research.GRID_ROW0 + row * cooking_research.GRID_PITCH + offset)), 2
                )

    @unittest.skipUnless((ROOT / "resource" / "data" / "ingredient_icons.json").is_file(), "icon library not built")
    def test_a_fish_slot_never_asks_the_icon_matcher(self) -> None:
        from maapetit.agent.cooking_icons import IngredientIcons

        # The real library, so 海鱼 really resolves to dozens of species.
        icons = mock.MagicMock(wraps=IngredientIcons(ROOT / "resource" / "data" / "ingredient_icons.json"))
        slot = self._slot("海鱼")
        page = _FishPage(self.LIST)
        runtime = _FishRuntime(page)
        with (
            mock.patch.object(cooking_research, "grid_offset", return_value=0),
            mock.patch.object(cooking_research, "_fish_cell_filled", side_effect=lambda frame, x, y: (x, y) in frame),
            mock.patch.object(cooking_research, "_fish_ring_tier", side_effect=lambda frame, x, y: frame.get((x, y), "")),
            mock.patch.object(cooking_research, "_picker_page", side_effect=lambda _r, up: page.scroll(up=up)),
            mock.patch.object(cooking_research, "_water_of_cell", return_value=""),
        ):
            cell = cooking_research.find_item_cell(runtime, icons, slot, IngredientIndex.load(), "水生生物")
        icons.match.assert_not_called()
        self.assertEqual(cell, (204, 381))

    def test_only_fish_labels_are_treated_as_fish(self) -> None:
        fish = ("鱼类", "河鱼", "海鱼", "淡水鱼(特优)", "海鱼(顶级)")
        other = ("海鲜", "海鲜(特优)", "虾", "螃蟹", "贝类", "蔬菜类", "稻米")
        for label in fish:
            with self.subTest(label=label):
                self.assertTrue(cooking_research._is_fish_slot(self._slot(label)))
        for label in other:
            with self.subTest(label=label):
                self.assertFalse(cooking_research._is_fish_slot(self._slot(label)))


class _ExploreRuntime(_Runtime):
    """A cooking menu whose cards and panels are dictated by the test."""

    def __init__(self):
        super().__init__()
        self.clicks: list[tuple[int, int]] = []

    def click(self, x: int, y: int, **_kwargs) -> bool:
        self.clicks.append((x, y))
        return True

    def move(self, _x: int, _y: int) -> bool:
        return True

    def swipe(self, *_args, **_kwargs) -> bool:
        return True


def _seq(values):
    """A side effect that walks ``values`` and then keeps returning the last entry."""
    remaining = list(values)

    def step(*_args, **_kwargs):
        if not remaining:
            return None
        return remaining.pop(0) if len(remaining) > 1 else remaining[0]

    return step


def _explore_env(cards, *, names=("香米糕",), catalog=None, outcome=None, level=6, marks=(), card=(), label="简单", scroll=(0,)):
    """Patch everything the explore loop reads; returns (patches, research mock)."""
    from types import SimpleNamespace

    outcome = outcome or SimpleNamespace(learned=True, reason="learned", detail="")
    catalog = catalog if catalog is not None else {"香米糕": {"name": "香米糕"}}
    research = mock.Mock(return_value=outcome)
    name_iter = iter(names)
    patches = (
        mock.patch("maapetit.agent.cooking_explore.ensure_menu", return_value=True),
        mock.patch("maapetit.agent.cooking_explore.load_recipe_catalog", return_value=catalog),
        mock.patch("maapetit.agent.cooking_explore.scan.read_tab_label", return_value=label),
        mock.patch("maapetit.agent.cooking_explore.scan.scroll_to_top"),
        mock.patch("maapetit.agent.cooking_explore.scan.scroll_page", side_effect=_seq(list(scroll))),
        mock.patch("maapetit.agent.cooking_explore.scan.has_row_below", return_value=False),
        mock.patch("maapetit.agent.cooking_explore.scan.tab_locked_notice", return_value=False),
        mock.patch("maapetit.agent.cooking_explore.scan.read_cooking_level", return_value=level),
        mock.patch("maapetit.agent.cooking_explore.scan.level_marks", return_value=list(marks)),
        mock.patch("maapetit.agent.cooking_explore.scan.find_cards", return_value=list(card)),
        mock.patch("maapetit.agent.cooking_explore.scan.keep_frame"),
        mock.patch("maapetit.agent.cooking_explore.scan.read_dish_name", side_effect=lambda *_a, **_k: next(name_iter, "")),
        mock.patch("maapetit.agent.cooking_explore.unlearned_cards", side_effect=_seq([list(entry) for entry in cards])),
        mock.patch("maapetit.agent.cooking_explore.run_research_recipe", new=research),
        mock.patch("maapetit.agent.cooking_explore._switch_tab", return_value=False),
    )
    return patches, research


def _run_explore(runtime, patches, extra=()):
    from types import SimpleNamespace

    from maapetit.agent.cooking_explore import run_explore_loop

    cook = mock.Mock()
    with ExitStack() as stack:
        for patcher in (*patches, *extra, mock.patch("maapetit.agent.action.cooking_plan.run_auto_cook_loop", new=cook)):
            stack.enter_context(patcher)
        result = run_explore_loop(runtime, SimpleNamespace(auto_cook_ready=True))
    return result, cook


class TestExploreLoop(unittest.TestCase):
    """自动探索菜谱 only opens the cards marked 待掌握 and never cooks."""

    def test_only_unlearned_cards_are_opened(self) -> None:
        runtime = _ExploreRuntime()
        patches, research = _explore_env([[(57, 199)], [], []])
        classify = mock.Mock()
        result, cook = _run_explore(
            runtime, patches, (mock.patch("maapetit.agent.cooking_scan.classify_status", new=classify),)
        )
        self.assertEqual(runtime.clicks, [(57, 199)])  # the 待掌握 card, nothing else
        cook.assert_not_called()
        classify.assert_not_called()
        research.assert_called_once()
        self.assertEqual(result.learned, 1)
        text = " ".join(runtime.logs)
        for word in ("做菜计划", "熟练度已满", "开始烹饪", "只探索不烹饪"):
            self.assertNotIn(word, text)
        self.assertIn("自动探索菜谱启动", text)
        self.assertIn("「香米糕」待掌握，进入探索", text)

    def test_a_locked_card_above_the_level_is_not_opened(self) -> None:
        from maapetit.agent.cooking_scan import Card

        runtime = _ExploreRuntime()
        card = Card(x=57, y=232, top=180, bottom=284, column=0)
        patches, research = _explore_env([[(57, 199)], [], []], level=6, marks=[(57, 199, 7)], card=(card,))
        result, cook = _run_explore(runtime, patches)
        self.assertEqual(runtime.clicks, [])
        cook.assert_not_called()
        research.assert_not_called()
        self.assertEqual(result.locked, 1)
        self.assertTrue(any("等级未达" in line for line in runtime.logs))

    def test_a_card_is_clicked_at_its_centre_not_at_its_marker(self) -> None:
        from maapetit.agent.cooking_scan import Card

        runtime = _ExploreRuntime()
        card = Card(x=57, y=232, top=180, bottom=284, column=0)
        patches, research = _explore_env([[(57, 199)], [], []], card=(card,), marks=[(57, 199, 5)])
        _run_explore(runtime, patches)
        self.assertEqual(runtime.clicks, [(57, 232)])
        research.assert_called_once()

    def test_the_same_position_on_two_pages_is_two_dishes(self) -> None:
        # The per-screen state must not carry over: page 2 has a different dish
        # at the very same coordinates.
        runtime = _ExploreRuntime()
        catalog = {"甲菜": {"name": "甲菜"}, "乙菜": {"name": "乙菜"}}
        patches, research = _explore_env(
            [[(85, 199)], [], [(85, 199)], []], names=("甲菜", "乙菜"), catalog=catalog, scroll=(384, 0)
        )
        result, _cook = _run_explore(runtime, patches)
        self.assertEqual(len(runtime.clicks), 2)
        self.assertEqual(research.call_count, 2)
        self.assertEqual(result.learned, 2)

    def test_an_unreadable_name_does_not_loop_on_the_same_card(self) -> None:
        runtime = _ExploreRuntime()
        patches, research = _explore_env([[(57, 199)], []], names=())
        result, _cook = _run_explore(runtime, patches)
        self.assertEqual(len(runtime.clicks), 1)
        research.assert_not_called()
        self.assertEqual(result.skipped, 1)
        self.assertTrue(any("读不出菜名" in line for line in runtime.logs))

    def test_a_dish_missing_from_the_recipe_table_is_skipped_once(self) -> None:
        runtime = _ExploreRuntime()
        patches, research = _explore_env([[(57, 199)], []], names=("外星菜",))
        result, _cook = _run_explore(runtime, patches)
        self.assertEqual(len(runtime.clicks), 1)
        research.assert_not_called()
        self.assertEqual(result.skipped, 1)

    def test_a_handled_dish_is_not_explored_twice(self) -> None:
        from types import SimpleNamespace

        runtime = _ExploreRuntime()
        failed = SimpleNamespace(learned=False, reason="missing_ingredient", detail="背包里没有")
        patches, research = _explore_env(
            [[(57, 199)], [(57, 199)], [], [(57, 199)], []], names=("香米糕", "香米糕", "香米糕"), outcome=failed
        )
        result, _cook = _run_explore(runtime, patches)
        research.assert_called_once()
        self.assertEqual((result.learned, result.failed), (0, 1))

    def test_a_card_that_moved_above_is_caught_by_the_second_pass(self) -> None:
        # Pass 1 explores one dish on the first page and then pages to the end
        # without seeing anything else; the re-sort moves a second dish up, so
        # only the second pass (which starts again at the first row) finds it.
        runtime = _ExploreRuntime()
        catalog = {"甲菜": {"name": "甲菜"}, "乙菜": {"name": "乙菜"}}
        patches, research = _explore_env(
            [[(57, 199)], [], [], [(57, 199)], []],
            names=("甲菜", "乙菜"),
            catalog=catalog,
            scroll=(384, 0, 0),
            card=(),
        )
        result, _cook = _run_explore(runtime, patches)
        self.assertEqual(research.call_count, 2)
        self.assertEqual(result.learned, 2)

    def test_card_markers_find_the_unlearned_cards(self) -> None:
        runtime = _Runtime()
        runtime.ocr = lambda **_kwargs: [
            SimpleNamespace(text="待掌握", box=(57, 199, 56, 26)),
            SimpleNamespace(text="待掌握", box=(188, 201, 57, 24)),
            SimpleNamespace(text="Lv.", box=(214, 484, 30, 23)),
        ]
        from maapetit.agent import cooking_explore as explore

        points = explore.unlearned_cards(runtime, runtime.capture())
        self.assertEqual(len(points), 2)
        self.assertLess(points[0][1], points[1][1])

    def test_a_locked_card_pairs_with_its_level_mark_on_a_real_frame(self) -> None:
        # The dim locked cards are drawn brown and are not picked up by the card
        # detector at all (so they are never opened); this checks the pairing
        # maths on the real geometry: the mark at the card's top belongs to that
        # card, and no cream card at another column claims it.
        from maapetit.agent.cooking_scan import Card

        frame = _load_frame(REAL_FRAME)
        if frame is None:
            self.skipTest("recorded frame not available")
        marks = [(229, 494, 7)]  # Lv.7 printed at the top of the dim card in column 1
        locked_card = Card(x=229, y=518, top=444, bottom=592, column=1)
        self.assertEqual(cooking_scan.card_level_mark(marks, locked_card), 7)
        for card in cooking_scan.find_cards(frame):
            self.assertEqual(cooking_scan.card_level_mark(marks, card), 0, card)


class TestTaskWiring(unittest.TestCase):
    def setUp(self) -> None:
        self.tasks = json.loads((ROOT / "tasks" / "Cooking.json").read_text(encoding="utf-8-sig"))
        self.pipeline = json.loads((ROOT / "resource" / "pipeline" / "common.json").read_text(encoding="utf-8-sig"))
        self.i18n = {
            locale: json.loads((ROOT / "resource" / "i18n" / f"{locale}.json").read_text(encoding="utf-8-sig"))
            for locale in ("zh_cn", "en_us")
        }

    def _task(self, name: str) -> dict:
        return next(item for item in self.tasks["task"] if item["name"] == name)

    def test_entry_and_unlock_tasks_are_wired(self) -> None:
        names = {item["name"] for item in self.tasks["task"]}
        self.assertTrue({"auto_cook", "auto_cook_plan", "auto_cook_entry", "auto_cook_unlock"} <= names)
        self.assertEqual(self.pipeline["MaaPetit_AutoCookEntry"]["custom_action"], "maapetit.cook_entry")
        self.assertEqual(self.pipeline["MaaPetit_AutoCookUnlock"]["custom_action"], "maapetit.auto_cook_unlock")
        self.assertEqual(self.pipeline["MaaPetit_AutoCookPlan"]["custom_action"], "maapetit.auto_cook_plan")

    def test_quality_option_covers_plan_and_unlock_and_defaults_to_purple(self) -> None:
        option = self.tasks["option"]["AutoCookPlan_MaxQuality"]
        self.assertEqual(option["default_case"], "purple")
        self.assertEqual({case["name"] for case in option["cases"]}, {"blue", "purple", "gold"})
        for case in option["cases"]:
            targets = case["pipeline_override"]
            self.assertEqual(set(targets), {"MaaPetit_AutoCookPlan", "MaaPetit_AutoCookUnlock"})
            for node in targets.values():
                self.assertEqual(node["custom_action_param"], {"max_quality": case["name"]})
        self.assertIn("AutoCookPlan_MaxQuality", self._task("auto_cook_plan")["option"])
        self.assertIn("AutoCookPlan_MaxQuality", self._task("auto_cook_unlock")["option"])

    def test_plan_node_allows_a_long_cookbook_run(self) -> None:
        node = self.pipeline["MaaPetit_AutoCookPlan"]
        self.assertGreaterEqual(node["timeout"], 4 * 3600 * 1000)
        # Cooking and exploring are separate tasks: the plan must not explore
        # on its own, whatever the user ticked.
        self.assertFalse(node["custom_action_param"]["explore"])

    def test_every_option_of_the_cooking_tasks_is_defined_and_translated(self) -> None:
        for task in self.tasks["task"]:
            for name in task["option"]:
                self.assertIn(name, self.tasks["option"], name)
        for locale, data in self.i18n.items():
            for key in ("option.AutoCookPlan_MaxQuality.label", "option.AutoCookPlan_MaxQuality.case.purple"):
                self.assertIn(key, data)


if __name__ == "__main__":
    unittest.main()
