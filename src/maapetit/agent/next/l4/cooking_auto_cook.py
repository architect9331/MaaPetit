"""自动做菜（重构版）: cook the selected dish, or a plan of dishes, at the stove.

Without a plan this is the stable 自动做菜 (#837) on the new layers: the same quality cap,
batch maximising, high-quality modal handling, stop reasons and, as there since #910, a round
counted when the menu is back. A missed skip badge gets one Esc (#687, see ``l3.cooking_stove``).
Counts are portions, not rounds: where the stable task takes a custom round count (#912), a
plan entry here takes 1 to 999 portions.

Targets are portions (份): each round is set to at most 5 on the batch bar and the last
round to what is left, so 12 portions cook as 5 + 5 + 2.

With a plan (from the workbench's 自动做菜 tab or the task's own 菜谱清单 option), each
dish is found in the recipe list by its card picture, selected, checked (探索菜肴, 食材不足
and optionally 今日熟练度已满 are skipped, as in #352), and cooked for its portions. Both
launchers can choose the ingredient of a slot, bound the stars used for it, and keep a
reserve of an ingredient (``保留数量``) that the chosen slots leave alone. They keep their own
settings; nothing here reads the other's.

The task options edit the plan and the reserve the way the workbench tab does and save them
as JSON text of the same list and mapping the tab sends, so both go through the same parsing.
Plain text is still read (``菜名*份数（食材，食材）``: a name in the brackets goes to the first
slot from the top not chosen yet that accepts it, ``2:食材`` puts it in the second slot, and
``自动`` leaves the next slot to the game), though the options no longer write it. What cannot
be read is left out and logged one by one. A list that is given but has no dish to cook cooks
nothing: only an empty list (none, blank, ``[]``) means the selected dish. A reserve that cannot
be read, in whole or (as text) in part, ends the task before anything is cooked.

A plan entry can ask to unlock (解锁) the dish first: one cook in free cooking makes a dish the
game has not learned yet known to it (``cooking_unlock``), then the entry's portions are cooked
as usual.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from functools import cached_property
import json
from pathlib import Path
import re
from typing import Any

from maapetit.agent.action.recipe_hint import recipe_key
from maapetit.agent.cuisine_catalog import CuisineCatalog, load_catalog
from maapetit.agent.recipe_inventory import INVENTORY_TABS
from maapetit.agent.next.l3 import (
    QUALITY_DESC,
    QUALITY_STOPS,
    CookRun,
    FreeCookMacros,
    MacroFailed,
    RecipeCatalogMacros,
    SlotChoice,
    StoveMacros,
)
from maapetit.agent.task_control import TaskStopped
from maapetit.paths import app_root

from .cooking_unlock import UnlockData, Unlocker

STOPPED = "任务已停止"
DEFAULT_SCREENSHOT_DIR = Path("config/cooking_screenshots/miracle_feast")
MAX_PLAN = 30
MAX_PORTIONS = 999
QUALITY_BLOCK_LIMIT = 3  # dishes in a row stopped by the quality cap end the plan
# Endings that mean the task could not do its job (the rest are normal, reported stops).
FAILED = ("missing_templates", "cooking_ui_not_found")
# Per-dish endings after which the plan moves on to the next dish.
DISH_DONE = ("portions_reached", "max_rounds_reached", "ingredients_exhausted", "daily_proficiency_full",
             "ingredient_choice_failed")
STOP_TEXT = {
    "portions_reached": "已做够份数",
    "max_rounds_reached": "已完成设定轮数",
    "ingredients_exhausted": "食材用完",
    "daily_proficiency_full": "今日熟练度已满",
    "backpack_full": "背包已满",
    "manual_stop": "已手动停止",
    "cooking_ui_closed": "烹饪界面已关闭",
    "cooking_ui_not_found": "没有找到烹饪界面",
    "cook_start_no_response": "点击开始烹饪后没有进入烹饪",
    "round_timeout": "等待结算超时",
    "missing_templates": "缺少识别模板",
    "quantity_not_set": "数量没能调到要做的份数",
    "ingredient_choice_failed": "指定食材没有完成",
    "blue_slot": "槽位里有蓝色食材，超出品质范围",
    "purple_slot": "槽位里有紫色食材，超出品质范围",
    "gold_slot": "槽位里有金色食材，超出品质范围",
    "no_slots": "没有识别到食材槽位",
    "unknown_slot": "食材槽位的品质没能确认",
    "hq_warning_modal": "出现高品质食材确认框，已取消",
    "hq_confirm_no_response": "确认高品质食材后没有开始烹饪",
}


@dataclass(frozen=True)
class PlanEntry:
    recipe: str
    portions: int  # 0 = until the ingredients run out
    choices: tuple[SlotChoice, ...] = ()  # ingredients chosen for some slots
    unknown: tuple[int, ...] = ()  # slots whose chosen ingredient this build cannot name; left to the game
    unlock: bool = False  # 解锁 first: cook it once in free cooking if the game has not learned it (``cooking_unlock``)


@dataclass(frozen=True)
class Recipes:
    category: Mapping[str, str]  # id → record category
    slots: Mapping[str, Sequence[Sequence[str]]] = field(default_factory=dict)  # id → names each slot accepts
    materials: Mapping[str, str] = field(default_factory=dict)  # material id → name
    tags: Mapping[str, Sequence[str]] = field(default_factory=dict)  # material name → cooking tags

    @classmethod
    def load(cls, catalog: CuisineCatalog | None = None) -> "Recipes":
        """From the game catalog (the bundled one by default)."""
        catalog = catalog or load_catalog()
        materials = catalog.materials.values()
        return cls({name: recipe.category for name, recipe in catalog.recipes.items()},
                   {name: [slot.names or () for slot in recipe.slots] for name, recipe in catalog.recipes.items()
                    if any(slot.names is not None for slot in recipe.slots)},
                   {str(material.id): material.name for material in materials},
                   {material.name: material.cooking_tags for material in materials})

    def tab(self, name: str) -> int:
        """The slot list's tab (``INVENTORY_TABS`` index) an ingredient sits under; 0 (全部)
        when its tags name none."""
        tags = set(self.tags.get(name, ()))
        return next((index for index, (_, group) in enumerate(INVENTORY_TABS) if index and tags & group), 0)

    @cached_property
    def _ingredients(self) -> dict[str, str]:
        names = set(self.materials.values()) | {name for slots in self.slots.values() for slot in slots
                                                for name in slot}
        return {recipe_key(name): name for name in sorted(names)}

    def ingredient(self, text: str) -> str | None:
        """The ingredient a typed name means (Traditional glyphs and full-width forms too)."""
        name = text.strip()
        if not name:
            return None
        return name if name in self._ingredients.values() else self._ingredients.get(recipe_key(name))

    def _choice(self, index: int, name: str, accepts: tuple[str, ...], keep: Mapping[str, int]) -> SlotChoice:
        tabs = tuple((candidate, self.tab(candidate)) for candidate in accepts)
        return SlotChoice(index, name, accepts, tabs, keep.get(name, 0))

    def choices(self, recipe: str, materials: Any,
                keep: Mapping[str, int] | None = None) -> tuple[tuple[SlotChoice, ...], tuple[int, ...]]:
        """The workbench's per-slot material ids, as slot choices the stove can act on, and the
        slots whose chosen id has no known name here. ``keep`` is the reserve by ingredient name."""
        if not isinstance(materials, list):
            return (), ()
        slots = self.slots.get(recipe, [])
        chosen: list[SlotChoice] = []
        unknown: list[int] = []
        for index, material in enumerate(materials[:len(slots)]):
            if material is None:
                continue
            name = self.materials.get(str(material))
            accepts = tuple(dict.fromkeys(slots[index]))
            if name is not None and name in accepts:
                chosen.append(self._choice(index, name, accepts, keep or {}))
            else:
                unknown.append(index)
        return tuple(chosen), tuple(unknown)

    def text_choices(self, recipe: str, text: str,
                     keep: Mapping[str, int] | None = None) -> tuple[tuple[SlotChoice, ...], list[str]]:
        """The ingredients written in brackets after a dish, as slot choices, and a note for each
        item left out. Items with a slot number (``2:鲑鱼``) are placed first; then each name goes
        to the first slot from the top not chosen yet that accepts it, and ``自动`` keeps the next
        such slot for the game."""
        items = [item.strip() for item in re.split(r"[,，、;；/／|]+", text) if item.strip()]
        slots = [tuple(dict.fromkeys(slot)) for slot in self.slots.get(recipe, [])]
        notes: list[str] = []
        if not slots:
            if items:
                notes.append(f"「{recipe}」没有槽位资料，括号里的食材已忽略")
            return (), notes
        parsed = [(item, _SLOT_ITEM.fullmatch(item)) for item in items]
        taken: dict[int, str | None] = {}  # slot → ingredient, None for the game's choice
        for item, pinned in sorted(parsed, key=lambda pair: pair[1] is None):
            word = (pinned["name"] if pinned else item).strip()
            auto = _is_auto(word)
            name = None if auto else self.ingredient(word)
            if not auto and name is None:
                notes.append(f"「{recipe}」括号里的「{item}」不是食材名，已忽略")
                continue
            if pinned:
                index = int(pinned["slot"]) - 1
                if not 0 <= index < len(slots):
                    notes.append(f"「{recipe}」只有 {len(slots)} 个槽位，括号里的「{item}」已忽略")
                    continue
                if index in taken:
                    notes.append(f"「{recipe}」第 {index + 1} 格指定了不止一次，括号里的「{item}」已忽略")
                    continue
                if name is not None and name not in slots[index]:
                    notes.append(f"「{recipe}」第 {index + 1} 格放不了「{name}」，已忽略")
                    continue
            else:
                free = [i for i, accepts in enumerate(slots) if i not in taken and (name is None or name in accepts)]
                if not free:
                    if name is None:
                        why = "的槽位都已经指定了"
                    elif any(name in accepts for accepts in slots):
                        why = f"能放「{name}」的槽位都已经指定了"
                    else:
                        why = f"没有能放「{name}」的槽位"
                    notes.append(f"「{recipe}」{why}，括号里的「{item}」已忽略")
                    continue
                index = free[0]
            taken[index] = name
        chosen = tuple(self._choice(index, name, slots[index], keep or {})
                       for index, name in sorted(taken.items()) if name is not None)
        return chosen, notes

    def names(self, category: str) -> set[str]:
        return {name for name, tab in self.category.items() if tab == category}

    def resolve(self, text: str) -> str | None:
        name = text.strip()
        if name in self.category:
            return name
        key = recipe_key(name)
        return key if key in self.category else None


def _portions(value: Any, default: int) -> int:
    try:
        portions = int(value)
    except (TypeError, ValueError):
        return default
    return min(MAX_PORTIONS, max(0, portions))


def _stars(value: Any) -> int:
    """Highest star level of chosen ingredients to use, 1 to 3; anything else means no limit."""
    try:
        stars = int(value)
    except (TypeError, ValueError):
        return 3
    return stars if 1 <= stars <= 3 else 3


def _stars_desc(stars: int) -> str:
    if stars >= 3:
        return ""
    return "；指定的食材只用 1★" if stars == 1 else f"；指定的食材只用 {stars}★ 及以下"


_ITEM = re.compile(r"(?P<name>.+?)\s*(?:[*×xX]\s*)?(?P<count>\d{1,3})\s*(?:份)?")
_OPEN, _CLOSE = "（([【{", "）)]】}"
_SLOT_ITEM = re.compile(r"(?:第\s*)?(?P<slot>\d{1,2})\s*(?:格|号|號)?\s*[:：=＝]\s*(?P<name>.*)")
_AUTO_WORDS = {"自动", "自動", "auto", "游戏", "遊戲"}
_KEEP_ITEM = re.compile(r"(?P<name>.+?)\s*(?:[*×xX:：=＝]\s*)?(?P<count>\d+)\s*(?:个|個)?")


def _is_auto(word: str) -> bool:
    """``自动`` (or a dash, or nothing after a slot number): leave the slot to the game."""
    return not word or word.casefold() in _AUTO_WORDS or set(word) <= set("-－_")


def _plan_items(text: str) -> list[tuple[str, str | None, bool]]:
    """The plan text's items as (dish and portions, what its brackets hold or None, brackets
    closed). Separators inside brackets belong to the ingredients; a line break ends an item."""
    items: list[tuple[str, str | None, bool]] = []
    for line in text.splitlines():
        head: list[str] = []
        inner: list[str] | None = None
        depth = 0
        for char in line:
            if depth:
                if char in _CLOSE:
                    depth -= 1
                    if not depth:
                        continue
                elif char in _OPEN:
                    depth += 1
                assert inner is not None
                inner.append(char)
            elif char in _OPEN:
                depth = 1
                inner = [] if inner is None else [*inner, "，"]  # a second pair of brackets adds to the first
            elif char in ",，、;；":
                if "".join(head).strip() or inner is not None:
                    items.append(("".join(head).strip(), None if inner is None else "".join(inner), True))
                head.clear()
                inner = None
            else:
                head.append(char)
        if "".join(head).strip() or inner is not None:
            items.append(("".join(head).strip(), None if inner is None else "".join(inner), depth == 0))
    return items


_UNREADABLE = object()


def _empty_plan(raw: Any) -> bool:
    """No list at all (``None``, blank text, ``[]``): the selected dish is cooked instead. A list
    whose entries cannot be cooked is not empty."""
    return raw is None or (isinstance(raw, str) and not raw.strip()) or (isinstance(raw, list) and not raw)


def _option_json(raw: Any) -> Any:
    """The task option's value: JSON text of the list or mapping the workbench sends, parsed so
    both launchers take the same path. Text that does not start like JSON (``[`` or ``{``) is the
    plain text format and comes back as it is; JSON that does not parse is ``_UNREADABLE``."""
    if isinstance(raw, str) and raw.lstrip()[:1] in ("[", "{"):
        try:
            return json.loads(raw)
        except ValueError:
            return _UNREADABLE
    return raw


def parse_plan(raw: Any, recipes: Recipes, default_portions: int, *, keep: Mapping[str, int] | None = None,
               notes: list[str] | None = None) -> tuple[list[PlanEntry], list[str]]:
    """A plan from the workbench or the task option (``[{"recipe", "portions", "materials",
    "target"}]``, the option as JSON text), or plain text (``菜名*12（食材，2:食材），菜名``).
    Returns the entries and the names that are not recipes; whatever else was left out (an
    ingredient, a repeated dish, a value that cannot be read) is added to ``notes``, user-facing.
    ``keep`` is the reserve by ingredient name, put on the chosen slots."""
    notes = notes if notes is not None else []
    raw = _option_json(raw)
    if raw is _UNREADABLE or isinstance(raw, Mapping):
        notes.append("菜谱清单的内容读不出来，已忽略")
        raw = None
    items: list[tuple[str, int, Any, str]] = []  # recipe text, portions, materials, as written
    unlock: dict[str, bool] = {}  # recipe text → 解锁 first (entries with target "unlock")
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, Mapping) and isinstance(item.get("recipe"), str):
                recipe = str(item["recipe"])
                items.append((recipe, _portions(item.get("portions"), default_portions), item.get("materials"), recipe))
                unlock.setdefault(recipe, item.get("target") == "unlock")
    elif isinstance(raw, str):
        for head, inner, closed in _plan_items(raw):
            written = head + (f"（{inner}" + ("）" if closed else "") if inner is not None else "")
            match = _ITEM.fullmatch(head)
            if match and recipes.resolve(match["name"]) is not None:
                items.append((match["name"], _portions(match["count"], default_portions), inner, written))
            else:
                items.append((head, default_portions, inner, written))
            if not closed:
                notes.append(f"菜谱清单里「{written}」少了右括号，括号后面到行尾都当成了食材")
    if len(items) > MAX_PLAN:
        notes.append(f"菜谱清单最多 {MAX_PLAN} 道菜，后面的 {len(items) - MAX_PLAN} 项已忽略")
    entries: list[PlanEntry] = []
    unknown: list[str] = []
    for text, portions, materials, written in items[:MAX_PLAN]:
        name = recipes.resolve(text)
        if name is None:
            unknown.append(written)
        elif any(entry.recipe == name for entry in entries):
            notes.append(f"菜谱清单里「{name}」出现了不止一次，只按第一次写的做，「{written}」已忽略")
        elif isinstance(materials, str):
            choices, problems = recipes.text_choices(name, materials, keep)
            notes.extend(problems)
            entries.append(PlanEntry(name, portions, choices, unlock=unlock.get(text, False)))
        else:
            entries.append(PlanEntry(name, portions, *recipes.choices(name, materials, keep),
                                     unlock=unlock.get(text, False)))
    return entries, unknown


def _keep_count(value: Any) -> int:
    try:
        count = int(value)
    except (TypeError, ValueError):
        return 0
    return min(MAX_PORTIONS, max(0, count))


def parse_reserve(raw: Any, recipes: Recipes) -> tuple[dict[str, int], list[str]]:
    """How many of each ingredient to leave, by name: from the workbench or the task option
    (``{material id: n}``, the option as JSON text), or plain text (``鲑鱼*5，香菇*3``). A count of
    0 keeps nothing. Returns them and a note for each item left out, user-facing."""
    keep: dict[str, int] = {}
    notes: list[str] = []
    raw = _option_json(raw)
    if raw is _UNREADABLE or isinstance(raw, list):
        notes.append("保留数量的内容读不出来，已忽略")
        raw = None
    if isinstance(raw, Mapping):
        unknown = 0
        for key, value in raw.items():
            name = recipes.materials.get(str(key)) or recipes.ingredient(str(key))
            if name is None:
                unknown += 1
            elif _keep_count(value):
                keep[name] = _keep_count(value)
        if unknown:
            notes.append(f"保留数量里有 {unknown} 种食材认不出，已忽略")
    elif isinstance(raw, str):
        for part in re.split(r"[,，、;；\n]+", raw):
            part = part.strip()
            if not part:
                continue
            match = _KEEP_ITEM.fullmatch(part)
            name = recipes.ingredient(match["name"]) if match else None
            if name is None and recipes.ingredient(part) is not None:
                notes.append(f"保留数量里的「{part}」没写保留几个，已忽略")
            elif name is None or match is None:
                notes.append(f"保留数量里的「{part}」认不出是哪种食材，已忽略")
            elif _keep_count(match["count"]):
                keep[name] = _keep_count(match["count"])
    return keep, notes


@dataclass(frozen=True)
class Settings:
    max_portions: int
    max_quality: str
    auto_max: bool
    stop_when_daily_full: bool
    screenshots: Path | None
    mask_uid: bool
    max_stars: int = 3  # 1 to 3: highest stars of chosen ingredients; 3 means no limit


def _cook(stove: StoveMacros, settings: Settings, portions: int, progress: Callable[[CookRun], None],
          *, wait_for_menu: bool = True, choices: Sequence[SlotChoice] = ()) -> CookRun:
    return stove.cook(max_portions=portions, max_quality=settings.max_quality, max_stars=settings.max_stars,
                      auto_max=settings.auto_max,
                      stop_when_daily_full=settings.stop_when_daily_full, screenshots=settings.screenshots,
                      mask_uid=settings.mask_uid, progress=progress, wait_for_menu=wait_for_menu, choices=choices)


def run_single(stove: StoveMacros, show: Callable[..., None], settings: Settings) -> CookRun:
    """The dish already selected at the stove, as the stable task does."""
    limit = f"做 {settings.max_portions} 份" if settings.max_portions else "不限份数"
    batch = "每轮自动拉满数量" if settings.auto_max else "保持当前数量"
    stove.log(f"自动做菜（重构版）已启动（{limit}；{batch}；{QUALITY_DESC.get(settings.max_quality, '')}）。")
    show("自动做菜 · 当前选中的菜")
    return _cook(stove, settings, settings.max_portions,
                 lambda run: show(f"自动做菜 · 当前选中的菜\n{_done(run, settings.max_portions)}"))


def _done(run: CookRun, target: int) -> str:
    return f"已做 {run.portions}/{target} 份（{run.rounds} 轮）" if target else f"已完成 {run.rounds} 轮"


@dataclass
class PlanResult:
    rounds: int = 0
    stop_reason: str = ""
    lines: list[str] | None = None
    unlocked: int = 0


def run_plan(catalog: RecipeCatalogMacros, stove: StoveMacros, show: Callable[..., None], settings: Settings,
             plan: Sequence[PlanEntry], recipes: Recipes, result: PlanResult | None = None, *,
             unlocker: Unlocker | None = None, keep: Mapping[str, int] | None = None) -> PlanResult:
    """Look up, select and cook each dish of the plan in turn. ``result`` collects the lines as
    dishes finish, so a stop (``TaskStopped``, re-raised) still leaves what was done. An entry to
    unlock first gets its free-cooking step (``Unlocker``); its portions are what to cook after
    that, 0 for none. ``keep`` is the reserve by ingredient name; unlocking leaves it too."""
    result = result if result is not None else PlanResult()
    if result.lines is None:
        result.lines = []
    lines = result.lines
    blocked = 0
    catalog.enter_catalog()
    for index, entry in enumerate(plan):
        if stove.stopped:
            raise TaskStopped(STOPPED)
        title = f"自动做菜 · {entry.recipe}（{index + 1}/{len(plan)}）"
        category = recipes.category[entry.recipe]
        if entry.unlock and unlocker is not None:
            show(f"{title}\n解锁：在菜谱列表里查找")
            unlocked = unlocker.run(entry.recipe, category, recipes.names(category), slots=recipes.slots,
                                    tab=recipes.tab, max_quality=settings.max_quality,
                                    max_stars=settings.max_stars, choices=entry.choices, keep=keep or {})
            lines.append(f"{entry.recipe}：{unlocked.text}")
            result.unlocked += unlocked.status == "unlocked"
            if unlocked.status == "stop":
                result.stop_reason = unlocked.stop_reason
                break
            catalog.enter_catalog()  # unlocking may end in free cooking; every dish starts from the list
            if unlocked.status == "skipped" or entry.portions <= 0:
                continue
        show(f"{title}\n在菜谱列表里查找")
        if not catalog.select_dish(entry.recipe, category, recipes.names(category)):
            lines.append(f"{entry.recipe}：菜谱列表里没有找到（可能未解锁或不在四个分类里）")
            continue
        status = stove.dish_status()
        if status is None:
            result.stop_reason = "cooking_ui_closed"
            lines.append(f"{entry.recipe}：烹饪界面已关闭")
            break
        skip = {"unlearned": "还没学会（需要先探索）", "no_ingredients": "食材不足"}.get(status)
        if status == "no_ingredients" and entry.choices:
            skip = None  # a chosen slot may just be empty: the slot lists decide (and refuse a short stock)
        if status == "daily_full" and settings.stop_when_daily_full:
            skip = "今日熟练度已满"
        if skip is not None:
            lines.append(f"{entry.recipe}：{skip}，跳过")
            continue
        if entry.unknown:
            stove.log(f"「{entry.recipe}」第 {'、'.join(str(i + 1) for i in entry.unknown)} 格选的食材暂时认不出，"
                      "交给游戏自动放。")
        if entry.choices:
            stove.log(f"「{entry.recipe}」指定食材：" + "、".join(
                f"第 {choice.index + 1} 格用{choice.name}" + (f"（保留 {choice.keep} 个）" if choice.keep else "")
                for choice in entry.choices))
        run = _cook(stove, settings, entry.portions,
                    lambda run, title=title, target=entry.portions: show(f"{title}\n{_done(run, target)}"),
                    wait_for_menu=False, choices=entry.choices)
        result.rounds += run.rounds
        made = f"{run.portions} 份（{run.rounds} 轮）" if entry.portions else f"{run.rounds} 轮"
        why = run.notes[-1] if run.stop_reason == "ingredient_choice_failed" and run.notes else \
            STOP_TEXT.get(run.stop_reason, run.stop_reason)
        lines.append(f"{entry.recipe}：{made}，{why}")
        if run.stop_reason in DISH_DONE:
            blocked = 0
            continue
        if run.stop_reason in QUALITY_STOPS:
            blocked += 1
            if blocked < QUALITY_BLOCK_LIMIT:
                continue
            stove.log(f"连续 {blocked} 道菜因食材品质被拦截，任务停止；可调高「食材品质范围」后再运行。")
        result.stop_reason = run.stop_reason
        break
    return result


def log_reserve(log: Callable[[str], None], keep: Mapping[str, int], plan: Sequence[PlanEntry]) -> None:
    """Say which reserves apply: only slots with a chosen ingredient keep them."""
    if not keep:
        return
    log("保留数量：" + "、".join(f"{name} {count} 个" for name, count in keep.items())
              + "（所有星级合计，只在指定了这种食材的槽位遵守）。")
    chosen = {choice.name for entry in plan for choice in entry.choices}
    loose = [name for name in keep if name not in chosen]
    if loose:
        log("、".join(f"「{name}」" for name in loose[:10]) + "没有在清单里指定给槽位，"
                  "游戏自动放它时不受保留数量限制。")


def settings_from(params: Mapping[str, Any]) -> Settings:
    from maapetit.agent.cooking_vision import DEFAULT_COOK_MAX_QUALITY, normalize_cook_max_quality

    screenshots = None
    if params.get("auto_miracle_feast_screenshot") is True:
        raw = params.get("miracle_feast_screenshot_dir")
        configured = raw.strip() if isinstance(raw, str) else ""
        try:
            from maapetit.agent.runtime_paths import data_directory

            directory = Path(configured).expanduser() if configured else DEFAULT_SCREENSHOT_DIR
            screenshots = directory if directory.is_absolute() else data_directory(app_root()) / directory
        except (ValueError, RuntimeError):
            screenshots = None
    return Settings(
        max_portions=_portions(params.get("max_portions"), 0),
        max_quality=normalize_cook_max_quality(params.get("max_quality", DEFAULT_COOK_MAX_QUALITY)),
        auto_max=params.get("auto_max_batch") is not False,
        max_stars=_stars(params.get("max_stars")),
        stop_when_daily_full=params.get("stop_when_daily_full") is True,
        screenshots=screenshots,
        mask_uid=params.get("miracle_feast_screenshot_mask_uid") is not False,
    )


def _unlocker(catalog: RecipeCatalogMacros, free: FreeCookMacros, stove: StoveMacros) -> Unlocker:
    """The 解锁 step, writing each unlock into the account record read off the screen."""
    from maapetit.agent.cuisine_record import default_account_key, mark_unlocked

    account: list[str] = []

    def record(name: str) -> None:
        if not account:
            account.append(catalog.account_key() or default_account_key())
        mark_unlocked(account[0], [name])

    return Unlocker(catalog, free, stove, UnlockData.load(), record)


def auto_cook_task(catalog: RecipeCatalogMacros, stove: StoveMacros, params: Mapping[str, Any],
                   free: FreeCookMacros | None = None) -> bool:
    """The task ``maapetit.next.auto_cook`` (registered in ``next.wiring``). ``free`` is the
    free-cooking screen, used by entries to unlock first."""
    settings = settings_from(params)
    recipes = Recipes.load()
    raw_reserve = _option_json(params.get("reserve"))
    if raw_reserve is _UNREADABLE or not (raw_reserve is None or isinstance(raw_reserve, (str, Mapping))):
        # The reserve keeps ingredients from being used up: never cook without it.
        stove.log("保留数量的内容读不出来，没有做菜。请在任务选项里清空保留数量后重新添加。")
        return False
    keep, notes = parse_reserve(raw_reserve, recipes)
    if isinstance(raw_reserve, str) and notes:
        # Plain text the reserve could not read may be an ingredient meant to be kept.
        for note in notes[:20]:
            stove.log(note)
        stove.log("保留数量里有读不出的内容，为免用掉要保留的食材，没有做菜。")
        return False
    raw_plan = _option_json(params.get("plan"))
    if raw_plan is _UNREADABLE or isinstance(raw_plan, Mapping):
        # A list was asked for but cannot be read: do not fall back to the selected dish.
        stove.log("菜谱清单的内容读不出来，没有做菜。请在任务选项里清空菜谱清单后重新添加。")
        return False
    plan, unknown = parse_plan(raw_plan, recipes, settings.max_portions, keep=keep, notes=notes)
    if unknown:
        stove.log("菜谱清单里这些名字不是菜谱，已忽略：" + "、".join(unknown[:10]))
    for note in notes[:20]:
        stove.log(note)
    if not plan and not _empty_plan(raw_plan):
        # A list was given and none of it can be cooked: never cook the selected dish instead.
        stove.log("菜谱清单里没有能做的菜，没有做菜。请检查清单里的菜名。")
        return False
    log_reserve(stove.log, keep, plan)
    from maapetit.agent.telemetry import record_task_metrics

    last: list[str] = []  # the latest progress line, for the log when the task is stopped

    def shown(show: Callable[..., None]) -> Callable[..., None]:
        def update(text: str, *args: Any, **kwargs: Any) -> None:
            last[:] = [text.replace("\n", "，")]
            show(text, *args, **kwargs)
        return update

    with catalog.overlay() as overlay:
        show = shown(overlay)
        if not plan:
            try:
                run = run_single(stove, show, settings)
            except TaskStopped:
                stove.log("自动做菜已停止" + (f"（{last[0]}）" if last else "") + "。")
                raise
            summary = f"自动做菜结束：{_done(run, settings.max_portions)}，{STOP_TEXT.get(run.stop_reason, run.stop_reason)}。"
            stove.log(summary)
            show(summary)
            record_task_metrics(rounds=run.rounds, stop_reason=run.stop_reason, hq_cancels=run.hq_cancels,
                                hq_confirms=run.hq_confirms, esc_presses=run.esc_presses,
                                quantity_clicks=run.quantity_clicks, escape_fallbacks=run.escape_fallbacks,
                                portions=run.portions, max_portions=settings.max_portions,
                                max_quality=settings.max_quality,
                                auto_max_batch=settings.auto_max)
            return run.stop_reason not in FAILED
        if not stove.ready:
            stove.log("缺少自动做菜识别模板（resource/image/cooking/cook_*.png），任务无法启动。")
            return False
        stove.log(f"自动做菜（重构版）按清单做 {len(plan)} 道菜"
                  f"（{QUALITY_DESC.get(settings.max_quality, '')}{_stars_desc(settings.max_stars)}）。")
        unlocker = _unlocker(catalog, free, stove) if free is not None and any(e.unlock for e in plan) else None
        result = PlanResult(lines=[])
        try:
            run_plan(catalog, stove, show, settings, plan, recipes, result, unlocker=unlocker, keep=keep)
        except MacroFailed as error:
            stove.log(f"自动做菜未完成：{error}")
            show(f"自动做菜未完成\n{error}")
            return False
        except TaskStopped:
            done = "\n".join(result.lines or [])
            stove.log("自动做菜已停止" + (f"（{last[0]}）" if last else "") + "。" + (f"\n{done}" if done else ""))
            raise
        lines = result.lines or []
        summary = f"自动做菜结束：共 {result.rounds} 轮" + (f"，解锁 {result.unlocked} 道" if unlocker else "") + "。"
        stove.log(summary + "\n" + "\n".join(lines))
        show(summary + "\n" + "\n".join(lines[-6:]))
        record_task_metrics(rounds=result.rounds, stop_reason=result.stop_reason or "plan_done",
                            plan_dishes=len(plan), max_quality=settings.max_quality,
                            unlocked=result.unlocked if unlocker else None)
    return result.stop_reason not in FAILED
