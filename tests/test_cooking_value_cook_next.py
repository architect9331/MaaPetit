"""性价比做饭 (#1001): the pairing by what the sale price rounds up, and the task around it."""

import contextlib
import dataclasses
import json
import random
import re
import tempfile
import unittest
from functools import cache
from itertools import product
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from maapetit.agent.next.l1 import Observation
from maapetit.agent.next.l2.cooking_catalog import CookingCatalogVision
from maapetit.agent.next.l2.cooking_picker import SlotIcon
from maapetit.agent.next.l3 import PENDING, CookRun, RecipeCatalogMacros
from maapetit.agent.next.l4.cooking_auto_cook import Recipes
from maapetit.agent.next.l4.cooking_value_cook import value_cook_task
from maapetit.agent.next.l4.cooking_value_plan import Combo, Unit, best, portions, rounding, sale, schedule, seated
from maapetit.agent.task_control import TaskStopped
from tests.test_cooking_auto_cook_next import FakeKitchen, KitchenMacros

ROOT = Path(__file__).resolve().parents[1]


class RoundingTest(unittest.TestCase):
    def test_the_sale_price_is_a_fifth_more_rounded_once(self):
        """The whole-number rule of ``perfectSale`` in ``client/src/utils/cookingSale.ts``."""
        self.assertEqual([sale(total) for total in (28, 29, 30, 31, 32)], [34, 35, 36, 37, 38])
        self.assertEqual([rounding(total) for total in (28, 29, 30, 31, 32)], [4, 2, 0, -2, -4])
        self.assertTrue(all(rounding(total) == rounding(total + 5) for total in range(200)))


class PairingTest(unittest.TestCase):
    GRASS, TILAPIA = Unit(14, "草鱼", 1), Unit(14, "罗非鱼", 1)
    BLACK, BLACK2 = Unit(16, "青鱼", 1), Unit(18, "青鱼", 2)
    CRUCIAN = Unit(17, "鲫鱼", 1)

    def test_the_best_rounding_goes_first_and_each_goes_as_far_as_the_stock(self):
        fish = (self.GRASS, self.BLACK, self.BLACK2, self.CRUCIAN)
        stock = {self.GRASS: 9, self.BLACK: 30, self.BLACK2: 7, self.CRUCIAN: 12}
        plan = schedule((fish, fish), stock, least=2)
        self.assertEqual([(combo.total, combo.rounding, combo.portions) for combo in plan],
                         [(33, 4, 12), (28, 4, 4), (34, 2, 7)])  # 4 portions do not fill a round: they wait
        self.assertEqual(schedule((fish, fish), stock, least=4), plan[:2])
        self.assertEqual([combo.portions for combo in schedule((fish, fish), stock, least=2, limit=14)], [12, 2])

    def test_one_ingredient_at_two_star_levels_waits_for_two_ingredients(self):
        """Such slots are filled through the list again every round (``Combo.split``)."""
        other = Unit(18, "水虎鱼", 2)
        fish = (self.BLACK, self.BLACK2, other)
        first = best((fish, fish), {self.BLACK: 20, self.BLACK2: 99, other: 10}, least=2)
        self.assertEqual({unit.name for unit in first.units}, {"青鱼", "水虎鱼"})
        only = best((fish, fish), {self.BLACK: 20, self.BLACK2: 99}, least=2)
        self.assertTrue(only.split)
        self.assertEqual(only.portions, 20)

    def test_what_is_in_the_slots_stays_when_nothing_is_lost(self):
        fish = (self.GRASS, self.TILAPIA, Unit(14, "鲑鱼", 1))
        stock = dict.fromkeys(fish, 50)
        now = (self.TILAPIA, fish[2])
        self.assertEqual(best((fish, fish), stock, least=4, current=now).units, now)

    def test_a_combination_for_less_than_a_round_waits(self):
        fish = (self.GRASS, self.BLACK, self.CRUCIAN)
        self.assertEqual(best((fish, fish), {self.GRASS: 4, self.BLACK: 5, self.CRUCIAN: 5}, least=4).total, 33)

    def test_a_skipped_combination_gives_way_to_the_next(self):
        fish = (self.GRASS, self.TILAPIA)
        stock = dict.fromkeys(fish, 50)
        skip = set()
        while (combo := best((fish, fish), stock, least=4, skip=skip)) is not None:
            skip.add(combo.key)
        self.assertEqual(skip, {tuple(sorted(units)) for units in product(fish, fish)})

    def test_no_slot_takes_a_fish_that_another_one_holds_at_another_level(self):
        """Emptying that other slot would show two minus signs for one fish."""
        fish = (self.BLACK, self.BLACK2, self.CRUCIAN)
        for current, wish, seats in (
            ((), (self.BLACK, self.BLACK2), (self.BLACK, self.BLACK2)),
            ((self.BLACK, self.BLACK2), (self.BLACK, self.BLACK2), (self.BLACK2, self.BLACK)),
            ((self.CRUCIAN, self.BLACK2), (self.BLACK, self.BLACK2), (self.BLACK2, self.BLACK)),
            ((self.CRUCIAN, self.BLACK2), (self.BLACK, self.CRUCIAN), (self.CRUCIAN, self.BLACK)),
            ((self.CRUCIAN, self.BLACK), (self.BLACK, self.CRUCIAN), (self.CRUCIAN, self.BLACK)),
        ):
            with self.subTest(current=current, wish=wish):
                self.assertEqual(seated(Combo(wish, 5), (fish, fish), current), Combo(seats, 5))
        # A unit only goes where the dish takes it.
        self.assertEqual(seated(Combo((self.BLACK, self.CRUCIAN), 5), ((self.BLACK,), fish), (self.CRUCIAN, self.BLACK2)),
                         Combo((self.BLACK, self.CRUCIAN), 5))

    def test_a_wider_slot_leaves_what_the_narrower_one_needs(self):
        """露营方便烤鱼 takes a freshwater fish and any fish."""
        river, sea = Unit(16, "青鱼", 1), Unit(17, "弓纹刺盖鱼", 1)
        both = Unit(17, "鲫鱼", 1)
        stock = {river: 10, sea: 10, both: 10}
        plan = schedule(((river, both), (river, both, sea)), stock, least=4)
        self.assertEqual([(combo.units, combo.portions) for combo in plan], [((river, sea), 10)])

    def test_two_slots_lose_nothing_against_every_other_way_to_cook(self):
        rng = random.Random(11)
        for _ in range(250):
            fish = tuple(Unit(rng.randrange(1, 40), f"鱼{index}", 1) for index in range(rng.randrange(2, 6)))
            cut = rng.randrange(1, len(fish))
            slots = rng.choice(((fish, fish), (fish, fish[:cut]), (fish[:cut], fish[cut:])))
            stock = {unit: rng.randrange(4) for unit in fish}
            least = rng.choice((4, 2, 0))
            combos = {tuple(sorted(units)) for units in product(*slots)
                      if rounding(sum(unit.price for unit in units)) >= least}

            @cache
            def most(left):
                counts = dict(zip(fish, left))
                return max((rounding(sum(unit.price for unit in units))
                            + most(tuple(count - units.count(unit) for unit, count in counts.items()))
                            for units in combos if portions(units, counts)), default=0)

            plan = schedule(slots, stock, least=least)
            for unit, count in stock.items():
                self.assertLessEqual(sum(combo.portions * combo.units.count(unit) for combo in plan), count)
            self.assertEqual(sum(combo.rounding * combo.portions for combo in plan), most(tuple(stock.values())),
                             (slots, stock, least))


class SelectedDishTest(unittest.TestCase):
    """The dish on the centre panel and its proficiency, read off the cooking screen."""

    class Ops:
        stopped = False

        def __init__(self, *panels):
            self.panels = list(panels)  # what each picture shows: (title, word under 熟练度等级)
            self.waits = 0

        def observe(self):
            self.now = self.panels.pop(0) if len(self.panels) > 1 else self.panels[0]
            return Observation(np.zeros((720, 1280, 3), np.uint8))

        def read(self, image, roi, *, zoom=1.0, **kwargs):
            title, tier = self.now
            text = title if roi[1] < 240 else tier
            return [SimpleNamespace(text=text)] if text else []

        def wait(self, seconds):
            self.waits += 1

    def selected(self, *panels):
        self.ops = self.Ops(*panels)
        return RecipeCatalogMacros(CookingCatalogVision(self.ops), None).selected_dish({"时鱼汤", "果香鱼壶"})

    def test_the_word_on_the_panel_is_the_proficiency(self):
        for word, tier in (("入门", 1), ("掌握", 2), ("熟练", 3), ("完美", 4)):
            self.assertEqual(self.selected(("时鱼汤", word)), ("时鱼汤", tier))
        # The line above it holds one of the words too, and is not it.
        self.assertEqual(self.selected(("时鱼汤", "熟练度等级")), ("时鱼汤", None))

    def test_a_panel_still_opening_is_looked_at_again(self):
        self.assertEqual(self.selected(("", ""), ("", ""), ("果香鱼壶", "完美")), ("果香鱼壶", 4))
        self.assertEqual(self.ops.waits, 2)
        self.assertIsNone(self.selected(("", "")))
        self.assertIsNone(self.selected(("没有这道菜", "完美")))

    def test_a_stop_ends_the_looking(self):
        self.ops = self.Ops(("", ""))
        self.ops.stopped = True
        with self.assertRaises(TaskStopped):
            RecipeCatalogMacros(CookingCatalogVision(self.ops), None).selected_dish({"时鱼汤"})


FISH = [(68 * column, 196) for column in range(3, 10)]


class Kitchen(FakeKitchen):
    """``FakeKitchen`` whose pictures keep what the slots showed when they were taken (what a round
    used is read off the picture before it), and whose detail card is that of the stack clicked."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.pictures = {}

    def observe(self):
        seen = super().observe()
        self.pictures[seen.seq] = {self.SLOT: self.slot[:1], self.OTHER: self.other[:1]}
        return seen

    def slot_icon(self, observation, center, candidates):
        if center in self.stacks:
            return super().slot_icon(observation, center, candidates)
        shown = self.pictures[observation.seq][center]
        return SlotIcon(self.stacks[shown[0]][0] if shown else None, 0.9 if shown else 0.2, 0.3)

    def detail_stars(self, observation, name, candidates):
        return self.stacks[self.cursor][1] if self.cursor in self.stacks else None


class ValueCookTaskTest(unittest.TestCase):
    """The task over ``Kitchen``: the real slot macros, the real checks before each click."""

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch("maapetit.agent.cuisine_record._root", return_value=self.root))

    def kitchen(self, *stacks, slot=None, other=None):
        """``stacks``: (name, stars, rank, owned) from the left; the game put the first in both slots."""
        screen = Kitchen(dict(zip(FISH, stacks)), [FISH[0]] * 5 if slot is None else slot,
                         [FISH[0]] * 5 if other is None else other)
        recipes = Recipes.load()
        screen.tab_of = {name: recipes.tab(name) for name, *_ in stacks}
        return screen

    def run_task(self, screen, dish="时鱼汤", tier=4, **params):
        self.stove = KitchenMacros(screen)
        self.shown = []
        self.metrics = {}
        kitchen = SimpleNamespace(stove=self.stove, free=None, catalog=SimpleNamespace(
            selected_dish=lambda names: (dish, tier) if dish in names else None))
        with patch.object(self.stove, "overlay", return_value=contextlib.nullcontext(self.shown.append)), \
                patch.object(self.stove, "account_key", return_value=None), \
                patch("maapetit.agent.telemetry.record_task_metrics", side_effect=lambda **kw: self.metrics.update(kw)):
            return value_cook_task(kitchen, {"max_quality": "white", **params})

    def left(self, screen):
        return {(name, stars): owned for name, stars, _, owned in screen.stacks.values()}

    def test_the_pairs_that_round_up_are_cooked_and_the_rest_is_kept(self):
        # 14 + 14 = 28 (+0.4), 16 + 17 = 33 (+0.4), 16 + 18 = 34 (+0.2). 16 + 16 rounds down and is left.
        screen = self.kitchen(("草鱼", 1, 0, 7), ("罗非鱼", 1, 0, 7), ("青鱼", 1, 0, 40), ("鲫鱼", 1, 0, 12),
                              ("水虎鱼", 2, 0, 6))
        self.assertTrue(self.run_task(screen), screen.logs)
        self.assertEqual(self.left(screen), {("草鱼", 1): 0, ("罗非鱼", 1): 0, ("青鱼", 1): 22, ("鲫鱼", 1): 0,
                                             ("水虎鱼", 2): 0})
        self.assertEqual(self.metrics["portions"], 7 + 12 + 6)
        self.assertEqual(self.metrics["stop_reason"], "no_pair")
        worth, sold = 7 * 28 + 12 * 33 + 6 * 34, 7 * 34 + 12 * 40 + 6 * 41
        self.assertIn(f"「时鱼汤」做了 25 份，食材回收价共 {worth} 碎钱，成品共卖 {sold} 碎钱，多赚 {sold - worth}，"
                      "其中凑整 +8.8。", screen.logs)
        self.assertEqual(screen.logs[-1], "性价比做饭结束：没有划算的搭配了。")
        # The record follows: read off the list first, then less what the rounds used.
        from maapetit.agent.cuisine_record import read_record
        items = read_record("default", root=self.root)["inventory"]["items"]
        self.assertEqual((items["41002"], items["41012"]), ([0, 0, 0], [22, 0, 0]))

    def test_one_fish_at_two_star_levels_goes_into_the_two_slots(self):
        """青鱼 1★ + 2★ (16 + 18 = 34) is all there is to pair: each slot is held to its own level."""
        for keep, made in ((0, 12), (3, 9)):
            with self.subTest(keep=keep):
                screen = self.kitchen(("青鱼", 1, 0, 40), ("青鱼", 2, 0, 12))
                self.assertTrue(self.run_task(screen, keep=keep), screen.logs)
                self.assertEqual(self.left(screen), {("青鱼", 1): 40 - made, ("青鱼", 2): 12 - made})
                self.assertEqual((self.metrics["portions"], self.metrics["stop_reason"]), (made, "no_pair"))

    def test_only_the_best_rounding_when_asked_for(self):
        stacks = ("青鱼", 1, 0, 20), ("鲫鱼", 1, 0, 6), ("水虎鱼", 2, 0, 6)
        for least, portions_ in (("best", 6), ("good", 12), ("even", 12)):
            with self.subTest(least=least):
                self.assertTrue(self.run_task(self.kitchen(*stacks), least=least))
                self.assertEqual(self.metrics["portions"], portions_)

    def test_the_portions_asked_for_are_the_most(self):
        screen = self.kitchen(("草鱼", 1, 0, 30), ("罗非鱼", 1, 0, 30))
        self.assertTrue(self.run_task(screen, max_portions=8))
        self.assertEqual((self.metrics["portions"], self.metrics["stop_reason"]), (8, "portions_reached"))
        self.assertEqual(self.stove.batches, [5, 3])

    def test_a_preview_reads_and_cooks_nothing(self):
        screen = self.kitchen(("草鱼", 1, 0, 30), ("罗非鱼", 1, 0, 30))
        before = self.left(screen)
        self.assertTrue(self.run_task(screen, preview=True))
        self.assertEqual((screen.starts, self.left(screen), screen.slot, screen.other),
                         (0, before, [FISH[0]] * 5, [FISH[0]] * 5))
        self.assertFalse(screen.open)
        self.assertTrue(any("（14 + 14 = 28，卖 34，凑整 +0.4）× " in line for line in screen.logs), screen.logs)
        self.assertEqual(screen.logs[-1], "性价比做饭结束：只看方案，没有做菜。")
        self.assertIn("能做 30 份", self.shown[-1])

    def test_quality_stars_and_what_to_keep_are_kept_to(self):
        """沙丁鱼 1★ (15) would go with 青鱼 2★ (18), and 罗非鱼 1★ (14) with 三色锦鲤 1★ (35), but only
        white fish of 1★ are allowed."""
        screen = self.kitchen(("草鱼", 1, 0, 20), ("罗非鱼", 1, 0, 3), ("青鱼", 2, 0, 9), ("沙丁鱼", 1, 0, 9),
                              ("三色锦鲤", 1, 2, 9))
        self.assertTrue(self.run_task(screen, max_stars=1, keep=4), screen.logs)
        self.assertEqual(self.left(screen), {("草鱼", 1): 4, ("罗非鱼", 1): 3, ("青鱼", 2): 9, ("沙丁鱼", 1): 9,
                                             ("三色锦鲤", 1): 9})
        self.assertEqual(self.metrics["portions"], 8)
        self.assertIn("每种食材的每个星级各留 4 个", screen.logs[0])

    def test_fruit_has_no_stars_and_pairs_by_its_price(self):
        """果香鱼壶: a purple fish and a fruit. The fish decides, by the last digit of its price. The
        slots of this kitchen always look white: what is to be left is left all the same."""
        recipes = Recipes.load()
        fruit, fish = recipes.slots["果香鱼壶"]
        prices = {item["name"]: item["sellPrices"] for item in
                  json.loads((ROOT / "resource/data/material_prices.json").read_text(encoding="utf-8"))["items"]}
        self.assertNotIn(fruit[0], recipes.starred)
        cost = prices[fruit[0]][0]
        good = next(name for name in fish if (prices[name][0] + cost) % 5 == 3)
        bad = next(name for name in fish if (prices[name][0] + cost) % 5 == 2)
        screen = self.kitchen((fruit[0], 0, 0, 30), (good, 1, 2, 12), (bad, 1, 2, 12), other=[FISH[2]] * 5)
        self.assertTrue(self.run_task(screen, dish="果香鱼壶", max_quality="purple", keep=2), screen.logs)
        self.assertEqual(self.left(screen), {(fruit[0], 0): 20, (good, 1): 2, (bad, 1): 12})
        self.assertEqual(self.stove.batches, [5, 5])
        self.assertFalse(self.run_task(screen, dish="果香鱼壶"))
        self.assertIn("第 2 格至少要用紫色食材，超出了「食材品质范围」", screen.logs[-1])

    def test_a_count_that_does_not_read_is_left_alone_until_it_does(self):
        screen = self.kitchen(("草鱼", 1, 0, 10), ("罗非鱼", 1, 0, 10), ("鲑鱼", 1, 0, 20))
        cells = screen.cells

        def unread(*args, **kwargs):
            return [dataclasses.replace(cell, count=None) if cell.name == "鲑鱼" and not screen.starts else cell
                    for cell in cells(*args, **kwargs)]

        screen.cells = unread
        self.assertTrue(self.run_task(screen), screen.logs)
        self.assertTrue(any("数量没读出来" in line for line in screen.logs))
        self.assertEqual(set(self.left(screen).values()), {0})
        self.assertEqual(sum("再看一遍" in line for line in screen.logs), 2)

    def test_nothing_to_pair_is_a_normal_end(self):
        screen = self.kitchen(("青鱼", 1, 0, 50))
        self.assertTrue(self.run_task(screen))
        self.assertEqual((screen.starts, screen.logs[-1]), (0, "性价比做饭结束：没有划算的搭配了。"))

    def test_only_a_dish_at_its_best_is_cooked(self):
        screen = self.kitchen(("草鱼", 1, 0, 30))
        for tier in (3, 1, PENDING):
            self.assertFalse(self.run_task(screen, tier=tier))
            self.assertIn("还没到「完美」", screen.logs[-1])
        # Not read off the screen: the record says, and without one nothing is cooked.
        self.assertFalse(self.run_task(screen, tier=None))
        self.assertIn("熟练度没读出来", screen.logs[-1])
        with patch("maapetit.agent.next.l4.cooking_auto_cook.Account.proficiency", return_value=4):
            self.assertTrue(self.run_task(screen, tier=None, preview=True))
        self.assertFalse(self.run_task(screen, dish="没有这道菜"))
        self.assertIn("没有读到选中的菜", screen.logs[-1])
        self.assertEqual((screen.starts, screen.opened), (0, 1))

    def test_wrong_values_cook_nothing(self):
        for params in ({"keep": -1}, {"keep": "几个"}, {"keep": True}, {"max_portions": -3}, {"least": "most"}):
            with self.subTest(params):
                screen = self.kitchen(("草鱼", 1, 0, 30))
                self.assertFalse(self.run_task(screen, **params))
                self.assertEqual((screen.starts, screen.opened, self.shown), (0, 0, []))

    def test_slots_that_cannot_be_filled_end_it_after_three(self):
        screen = self.kitchen(("草鱼", 1, 0, 30), ("罗非鱼", 1, 0, 30), ("鲑鱼", 1, 0, 30))
        runs = []

        def cook(self, *, choices, **kwargs):
            runs.append(tuple(choice.name for choice in choices))
            return CookRun(stop_reason="ingredient_choice_failed", notes=["没能把「草鱼」放进槽位"])

        with patch.object(KitchenMacros, "cook", cook):
            self.assertFalse(self.run_task(screen))
        self.assertEqual((len(runs), len(set(runs))), (3, 3))
        self.assertEqual(screen.logs[-1], "性价比做饭未完成：指定食材没有完成（没能把「草鱼」放进槽位）。")

    def test_a_full_backpack_ends_it_and_a_stop_says_what_was_made(self):
        screen = self.kitchen(("草鱼", 1, 0, 30), ("罗非鱼", 1, 0, 30))
        rounds = KitchenMacros._round

        def full(self, run, ready, command, screenshots, mask_uid):
            if run.rounds:
                run.stop_reason = "backpack_full"
                return False
            return rounds(self, run, ready, command, screenshots, mask_uid)

        with patch.object(KitchenMacros, "_round", full):
            self.assertTrue(self.run_task(screen))
        self.assertEqual((self.metrics["portions"], screen.logs[-1]), (5, "性价比做饭结束：背包已满。"))

        def stop(self, run, ready, command, screenshots, mask_uid):
            if run.rounds:
                raise TaskStopped("任务已停止")
            return rounds(self, run, ready, command, screenshots, mask_uid)

        with patch.object(KitchenMacros, "_round", stop), self.assertRaises(TaskStopped):
            self.run_task(screen)
        self.assertRegex(screen.logs[-1], r"^性价比做饭已停止：「时鱼汤」做了 5 份，食材回收价共 140 碎钱")


class ValueCookWiringTest(unittest.TestCase):
    def test_task_options_node_and_texts(self):
        tasks = json.loads((ROOT / "tasks" / "Cooking.json").read_text(encoding="utf-8"))
        names = [item["name"] for item in tasks["task"]]
        task = tasks["task"][names.index("value_cook")]
        self.assertEqual(names.index("value_cook"), names.index("auto_cook") + 1)
        self.assertEqual((task["entry"], task["group"], task["default_check"]), ("MaaPetit_ValueCook", ["periodic"], False))
        node = json.loads((ROOT / "resource/pipeline/common.json").read_text(encoding="utf-8"))["MaaPetit_ValueCook"]
        self.assertEqual(node["custom_action"], "maapetit.next.value_cook")
        # What each option sets, and that its default is the node's own value.
        options = {name: tasks["option"][name] for name in task["option"]}
        self.assertEqual(sorted(options), sorted(name for name in tasks["option"] if name.startswith("ValueCook_")))
        choices = {}
        for name, option in options.items():
            for case in option.get("cases", [option]):
                override, = case["pipeline_override"].items()
                self.assertEqual(override[0], "MaaPetit_ValueCook")
                (param, value), = override[1]["custom_action_param"].items()
                choices.setdefault(param, {})[case["name"] if "cases" in option else ""] = value
                if "cases" in option and case["name"] == option["default_case"]:
                    self.assertEqual(node["custom_action_param"][param], value, name)
        self.assertEqual(choices, {
            "least": {"best": "best", "good": "good", "even": "even"},
            "max_quality": {"white": "white", "blue": "blue", "purple": "purple", "gold": "gold"},
            "max_stars": {"1": 1, "2": 2, "3": 3},
            "max_portions": {"": "{portions}"},
            "keep": {"": "{keep}"},
            "preview": {"Yes": True, "No": False},
        })
        self.assertEqual(set(choices), set(node["custom_action_param"]))
        for name in ("ValueCook_Portions", "ValueCook_Keep"):
            field, = options[name]["inputs"]
            self.assertEqual((field["default"], field["pipeline_type"], options[name]["min_filled"]), ("0", "int", 1))
            for value, fits in (("0", True), ("999", True), ("", False), ("1000", False), ("-1", False), ("01", False)):
                self.assertEqual(bool(re.fullmatch(field["verify"], value)), fits, value)
        keys = set(re.findall(r'"\$([^"]+)"', json.dumps([task, options], ensure_ascii=False)))
        for locale in ("zh_cn", "zh_tw", "en_us", "ja_jp", "ko_kr", "vi_vn"):
            text = json.loads((ROOT / "resource" / "i18n" / f"{locale}.json").read_text(encoding="utf-8"))
            self.assertEqual(sorted(key for key in keys if not text.get(key)), [], locale)

    def test_the_overlay_has_its_words_in_every_language(self):
        source = (ROOT / "src/maapetit/agent/next/l4/cooking_value_cook.py").read_text(encoding="utf-8")
        used = set(re.findall(r'\bt\("([^"]+)"', source)) | set(re.findall(r'(?:if [\w.]+ else|t\() ?"(已做[^"]+|能做[^"]+)"', source))
        messages = json.loads((ROOT / "resource/data/cooking_overlay.json").read_text(encoding="utf-8"))["messages"]
        self.assertGreater(len(used), 5)
        self.assertEqual(sorted(text for text in used | {"性价比做饭", "没有划算的搭配了"} if not all(messages.get(text, [""]))), [])


if __name__ == "__main__":
    unittest.main()
