"""The 自动探索菜谱 loop: walk the cookbook and explore every still-locked dish.

This loop is deliberately independent of the cooking plan: it never reads the
action button, never cooks, and never logs cooking words.  What drives it is the
marker the card itself carries — a dish that is not learned yet prints ``待掌握``
in its top-left corner, one above the cooking level prints ``Lv. N`` instead.
Cards without the marker are not even clicked, so a cookbook that is fully
learned ends in seconds without touching a single card.

The only thing read from the detail panel is the dish name: the recipe table
then says what ingredients the exploration needs.
"""
from __future__ import annotations

from dataclasses import dataclass

from maapetit.agent import cooking_scan as scan
from maapetit.agent.cooking_research import run_research_recipe
from maapetit.agent.cooking_vision import CookingVision
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.recipe_data import load_recipe_catalog, match_recipe_name

UNLEARNED_MARK = "待掌握"
# One tab can hold about fifteen rows; forty pages are far more than its list.
MAX_PAGES_PER_SCREEN = 40
MAX_CARDS_PER_SCREEN = 24
MAX_PASSES_PER_TAB = 3
MAX_TABS = len(scan.TAB_ICON_POINTS) + 1
# A tab ticket for the level gate (宴客 needs cooking level 8).
BANQUET_TAB = "宴客"


@dataclass(frozen=True)
class ExploreResult:
    """What one 自动探索菜谱 run did."""

    succeeded: bool
    learned: int
    failed: int
    skipped: int
    locked: int
    stop_reason: str


def ensure_menu(runtime: Runtime) -> bool:
    """Make sure the cooking menu is up (the explore flow always ends back on it)."""
    for _attempt in range(3):
        if runtime.stopped:
            return False
        text = scan.frame_text(runtime)
        if any(marker in text for marker in scan.MENU_MARKERS):
            return True
        if "探索菜肴" in text:
            runtime.log("探索页还开着，先返回烹饪界面。")
            runtime.click(1213, 40, post_delay=0.8)
            continue
        runtime.sleep(0.8)
    return False


def unlearned_cards(runtime: Runtime, frame=None) -> list[tuple[int, int]]:
    """Centres of the cards that print ``待掌握``, top to bottom, left to right."""
    if frame is None:
        frame = runtime.capture()
    found: list[tuple[int, int]] = []
    for x, y, text in scan.card_markers(runtime, frame):
        if UNLEARNED_MARK in text:
            found.append((x, y))
    found.sort(key=lambda point: (point[1], point[0]))
    return found


def _switch_tab(runtime: Runtime, visited: set[str]) -> bool:
    """Open a difficulty tab whose name has not been scanned yet."""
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


def _card_at(cards, point: tuple[int, int]):
    """The card a marker point belongs to, or None.

    Only a card in the marker's own column counts: a marker must never make the
    loop click a card in another column, and a marker with no detected card is
    still safe to click on its own (the marker is printed inside its card).
    """
    x, y = point
    for card in cards:
        if abs(card.x - x) <= 62 and card.top - 12 <= y <= card.bottom + 12:
            return card
    return None


def _click_card(runtime: Runtime, card, point: tuple[int, int]) -> None:
    """Click the middle of the card; fall back to the marker point when no card was found."""
    if card is None:
        runtime.click(point[0], point[1], post_delay=0.55)
    else:
        runtime.click(card.x, card.y, post_delay=0.55)


def _read_name(runtime: Runtime, catalog: dict) -> str:
    """The dish name of the opened card; one retry while the panel animates in."""
    for attempt in range(2):
        name = match_recipe_name(scan.read_dish_name(runtime), catalog)
        if name:
            return name
        if attempt == 0:
            runtime.sleep(0.3)
    return ""


def _scan_screen(runtime: Runtime, vision: CookingVision, label: str, catalog: dict, done: dict[str, str], counters: dict[str, int], max_quality: str, page: int) -> tuple[int, bool]:
    """Handle every 待掌握 marker on the current screen.

    The level, the level marks and the cards are read once when the screen is
    taken; after an exploration the list has re-sorted, so everything is read
    again.  Positions are only meaningful on the screen they came from, so
    ``screen_handled`` never leaves this call.
    """
    actions = 0
    screen_handled: set[tuple[int, int]] = set()
    frame = runtime.capture()
    level = scan.read_cooking_level(runtime, frame) or counters.get("level", 0)
    if level:
        counters["level"] = level
    marks = scan.level_marks(runtime, frame)
    cards = scan.find_cards(frame)
    for _step in range(MAX_CARDS_PER_SCREEN):
        if runtime.stopped or counters["stop_reason"]:
            break
        points = [point for point in unlearned_cards(runtime, frame) if point not in screen_handled]
        if not points:
            return actions, False
        point = points[0]
        card = _card_at(cards, point)
        locked = scan.card_level_mark(marks, card) if card is not None else 0
        if locked and locked > level:
            counters["locked"] += 1
            runtime.log(f"[{label}·第 {page} 页] 该卡需要烹饪能力 {locked} 级（当前 {level} 级），等级未达，跳过。")
            screen_handled.add(point)
            continue
        _click_card(runtime, card, point)
        name = _read_name(runtime, catalog)
        if not name:
            runtime.log("点开的卡读不出菜名，跳过这张。")
            counters["skipped"] += 1
            screen_handled.add(point)
            continue
        if name in done:
            runtime.log(f"「{name}」本次已经处理过，跳过。")
            counters["skipped"] += 1
            screen_handled.add(point)
            continue
        recipe = catalog.get(name)
        if recipe is None:
            runtime.log(f"「{name}」菜谱表里没有，无法探索，跳过。")
            counters["skipped"] += 1
            done[name] = "菜谱表无数据"
            screen_handled.add(point)
            continue
        runtime.log(f"「{name}」待掌握，进入探索。")
        outcome = run_research_recipe(runtime, recipe, vision, max_quality=max_quality, expected=name)
        actions += 1
        if not ensure_menu(runtime):
            counters["stop_reason"] = "not_cooking_menu"
            return actions, True
        if outcome.learned:
            counters["learned"] += 1
            done[name] = "已解锁"
        else:
            counters["failed"] += 1
            done[name] = "探索未成"
            runtime.log(f"「{name}」探索未成功（{outcome.detail or outcome.reason}），跳过。")
        # The list re-sorts after an exploration: every old position is stale.
        screen_handled.clear()
        frame = runtime.capture()
        level = scan.read_cooking_level(runtime, frame) or counters.get("level", 0)
        if level:
            counters["level"] = level
        marks = scan.level_marks(runtime, frame)
        cards = scan.find_cards(frame)
    return actions, False


def _scan_pages(runtime: Runtime, vision: CookingVision, label: str, catalog: dict, done: dict[str, str], counters: dict[str, int], max_quality: str) -> int:
    """Walk the tab from the top.  Returns how many dishes were explored."""
    actions = 0
    page = 0
    while page < MAX_PAGES_PER_SCREEN and not runtime.stopped and not counters["stop_reason"]:
        screen_actions, stopped = _scan_screen(runtime, vision, label, catalog, done, counters, max_quality, page + 1)
        actions += screen_actions
        if stopped:
            break
        moved = scan.scroll_page(runtime)
        page += 1
        if moved >= 20:
            continue
        if scan.has_row_below(runtime.capture()) and page < MAX_PAGES_PER_SCREEN:
            runtime.log("拖动后列表没有滚动，但下面还有卡片，本页签先到这里。")
        break
    return actions


def _scan_tab(
    runtime: Runtime,
    vision: CookingVision,
    label: str,
    catalog: dict,
    done: dict[str, str],
    counters: dict[str, int],
    max_quality: str,
) -> int:
    """Explore one tab; a pass that explored something is followed by another pass.

    An exploration re-sorts the list, so a dish can move to a page already read:
    each pass starts again at the first row, and the tab is only finished when a
    whole pass finds nothing new.
    """
    actions = 0
    for _pass_no in range(MAX_PASSES_PER_TAB):
        if runtime.stopped or counters["stop_reason"]:
            break
        scan.scroll_to_top(runtime)
        acted = _scan_pages(runtime, vision, label, catalog, done, counters, max_quality)
        actions += acted
        if acted == 0:
            break
    return actions


def run_explore_loop(
    runtime: Runtime,
    vision: CookingVision,
    *,
    max_quality: str = "purple",
) -> ExploreResult:
    """Walk every tab and explore the dishes that are still ``待掌握``."""
    catalog = load_recipe_catalog()
    if not catalog:
        runtime.log("本地菜谱表为空，无法探索。")
        return ExploreResult(False, 0, 0, 0, 0, "no_recipe_data")
    if not vision.auto_cook_ready:
        runtime.log("缺少识别模板（resource/image/exploration/cook_*.png），任务无法启动。")
        return ExploreResult(False, 0, 0, 0, 0, "missing_templates")
    if not ensure_menu(runtime):
        runtime.log("当前不在烹饪菜谱界面，请先运行「进入烹饪界面」再启动。")
        return ExploreResult(False, 0, 0, 0, 0, "not_cooking_menu")

    runtime.log("自动探索菜谱启动：只处理待掌握的菜（不做菜）。")
    counters = {"learned": 0, "failed": 0, "skipped": 0, "locked": 0, "level": 0, "stop_reason": ""}
    counters["level"] = scan.read_cooking_level(runtime)
    done: dict[str, str] = {}
    visited = {scan.read_tab_label(runtime)}
    for _round in range(MAX_TABS):
        label = scan.read_tab_label(runtime) or "当前页签"
        if label == BANQUET_TAB and counters["level"] and counters["level"] < scan.TAB_LOCK_LEVEL:
            runtime.log(f"页签「宴客」需要烹饪能力 {scan.TAB_LOCK_LEVEL} 级，当前 {counters['level']} 级，整个页签跳过。")
        elif scan.tab_locked_notice(runtime):
            runtime.log(f"页签「{label}」还锁着（烹饪能力不足），整个页签跳过。")
        else:
            _scan_tab(runtime, vision, label, catalog, done, counters, max_quality)
        if runtime.stopped or counters["stop_reason"]:
            break
        if not _switch_tab(runtime, visited):
            break
        if not ensure_menu(runtime):
            counters["stop_reason"] = "not_cooking_menu"
            break

    if runtime.stopped:
        reason = "manual_stop"
    else:
        reason = counters["stop_reason"] or "completed"
    runtime.log(
        f"探索结束：成功 {counters['learned']}、失败 {counters['failed']}、"
        f"跳过 {counters['skipped']}、等级锁 {counters['locked']}。"
    )
    return ExploreResult(
        succeeded=not counters["stop_reason"],
        learned=counters["learned"],
        failed=counters["failed"],
        skipped=counters["skipped"],
        locked=counters["locked"],
        stop_reason=reason,
    )
