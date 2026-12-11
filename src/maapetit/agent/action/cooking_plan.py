"""Whole-cookbook auto-cooking task for 《星布谷地》(Petit Planet).

The task reads the cooking menu screen by screen — every card of every
difficulty tab — and acts on each dish once:

* already learned: cook it with the safe auto-cook state machine until the game
  shows ``今日熟练度已满`` / ``今日提升熟练度已达上限`` or the ingredients run out;
* still locked (``待掌握``): unlock it through the 探索菜肴 flow, then cook it;
* proficiency already full or no ingredients left: skipped.

The card list re-sorts itself whenever a dish changes state, so the screen is
re-read after every action and each tab is scanned again until a pass changes
nothing.  An optional plan narrows the work to chosen dishes.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

from maa.custom_action import CustomAction

from maapetit.agent import cooking_scan as scan
from maapetit.agent.action.cook_entry import COOK_PROMPT_ROI
from maapetit.agent.action.cooking import AutoCookResult, run_auto_cook_loop
from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.cooking_explore import run_explore_loop
from maapetit.agent.cooking_research import run_research_recipe
from maapetit.agent.cooking_vision import CookingVision, normalize_cook_max_quality
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.recipe_data import (
    IngredientIndex,
    load_recipe_catalog,
    match_recipe_name,
    parse_ingredients,
    slot_accepts_any,
)
from maapetit.agent.registration import agent_action
from maapetit.paths import app_root

PLAN_FILENAME = "cooking-plan.json"
# The game's usual rule is to cook with purple ingredients and below, so the
# cookbook tasks default to purple; the standalone auto-cook task keeps its own.
PLAN_DEFAULT_QUALITY = "purple"
# A tab holds about fifteen rows, so forty pages leave room for a list that
# keeps answering "moved" without ever reaching its end.
MAX_PAGES_PER_PASS = 40
MAX_PASSES = 3
MAX_SCREEN_REREADS = 60
# A dish that ran out of ingredients re-sorts the list, which sends the scan
# back to the first row; a tab cannot hold more such restarts than dishes.
MAX_REWINDS = 12
# "Back to the top after every dish" restarts once per handled card, so it
# needs room for a whole tab; ``done`` guarantees every restart makes progress.
MAX_REWINDS_TOP = 200
# A whole round over all tabs that changes nothing may still have unlocked
# cards by levelling up; the level is read again and one more round may follow.
MAX_ROUNDS = 3
BLOCKED_LIMIT = 3
FINAL_CARD_HEIGHT = 60
# What to do after a dish's proficiency is full (or it was skipped):
#   in_place - re-read the current screen and carry on from the same slot;
#   top      - flick back to the tab's first row and scan again from the start.
# In place is the default: walking the cards once in order (1, 2, 3, ...) is
# what a person does, while going back to the top after every card re-reads the
# whole list again and again for no gain.
AFTER_FULL_TOP = "top"
AFTER_FULL_IN_PLACE = "in_place"
AFTER_FULL_MODES = (AFTER_FULL_TOP, AFTER_FULL_IN_PLACE)
AFTER_FULL_DEFAULT = AFTER_FULL_IN_PLACE
# Stop reasons of the cook loop that concern one dish only (what it put in its
# slots is outside the chosen quality range, or it would not settle).
DISH_BLOCK_REASONS = {
    "hq_warning_modal": "槽位里有超出所选品质范围的食材（已取消高品质确认框）",
    "purple_slot": "槽位里有紫色食材，超出所选品质范围",
    "gold_slot": "槽位里有金色食材，超出所选品质范围",
    "no_slots": "没有检测到右侧食材槽位",
    "unknown_slot": "槽位食材品质没有通过校验",
    "hq_confirm_no_response": "确认高品质弹窗后没有开始烹饪",
}
# One scan per position a collapsed tab icon can take, plus the tab the task starts on.
MAX_TABS = len(scan.TAB_ICON_POINTS) + 1
STATE_MARKS = {"full": "满", "no_ingredients": "缺", "unlearned": "待探索", "cookable": "可做", "unknown": "?"}


@dataclass(frozen=True)
class CookingPlan:
    recipes: tuple[str, ...]
    ingredient_categories: tuple[str, ...] = ()

    @classmethod
    def from_dict(cls, value: object) -> "CookingPlan":
        if not isinstance(value, dict):
            return cls(())
        recipes = value.get("recipes", [])
        categories = value.get("ingredientCategories", [])
        if not isinstance(recipes, list):
            recipes = []
        if not isinstance(categories, list):
            categories = []
        names = tuple(str(item).strip() for item in recipes if str(item).strip())
        cats = tuple(str(item).strip() for item in categories if str(item).strip())
        return cls(names, cats)


def load_cooking_plan(path: Path | None = None) -> CookingPlan:
    plan_path = path or (app_root() / "config" / PLAN_FILENAME)
    try:
        return CookingPlan.from_dict(json.loads(plan_path.read_text(encoding="utf-8-sig")))
    except (OSError, ValueError, TypeError):
        return CookingPlan(())


def _in_scope(plan: CookingPlan, name: str, recipe: dict | None) -> bool:
    """A plan with dish names limits the work to those; otherwise everything is in scope."""
    if plan.recipes:
        return name in plan.recipes
    if plan.ingredient_categories and recipe is not None:
        allowed = set(plan.ingredient_categories)
        slots = parse_ingredients(recipe.get("ingredients"))
        return bool(slots) and all(slot_accepts_any(slot, allowed) for slot in slots)
    return True


def _flag(params: dict, key: str, default: bool) -> bool:
    value = params.get(key, default)
    if isinstance(value, str):
        return value.strip().casefold() not in ("0", "false", "no", "off", "否")
    return bool(value)


@dataclass(frozen=True)
class AutoCookPlanResult:
    succeeded: bool
    recipes_done: int
    rounds: int
    skipped_unlearned: int
    stop_reason: str
    explored: int = 0
    skipped: int = 0
    unreadable: int = 0
    tabs: int = 0
    locked: int = 0


def _switch_to_unvisited_tab(runtime: Runtime, visited: set[str]) -> bool:
    """Open a difficulty tab whose name has not been scanned yet.

    A tab is known by its name: the unlock count under it keeps moving while
    the task unlocks dishes.
    """
    current = scan.read_tab_label(runtime)
    for x, y in scan.TAB_ICON_POINTS:
        if runtime.stopped:
            return False
        runtime.click(x, y, post_delay=0.8)
        label = scan.read_tab_label(runtime)
        if not label:
            runtime.log("读不出切换后的页签，剩余页签不再处理。")
            return False
        if label != current and label not in visited:
            visited.add(label)
            return True
        current = label
    return False


class _Cookbook:
    """One run over the cooking menu."""

    def __init__(
        self,
        runtime: Runtime,
        vision: CookingVision,
        plan: CookingPlan,
        *,
        max_rounds_per_dish: int,
        max_quality: str,
        recipes_by_name: dict[str, dict] | None,
        allow_cook: bool,
        allow_explore: bool,
        visit_all_tabs: bool,
        max_passes: int,
        after_full: str = AFTER_FULL_DEFAULT,
    ):
        self.runtime = runtime
        self.vision = vision
        self.plan = plan
        self.catalog = recipes_by_name or {}
        self.max_rounds = max(0, int(max_rounds_per_dish))
        self.max_quality = max_quality
        self.allow_cook = allow_cook
        self.allow_explore = allow_explore
        self.visit_all_tabs = visit_all_tabs
        self.max_passes = max(1, int(max_passes))
        self.after_full = after_full if after_full in AFTER_FULL_MODES else AFTER_FULL_DEFAULT
        self.index = IngredientIndex.load()
        # Every dish this run has dealt with, and what came of it.  The list
        # re-sorts whenever a dish changes state, so a name is the only stable
        # way to tell a dish that was already handled from a new one.
        self.done: dict[str, str] = {}
        # Set when a dish ran out of ingredients: the list has re-sorted and the
        # tab must be read again from its first row.
        self.rewind = False
        self.rewind_reason = ""
        # The cooking level read from the top right; cards above it are locked.
        self.level = 0
        # Locked positions already counted for this tab, so the summary does not
        # grow every time the same dimmed card is seen again.
        self.locked_seen: set[tuple[int, int]] = set()
        # Dishes an exploration reported as unlocked; if one still shows up as
        # locked afterwards it is given up instead of being retried forever.
        self.unlocked: set[str] = set()
        self.blocked_streak = 0
        self.fatal = ""
        self.recipes_done = 0
        self.rounds = 0
        self.skipped_unlearned = 0
        self.explored = 0
        self.skipped = 0
        self.unreadable = 0
        self.tabs = 0
        self.locked = 0

    # -- guards -------------------------------------------------------------

    def ensure_menu(self) -> bool:
        """Make sure the cooking menu is up, reopening it from the world if needed."""
        runtime = self.runtime
        for attempt in range(3):
            if runtime.stopped:
                return False
            text = scan.frame_text(runtime)
            if any(marker in text for marker in scan.MENU_MARKERS):
                return True
            if "探索菜肴" in text:
                # An earlier run was interrupted on the explore page; its back
                # arrow leads to the cooking menu the card was selected on.
                runtime.log("检测到探索菜肴页面，先返回烹饪界面。")
                runtime.click(1213, 40, post_delay=0.8)
                continue
            if attempt == 0 and runtime.find_text("烹饪", roi=COOK_PROMPT_ROI) is not None:
                runtime.log("烹饪界面已关闭，按 F 重新进入。")
                runtime.press_key("f", post_delay=1.5)
                continue
            runtime.sleep(0.8)
        if not self.fatal:
            self.fatal = "not_cooking_menu"
        return False

    # -- driving ------------------------------------------------------------

    def run(self) -> AutoCookPlanResult:
        runtime = self.runtime
        level_before = self._refresh_level()
        for round_no in range(1, MAX_ROUNDS + 1):
            actions = self._sweep_tabs()
            if runtime.stopped or self.fatal or not self.visit_all_tabs or actions:
                break
            # A whole round that changed nothing: the level may have risen on
            # locked dishes being skipped, which unlocks new cards to cook.
            level_after = self._refresh_level()
            if level_after <= level_before:
                break
            runtime.log(f"烹饪能力从 {level_before} 级升到 {level_after} 级，整本菜谱重新扫描（第 {round_no + 1} 轮）。")
            level_before = level_after
        if runtime.stopped:
            reason = "manual_stop"
        else:
            reason = self.fatal or "completed"
        return AutoCookPlanResult(
            succeeded=not self.fatal,
            recipes_done=self.recipes_done,
            rounds=self.rounds,
            skipped_unlearned=self.skipped_unlearned,
            stop_reason=reason,
            explored=self.explored,
            skipped=self.skipped,
            unreadable=self.unreadable,
            tabs=self.tabs,
            locked=self.locked,
        )

    def _sweep_tabs(self) -> int:
        """Scan every difficulty tab once.  Returns how many dishes were acted on."""
        runtime = self.runtime
        visited = {scan.read_tab_label(runtime)}
        actions = 0
        for _ in range(MAX_TABS):
            self.tabs += 1
            actions += self._run_tab(scan.read_tab_label(runtime) or "当前页签")
            if runtime.stopped or self.fatal or not self.visit_all_tabs:
                break
            if not _switch_to_unvisited_tab(runtime, visited):
                break
            if not self.ensure_menu():
                break
        return actions

    def _refresh_level(self) -> int:
        """Read the cooking level from the top right; keep the last good reading."""
        level = scan.read_cooking_level(self.runtime)
        if level:
            self.level = level
        return self.level

    def _run_tab(self, label: str) -> int:
        """Scan one difficulty tab from its first row; repeat while passes still change something."""
        runtime = self.runtime
        if label == "宴客" and self.level and self.level < scan.TAB_LOCK_LEVEL:
            runtime.log(
                f"页签「宴客」需要烹饪能力 {scan.TAB_LOCK_LEVEL} 级，当前 {self.level} 级，整个页签跳过。"
            )
            return 0
        if scan.tab_locked_notice(runtime):
            runtime.log(f"页签「{label}」还锁着（烹饪能力不足），整个页签跳过。")
            return 0
        actions = 0
        self.locked_seen.clear()
        for pass_no in range(1, self.max_passes + 1):
            if runtime.stopped or self.fatal:
                return actions
            runtime.log(f"开始扫描页签「{label}」第 {pass_no} 遍。")
            scan.scroll_to_top(runtime)
            acted = self._scan_pass(label, pass_no)
            actions += acted
            if acted == 0 or runtime.stopped or self.fatal:
                return actions
        runtime.log(f"页签「{label}」扫描 {self.max_passes} 遍后仍有新变化，先到这里；再次运行任务可以继续。")
        return actions

    def _scan_pass(self, label: str, pass_no: int) -> int:
        """Walk the tab from top to bottom.  Returns how many dishes were acted on."""
        runtime = self.runtime
        actions = 0
        rewinds = 0
        max_rewinds = MAX_REWINDS_TOP if self.after_full == AFTER_FULL_TOP else MAX_REWINDS
        while rewinds <= max_rewinds and not runtime.stopped and not self.fatal:
            page = 0
            final = False
            restarted = False
            while page < MAX_PAGES_PER_PASS and not runtime.stopped and not self.fatal:
                self.rewind = False
                self.rewind_reason = ""
                actions += self._handle_screen(final, label, pass_no, page + 1)
                if self.rewind and not runtime.stopped and not self.fatal:
                    rewinds += 1
                    if self.rewind_reason == "mode":
                        runtime.log(f"按「熟练度满后回顶」设定回到页签顶部重新扫描（第 {rewinds} 次）。")
                    else:
                        runtime.log(
                            f"页签「{label}」有菜食材用尽、列表重排，回到顶部重新扫描（第 {rewinds} 次）。"
                        )
                    scan.fast_scroll_to_top(runtime)
                    restarted = True
                    break
                if final or runtime.stopped or self.fatal:
                    break
                moved = scan.scroll_page(runtime)
                page += 1
                if moved >= 20:
                    continue
                if self._unstick():
                    continue
                if scan.has_row_below(runtime.capture()):
                    runtime.log("拖动后菜谱列表没有滚动，但下面还有未显示的菜谱，任务停止。")
                    self.fatal = "scroll_failed"
                else:
                    final = True  # nothing is cut off at the bottom: last screen
            if not restarted:
                break
        return actions

    def _unstick(self) -> bool:
        """Try one slower drag after the regular one left the list where it was.

        Also saves the end of a list from being declared one drag too early,
        when the regular drag was simply swallowed.
        """
        runtime = self.runtime
        if scan.drag_and_measure(runtime, scan.PAGE_DISTANCE, duration_ms=1400) > 20:
            runtime.log("常规拖动没有滚动，改用慢速拖动后翻页成功。")
            return True
        return False

    def _visible_cards(self, final: bool) -> list[scan.Card]:
        return self._cards_in_frame(self.runtime.capture(), FINAL_CARD_HEIGHT if final else scan.MIN_CARD_HEIGHT)

    @staticmethod
    def _cards_in_frame(frame, min_height: int) -> list[scan.Card]:
        return [
            card
            for card in scan.find_cards(frame)
            if card.height >= min_height and scan.VIEW_TOP + 20 <= card.y <= scan.VIEW_BOTTOM - 20
        ]

    def _handle_screen(self, final: bool, label: str, pass_no: int, page: int) -> int:
        """Read every card on the current screen and act on it.  Returns the number of actions."""
        runtime = self.runtime
        frame = runtime.capture()
        scan.keep_frame(runtime, f"screen-{label}-p{page}", frame)
        cards = self._cards_in_frame(frame, FINAL_CARD_HEIGHT if final else scan.MIN_CARD_HEIGHT)
        # The cooking level and the ``Lv. N`` marks are read once for the whole
        # screen: a dish above the level is locked, and its card says so even
        # though its button would still offer 探索菜肴.
        level = scan.read_cooking_level(runtime, frame)
        if level:
            self.level = level
        marks = scan.level_marks(runtime, frame)
        locked = [(x, y, need) for x, y, need in marks if need > self.level]
        # The same locked card is seen again by every pass and on the page below
        # it, so a card is counted once per tab: by its column and its level.
        fresh = {(round(x / 70), need) for x, _y, need in locked} - self.locked_seen
        if fresh:
            self.locked_seen |= fresh
            self.locked += len(fresh)
        if locked:
            highest = max(need for _x, _y, need in locked)
            runtime.log(
                f"[{label}·第 {page} 页] 本屏 {len(locked)} 道菜需要烹饪能力 {highest} 级（当前 {self.level} 级），"
                "等级未达，跳过。"
            )
        index = 0
        actions = 0
        rereads = 0
        notes: dict[int, str] = {}
        while index < len(cards):
            if runtime.stopped or self.fatal:
                break
            requirement = scan.card_level_mark(marks, cards[index])
            if requirement > self.level:
                notes[index] = f"Lv{requirement}锁"
                index += 1
                continue
            reading = self._select(cards[index])
            name = match_recipe_name(reading.name, self.catalog) if reading.name else None
            notes[index] = (reading.name or "?") + STATE_MARKS.get(reading.state, "?")
            # A dish that changed state moves somewhere else in the list; its
            # name is what keeps it from being handled twice.
            if (name or reading.name) in self.done:
                index += 1
                continue
            handled_before = len(self.done)
            acted = self._act(name, reading, notes, index)
            if acted:
                actions += 1
            elif len(self.done) == handled_before:
                index += 1
                continue
            if self.rewind:
                # The list re-sorted under this scan; the pass starts over.
                break
            if self.after_full == AFTER_FULL_TOP:
                # Every handled card sends the scan back to the first row; the
                # done list makes the rescan skip everything already seen.
                self.rewind = True
                self.rewind_reason = "mode"
                break
            rereads += 1
            if rereads > MAX_SCREEN_REREADS or runtime.stopped or self.fatal:
                break
            # The list re-sorts after a dish changes state: read this screen
            # again from the same slot instead of trusting the old cards.
            cards = self._visible_cards(final)
            if not cards:
                break
            index = min(index, len(cards) - 1)
        if notes:
            runtime.log(
                f"[{label}·第 {pass_no} 遍·第 {page} 页] " + "  ".join(notes[key] for key in sorted(notes)),
                detail=True,
            )
        return actions

    def _select(self, card: scan.Card) -> scan.DishReading:
        runtime = self.runtime
        runtime.click(card.x, card.y, post_delay=0.35)
        reading = scan.read_selected_dish(runtime)
        if reading.state == "unknown" or not reading.name:
            # The detail panel may still have been animating in.
            runtime.click(card.x, card.y, post_delay=0.5)
            reading = scan.read_selected_dish(runtime)
        return reading

    def _skip(self, name: str, note: str) -> bool:
        self.done[name] = note
        self.skipped += 1
        self.blocked_streak = 0
        self.runtime.log(f"「{name}」{note}，跳过。")
        return False

    def _act(self, name: str | None, reading: scan.DishReading, notes: dict[int, str], index: int) -> bool:
        """Decide what to do with the selected dish.  True when something was done."""
        runtime = self.runtime
        state = reading.state
        recipe = self.catalog.get(name) if name else None

        if name is None:
            if state in ("full", "no_ingredients"):
                return False
            self.unreadable += 1
            # Without a plan every cookable dish is wanted, known name or not.
            if state == "cookable" and self.allow_cook and not self.plan.recipes and not self.plan.ingredient_categories:
                runtime.log(f"菜名「{reading.name or '未识别'}」不在菜谱表里，按当前选中的菜直接烹饪。")
                return self._cook(reading.name or "未识别菜谱", notes, index)
            return False

        if name in self.done:
            return False
        if not _in_scope(self.plan, name, recipe):
            self.done[name] = "不在计划内"
            notes[index] = f"{name}不在计划内"
            return False
        if state == "full":
            return self._skip(name, "今日熟练度已满")
        if state == "no_ingredients":
            return self._skip(name, "食材不足")
        if state == "unlearned":
            return self._explore(name, recipe, notes, index)
        if state == "cookable":
            if not self.allow_cook:
                return self._skip(name, "本次任务只探索不烹饪")
            return self._cook(name, notes, index)
        return False

    def _cook(self, name: str, notes: dict[int, str], index: int) -> bool:
        runtime = self.runtime
        result: AutoCookResult = run_auto_cook_loop(
            runtime,
            self.vision,
            max_rounds=self.max_rounds,
            max_quality=self.max_quality,
            stop_when_daily_full=True,
        )
        self.rounds += result.rounds
        self.recipes_done += 1
        reason = result.stop_reason
        mark = "已做"
        if reason == "daily_proficiency_full":
            runtime.log(f"「{name}」今日熟练度已满（共 {result.rounds} 轮），继续下一道。")
            mark = "已满"
        elif reason == "ingredients_exhausted":
            runtime.log(f"「{name}」食材耗尽（共 {result.rounds} 轮），列表已重排，回到顶部重新扫描。")
            mark = "缺料"
            # The game re-sorts the list the moment a dish turns into 食材不足,
            # so every row this scan was walking is stale now.
            self.rewind = True
            self.rewind_reason = "ingredients"
        elif reason == "max_rounds_reached":
            runtime.log(f"「{name}」已完成设定的 {result.rounds} 轮，继续下一道。")
        elif reason == "manual_stop":
            mark = "停止"
        elif reason in DISH_BLOCK_REASONS:
            runtime.log(f"「{name}」{DISH_BLOCK_REASONS[reason]}，跳过这道菜。")
            mark = "品质拦截"
            self.blocked_streak += 1
            if self.blocked_streak >= BLOCKED_LIMIT:
                runtime.log(f"连续 {self.blocked_streak} 道菜因食材品质被拦截，任务停止；可调高「食材品质范围」后再运行。")
                self.fatal = "quality_blocked"
        else:
            runtime.log(f"「{name}」做菜中断（{reason or '未知原因'}），确认界面后继续。")
            mark = "中断"
            self.ensure_menu()
        if name in self.catalog:
            self.done[name] = mark
        if reason in ("daily_proficiency_full", "ingredients_exhausted", "max_rounds_reached"):
            self.blocked_streak = 0
        notes[index] = f"{name}{mark}"
        return True

    def _explore(self, name: str, recipe: dict | None, notes: dict[int, str], index: int) -> bool:
        runtime = self.runtime
        if not self.allow_explore:
            return self._skip(name, "尚未掌握（未开启自动探索）")
        if recipe is None:
            return self._skip(name, "尚未掌握，且菜谱表里没有这道菜")
        if name in self.unlocked:
            return self._skip(name, "探索之后仍未掌握")
        if not self.ensure_menu():
            return False
        runtime.log(f"「{name}」尚未掌握，开始探索菜肴。")
        outcome = run_research_recipe(
            runtime, recipe, self.vision, max_quality=self.max_quality, index=self.index, expected=name
        )
        if not self.ensure_menu():
            return False
        self.blocked_streak = 0
        if outcome.learned:
            self.explored += 1
            self.unlocked.add(name)
            notes[index] = f"{name}已解锁"
            runtime.log(f"「{name}」探索成功，已解锁，会在后续扫描中制作。")
            return True
        self.done[name] = "探索未成"
        self.skipped_unlearned += 1
        notes[index] = f"{name}探索未成"
        runtime.log(f"「{name}」未能解锁：{outcome.detail}，跳过这道菜。")
        return True


def run_cooking_plan_loop(
    runtime: Runtime,
    vision: CookingVision,
    plan: CookingPlan,
    *,
    max_rounds_per_dish: int = 0,
    max_quality: str = PLAN_DEFAULT_QUALITY,
    recipes_by_name: dict[str, dict] | None = None,
    allow_cook: bool = True,
    allow_explore: bool = False,
    visit_all_tabs: bool = True,
    max_passes: int = MAX_PASSES,
    after_full: str = AFTER_FULL_DEFAULT,
) -> AutoCookPlanResult:
    """Walk the whole cooking menu and cook / unlock every dish the plan covers.

    An empty plan means the whole cookbook: every dish of every difficulty tab
    is cooked until its daily proficiency is full or its ingredients run out,
    and locked dishes are unlocked first.
    """
    if not vision.auto_cook_ready:
        runtime.log("缺少自动做菜识别模板（resource/image/exploration/cook_*.png），任务无法启动。")
        return AutoCookPlanResult(False, 0, 0, 0, "missing_templates")
    if not (allow_cook or allow_explore):
        runtime.log("烹饪和探索都被关闭，没有可做的事情。")
        return AutoCookPlanResult(False, 0, 0, 0, "nothing_to_do")
    tier = normalize_cook_max_quality(max_quality)
    if plan.recipes:
        scope = f"做菜计划里的 {len(plan.recipes)} 道菜"
    else:
        scope = "全部菜谱（食谱大全）"
    runtime.log(
        f"自动做菜计划启动：{scope}；每道{'不限轮数' if max_rounds_per_dish <= 0 else f'最多 {max_rounds_per_dish} 轮'}；"
        f"食材品质：{_quality_desc(tier)}；"
        f"探索菜肴：{'开' if allow_explore else '关（探索请用「自动探索菜谱」任务）'}；"
        f"熟练度满后：{_after_full_desc(after_full)}。"
    )
    cookbook = _Cookbook(
        runtime,
        vision,
        plan,
        max_rounds_per_dish=max_rounds_per_dish,
        max_quality=tier,
        recipes_by_name=recipes_by_name,
        allow_cook=allow_cook,
        allow_explore=allow_explore,
        visit_all_tabs=visit_all_tabs,
        max_passes=max_passes,
        after_full=after_full,
    )
    if not cookbook.ensure_menu():
        runtime.log("当前不在烹饪菜谱界面，请先在灶台打开烹饪界面（或先运行「进入烹饪界面」）再启动。")
        return AutoCookPlanResult(False, 0, 0, 0, "not_cooking_menu")
    return cookbook.run()


def _split_names(text: str) -> tuple[str, ...]:
    return tuple(name.strip() for name in re.split(r"[,，、\s]+", text.strip()) if name.strip())


def _resolve_plan(plan: CookingPlan, catalog: dict[str, dict]) -> CookingPlan:
    """Map hand-typed dish names onto the recipe table so a typo does not silently drop a dish."""
    if not plan.recipes or not catalog:
        return plan
    names = []
    for name in plan.recipes:
        if name in catalog:
            names.append(name)
            continue
        matched = match_recipe_name(name, catalog)
        if matched is not None:
            names.append(matched)
        else:
            names.append(name)
    return CookingPlan(tuple(dict.fromkeys(names)), plan.ingredient_categories)


def _quality_desc(tier: str) -> str:
    return {"blue": "蓝色及以下", "purple": "紫色及以下", "gold": "金色及以下"}.get(tier, tier)


def _after_full_desc(mode: str) -> str:
    return {
        AFTER_FULL_TOP: "回到页签顶部重扫",
        AFTER_FULL_IN_PLACE: "原地重读当前屏",
    }.get(mode, mode)


@agent_action("maapetit.auto_cook_plan")
class AutoCookPlanAction(CustomAction):
    """Run a whole-cookbook (or plan-limited) cooking pass for 《星布谷地》."""

    def run(self, context, argv):
        params = parse_custom_param(getattr(argv, "custom_action_param", None), "自动做菜计划参数")
        max_rounds_per_dish = max(0, int(params.get("max_rounds_per_dish", 0) or 0))
        max_quality = normalize_cook_max_quality(params.get("max_quality", PLAN_DEFAULT_QUALITY))
        manual_names = str(params.get("recipe_names", "") or "").strip()
        catalog = load_recipe_catalog()
        runtime = Runtime(context)
        if manual_names:
            plan = _resolve_plan(CookingPlan(_split_names(manual_names)), catalog)
            runtime.log(f"按手动填写的 {len(plan.recipes)} 道菜执行。")
        else:
            plan = _resolve_plan(load_cooking_plan(), catalog)
            if plan.recipes:
                runtime.log(f"读取到做菜计划 {len(plan.recipes)} 道菜（config/{PLAN_FILENAME}）。")
            else:
                runtime.log("没有做菜计划文件，按全部菜谱（食谱大全）执行。")
        try:
            max_passes = max(1, int(params.get("max_passes", MAX_PASSES) or MAX_PASSES))
        except (TypeError, ValueError):
            max_passes = MAX_PASSES
        after_full = str(params.get("after_full", AFTER_FULL_DEFAULT) or AFTER_FULL_DEFAULT).strip().casefold()
        if after_full not in AFTER_FULL_MODES:
            after_full = AFTER_FULL_DEFAULT
        result = run_cooking_plan_loop(
            runtime,
            CookingVision(),
            plan,
            max_rounds_per_dish=max_rounds_per_dish,
            max_quality=max_quality,
            recipes_by_name=catalog,
            allow_cook=_flag(params, "cook", True),
            # The plan never explores: a locked dish belongs to the separate
            # 自动探索菜谱 task, which is what the user ticks for it.
            allow_explore=False,
            visit_all_tabs=_flag(params, "all_tabs", True),
            max_passes=max_passes,
            after_full=after_full,
        )
        runtime.log(
            f"自动做菜计划结束：做菜 {result.recipes_done} 道、共 {result.rounds} 轮；"
            f"解锁 {result.explored} 道；跳过 {result.skipped} 道；等级未达 {result.locked} 张卡；"
            f"原因：{result.stop_reason}。"
        )

        from maapetit.agent.telemetry import record_task_metrics

        record_task_metrics(
            recipes_done=result.recipes_done,
            rounds=result.rounds,
            skipped_unlearned=result.skipped_unlearned,
            stop_reason=result.stop_reason,
        )
        return result.succeeded


@agent_action("maapetit.auto_cook_unlock")
class AutoCookUnlockAction(CustomAction):
    """Unlock every locked dish of the cookbook through 探索菜肴 (no cooking)."""

    def run(self, context, argv):
        params = parse_custom_param(getattr(argv, "custom_action_param", None), "自动探索菜谱参数")
        max_quality = normalize_cook_max_quality(params.get("max_quality", PLAN_DEFAULT_QUALITY))
        runtime = Runtime(context)
        # A dedicated explore loop: it reads the 待掌握 marker on the cards, never
        # the action button, and never cooks.  The cooking plan is untouched.
        result = run_explore_loop(runtime, CookingVision(), max_quality=max_quality)
        return result.succeeded
