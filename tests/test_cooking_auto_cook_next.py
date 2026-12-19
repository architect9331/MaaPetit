"""自动做菜（重构版）: replay against the stable loop, the upstream fixes, plans and task wiring."""

import contextlib
import inspect
import io
import json
import re
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import cv2
import numpy as np

import tests.test_cooking_vision as stable
from maapetit.agent.action.cooking import AutoCookResult
from maapetit.agent.cooking_vision import SLOT_SWATCH_NORMAL_BGR
from maapetit.agent.next.l1.runtime_adapter import RuntimeOps
from maapetit.agent.next.l2 import CookingStoveVision
from maapetit.agent.next.l2.cooking_stove import BACKPACK_TOAST_ROI, QUANTITY_MINUS_HUD_X, QUANTITY_PLUS_HUD_X
from maapetit.agent.next.l1 import Command, Observation, Sent, TextHit
from maapetit.agent.next.l3 import CookRun, SlotChoice, SlotPlan, StoveMacros, StoveTimings
from maapetit.agent.next.l4.cooking_auto_cook import (
    PlanEntry,
    Recipes,
    Settings,
    PlanResult,
    auto_cook_task,
    log_reserve,
    parse_plan,
    parse_reserve,
    run_plan,
    settings_from,
)
from maapetit.agent.task_control import TaskStopped

ROOT = Path(__file__).resolve().parents[1]
SENT = Command(Sent.SENT)
NORMAL = tuple(int(c) for c in SLOT_SWATCH_NORMAL_BGR)


def refactored_loop(runtime, vision, *, max_rounds=0, max_quality="blue", auto_max_batch=True,
                    miracle_feast_screenshot_dir=None, miracle_feast_screenshot_mask_uid=True,
                    settle_sec=0.35, double_check_sec=0.14, poll_sec=0.10, start_wait_sec=3.0,
                    post_click_timeout_sec=4.5, retry_after_sec=1.8, disabled_confirm_sec=0.80,
                    hq_confirm_retry_sec=0.50, round_clear_timeout_sec=22.0, quantity_click_delay_sec=0.12,
                    stop_when_daily_full=False, max_portions=0):
    """``run_auto_cook_loop``'s signature over the refactored layers, for replaying its tests."""
    timings = StoveTimings(settle=settle_sec, double_check=double_check_sec, poll=poll_sec,
                           start_wait=start_wait_sec, post_click=post_click_timeout_sec,
                           retry_after=retry_after_sec, disabled_confirm=disabled_confirm_sec,
                           hq_confirm_retry=hq_confirm_retry_sec, round_clear=round_clear_timeout_sec,
                           quantity_delay=quantity_click_delay_sec)
    stove = CookingStoveVision(RuntimeOps(runtime), vision)
    run = StoveMacros(stove, timings).cook(
        max_rounds=max_rounds, max_portions=max_portions, max_quality=max_quality, auto_max=auto_max_batch,
        stop_when_daily_full=stop_when_daily_full, screenshots=miracle_feast_screenshot_dir,
        mask_uid=miracle_feast_screenshot_mask_uid)
    succeeded = run.stop_reason not in ("missing_templates", "cooking_ui_not_found")
    return AutoCookResult(succeeded, run.rounds, run.stop_reason, run.hq_cancels, run.esc_presses,
                          run.hq_confirms, run.quantity_clicks)


# Stable tests whose expectations the refactor changes on purpose. Since #910 the stable loop
# also counts a round when the menu is back, 获得物品 or not, and stops on the backpack toast
# without counting it, so its tests of that (test_unlimited_cooking_continues_after_consecutive_
# missing_rewards, test_limited_cooking_counts_menu_returns_without_reward_banner,
# test_missing_reward_keeps_quality_and_backpack_guards) now pass here too. #912's custom round
# count is an option of the stable task only; its test reads the task file, not the loop.
MISSED_SKIP = {"test_auto_cook_dismisses_reward_after_8s_when_stage1_skip_misses"}  # #687: one Esc


class StableReplayTest(unittest.TestCase):
    """Every stable auto-cook scenario, run on the refactored loop with the same frames."""

    def test_stable_scenarios_behave_the_same(self):
        loader = unittest.TestLoader()
        suite = unittest.TestSuite()
        for case in (stable.TestCookingVision, stable.TestAutoCookStallAnd16x10):
            for name in loader.getTestCaseNames(case):
                if "run_auto_cook_loop(" in inspect.getsource(getattr(case, name)):
                    suite.addTest(case(name))
        self.assertGreater(suite.countTestCases(), 25)
        with patch.object(stable, "run_auto_cook_loop", refactored_loop):
            result = unittest.TextTestRunner(stream=io.StringIO(), verbosity=0).run(suite)
        failed = set()
        for test, _ in result.failures + result.errors:
            case = getattr(test, "test_case", test)
            failed.add(case._testMethodName)
        self.assertEqual(failed, MISSED_SKIP)


class UpstreamFixesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.screens = stable.TestCookingVision("test_templates_loaded_and_ready")
        stable.TestCookingVision.setUpClass()
        cls.vision = stable.TestCookingVision.vision

    def menu(self, slots=(NORMAL, NORMAL), **kwargs):
        return self.screens._make_main_screen(list(slots), **kwargs)

    def test_missed_skip_badge_gets_one_escape_then_the_usual_flow(self):
        """#687: an unrecognised cutscene no longer waits for the round to time out."""
        cutscene = np.full((720, 1280, 3), (85, 110, 130), dtype=np.uint8)
        rt = stable._FakeAutoCookRuntime([self.menu()] * 3 + [cutscene] * 12 + [self.menu()])
        clock = iter(float(i) for i in range(1000))
        with patch("maapetit.agent.task_control.task_time.monotonic", side_effect=lambda: next(clock)):
            result = refactored_loop(rt, self.vision, max_rounds=1, auto_max_batch=False,
                                     settle_sec=0, double_check_sec=0, poll_sec=0)
        self.assertEqual((result.rounds, result.stop_reason), (1, "max_rounds_reached"))
        self.assertEqual(rt.keys, [27])
        self.assertTrue(any("未识别到跳过按钮" in text for text in rt.logs))

    def test_daily_full_stops_before_the_next_click(self):
        """#352: 今日熟练度已满 above 开始烹饪 ends the dish when asked to."""
        menu = self.menu()
        batch = [menu] * 3 + [self.screens._make_skip_screen()]
        rt = stable._FakeAutoCookRuntime(batch + [menu] * 6)
        status_reads = []

        def ocr(*, roi, frame):
            if tuple(roi) == BACKPACK_TOAST_ROI:
                return []
            status_reads.append(roi)
            return [SimpleNamespace(text="今日熟练度已满")] if len(status_reads) > 1 else []

        rt.ocr = ocr
        result = refactored_loop(rt, self.vision, max_rounds=0, auto_max_batch=False, stop_when_daily_full=True)
        self.assertEqual((result.rounds, result.stop_reason), (1, "daily_proficiency_full"))
        self.assertEqual(len(rt.clicks), 1)


    def test_no_blind_escape_once_the_round_was_seen(self):
        """The fallback Esc is for a skip badge never seen. Past the cutscene (skip, showcase taps,
        then nothing recognised while the menu is slow to come back) it would only restart the taps."""
        blank = np.full((720, 1280, 3), (85, 110, 130), dtype=np.uint8)
        frames = [self.menu()] * 3 + [self.screens._make_skip_screen()] + [blank] * 12 + [self.menu()]
        rt = stable._FakeAutoCookRuntime(frames)
        clock = iter(float(i) for i in range(1000))
        with patch("maapetit.agent.task_control.task_time.monotonic", side_effect=lambda: next(clock)):
            result = refactored_loop(rt, self.vision, max_rounds=1, auto_max_batch=False,
                                     settle_sec=0, double_check_sec=0, poll_sec=0)
        self.assertEqual(rt.keys, [27])  # the recognised skip only
        self.assertFalse(any("未识别到跳过按钮" in text for text in rt.logs))
        self.assertEqual((result.rounds, result.stop_reason), (1, "max_rounds_reached"))


class BarStove:
    """The cooking screen around the batch bar: slots always pass, ``set_quantity`` ends at ``count``."""

    ready = True
    stopped = False

    def __init__(self, count):
        self.count = count
        self.logs = []

    def observe(self):
        return Observation(np.zeros((720, 1280, 3), np.uint8))

    def warning(self, observation, *, structural=False):
        return None

    def button(self, observation):
        return SimpleNamespace(enabled=True, dimmed=False, kind="start", click_point=(1100, 650))

    def slots(self, observation, tier):
        return SimpleNamespace(slots=[SimpleNamespace(center=(1204, 322), rarity="normal")], blocked_reason="",
                               allowed=True)

    def set_quantity(self, observation, button, target, **kwargs):
        from maapetit.agent.next.l2.cooking_stove import Quantity
        return Quantity(observation, button, 3, None, self.count)

    def wait(self, seconds):
        pass

    def log(self, text):
        self.logs.append(text)


class QuantityGuardTest(unittest.TestCase):
    """A batch is never cooked above what was asked for, even when − presses do not land."""

    class Ops:
        stopped = False
        can_move = False

        def __init__(self):
            self.clicks = []

        def observe(self):
            return Observation(np.zeros((720, 1280, 3), np.uint8))

        def click(self, x, y, *, post_delay=0.45):
            self.clicks.append((x, y))
            return SENT

        def wait(self, seconds):
            pass

    def stove(self, counts):
        ops = self.Ops()
        vision = Mock()
        vision.detect_high_quality_warning.return_value = None
        vision.detect_cook_button.return_value = SimpleNamespace(enabled=True, click_point=(1100, 650))
        stove = CookingStoveVision(ops, vision)
        stove.quantity = Mock(side_effect=counts)
        return stove, ops

    def test_a_minus_that_did_not_land_is_pressed_again(self):
        stove, ops = self.stove([5, 5, 2])
        button = SimpleNamespace(enabled=True, click_point=(1100, 650))
        quantity = stove.set_quantity(Observation(np.zeros((720, 1280, 3), np.uint8)), button, 2)
        self.assertEqual(quantity.count, 2)
        self.assertEqual(ops.clicks.count((QUANTITY_MINUS_HUD_X, 650)), 6)  # 3 that did not land, 3 that did

    def test_a_plus_that_no_longer_moves_the_bar_ends_at_the_most_allowed(self):
        stove, ops = self.stove([1, 3, 3])
        button = SimpleNamespace(enabled=True, click_point=(1100, 650))
        quantity = stove.set_quantity(Observation(np.zeros((720, 1280, 3), np.uint8)), button, 5)
        self.assertEqual(quantity.count, 3)
        self.assertEqual(ops.clicks.count((QUANTITY_PLUS_HUD_X, 650)), 4 + 2)

    def test_a_drag_not_sent_falls_back_to_plus_and_an_uncertain_one_is_looked_at(self):
        for state, plus_clicks in ((Sent.NOT_SENT, 1), (Sent.UNCERTAIN, 0), (Sent.SENT, 0)):
            with self.subTest(state=state):
                stove, ops = self.stove([])
                ops.drag = Mock(return_value=Command(state))
                plus = SimpleNamespace(click_point=(986, 650))
                stove.vision.detect_quantity_plus_button.return_value = plus
                stove.vision.detect_quantity_slider_knob.return_value = SimpleNamespace(center=(800, 620),
                                                                                         drag_end=(970, 620))
                observe = Mock(wraps=ops.observe)
                ops.observe = observe
                button = SimpleNamespace(enabled=True, click_point=(1100, 650))
                quantity = stove.maximize(Observation(np.zeros((720, 1280, 3), np.uint8)), button, delay=0, budget=1)
                self.assertEqual((quantity.actions, ops.clicks.count((986, 650))), (1, plus_clicks))
                self.assertEqual(observe.call_count, 1)  # after the drag, or after the + click

    def test_a_batch_still_above_the_target_is_not_cooked(self):
        macros = StoveMacros(BarStove(5), StoveTimings(double_check=0))
        run = CookRun()
        self.assertIsNone(macros._prepare(run, "blue", False, False, 2))
        self.assertEqual(run.stop_reason, "quantity_not_set")
        run = CookRun()
        macros = StoveMacros(BarStove(2), StoveTimings(double_check=0))
        self.assertEqual(macros._prepare(run, "blue", False, False, 2)[1], 2)
        self.assertEqual(run.stop_reason, "")


class StopTextTest(unittest.TestCase):
    def test_every_stop_reason_reads_as_text(self):
        """The summary and the overlay show ``STOP_TEXT``, never the reason's own name."""
        from maapetit.agent.next.l3.cooking_stove import PREPARE_REQUIRES, QUALITY_STOPS
        from maapetit.agent.next.l4.cooking_auto_cook import STOP_TEXT

        source = (ROOT / "src/maapetit/agent/next/l3/cooking_stove.py").read_text(encoding="utf-8")
        vision = (ROOT / "src/maapetit/agent/cooking_vision.py").read_text(encoding="utf-8")
        reasons = set(re.findall(r'stop_reason = "(\w+)"', source))
        reasons |= set(re.findall(r'"(\w+)" if current is not None else "(\w+)"', source)[0])
        reasons |= set(re.findall(r'blocked_reason="(\w+)"', vision))
        reasons |= {requirement.reason for requirement in PREPARE_REQUIRES} | set(QUALITY_STOPS)
        self.assertGreater(len(reasons), 15)
        self.assertEqual(sorted(reasons - set(STOP_TEXT)), [])
        self.assertEqual([text for text in STOP_TEXT.values() if re.search(r"[A-Za-z_]", text)], [])


class PortionsTest(unittest.TestCase):
    """Portions are cooked in rounds of up to 5, the last set to what is left."""

    @classmethod
    def setUpClass(cls):
        cls.screens = stable.TestCookingVision("test_templates_loaded_and_ready")
        stable.TestCookingVision.setUpClass()
        cls.vision = stable.TestCookingVision.vision

    menu = UpstreamFixesTest.menu

    def test_twelve_portions_cook_as_five_five_two(self):
        menu = self.menu()
        batch = [menu] * 4 + [self.screens._make_skip_screen()]
        rt = stable._FakeAutoCookRuntime(batch * 3 + [menu] * 4)
        result = refactored_loop(rt, self.vision, max_portions=12, auto_max_batch=True, double_check_sec=0)
        self.assertEqual((result.rounds, result.stop_reason), (3, "portions_reached"))
        starts = [click for click in rt.clicks if click[0] > 1050]
        minus = [click for click in rt.clicks if click[0] == QUANTITY_MINUS_HUD_X]
        plus = [click for click in rt.clicks if click[0] == QUANTITY_PLUS_HUD_X]
        self.assertEqual(len(starts), 3)
        # The bubble cannot be read on these frames: each round walks down to 1 and counts up.
        self.assertEqual(len(minus), 15)
        self.assertEqual(len(plus), 4 + 4 + 1)


class PlanParseTest(unittest.TestCase):
    RECIPES = Recipes({"菌菇汤": "simple", "天然沙拉": "simple", "海鲜饭": "banquet"})

    def test_text_and_list_plans(self):
        entries, unknown = parse_plan("菌菇汤*3，天然沙拉、 海鲜饭×120份; 不存在的菜, 菌菇汤", self.RECIPES, 5)
        self.assertEqual(entries, [PlanEntry("菌菇汤", 3), PlanEntry("天然沙拉", 5), PlanEntry("海鲜饭", 120)])
        self.assertEqual(unknown, ["不存在的菜"])
        entries, unknown = parse_plan([{"recipe": "天然沙拉", "portions": 5000}, {"recipe": "海鲜饭"}, {"x": 1}],
                                      self.RECIPES, 0)
        self.assertEqual(entries, [PlanEntry("天然沙拉", 999), PlanEntry("海鲜饭", 0)])
        self.assertEqual(parse_plan("", self.RECIPES, 0), ([], []))
        self.assertEqual(parse_plan(None, self.RECIPES, 0), ([], []))

    def test_every_recipe_id_resolves_to_itself(self):
        recipes = Recipes.load()
        self.assertEqual(len(recipes.category), 165)
        self.assertTrue(all(recipes.resolve(name) == name for name in recipes.category))


class FakeCatalog:
    def __init__(self, missing=()):
        self.missing = set(missing)
        self.selected: list[str] = []
        self.entered = 0

    def enter_catalog(self):
        self.entered += 1
        return 8

    def select_dish(self, name, category, names):
        self.selected.append(name)
        return name not in self.missing


class FakeStove:
    def __init__(self, statuses, runs):
        self.statuses = dict(statuses)
        self.runs = dict(runs)
        self.cooked: list[tuple[str, int]] = []
        self.current = ""
        self.stopped = False
        self.logs: list[str] = []

    def dish_status(self):
        return self.statuses.get(self.current, "cookable")

    def cook(self, *, max_portions, progress, **kwargs):
        self.cooked.append((self.current, max_portions))
        rounds, reason = self.runs.get(self.current, (max_portions, "portions_reached"))
        run = CookRun(rounds=rounds, stop_reason=reason, portions=rounds)
        progress(run)
        return run

    def log(self, text):
        self.logs.append(text)


class SettingsTest(unittest.TestCase):
    def test_star_limit_defaults_to_none_and_ignores_bad_values(self):
        self.assertEqual(settings_from({}).max_stars, 3)
        self.assertEqual(settings_from({"max_stars": 1}).max_stars, 1)
        self.assertEqual(settings_from({"max_stars": "2"}).max_stars, 2)
        for bad in (0, 4, "x", None):
            self.assertEqual(settings_from({"max_stars": bad}).max_stars, 3)


class RunPlanTest(unittest.TestCase):
    SETTINGS = Settings(0, "blue", True, False, None, True)
    RECIPES = Recipes({name: "simple" for name in "甲乙丙丁戊己"})

    def run_plan(self, plan, catalog, stove, settings=SETTINGS):
        original = catalog.select_dish

        def select(name, category, names):
            stove.current = name
            return original(name, category, names)

        catalog.select_dish = select
        return run_plan(catalog, stove, lambda *args: None, settings, plan, self.RECIPES)

    def test_skips_what_cannot_be_cooked_and_cooks_the_rest(self):
        catalog = FakeCatalog(missing={"乙"})
        stove = FakeStove({"丙": "unlearned", "丁": "no_ingredients", "戊": "daily_full"},
                          {"甲": (2, "ingredients_exhausted")})
        plan = [PlanEntry(name, 3) for name in "甲乙丙丁戊"]
        result = self.run_plan(plan, catalog, stove)
        self.assertEqual(stove.cooked, [("甲", 3), ("戊", 3)])
        self.assertEqual(result.rounds, 5)
        self.assertEqual(result.stop_reason, "")
        lines = "\n".join(result.lines or [])
        for text in ("乙：菜谱列表里没有找到", "丙：还没学会", "丁：食材不足", "戊：3 份"):
            self.assertIn(text, lines)
        stove = FakeStove({"戊": "daily_full"}, {})
        settings = Settings(0, "blue", True, True, None, True)
        self.run_plan([PlanEntry("戊", 3)], FakeCatalog(), stove, settings)
        self.assertEqual(stove.cooked, [])

    def test_backpack_ends_the_plan_and_three_quality_stops_too(self):
        stove = FakeStove({}, {"甲": (1, "backpack_full")})
        result = self.run_plan([PlanEntry("甲", 3), PlanEntry("乙", 3)], FakeCatalog(), stove)
        self.assertEqual((result.stop_reason, [name for name, _ in stove.cooked]), ("backpack_full", ["甲"]))
        stove = FakeStove({}, {name: (0, "purple_slot") for name in "甲乙丙丁"})
        result = self.run_plan([PlanEntry(name, 1) for name in "甲乙丙丁"], FakeCatalog(), stove)
        self.assertEqual((result.stop_reason, len(stove.cooked)), ("purple_slot", 3))


class StopTest(unittest.TestCase):
    """A stop ends the task with ``TaskStopped`` and produces no result; L4 logs what was done first."""

    def test_the_cook_loop_raises_instead_of_returning_a_stop_reason(self):
        kitchen = CookWithChoicesTest().kitchen(20)
        macros = KitchenMacros(kitchen)
        original = kitchen.cook

        def cook_then_stop(batch):
            original(batch)
            kitchen.stopped = True

        kitchen.cook = cook_then_stop
        with self.assertRaises(TaskStopped):
            macros.cook(max_portions=10, wait_for_menu=False, choices=[ChooseIngredientTest.CHOICE])

    def test_the_plan_keeps_what_was_done_and_the_task_logs_it_before_re_raising(self):
        names = list(Recipes.load().category)[:2]

        class Catalog(FakeCatalog):
            @contextlib.contextmanager
            def overlay(self):
                yield lambda *args, **kwargs: None

        class Stove(FakeStove):
            ready = True

            def cook(self, **kwargs):
                run = super().cook(**kwargs)
                self.stopped = True
                return run

        catalog, stove = Catalog(), Stove({}, {})
        original = catalog.select_dish

        def select(name, category, names_):
            stove.current = name
            return original(name, category, names_)

        catalog.select_dish = select
        with self.assertRaises(TaskStopped):
            auto_cook_task(catalog, stove, {"plan": [{"recipe": name, "portions": 2} for name in names]})  # type: ignore[arg-type]
        self.assertEqual([name for name, _ in stove.cooked], names[:1])
        self.assertIn("自动做菜已停止", stove.logs[-1])
        self.assertIn(f"{names[0]}：2 份", stove.logs[-1])

        result = PlanResult(lines=[])
        stove = FakeStove({}, {})
        stove.stopped = True
        with self.assertRaises(TaskStopped):
            run_plan(FakeCatalog(), stove, lambda *args: None, RunPlanTest.SETTINGS,  # type: ignore[arg-type]
                     [PlanEntry(names[0], 1)], RunPlanTest.RECIPES, result)
        self.assertEqual(result.lines, [])


class TaskWiringTest(unittest.TestCase):
    def test_task_options_pipeline_and_i18n(self):
        tasks = json.loads((ROOT / "tasks" / "Cooking.json").read_text(encoding="utf-8"))
        options = tasks["option"]
        task = next(item for item in tasks["task"] if item["name"] == "auto_cook_next")
        self.assertEqual(task["entry"], "MaaPetit_AutoCookNext")
        self.assertEqual(task["group"], ["experimental"])
        pipeline = json.loads((ROOT / "resource" / "pipeline" / "common.json").read_text(encoding="utf-8"))
        self.assertEqual(pipeline["MaaPetit_AutoCookNext"]["custom_action"], "maapetit.next.auto_cook")

        def walk(name):
            yield name
            for case in options[name].get("cases", []):
                for child in case.get("option", []):
                    yield from walk(child)

        names = [child for name in task["option"] for child in walk(name)]
        self.assertTrue(all(name.startswith("AutoCookNext_") for name in names), names)
        for name in names:  # every override goes to the refactored node only
            option = options[name]
            for case in option.get("cases", []) + [option]:
                self.assertTrue(set(case.get("pipeline_override", {})) <= {"MaaPetit_AutoCookNext"}, name)
        # The list's own settings, as on the workbench tab, show only with a recipe list.
        scope = {case["name"]: case.get("option", []) for case in options["AutoCookNext_Scope"]["cases"]}
        self.assertEqual(scope, {"selected": [],
                                 "plan": ["AutoCookNext_Plan", "AutoCookNext_MaxStars", "AutoCookNext_Reserve"]})
        stars = {case["name"]: case["pipeline_override"]["MaaPetit_AutoCookNext"]["custom_action_param"]["max_stars"]
                 for case in options["AutoCookNext_MaxStars"]["cases"]}
        self.assertEqual((stars, options["AutoCookNext_MaxStars"]["default_case"]), ({"1": 1, "2": 2, "3": 3}, "3"))
        # The list and the reserve are edited like the workbench tab (pick, then enter numbers) and
        # saved as JSON text of the same shape the tab sends; the agent parses both the same way.
        for name, field, kind, empty in (("AutoCookNext_Plan", "plan", "cooking_plan", "[]"),
                                         ("AutoCookNext_Reserve", "reserve", "cooking_reserve", "{}")):
            with self.subTest(option=name):
                field_def, = options[name]["inputs"]
                self.assertEqual((field_def["name"], field_def["input_type"], field_def["default"],
                                  field_def["pipeline_type"]), (field, kind, empty, "string"))
                self.assertNotIn("placeholder", field_def)
                self.assertEqual(field_def["pattern_msg"], f"${'option.' + name}.error")
                override = options[name]["pipeline_override"]["MaaPetit_AutoCookNext"]["custom_action_param"]
                self.assertEqual(override, {field: "{" + field + "}"})
        defaults = pipeline["MaaPetit_AutoCookNext"]["custom_action_param"]
        self.assertEqual((defaults["max_stars"], defaults["reserve"], defaults["plan"]), (3, "", ""))
        # The stable task keeps every option it had.
        stable_task = next(item for item in tasks["task"] if item["name"] == "auto_cook")
        self.assertEqual(stable_task["option"], ["AutoCook_MaxQuality", "AutoCook_MaxBatch", "AutoCook_MaxRounds",
                                                 "AutoCook_MiracleFeastScreenshot"])
        # Portions come from the recipe list (dish*N); the selected dish and dishes without a count
        # cook until the ingredients run out, so the task flow has no separate portions option.
        self.assertNotIn("AutoCookNext_Portions", options)
        self.assertEqual(defaults["max_portions"], 0)

        keys = set(re.findall(r'"\$([^"]+)"', json.dumps([task] + [options[name] for name in names], ensure_ascii=False)))
        for locale in ("zh_cn", "zh_tw", "en_us"):
            text = json.loads((ROOT / "resource" / "i18n" / f"{locale}.json").read_text(encoding="utf-8"))
            self.assertEqual(sorted(key for key in keys if key not in text), [], locale)


if __name__ == "__main__":
    unittest.main()


class FakeKitchen:
    """The chosen slot's list as a small state machine. Stacks show what is owned (or, with
    ``remaining``, what no slot holds yet); a slot holds units from stacks; clicking a stack adds
    one to the slot whose list is open when some is not in a slot yet."""

    SLOT, OTHER = (1204, 322), (1204, 414)
    PLUS = (645, 430)

    def __init__(self, stacks, slot, other=(), hide_badge=True, remaining=False):
        self.stacks = {center: list(info) for center, info in stacks.items()}  # name, stars, rank, owned
        self.slot, self.other = list(slot), list(other)
        self.hide_badge = hide_badge
        self.remaining = remaining
        self.active = self.slot  # the slot whose list is open
        self.open = False
        self.opened = 0
        self.popup_at = None
        self.cursor = None
        self.stopped = False
        self.ready = True
        self.clicks = []
        self.tab = 5  # the list opens on the tab used last (谷物, say)
        self.tab_trail = []
        self.tab_of = {"蓝带荷包鱼": 3, "鲑鱼": 3, "黄脚立": 3}  # 水生生物

    def free(self, center):
        return self.stacks[center][3] - self.slot.count(center) - self.other.count(center)

    # stove side
    def observe(self):
        return Observation(np.zeros((720, 1280, 3), np.uint8))

    def slots(self, observation, tier):
        return SimpleNamespace(slots=[SimpleNamespace(center=self.SLOT, rarity="normal"),
                                      SimpleNamespace(center=self.OTHER, rarity="normal")])

    def button(self, observation):
        return None if self.open else SimpleNamespace(enabled=True)

    def wait(self, seconds):
        pass

    def log(self, text):
        pass

    # picker side
    def slot_icon(self, observation, center, candidates):
        from maapetit.agent.next.l2.cooking_picker import SlotIcon
        if center in self.stacks:
            return SlotIcon(self.stacks[center][0], 0.9, 0.3)
        units = self.slot if center == self.SLOT else self.other
        return SlotIcon(self.stacks[units[0]][0] if units else None, 0.9 if units else 0.2, 0.3)

    def slot_counts(self, observation, center):
        units = self.slot if center == self.SLOT else self.other
        if not units:
            return None  # an empty slot shows no count
        return (len(units), min(len(self.slot), len(self.other)) if self.other else len(self.slot))

    def slot_empty(self, observation, center):
        return not (self.slot if center == self.SLOT else self.other)

    def is_open(self, observation):
        return self.open

    def cells(self, observation, names, candidates=(), *, counts=False):
        from maapetit.agent.next.l2.cooking_picker import ListCell

        def shown(center, owned):
            return self.free(center) if self.remaining and owned is not None else owned

        return [ListCell(name if name in names else None, rank, center, stars if name in names else 0,
                         shown(center, owned) if counts and name in names else None)
                for center, (name, stars, rank, owned) in self.stacks.items()
                if self.tab == 0 or self.tab_of.get(name, 0) == self.tab]

    def badges(self, observation):
        found = []
        for center in self.stacks:
            minus = (center[0] + 13, center[1] - 24)
            if (center in self.slot or center in self.other) and not (self.hide_badge and self.cursor == minus):
                found.append((minus, center))
        return found

    def popup(self, observation):
        from maapetit.agent.next.l2.cooking_picker import PopupBar
        return PopupBar((424, 430), self.PLUS, None) if self.popup_at else None

    def scroll(self, observation, *, upward=False):
        return observation if upward else None

    def show_tab(self, tab):
        self.tab = tab
        self.tab_trail.append(tab)
        return True

    def diagnostic(self, reason, observation, details):
        self.problem = reason

    def click(self, point, *, delay=0.18):
        self.clicks.append(point)
        self.cursor = point
        if point in (self.SLOT, self.OTHER):
            self.open = True
            self.opened += 1
            self.active = self.slot if point == self.SLOT else self.other
            return SENT
        active = self.active
        for center in self.stacks:
            if point == (center[0] + 13, center[1] - 24):
                # The badge takes a unit out of the open slot, or else out of the other one.
                for units in (active, self.other if active is self.slot else self.slot):
                    if center in units:
                        units.remove(center)
                        return SENT
            if point == center and self.free(center) > 0 and len(active) < 5:
                active.append(center)
                self.popup_at = center
                return SENT
        if point == self.PLUS and self.popup_at and self.free(self.popup_at) > 0 and len(active) < 5:
            active.append(self.popup_at)
        return SENT

    def back(self, observation):
        self.open = False
        self.popup_at = None
        self.active = self.slot
        return SENT

    def cook(self, batch):
        """One round: the slots give ``batch`` units each, and the game refills them from the
        same stacks (it keeps the choice) as far as they go."""
        for units in (self.slot, self.other):
            used = units[:batch]
            for center in used:
                self.stacks[center][3] -= 1
            refill = []
            for center in units:
                if len(refill) < len(units) and self.free(center) + units.count(center) - refill.count(center) > 0:
                    refill.append(center)
            units[:] = refill


class KitchenMacros(StoveMacros):
    """The cook loop over ``FakeKitchen``: the quality checks pass and a round cooks the batch."""

    def __init__(self, kitchen):
        super().__init__(kitchen, picker=kitchen)
        self.kitchen = kitchen
        self.batches = []

    def _prepare(self, run, tier, auto_max, daily_full_stops, want=None):
        return SimpleNamespace(enabled=True), want

    def _round(self, run, button, tier, screenshots, mask_uid):
        self.batches.append(button and self.pending)
        self.kitchen.cook(self.pending)
        run.rounds += 1
        return True

    def _prepare_choices(self, run, plans, tier, max_portions, cooked, stock_limit, daily_full_stops, max_stars=3):
        prepared, batch = super()._prepare_choices(run, plans, tier, max_portions, cooked, stock_limit,
                                                   daily_full_stops, max_stars)
        self.pending = batch
        return prepared, batch


class ChooseIngredientTest(unittest.TestCase):
    CHOICE = SlotChoice(0, "鲑鱼", ("蓝带荷包鱼", "鲑鱼", "黄脚立"),
                        (("蓝带荷包鱼", 3), ("鲑鱼", 3), ("黄脚立", 3)))
    BLUE, SALMON3, SALMON1, SALMON_GOLD, PERCH = (204, 196), (272, 196), (340, 196), (136, 265), (204, 265)

    def kitchen(self, salmon=(10, 10, 10), **kwargs):
        stacks = {self.BLUE: ("蓝带荷包鱼", 1, 0, 20), self.SALMON3: ("鲑鱼", 3, 0, salmon[0]),
                  self.SALMON1: ("鲑鱼", 1, 0, salmon[1]), self.SALMON_GOLD: ("鲑鱼", 0, 3, salmon[2]),
                  self.PERCH: ("黄脚立", 1, 0, 40)}
        return FakeKitchen(stacks, kwargs.pop("slot", [self.BLUE] * 5), kwargs.pop("other", [self.PERCH] * 5), **kwargs)

    def prepare(self, kitchen, want, need=None, max_rank=1, choice=None, max_stars=3):
        return StoveMacros(kitchen, picker=kitchen).prepare_slot(SlotPlan(choice or self.CHOICE), want, max_rank, need,
                                                                 max_stars)

    def test_takes_the_game_choice_out_although_the_cursor_hides_its_badge(self):
        kitchen = self.kitchen()
        self.assertEqual(self.prepare(kitchen, 3), (3, None))
        self.assertEqual(kitchen.clicks.count((self.BLUE[0] + 13, self.BLUE[1] - 24)), 5)
        self.assertFalse(kitchen.open)

    def test_fewest_stars_within_the_quality_range_first(self):
        kitchen = self.kitchen()
        self.assertEqual(self.prepare(kitchen, 3), (3, None))
        self.assertEqual(kitchen.slot, [self.SALMON1] * 3)  # not the gold 0-star stack, not the 3-star one
        self.assertEqual(kitchen.clicks.count(FakeKitchen.PLUS), 2)

    def test_a_short_stack_is_topped_up_from_the_next(self):
        kitchen = self.kitchen(salmon=(10, 2, 10))
        self.assertEqual(self.prepare(kitchen, 4), (4, None))
        self.assertEqual(sorted(kitchen.slot), sorted([self.SALMON1] * 2 + [self.SALMON3] * 2))

    def test_stacks_with_the_same_stars_are_both_used(self):
        kitchen = self.kitchen(salmon=(10, 2, 10))
        kitchen.stacks[(272, 265)] = ["鲑鱼", 1, 0, 10]
        self.assertEqual(self.prepare(kitchen, 4), (4, None))
        self.assertEqual(sorted(kitchen.slot), sorted([self.SALMON1] * 2 + [(272, 265)] * 2))

    def test_more_portions_than_the_stock_are_refused_before_touching_the_slot(self):
        kitchen = self.kitchen(salmon=(0, 3, 10))
        placed, problem = self.prepare(kitchen, 5, need=(5, 5))
        self.assertEqual(placed, 0)
        self.assertIn("只有 3 个", problem)
        self.assertEqual(kitchen.slot, [self.BLUE] * 5)  # the game's choice is left in place
        self.assertFalse(kitchen.open)

    def test_without_a_target_a_short_stock_cooks_what_fits(self):
        kitchen = self.kitchen(salmon=(0, 2, 10))
        self.assertEqual(self.prepare(kitchen, 5), (2, None))
        self.assertEqual(kitchen.slot, [self.SALMON1] * 2)

    def test_missing_ingredient_is_reported_and_the_list_closed(self):
        kitchen = self.kitchen()
        for center in (self.SALMON3, self.SALMON1, self.SALMON_GOLD):
            del kitchen.stacks[center]
        placed, problem = self.prepare(kitchen, 3)
        self.assertIn("没有找到「鲑鱼」", problem)
        self.assertFalse(kitchen.open)

    def test_a_star_limit_leaves_higher_stars_out_of_the_stock_and_the_slot(self):
        kitchen = self.kitchen(salmon=(10, 2, 10))
        self.assertEqual(self.prepare(kitchen, 4, max_stars=1), (2, None))
        self.assertEqual(kitchen.slot, [self.SALMON1] * 2)

    def test_a_star_limit_refuses_portions_beyond_the_stock_within_it(self):
        kitchen = self.kitchen(salmon=(10, 2, 10))
        placed, problem = self.prepare(kitchen, 4, need=(4, 4), max_stars=2)
        self.assertEqual(placed, 0)
        self.assertIn("品质和星级范围内只有 2 个", problem)
        self.assertEqual(kitchen.slot, [self.BLUE] * 5)

    def keep(self, count):
        return SlotChoice(0, "鲑鱼", self.CHOICE.candidates, self.CHOICE.tabs, count)

    def test_a_reserve_counts_every_stack_and_caps_what_goes_in(self):
        # 12 within the range (1★ 2, 3★ 10) and 22 in all, the gold stack too: keeping 19 leaves 3.
        kitchen = self.kitchen(salmon=(10, 2, 10))
        self.assertEqual(self.prepare(kitchen, 5, choice=self.keep(19)), (3, None))
        self.assertEqual(sorted(kitchen.slot), sorted([self.SALMON1] * 2 + [self.SALMON3]))

    def test_a_reserve_refuses_portions_beyond_what_it_leaves(self):
        kitchen = self.kitchen(salmon=(10, 2, 10))
        placed, problem = self.prepare(kitchen, 5, need=(8, 8), choice=self.keep(15))
        self.assertEqual(placed, 0)
        self.assertIn("共 22 个，要保留 15 个，只能用 7 个", problem)
        self.assertEqual(kitchen.slot, [self.BLUE] * 5)  # the game's choice is left in place
        self.assertEqual(self.prepare(self.kitchen(salmon=(10, 2, 10)), 5, need=(7, 7), choice=self.keep(15)),
                         (5, None))

    def test_a_reserve_that_leaves_the_range_whole_changes_nothing(self):
        kitchen = self.kitchen(salmon=(10, 2, 10))
        placed, problem = self.prepare(kitchen, 5, need=(13, 13), choice=self.keep(5))
        self.assertIn("品质范围内只有 12 个", problem)

    def test_nothing_left_after_the_reserve(self):
        kitchen = self.kitchen(salmon=(10, 2, 10))
        placed, problem = self.prepare(kitchen, 5, choice=self.keep(22))
        self.assertEqual(placed, 0)
        self.assertIn("要保留 22 个，没有可以用的了", problem)
        self.assertEqual(kitchen.slot, [self.BLUE] * 5)

    def test_a_reserve_needs_every_count_even_outside_the_range(self):
        kitchen = self.kitchen(salmon=(10, 2, 10))
        kitchen.stacks[self.SALMON_GOLD][3] = None  # the gold stack's count cannot be read
        placed, problem = self.prepare(kitchen, 3, choice=self.keep(1))
        self.assertEqual(placed, 0)
        self.assertIn("读不清「鲑鱼」每一格的库存数量", problem)
        self.assertEqual(self.prepare(kitchen, 3), (3, None))  # without a reserve the range is enough

    def test_only_above_the_quality_range(self):
        kitchen = self.kitchen()
        del kitchen.stacks[self.SALMON3], kitchen.stacks[self.SALMON1]
        self.assertIn("超出品质范围", self.prepare(kitchen, 3)[1])

    def test_works_under_the_ingredients_own_tab(self):
        kitchen = self.kitchen()
        self.assertEqual(self.prepare(kitchen, 3), (3, None))
        self.assertEqual(kitchen.tab_trail, [3])

    def test_falls_back_to_all_when_its_tab_does_not_show_it(self):
        kitchen = self.kitchen()
        wrong = SlotChoice(0, "鲑鱼", self.CHOICE.candidates, (("蓝带荷包鱼", 3), ("鲑鱼", 2)))
        self.assertEqual(self.prepare(kitchen, 3, choice=wrong), (3, None))
        self.assertEqual(kitchen.tab_trail, [2, 0, 3, 0])  # the game choice comes out under its tab

    def test_the_game_choice_is_taken_out_under_its_own_tab(self):
        kitchen = self.kitchen()
        kitchen.tab_of["鲑鱼"] = 6
        choice = SlotChoice(0, "鲑鱼", self.CHOICE.candidates, (("蓝带荷包鱼", 3), ("鲑鱼", 6)))
        self.assertEqual(self.prepare(kitchen, 3, choice=choice), (3, None))
        self.assertEqual(kitchen.tab_trail, [6, 3, 6])
        self.assertEqual(kitchen.slot, [self.SALMON1] * 3)

    def test_an_empty_slot_is_filled(self):
        kitchen = self.kitchen(slot=[])
        self.assertEqual(self.prepare(kitchen, 2), (2, None))
        self.assertEqual(kitchen.slot, [self.SALMON1] * 2)

    def test_the_slot_is_emptied_even_though_an_empty_slot_shows_no_count(self):
        kitchen = self.kitchen(slot=[self.BLUE] * 2)
        self.assertEqual(self.prepare(kitchen, 2), (2, None))
        self.assertNotIn(self.BLUE, kitchen.slot)


class CookWithChoicesTest(unittest.TestCase):
    BLUE, SALMON1, PERCH = ChooseIngredientTest.BLUE, ChooseIngredientTest.SALMON1, ChooseIngredientTest.PERCH

    def kitchen(self, salmon):
        return FakeKitchen({self.BLUE: ("蓝带荷包鱼", 1, 0, 20), self.SALMON1: ("鲑鱼", 1, 0, salmon),
                            self.PERCH: ("黄脚立", 1, 0, 40)}, [self.BLUE] * 5, [self.PERCH] * 5)

    def test_the_list_is_opened_once_while_the_stack_lasts_and_checked_before_each_start(self):
        kitchen = self.kitchen(20)
        macros = KitchenMacros(kitchen)
        run = macros.cook(max_portions=12, wait_for_menu=False, choices=[ChooseIngredientTest.CHOICE])
        self.assertEqual((run.stop_reason, run.portions, macros.batches), ("portions_reached", 12, [5, 5, 2]))
        self.assertEqual(kitchen.opened, 1)
        self.assertEqual(kitchen.stacks[self.SALMON1][3], 8)

    def test_a_target_above_the_stock_is_refused(self):
        kitchen = self.kitchen(9)
        macros = KitchenMacros(kitchen)
        run = macros.cook(max_portions=10, wait_for_menu=False, choices=[ChooseIngredientTest.CHOICE])
        self.assertEqual((run.stop_reason, run.rounds), ("ingredient_choice_failed", 0))
        self.assertIn("只有 9 个", run.notes[-1])

    def test_without_a_target_it_cooks_the_stock_and_stops(self):
        kitchen = self.kitchen(7)
        macros = KitchenMacros(kitchen)
        run = macros.cook(max_portions=0, wait_for_menu=False, choices=[ChooseIngredientTest.CHOICE])
        self.assertEqual((run.stop_reason, macros.batches), ("ingredients_exhausted", [5, 2]))
        self.assertEqual(kitchen.stacks[self.SALMON1][3], 0)

    def test_a_star_limit_cooks_only_the_stock_within_it(self):
        kitchen = self.kitchen(20)
        kitchen.stacks[ChooseIngredientTest.SALMON3] = ["鲑鱼", 3, 0, 30]
        macros = KitchenMacros(kitchen)
        run = macros.cook(max_portions=0, max_stars=2, wait_for_menu=False, choices=[ChooseIngredientTest.CHOICE])
        self.assertEqual((run.stop_reason, sum(macros.batches)), ("ingredients_exhausted", 20))
        self.assertEqual(kitchen.stacks[ChooseIngredientTest.SALMON3][3], 30)

    def test_without_a_target_it_cooks_down_to_the_reserve(self):
        kitchen = self.kitchen(20)
        macros = KitchenMacros(kitchen)
        run = macros.cook(max_portions=0, wait_for_menu=False, choices=[ChooseIngredientTest().keep(8)])
        self.assertEqual((run.stop_reason, macros.batches), ("ingredients_exhausted", [5, 5, 2]))
        self.assertEqual(kitchen.stacks[self.SALMON1][3], 8)

    def test_a_target_within_the_reserve_is_cooked_and_one_beyond_refused(self):
        kitchen = self.kitchen(20)
        macros = KitchenMacros(kitchen)
        run = macros.cook(max_portions=10, wait_for_menu=False, choices=[ChooseIngredientTest().keep(10)])
        self.assertEqual((run.stop_reason, run.portions), ("portions_reached", 10))
        self.assertEqual(kitchen.stacks[self.SALMON1][3], 10)
        macros = KitchenMacros(self.kitchen(20))
        run = macros.cook(max_portions=10, wait_for_menu=False, choices=[ChooseIngredientTest().keep(11)])
        self.assertEqual((run.stop_reason, run.rounds), ("ingredient_choice_failed", 0))
        self.assertIn("要保留 11 个，只能用 9 个", run.notes[-1])

    def test_a_slot_that_no_longer_shows_the_choice_stops_the_dish(self):
        kitchen = self.kitchen(20)
        macros = KitchenMacros(kitchen)
        original = kitchen.cook

        def cook_and_swap(batch):
            original(batch)
            kitchen.slot[:] = [self.BLUE] * len(kitchen.slot)  # the game put its own choice back

        kitchen.cook = cook_and_swap
        macros.slot_matches = lambda plan, calls=[0]: (calls.__setitem__(0, calls[0] + 1) or calls[0] == 1)
        run = macros.cook(max_portions=10, wait_for_menu=False, choices=[ChooseIngredientTest.CHOICE])
        self.assertEqual((run.stop_reason, run.rounds), ("ingredient_choice_failed", 1))

    # One ingredient chosen for both slots: each portion takes one from each slot.
    def shared(self, salmon, keep=0, remaining=False):
        kitchen = FakeKitchen({self.BLUE: ("蓝带荷包鱼", 1, 0, 20), self.SALMON1: ("鲑鱼", 1, 0, salmon),
                               self.PERCH: ("黄脚立", 1, 0, 40)}, [self.BLUE] * 5, [self.PERCH] * 5,
                              remaining=remaining)
        base = ChooseIngredientTest.CHOICE
        return kitchen, [SlotChoice(index, "鲑鱼", base.candidates, base.tabs, keep) for index in (0, 1)]

    def test_a_shared_ingredient_never_cooks_into_its_reserve(self):
        # 10 salmon, keep 6: 4 usable, so 2 portions (2 in each slot), not 4 from each.
        kitchen, choices = self.shared(10, keep=6)
        macros = KitchenMacros(kitchen)
        run = macros.cook(max_portions=0, wait_for_menu=False, choices=choices)
        self.assertEqual((run.stop_reason, macros.batches), ("ingredients_exhausted", [2]))
        self.assertEqual(kitchen.stacks[self.SALMON1][3], 6)

    def test_a_shared_ingredient_is_split_between_its_slots(self):
        # 4 salmon make 2 portions; the first slot must not take all 4 and leave the second empty.
        kitchen, choices = self.shared(4)
        macros = KitchenMacros(kitchen)
        run = macros.cook(max_portions=0, wait_for_menu=False, choices=choices)
        self.assertEqual((run.stop_reason, macros.batches), ("ingredients_exhausted", [2]))
        self.assertEqual(kitchen.stacks[self.SALMON1][3], 0)

    def test_a_shared_ingredient_keeps_the_rounds_first_count_when_the_list_shows_what_is_left(self):
        # Some stacks show what no slot holds yet: after the first slot takes 4 of 8, the second
        # slot's list reads 4. The round goes by the 8 read first.
        kitchen, choices = self.shared(8, remaining=True)
        macros = KitchenMacros(kitchen)
        run = macros.cook(max_portions=0, wait_for_menu=False, choices=choices)
        self.assertEqual((run.stop_reason, macros.batches), ("ingredients_exhausted", [4]))
        self.assertEqual(kitchen.stacks[self.SALMON1][3], 0)
        kitchen, choices = self.shared(8, remaining=True)
        macros = KitchenMacros(kitchen)
        run = macros.cook(max_portions=4, wait_for_menu=False, choices=choices)
        self.assertEqual((run.stop_reason, run.portions, macros.batches), ("portions_reached", 4, [4]))
        kitchen, choices = self.shared(7, remaining=True)
        run = KitchenMacros(kitchen).cook(max_portions=4, wait_for_menu=False, choices=choices)
        self.assertEqual((run.stop_reason, run.rounds), ("ingredient_choice_failed", 0))
        self.assertIn("只有 7 个", run.notes[-1])


class PlanChoicesTest(unittest.TestCase):
    def test_material_ids_become_slot_choices(self):
        recipes = Recipes.load()
        slots = recipes.slots["时鱼汤"]
        fish = next(mid for mid, name in recipes.materials.items() if name == slots[0][0])
        entries, _ = parse_plan([{"recipe": "时鱼汤", "portions": 7, "materials": [fish, None]},
                                 {"recipe": "天然沙拉", "portions": 2, "materials": ["999999"]}], recipes, 0)
        accepts = tuple(dict.fromkeys(slots[0]))
        self.assertEqual(entries[0].choices,
                         (SlotChoice(0, slots[0][0], accepts, tuple((name, recipes.tab(name)) for name in accepts)),))
        self.assertEqual(entries[0].choices[0].tab(slots[0][0]), 3)  # 水生生物
        self.assertEqual(entries[1].choices, ())
        self.assertEqual((entries[0].unknown, entries[1].unknown), ((), (0,)))

    def test_the_workbench_reserve_goes_by_material_id(self):
        recipes = Recipes.load()
        fish = next(mid for mid, name in recipes.materials.items() if name == "鲑鱼")
        keep, notes = parse_reserve({fish: 6, "香菇": "3", "平菇": 0, "999999": 2, "x": "y"}, recipes)
        self.assertEqual(keep, {"鲑鱼": 6, "香菇": 3})
        self.assertEqual(notes, ["保留数量里有 2 种食材认不出，已忽略"])
        entries, _ = parse_plan([{"recipe": "时鱼汤", "portions": 7, "materials": [fish, None]}], recipes, 0, keep=keep)
        self.assertEqual([(choice.name, choice.keep) for choice in entries[0].choices], [("鲑鱼", 6)])


class OptionValueTest(unittest.TestCase):
    """The task options' JSON text: the same list and mapping the workbench tab sends."""

    @classmethod
    def setUpClass(cls):
        cls.recipes = Recipes.load()
        cls.ids = {name: mid for mid, name in cls.recipes.materials.items()}

    def plan(self):
        soup = self.recipes.slots["时鱼汤"]
        return [{"recipe": "时鱼汤", "portions": 8, "materials": [self.ids[soup[0][0]], None]},
                {"recipe": "菌菇汤", "portions": 0, "materials": [None, None], "target": "unlock"},
                {"recipe": "天然沙拉", "portions": 3, "materials": []}]

    def test_json_text_reads_as_the_workbench_list(self):
        reserve = {self.ids["鲑鱼"]: 10, self.ids["香菇"]: 0}
        keep, keep_notes = parse_reserve(json.dumps(reserve), self.recipes)
        self.assertEqual((keep, keep_notes), parse_reserve(reserve, self.recipes))
        self.assertEqual(keep, {"鲑鱼": 10})  # 0 keeps nothing
        notes: list[str] = []
        entries, unknown = parse_plan(json.dumps(self.plan(), ensure_ascii=False), self.recipes, 0, keep=keep, notes=notes)
        self.assertEqual((entries, unknown, notes), (*parse_plan(self.plan(), self.recipes, 0, keep=keep), []))
        self.assertEqual([(entry.recipe, entry.portions, entry.unlock, len(entry.choices)) for entry in entries],
                         [("时鱼汤", 8, False, 1), ("菌菇汤", 0, True, 0), ("天然沙拉", 3, False, 0)])

    def test_empty_and_unreadable_values(self):
        self.assertEqual(parse_plan("[]", self.recipes, 0), ([], []))
        self.assertEqual(parse_plan(" ", self.recipes, 0), ([], []))
        self.assertEqual(parse_reserve("{}", self.recipes), ({}, []))
        for raw in ('[{"recipe": "时鱼汤"', '{"recipe": "时鱼汤"}'):
            notes: list[str] = []
            self.assertEqual(parse_plan(raw, self.recipes, 0, notes=notes), ([], []))
            self.assertEqual(notes, ["菜谱清单的内容读不出来，已忽略"])
        for raw in ("{", "[]"):
            self.assertEqual(parse_reserve(raw, self.recipes), ({}, ["保留数量的内容读不出来，已忽略"]))

    def test_an_unreadable_list_cooks_nothing(self):
        stove = FakeStove({}, {})
        with patch("maapetit.agent.next.l4.cooking_auto_cook.run_single") as single:
            self.assertFalse(auto_cook_task(FakeCatalog(), stove, {"plan": '[{"recipe": '}))  # type: ignore[arg-type]
        single.assert_not_called()
        self.assertEqual((stove.cooked, stove.logs), ([], ["菜谱清单的内容读不出来，没有做菜。请在任务选项里清空菜谱清单后重新添加。"]))

    def run_task(self, params):
        """``auto_cook_task`` with nothing cooked: which of the two runs it would start."""
        class Catalog(FakeCatalog):
            @contextlib.contextmanager
            def overlay(self):
                yield lambda *args, **kwargs: None

        class Stove(FakeStove):
            ready = True

        stove = Stove({}, {})
        with patch("maapetit.agent.next.l4.cooking_auto_cook.run_single",
                   return_value=CookRun(stop_reason="ingredients_exhausted")) as single, \
                patch("maapetit.agent.next.l4.cooking_auto_cook.run_plan",
                      side_effect=lambda *args, **kwargs: args[6]) as plan, \
                patch("maapetit.agent.telemetry.record_task_metrics"):
            done = auto_cook_task(Catalog(), stove, params)  # type: ignore[arg-type]
        return done, single.called, plan.called, stove.logs

    def test_an_unreadable_reserve_cooks_nothing(self):
        plan = json.dumps(self.plan(), ensure_ascii=False)
        for reserve in ("{", '{"x": 1', "[]", '[{"a": 1}]', 7, "鲑鱼 五个", "鲑鱼*5，香菇"):
            for raw_plan in (plan, ""):
                with self.subTest(reserve=reserve, plan=bool(raw_plan)):
                    done, single, planned, logs = self.run_task({"plan": raw_plan, "reserve": reserve})
                    self.assertEqual((done, single, planned), (False, False, False))
                    self.assertTrue(any("没有做菜" in text for text in logs), logs)
        for reserve in ("", "{}", None, "鲑鱼*5", {self.ids["鲑鱼"]: 2, "999999": 1}):
            with self.subTest(reserve=reserve):
                self.assertEqual(self.run_task({"plan": plan, "reserve": reserve})[:3], (True, False, True))

    def test_a_list_with_nothing_to_cook_never_cooks_the_selected_dish(self):
        for raw in ('[{"recipe": "不存在的菜", "portions": 3}]', '[{"x": 1}]', [{"recipe": "不存在的菜"}],
                    "不存在的菜*3", "，，"):
            with self.subTest(plan=raw):
                done, single, planned, logs = self.run_task({"plan": raw})
                self.assertEqual((done, single, planned), (False, False, False))
                self.assertIn("菜谱清单里没有能做的菜，没有做菜。请检查清单里的菜名。", logs)
        for raw in (None, "", "  ", "[]", []):
            with self.subTest(plan=raw):
                self.assertEqual(self.run_task({"plan": raw})[:3], (True, True, False))

    def test_the_task_options_reach_the_agent_with_unlock_first(self):
        """What the pipeline hands over from the task flow: the node's defaults with each option's
        override filled in, the list and the reserve as JSON text."""
        tasks = json.loads((ROOT / "tasks" / "Cooking.json").read_text(encoding="utf-8"))
        pipeline = json.loads((ROOT / "resource" / "pipeline" / "common.json").read_text(encoding="utf-8"))
        values = {"plan": json.dumps(self.plan(), ensure_ascii=False), "reserve": json.dumps({self.ids["鲑鱼"]: 4})}
        params = dict(pipeline["MaaPetit_AutoCookNext"]["custom_action_param"])
        scope = next(case for case in tasks["option"]["AutoCookNext_Scope"]["cases"] if case["name"] == "plan")
        params.update(scope["pipeline_override"]["MaaPetit_AutoCookNext"]["custom_action_param"])
        for name in scope["option"]:
            option = tasks["option"][name]
            override = (option.get("pipeline_override") or next(
                case for case in option["cases"] if case["name"] == option["default_case"])["pipeline_override"])
            for key, value in override["MaaPetit_AutoCookNext"]["custom_action_param"].items():
                params[key] = values[key] if value == "{" + key + "}" else value

        class Catalog(FakeCatalog):
            @contextlib.contextmanager
            def overlay(self):
                yield lambda *args, **kwargs: None

        class Stove(FakeStove):
            ready = True

        seen = {}

        def capture(catalog, stove, show, settings, plan, recipes, result, *, unlocker=None, keep=None):
            seen.update(plan=plan, unlocker=unlocker, keep=keep)
            return result

        unlocker = object()
        with patch("maapetit.agent.next.l4.cooking_auto_cook.run_plan", capture), \
                patch("maapetit.agent.next.l4.cooking_auto_cook._unlocker", return_value=unlocker), \
                patch("maapetit.agent.telemetry.record_task_metrics"):
            self.assertTrue(auto_cook_task(Catalog(), Stove({}, {}), params, free=object()))  # type: ignore[arg-type]
        self.assertEqual([(entry.recipe, entry.unlock) for entry in seen["plan"]],
                         [("时鱼汤", False), ("菌菇汤", True), ("天然沙拉", False)])
        self.assertIs(seen["unlocker"], unlocker)
        self.assertEqual(seen["keep"], {"鲑鱼": 4})


class PlanTextTest(unittest.TestCase):
    """The task option's plan text: dishes, portions, and the ingredients in brackets."""

    @classmethod
    def setUpClass(cls):
        cls.recipes = Recipes.load()

    def parse(self, text, keep=None):
        notes = []
        entries, unknown = parse_plan(text, self.recipes, 5, keep=keep, notes=notes)
        return {entry.recipe: (entry.portions, [(c.index, c.name, c.keep) for c in entry.choices])
                for entry in entries}, unknown, notes

    def test_ingredients_go_to_the_first_free_slot_that_takes_them(self):
        plan, unknown, notes = self.parse("菌菇汤*12（香菇，平菇），天然沙拉（香菇）、时鱼汤（自动，鲑鱼）*7；乡蔬小麦面")
        self.assertEqual(plan, {
            "菌菇汤": (12, [(0, "香菇", 0), (1, "平菇", 0)]),
            "天然沙拉": (5, [(1, "香菇", 0)]),  # the first slot takes fruit and flowers only
            "时鱼汤": (7, [(1, "鲑鱼", 0)]),  # 自动 keeps the first slot for the game
            "乡蔬小麦面": (5, []),
        })
        self.assertEqual((unknown, notes), ([], []))

    def test_a_slot_number_pins_an_ingredient_first(self):
        plan, _, notes = self.parse("时鱼汤(鲑鱼, 1:草鱼)，菌菇汤【第2格=平菇】")
        self.assertEqual(plan["时鱼汤"], (5, [(0, "草鱼", 0), (1, "鲑鱼", 0)]))
        self.assertEqual(plan["菌菇汤"], (5, [(1, "平菇", 0)]))
        self.assertEqual(notes, [])

    def test_traditional_glyphs_and_the_reserve(self):
        keep, notes = parse_reserve("鮭魚*10，香菇 3、草魚：2", self.recipes)
        self.assertEqual((keep, notes), ({"鲑鱼": 10, "香菇": 3, "草鱼": 2}, []))
        plan, _, _ = self.parse("時魚湯（鮭魚），菌菇湯*2（香菇）", keep)
        self.assertEqual(plan, {"时鱼汤": (5, [(0, "鲑鱼", 10)]), "菌菇汤": (2, [(0, "香菇", 3)])})

    def test_every_item_that_cannot_be_read_is_named(self):
        plan, unknown, notes = self.parse(
            "天然沙拉（苹果，3:李子，鲑鱼，1:李子，苹果果），不存在的菜（香菇），菌菇汤*2，菌菇汤*9（香菇）\n"
            "时鱼汤（鲑鱼，鲑鱼，鲑鱼")
        self.assertEqual(plan["天然沙拉"], (5, [(0, "李子", 0)]))
        self.assertEqual(plan["菌菇汤"], (2, []))
        self.assertEqual(plan["时鱼汤"], (5, [(0, "鲑鱼", 0), (1, "鲑鱼", 0)]))
        self.assertEqual(unknown, ["不存在的菜（香菇）"])
        for text in ("只有 2 个槽位，括号里的「3:李子」已忽略",
                     "能放「苹果」的槽位都已经指定了，括号里的「苹果」已忽略",
                     "没有能放「鲑鱼」的槽位，括号里的「鲑鱼」已忽略",
                     "括号里的「苹果果」不是食材名",
                     "「菌菇汤」出现了不止一次，只按第一次写的做，「菌菇汤*9（香菇）」已忽略",
                     "「时鱼汤（鲑鱼，鲑鱼，鲑鱼」少了右括号",
                     "「时鱼汤」能放「鲑鱼」的槽位都已经指定了"):
            with self.subTest(text=text):
                self.assertTrue(any(text in note for note in notes), notes)

    def test_reserve_text_that_cannot_be_read_is_named(self):
        keep, notes = parse_reserve("鲑鱼x1000，平菇，不存在8，香菇*0", self.recipes)
        self.assertEqual(keep, {"鲑鱼": 999})
        self.assertEqual(notes, ["保留数量里的「平菇」没写保留几个，已忽略", "保留数量里的「不存在8」认不出是哪种食材，已忽略"])
        self.assertEqual(parse_reserve(None, self.recipes), ({}, []))

    def test_the_log_says_where_a_reserve_does_not_reach(self):
        logs: list[str] = []
        entries, _ = parse_plan("时鱼汤（鲑鱼）", self.recipes, 0, keep={"鲑鱼": 4, "香菇": 2})
        log_reserve(logs.append, {"鲑鱼": 4, "香菇": 2}, entries)
        self.assertIn("鲑鱼 4 个、香菇 2 个", logs[0])
        self.assertIn("「香菇」没有在清单里指定给槽位", logs[1])


class PickerDetectorsTest(unittest.TestCase):
    """The picker's detectors on drawn stand-ins for the recorded screens."""

    ICONS = ROOT / "resource" / "data" / "cuisine_ingredient_icons.npz"

    class Ops:
        stopped = False

        def __init__(self, text):
            self.text = text

        def read(self, image, roi, **kwargs):
            return [TextHit(self.text, 0.9)] if self.text else []

    def picker(self, text=""):
        from maapetit.agent.next.l2.cooking_picker import IngredientPicker
        return IngredientPicker(self.Ops(text), None, self.ICONS)

    def test_slot_icon_names_the_ingredient(self):
        picker = self.picker()
        names = list(picker._icons)[:30]
        for name in names[::6]:
            frame = np.full((720, 1280, 3), (90, 140, 110), np.uint8)
            cv2.circle(frame, (1204, 322), 40, (215, 215, 210), -1)
            icon = cv2.resize(picker._icons[name], (50, 50), interpolation=cv2.INTER_AREA).astype(np.float32)
            alpha = icon[..., 3:4] / 255.0
            region = frame[297:347, 1179:1229].astype(np.float32)
            frame[297:347, 1179:1229] = (icon[..., :3] * alpha + region * (1 - alpha)).astype(np.uint8)
            guess = picker.slot_icon(Observation(frame), (1204, 322), names)
            with self.subTest(name=name):
                self.assertEqual(guess.name, name)
                self.assertTrue(guess.sure, guess)

    def test_slot_counts_and_popup_bar(self):
        self.assertEqual(self.picker("5／3").slot_counts(Observation(np.zeros((720, 1280, 3), np.uint8)), (1204, 322)), (5, 3))
        frame = np.full((720, 1280, 3), (120, 150, 170), np.uint8)
        cv2.circle(frame, (645, 430), 18, (50, 50, 60), -1)
        cv2.line(frame, (636, 430), (654, 430), (255, 255, 255), 4)
        cv2.line(frame, (645, 421), (645, 439), (255, 255, 255), 4)
        cv2.rectangle(frame, (440, 400), (472, 424), (95, 200, 234), -1)
        bar = self.picker("②").popup(Observation(frame))
        self.assertIsNotNone(bar)
        assert bar is not None
        self.assertEqual((bar.plus, bar.minus, bar.count), ((645, 430), (424, 430), 2))
        self.assertIsNone(self.picker().popup(Observation(np.full((720, 1280, 3), (120, 150, 170), np.uint8))))
