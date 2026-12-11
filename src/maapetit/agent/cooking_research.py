"""Automation of the game's `探索菜肴` screen: unlock a dish by filling its unknown slots.

Layout of the explore screen (1280x720 reference frame), measured on live frames:

* header, top left: ``探索菜肴`` above the dish name;
* the recipe's slots in up to two rows of two: a round icon and a label beside
  it — ``???`` while the slot is still unknown, the category name once an
  ingredient sits there (a green check marks the game's own placement);
* the cooking tray on the right: one circle per slot, top to bottom, a dark teal
  ``?`` while the slot is empty;
* the picker on the left: a rail of category icons, the active category's name
  above a four-column grid of the owned items, each with its quantity;
* picking an item puts an orange count-and-minus badge above its cell; the
  game shows no other answer — a slot's label stays ``???`` no matter what is
  placed in it, so the icon library is what identifies an ingredient;
* a cookware button that opens the 煮锅 / 烤箱 / 榨汁机 popup, and a start button
  that reads 食材不足 until every slot holds a fitting item.

Nothing is trusted blindly: the rail is calibrated by clicking each icon and
reading the category name it selects, the grid is re-located after every page,
and an item is identified by matching its icon against the local icon library
(no hovering, no guessing).  A dish is only started once every unknown slot was
filled, so a failed attempt cannot eat ingredients.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from difflib import SequenceMatcher

import cv2
import numpy as np

from maapetit.agent.cooking_scan import STATUS_ROI, keep_frame, looks_like_cooking_menu
from maapetit.agent.cooking_icons import SCORE_MARGIN, IngredientIcons
from maapetit.agent.cooking_vision import SAFE_CONTINUE_CLICK, CookingSkipController, CookingVision
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.recipe_data import (
    QUALITY_CAP,
    TIER_ORDER,
    Ingredient,
    IngredientIndex,
    parse_ingredients,
    requirement_tags,
)
from maapetit.agent.recipe_selection import normalize_recipe_text
from maapetit.agent.task_control import task_time
from maapetit.paths import app_root

VK_ESCAPE = 27

# Header: ``探索菜肴`` over the dish name.
HEADER_ROI = (100, 10, 330, 60)
HEADER_NAME_ROI = (110, 34, 300, 40)

# The slot row: two columns of slots, the third slot of a recipe wraps to a
# second row.  Each slot is a round icon followed by its label.
SLOT_ROW_ROI = (20, 70, 700, 100)
# Where a slot's label starts (measured: ``???`` at x 124 / 299, y 93 / 130).
SLOT_COLUMN_X = (124, 299)
SLOT_ROW_Y = (93, 131)
SLOT_COUNT_MAX = 4

# Picker panel: category rail on the left, category name on top, item grid below.
RAIL_X = 66
RAIL_REGION = (38, 205, 56, 495)  # x, y, width, height of the rail icons
CATEGORY_LABEL_ROI = (96, 172, 220, 32)
GRID_COLUMNS = (136, 204, 272, 340)
GRID_ROW0 = 243
GRID_PITCH = 69
GRID_ROWS = 7
PICKER_PAGES = 4
PICKER_DRAG_X = 237
PICKER_STEP = round(GRID_PITCH * 3)
PICKER_BAND = (104, 372, 520, 640)  # x0, x1, y0, y1 of the strip used to measure a scroll
PICKER_MATCH_SCORE = 0.70
# Switching a category animates the grid; reading it while it slides would put
# every row in the wrong place.
GRID_SETTLE = 0.6

# The picker is read by matching item icons against the offline icon library:
# the game never opens a tooltip for synthetic pointer movement, and a slot's
# label never changes when an item is placed, so neither hovering nor the slot
# text can say what a cell holds.  What the screen does show is the picked
# count — an orange minus button appears above a cell once an item is in it.
PLACE_SETTLE = 0.55
BADGE_OFFSET = (12, -25)
# A cell with an item on it is colourful; an empty one is a pale plate.
CELL_FILLED_SAT = 80
RING_SAMPLE = (25, 7)  # distance from the cell centre to its quality ring, and half its thickness
RING_MIN_SAT = 60
# Fallback for a tray whose circles could not be detected: first circle and pitch.
TRAY_FALLBACK = (1204, 279, 93)

# Cookware button, its popup and the start button.
TOOL_BUTTON = (826, 662)
TOOL_LABEL_ROI = (775, 656, 120, 32)
TOOL_POINTS = {"煮锅": (770, 548), "烤箱": (858, 548), "榨汁机": (945, 548)}
TOOL_ALT_POINTS = {"煮锅": (710, 455), "烤箱": (880, 455), "榨汁机": (1057, 452)}
START_ROI = (1040, 640, 215, 56)
START_POINT = (1143, 668)

# After an attempt the explore screen stays open with a result banner at the
# top left; the back arrow at the top right returns to the cooking menu.
RESULT_ROI = (20, 55, 330, 70)
BACK_POINT = (1213, 40)
RESULT_TIMEOUT_SEC = 45.0
CONFIRM_WORDS = ("确定", "确认", "继续", "知道了", "离开", "放弃", "完成")

SEAFOOD_TAGS = frozenset(
    {"any_fish", "freshwater_fish", "sea_fish", "any_seafood", "shrimp", "crab", "shellfish", "lobster", "sea_urchin"}
)
FRUIT_TAGS = frozenset(
    {
        "any_fruit", "red_fruit", "yellow_fruit", "green_fruit", "blue_fruit", "melon", "pineapple", "mango",
        "apple", "strawberry", "blueberry", "dragon_fruit", "passion_fruit", "avocado", "plum", "cactus_fruit",
    }
)
VEG_TAGS = frozenset(
    {
        "any_veg", "red_veg", "yellow_veg", "green_veg", "tomato", "potato", "carrot", "cucumber", "cabbage",
        "chili", "garlic", "eggplant", "bamboo_shoot",
    }
)
GRAIN_TAGS = frozenset({"any_grain", "wheat", "rice", "corn"})

# The picker's rail, by the name printed above the grid.  The game names its
# categories 水生生物 / 海岸生物 rather than 鱼类 / 海鲜; the older names are
# still accepted so a renamed tab keeps working.
CATEGORY_FRUIT = "水果"
CATEGORY_VEG = "蔬菜"
CATEGORY_GRAIN = "谷物"
CATEGORY_WATER = "水生生物"
CATEGORY_COAST = "海岸生物"
CATEGORY_FLOWER = "鲜花"
CATEGORY_MUSHROOM = "蘑菇"
CATEGORY_ALL = "全部"
# Rail positions measured on live frames.  The icons shift a few pixels when
# the selection grows a banner, so a fixed row of candidates is tried as well
# as the ones detected in the frame.
RAIL_CANDIDATE_YS = (246, 316, 378, 445, 511, 576, 632, 681)

# What the screen showed for one slot.
SLOT_UNKNOWN = "unknown"
# ``稻米 (特优)`` names a quality, not another ingredient.
_QUALITY_SUFFIX = re.compile(r"[（(]?(?:特优|顶级)[)）]?")


@dataclass(frozen=True)
class ResearchOutcome:
    """Result of one exploration attempt.

    ``reason`` is one of ``learned`` / ``missing_ingredient`` / ``rejected`` /
    ``still_needed`` / ``unsupported`` / ``ui_error`` / ``timeout`` / ``stopped``.
    """

    learned: bool
    reason: str
    detail: str = ""


@dataclass(frozen=True)
class SlotCell:
    """One slot as the explore screen draws it: index, whether it is still unknown, its label."""

    index: int
    unknown: bool
    label: str


def _join(runtime: Runtime, roi, frame=None) -> str:
    if frame is None:
        frame = runtime.capture()
    return normalize_recipe_text("".join(hit.text for hit in runtime.ocr(roi=roi, frame=frame)))


def on_explore_screen(runtime: Runtime, frame=None) -> bool:
    return "探索菜肴" in _join(runtime, HEADER_ROI, frame)


def header_name(runtime: Runtime, frame=None) -> str:
    """The dish the explore screen is about (its name under 探索菜肴)."""
    return _join(runtime, HEADER_NAME_ROI, frame)


def _slot_position(box) -> tuple[int, int] | None:
    """Which slot cell a text hit belongs to: (row, column), or None."""
    x, y, _w, _h = box
    column = 0 if x < (SLOT_COLUMN_X[0] + SLOT_COLUMN_X[1]) // 2 else 1
    row = 0 if y + 8 < (SLOT_ROW_Y[0] + SLOT_ROW_Y[1]) // 2 else 1
    return (row, column)


def slot_cells(runtime: Runtime, frame=None) -> list[SlotCell]:
    """Every slot the screen shows, in the recipe's order.

    A slot's label is ``???`` while it is unknown; once an ingredient is in it
    the label is that ingredient's category (``鱼类``), so the screen itself
    says which slots are still open.
    """
    if frame is None:
        frame = runtime.capture()
    found: dict[tuple[int, int], SlotCell] = {}
    for hit in runtime.ocr(roi=SLOT_ROW_ROI, frame=frame):
        text = "".join(str(hit.text).split())
        if not text or text.isdigit():
            continue
        position = _slot_position(hit.box)
        if position is None:
            continue
        if set(text) <= set("?？"):
            if len(text) < 2:  # a single ``?`` is the slot's round icon
                continue
            found.setdefault(position, SlotCell(0, True, SLOT_UNKNOWN))
        elif any("\u4e00" <= char <= "\u9fff" for char in text):
            found.setdefault(position, SlotCell(0, False, text))
    cells = [found[key] for key in sorted(found)]
    return [SlotCell(index, cell.unknown, cell.label) for index, cell in enumerate(cells)]


def _label_matches(label: str, ingredient: Ingredient) -> bool:
    """True when a slot label (``鱼类``) names one of the slot's categories."""
    wanted = normalize_recipe_text(label)
    for alternative in ingredient.alternatives:
        if wanted and wanted in normalize_recipe_text(alternative.label):
            return True
        tags = requirement_tags(ingredient)
        if any(
            keyword in wanted
            for keyword, tag in (("鱼", "any_fish"), ("海鲜", "any_seafood"), ("蟹", "crab"), ("虾", "shrimp"))
            if tag in tags
        ):
            return True
    return False


def assign_slots(cells: list[SlotCell], slots: list[Ingredient]) -> dict[int, Ingredient]:
    """Pair the unknown slots with the recipe ingredients they stand for.

    The screen lists the slots in the recipe's order, so a slot that is still
    unknown takes the ingredient at its own position.  A slot the game has
    already filled shows its category, which is used to check the pairing and
    to repair it when the screen and the recipe disagree.  An ingredient with
    ``count`` 2 is drawn as two slots of its own, so the list is expanded when
    the counts line up with what the screen shows.
    """
    total = sum(max(1, slot.count) for slot in slots)
    if total == len(cells) and total != len(slots):
        # The screen draws one slot per unit (蔬菜类 x2 is two slots), the recipe
        # table keeps one entry with a count.
        slots = [slot for slot in slots for _ in range(max(1, slot.count))]
    pairing: dict[int, Ingredient] = {}
    remaining = list(range(len(slots)))
    for cell in cells:
        if cell.unknown:
            continue
        for index in remaining:
            if _label_matches(cell.label, slots[index]):
                pairing[cell.index] = slots[index]
                remaining.remove(index)
                break
    for cell in cells:
        if not cell.unknown or not remaining:
            continue
        pairing[cell.index] = slots[remaining.pop(0)]
    return pairing


# -- picker ---------------------------------------------------------------


def _rail_points(frame) -> list[int]:
    """Y centres of the category icons in the rail, top to bottom."""
    if frame is None or getattr(frame, "ndim", 0) != 3:
        return []
    x, y, w, h = RAIL_REGION
    region = frame[y : y + h, x : x + w]
    hsv = cv2.cvtColor(region, cv2.COLOR_BGR2HSV)
    brown = ((hsv[:, :, 0] > 4) & (hsv[:, :, 0] < 32) & (hsv[:, :, 1] > 60) & (hsv[:, :, 2] < 170)).astype(np.uint8) * 255
    brown = cv2.morphologyEx(brown, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
    contours, _ = cv2.findContours(brown, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    bands: list[tuple[int, int]] = []
    for contour in contours:
        area = cv2.contourArea(contour)
        _x, cy, _w, ch = cv2.boundingRect(contour)
        if area < 120 or ch < 12:
            continue
        bands.append((y + cy, y + cy + ch))
    bands.sort()
    merged: list[list[int]] = []
    for top, bottom in bands:
        if merged and top - merged[-1][1] < 12:
            merged[-1][1] = max(merged[-1][1], bottom)
        else:
            merged.append([top, bottom])
    return [(top + bottom) // 2 for top, bottom in merged]


def category_label(runtime: Runtime, frame=None) -> str:
    """The name of the open picker category (``水果类`` -> ``水果类``)."""
    return _join(runtime, CATEGORY_LABEL_ROI, frame).lstrip("·•. ")


# Category name -> rail y, filled in by clicking the icons once per process.
_RAIL_CACHE: dict[str, int] = {}


def _rail_key(label: str) -> str:
    """The category a rail label stands for; the OCR reading may be off by a character."""
    text = normalize_recipe_text(label).lstrip("·•. ")
    if not text:
        return ""
    for keyword, name in (
        (CATEGORY_FRUIT, CATEGORY_FRUIT),
        (CATEGORY_VEG, CATEGORY_VEG),
        (CATEGORY_GRAIN, CATEGORY_GRAIN),
        ("水生", CATEGORY_WATER),
        ("海岸", CATEGORY_COAST),
        (CATEGORY_FLOWER, CATEGORY_FLOWER),
        (CATEGORY_MUSHROOM, CATEGORY_MUSHROOM),
        (CATEGORY_ALL, CATEGORY_ALL),
        ("鱼类", CATEGORY_WATER),
        ("海鲜", CATEGORY_COAST),
    ):
        if keyword in text:
            return name
    for keyword, name in (
        (CATEGORY_FRUIT, CATEGORY_FRUIT),
        (CATEGORY_VEG, CATEGORY_VEG),
        (CATEGORY_GRAIN, CATEGORY_GRAIN),
        (CATEGORY_FLOWER, CATEGORY_FLOWER),
        (CATEGORY_MUSHROOM, CATEGORY_MUSHROOM),
        (CATEGORY_ALL, CATEGORY_ALL),
    ):
        if SequenceMatcher(None, text, keyword).ratio() >= 0.5:
            return name
    return text


def _rail_candidates(frame) -> list[int]:
    """Rail y positions to try, detected ones plus the measured fixed row."""
    points = list(RAIL_CANDIDATE_YS)
    for y in _rail_points(frame):
        if all(abs(y - known) > 20 for known in points):
            points.append(y)
    return sorted(points)


def open_category(runtime: Runtime, wanted: str) -> bool:
    """Open the picker category ``wanted`` (a key of ``_rail_key``).

    The rail's icons have no labels, so the mapping is learned by clicking
    them: each click reads the category name printed above the grid.  Once a
    category is known its position is reused for the rest of the run.
    """
    if not wanted:
        return False
    if _RAIL_CACHE.get(wanted):
        before = category_label(runtime)
        runtime.click(RAIL_X, _RAIL_CACHE[wanted], post_delay=0.45)
        label = category_label(runtime)
        if _rail_key(label) == wanted:
            if _rail_key(before) != wanted:
                # Switching categories animates the grid; a frame taken while
                # it slides would put every item row in the wrong place.
                runtime.sleep(GRID_SETTLE)
            return True
    points = _rail_candidates(runtime.capture())
    if not points:
        return False
    for y in points:
        if runtime.stopped:
            return False
        before = _rail_key(category_label(runtime))
        runtime.click(RAIL_X, y, post_delay=0.45)
        label = category_label(runtime)
        if not label:
            continue
        key = _rail_key(label)
        if key != before:
            # Only a click that really changed the category names its icon.
            _RAIL_CACHE.setdefault(key, y)
        if key == wanted:
            runtime.sleep(GRID_SETTLE)
            return True
    return False


def _picker_shift(before, after) -> int | None:
    """How far the picker grid moved up between two frames."""
    if before is None or after is None:
        return None
    x0, x1, y0, y1 = PICKER_BAND
    template = before[y0:y1, x0:x1]
    if float(template.std()) < 6.0:
        return None
    search = after[200:640, x0:x1]
    result = cv2.matchTemplate(search, template, cv2.TM_CCOEFF_NORMED)
    result = np.nan_to_num(result, nan=0.0, posinf=0.0, neginf=0.0)
    _, score, _, location = cv2.minMaxLoc(result)
    if score < PICKER_MATCH_SCORE:
        return None
    return y0 - (200 + int(location[1]))


def grid_offset(frame) -> int:
    """How far the item rows are shifted from their usual place.

    The picker scrolls freely, not in whole rows, so a page that was scrolled
    no longer has its circles on the grid the first page had.  The rows are
    found from the panel's own picture: the item plates are the only thing in
    it that is not cream.
    """
    if frame is None or getattr(frame, "ndim", 0) != 3:
        return 0
    region = frame[200:700, 110:366]
    hsv = cv2.cvtColor(region, cv2.COLOR_BGR2HSV)
    cream = ((hsv[:, :, 1] < 50) & (hsv[:, :, 2] > 200)).astype(np.float32)
    profile = np.convolve((1.0 - cream).mean(axis=1), np.ones(9) / 9.0, mode="same")
    best, best_score = 0, -1.0
    for offset in range(-GRID_PITCH // 2, GRID_PITCH // 2 + 1):
        score = 0.0
        for row in range(GRID_ROWS):
            y = GRID_ROW0 + offset + row * GRID_PITCH - 200
            if 0 <= y < profile.size:
                score += float(profile[y])
        if score > best_score:
            best, best_score = offset, score
    return best


def _scroll_picker(runtime: Runtime) -> bool:
    """Scroll the picker grid down by three rows; False when it did not move."""
    before = runtime.capture()
    runtime.swipe(
        PICKER_DRAG_X, 590, PICKER_DRAG_X, 590 - PICKER_STEP,
        duration_ms=600, end_hold_ms=300, post_delay=0.5,
    )
    shift = _picker_shift(before, runtime.capture())
    return shift is not None and shift > 20


def _cell_filled(frame, x: int, y: int) -> bool:
    """True when an item sits in this picker cell (its icon is colourful, an empty plate is pale)."""
    patch = frame[max(0, y - 12) : y + 12, max(0, x - 12) : x + 12]
    if patch.size == 0:
        return False
    hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
    return float(hsv[:, :, 1].mean()) >= CELL_FILLED_SAT


def cell_tier(frame, x: int, y: int) -> str:
    """Quality tier read from the coloured ring around a cell's plate.

    The ring is drawn in the item's quality colour: gold is the one the task
    must never use, the rest are allowed up to the configured cap.  Only the
    saturated pixels around the plate are looked at — the plate itself and the
    panel behind it are pale and would drown an average.
    """
    distance, half = RING_SAMPLE
    hues: list[float] = []
    for side in (-1, 1):
        patch = frame[max(0, y - half) : y + half, max(0, x + side * distance - half) : x + side * distance + half]
        if patch.size == 0:
            continue
        hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
        strong = hsv[:, :, 1] >= RING_MIN_SAT
        if strong.any():
            hues.append(float(np.median(hsv[:, :, 0][strong])))
    if not hues:
        return ""
    hue = float(np.mean(hues))
    if 12 <= hue <= 40:
        return "gold"
    if 40 < hue <= 75:
        return "green"
    if 90 <= hue <= 118:
        return "normal"
    if 118 < hue <= 165:
        return "purple"
    return ""


def selection_badge(frame, x: int, y: int) -> bool:
    """True when this cell shows the orange "already picked" badge.

    Picking an item puts a count and an orange minus button at the top of its
    cell — the only answer the screen gives that something was added; clicking
    that button takes one back out.
    """
    if frame is None or getattr(frame, "ndim", 0) != 3:
        return False
    dx, dy = BADGE_OFFSET
    patch = frame[max(0, y + dy - 12) : y + dy + 12, max(0, x + dx - 34) : x + dx + 18]
    if patch.size == 0:
        return False
    hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
    orange = (hsv[:, :, 0] <= 22) & (hsv[:, :, 1] >= 130) & (hsv[:, :, 2] >= 150)
    return int(orange.sum()) >= 60


def _candidate_names(slot: Ingredient, index: IngredientIndex, icons) -> list[str] | None:
    """Families a cell must show to fill ``slot``; None means "any of the category".

    A slot's label is one of three things: a broad category (蔬菜类 — any item of
    the page fits), one particular item (稻米 — its icon must match), or a
    narrower family that the picker has no page of its own for (海鱼, 虾类 — the
    material table's tags say which items those are).
    """
    if _category_slot(slot):
        return None
    families = set(icons.names())
    wanted: list[str] = []
    for alternative in slot.alternatives:
        base = _QUALITY_SUFFIX.sub("", normalize_recipe_text(alternative.label)).replace("类", "")
        if base in families:
            wanted.append(base)
            continue
        wanted.extend(name for name in index.names_with_any_tag(set(alternative.tags)) if name in families)
    # An empty list means "nothing can fill this slot"; None would mean "any
    # item will do", which is only right for a broad category.
    return list(dict.fromkeys(wanted))


def _first_allowed_cell(runtime: Runtime, slot: Ingredient) -> tuple[int, int] | None:
    """The first item of the open category whose ring quality fits ``slot``.

    The picker page is already filtered to the slot's category, so for a slot
    that only asks for a category any item on it fits — no icon matching needed.
    """
    frame = runtime.capture()
    offset = grid_offset(frame)
    for row in range(GRID_ROWS):
        y = GRID_ROW0 + offset + round(GRID_PITCH * row)
        for x in GRID_COLUMNS:
            if runtime.stopped:
                return None
            frame = runtime.capture()
            if not _cell_filled(frame, x, y):
                continue
            if _tier_allowed(cell_tier(frame, x, y), slot):
                return (x, y)
    return None


def find_item_cell(
    runtime: Runtime,
    icons,
    slot: Ingredient,
    index: IngredientIndex,
    category: str = "",
) -> tuple[int, int] | None:
    """Walk the visible grid and return the cell holding the ingredient ``slot`` needs.

    ``icons`` is the offline icon library.  A slot that names one ingredient
    only accepts a cell whose icon really matches it; a slot that asks for a
    category accepts any item whose ring quality fits.  Nothing is guessed and
    nothing is hovered.
    """
    wanted = _candidate_names(slot, index, icons)
    if category == CATEGORY_WATER and _is_fish_slot(slot) and wanted and len(wanted) > 1:
        # A fish slot without a particular fish: the page order decides.
        cell = _fish_cell_by_order(runtime, slot, icons, index)
        if cell is not None:
            runtime.log(f"水生生物页按顺序选中格子({cell[0]},{cell[1]})。", detail=True)
        return cell
    if wanted is None and category and category != CATEGORY_ALL:
        # A broad category slot on its own page: the page is the filter.  Two
        # pages are looked at before falling through to the icon matcher.
        cell = _first_allowed_cell(runtime, slot)
        if cell is not None:
            return cell
        if _scroll_picker(runtime):
            cell = _first_allowed_cell(runtime, slot)
            if cell is not None:
                return cell
    frame = runtime.capture()
    offset = grid_offset(frame)
    keep_frame(runtime, f"grid-{slot.label}-{offset:+d}", frame)
    for _page in range(PICKER_PAGES):
        for row in range(GRID_ROWS):
            y = GRID_ROW0 + offset + round(GRID_PITCH * row)
            for x in GRID_COLUMNS:
                if runtime.stopped:
                    return None
                frame = runtime.capture()
                if not _cell_filled(frame, x, y):
                    continue
                if not _tier_allowed(cell_tier(frame, x, y), slot):
                    continue
                match = icons.match(frame, x, y, wanted)
                if not match.accepted:
                    continue
                # Several families compete on a category page (河鱼 has 66, 海鲜
                # 79): a winner that barely beats the runner-up would put the
                # wrong species in, so it is left alone instead.
                if wanted is not None and len(wanted) > 1 and match.score - match.runner_up < SCORE_MARGIN:
                    runtime.log(
                        f"格子({x},{y}) 图标「{match.name}」与「{match.score:.2f}」和次优太接近，不敢认定。",
                        detail=True,
                    )
                    continue
                runtime.log(
                    f"格子({x},{y}) 图标识别为「{match.name}」（{match.score:.2f}），符合「{slot.label}」。",
                    detail=True,
                )
                return (x, y)
        if not _scroll_picker(runtime):
            break
        offset = grid_offset(runtime.capture())
    return None


def _category_slot(slot: Ingredient) -> bool:
    """True when the slot asks for a broad category, so any item of it will do."""
    for alternative in slot.alternatives:
        if any(
            normalize_recipe_text(alternative.label).startswith(keyword)
            for keyword in (CATEGORY_FRUIT, CATEGORY_VEG, CATEGORY_GRAIN, CATEGORY_FLOWER, CATEGORY_MUSHROOM)
        ):
            return True
        if any(keyword in normalize_recipe_text(alternative.label) for keyword in (CATEGORY_WATER, CATEGORY_COAST)):
            return True
    return False


def _tier_allowed(tier: str, slot: Ingredient) -> bool:
    """Gold is never used; a 特优 slot takes only purple, anything else blue or purple."""
    if tier == "gold":
        return False
    if any(alternative.min_tier == "purple" for alternative in slot.alternatives):
        return tier == "purple"
    return tier in ("normal", "purple")


# -- fish page: the order of the list decides, not the look of the icon -------
#
# The 水生生物 page lists fish top to bottom as 顶级 -> 特优 -> 普通, and inside
# each quality the freshwater fish come first and the sea fish last.  A slot
# that names no particular fish is filled by taking the right end of its
# quality band; telling a hundred look-alike fish apart by icon is what failed
# before.

FISH_TAGS = frozenset({"any_fish", "sea_fish", "freshwater_fish"})
# 海鲜 / 虾 / 蟹 / 贝 / 龙虾 / 海胆 live on 海岸生物, not 水生生物.
SEAFOOD_TAGS = frozenset({"any_seafood", "shrimp", "crab", "shellfish", "lobster", "sea_urchin"})
FISH_SCAN_PAGES = 15


def _fish_tier(slot: Ingredient) -> str:
    """Which quality band of the page this slot needs."""
    minimums = {alternative.min_tier for alternative in slot.alternatives}
    if "gold" in minimums:
        return "gold"
    if "purple" in minimums:
        return "purple"
    return "normal"


def _fish_wants_sea(slot: Ingredient) -> bool:
    """True for a slot that asks for 海水鱼; everything else takes the fresh end."""
    return any("sea_fish" in alternative.tags for alternative in slot.alternatives)


def _is_fish_slot(slot: Ingredient) -> bool:
    tags = requirement_tags(slot)
    return bool(tags & FISH_TAGS) and not (tags & SEAFOOD_TAGS)


# Calibrated on a live 1280x720 frame: the plate's rim is 19-25 px from the
# cell centre, where a 特优 ring covers 72-95% of a small side patch and a 普通
# cell covers 0%.  Sampling the whole annulus or reaching out to 34 px pulled
# the cream panel in and flattened the difference to ~0.5, which flipped cells
# between purple and normal on the real page.
FISH_RING_RADII = (19, 26)
FISH_SIDE_HALF = 4
FISH_RING_SHARE = 0.6
FISH_PURPLE_HUE = (125, 170)
FISH_PURPLE_SAT = (40, 130)
FISH_WARM_HUE = (12, 45)
FISH_WARM_SAT = 120


def _fish_ring_tier(frame, x: int, y: int) -> str:
    """The quality band of a fish cell, from the rim colour beside its plate.

    Measured values: a 特优 ring is a pale lavender (H=144, S=49 — under the 60
    floor ``cell_tier`` uses on other pages, so that reader would call every fish
    普通), a 顶级 cell is a tan disc (H=21, S=182, the same hue as the cream
    panel but far more saturated) and a 普通 cell has no coloured rim at all.
    The rim is sampled on the left and right of the plate, where neither badges
    nor the fish body sit, and the best patch wins so a few overlaid pixels
    cannot hide the ring.
    """
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    half = FISH_SIDE_HALF
    best_purple = best_warm = 0.0
    for radius in range(*FISH_RING_RADII):
        for side in (-1, 1):
            x0 = x + side * radius - half
            y0 = y - half
            patch = hsv[max(0, y0) : y0 + 2 * half, max(0, x0) : x0 + 2 * half]
            if patch.size == 0:
                continue
            hue = patch[:, :, 0].astype(int)
            saturation = patch[:, :, 1].astype(int)
            purple = (
                (hue >= FISH_PURPLE_HUE[0])
                & (hue <= FISH_PURPLE_HUE[1])
                & (saturation >= FISH_PURPLE_SAT[0])
                & (saturation <= FISH_PURPLE_SAT[1])
            ).mean()
            warm = ((hue >= FISH_WARM_HUE[0]) & (hue <= FISH_WARM_HUE[1]) & (saturation >= FISH_WARM_SAT)).mean()
            best_purple = max(best_purple, float(purple))
            best_warm = max(best_warm, float(warm))
    if best_warm >= FISH_RING_SHARE:
        return "gold"
    if best_purple >= FISH_RING_SHARE:
        return "purple"
    return "normal"


def _fish_tier_of_cell(frame, x: int, y: int) -> str:
    """The quality band a picker cell sits in."""
    return _fish_ring_tier(frame, x, y)


FISH_FILLED_MAX_SAT = 60


def _fish_cell_filled(frame, x: int, y: int) -> bool:
    """True when a fish sits in this cell.

    The fish page draws several white and pale fish on pale plates, and their
    average saturation (30-60) falls under the floor ``_cell_filled`` uses on
    the vegetable page (80), so those cells would read as empty.  An empty
    dashed cell is uniform cream (max saturation about 28), while even a white
    fish carries a coloured eye or fin (max 89 and up), so one coloured pixel
    is enough here.
    """
    patch = frame[max(0, y - 12) : y + 12, max(0, x - 12) : x + 12]
    if patch.size == 0:
        return False
    hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
    return int(hsv[:, :, 1].max()) >= FISH_FILLED_MAX_SAT


def _picker_page(runtime: Runtime, *, up: bool) -> int:
    """Scroll the picker one page; returns how far it moved (0 = at the end).

    A frame that cannot be matched is retried once before it counts as "the
    list does not move any more": a failed template match must not make the
    first or the last fish of a band look like the end of the list.
    """
    for attempt in range(2):
        moved = _picker_swipe(runtime, up=up)
        if moved != 0:
            return moved
        if attempt == 0:
            runtime.log("滚动后画面没有变化，再试一次（不当作已到列表尽头）。", detail=True)
            runtime.sleep(0.3)
    return 0


def _picker_swipe(runtime: Runtime, *, up: bool) -> int:
    """One measured drag; 0 when the picture did not move or could not be matched."""
    before = runtime.capture()
    if up:
        runtime.swipe(
            PICKER_DRAG_X, 590 - PICKER_STEP, PICKER_DRAG_X, 590,
            duration_ms=600, end_hold_ms=300, post_delay=0.5,
        )
    else:
        runtime.swipe(
            PICKER_DRAG_X, 590, PICKER_DRAG_X, 590 - PICKER_STEP,
            duration_ms=600, end_hold_ms=300, post_delay=0.5,
        )
    after = runtime.capture()
    x0, x1, y0, y1 = PICKER_BAND
    template = before[y0:y1, x0:x1]
    if float(template.std()) < 6.0:
        return 0
    result = cv2.matchTemplate(after[200:640, x0:x1], template, cv2.TM_CCOEFF_NORMED)
    result = np.nan_to_num(result, nan=0.0, posinf=0.0, neginf=0.0)
    _, score, _, location = cv2.minMaxLoc(result)
    if score < PICKER_MATCH_SCORE:
        return 0
    moved = y0 - (200 + int(location[1]))  # positive = the content went up
    if up:
        return -moved if moved < -20 else 0
    return moved if moved > 20 else 0


def _picker_to_first_row(runtime: Runtime) -> None:
    """Pull the picker back to its first row."""
    for _page in range(FISH_SCAN_PAGES):
        if runtime.stopped or _picker_page(runtime, up=True) == 0:
            return


def _picker_last_row(runtime: Runtime) -> None:
    """Push the picker to its last row."""
    for _page in range(FISH_SCAN_PAGES):
        if runtime.stopped or _picker_page(runtime, up=False) == 0:
            return


def _fish_cells_on_screen(frame) -> list[tuple[str, int, int]]:
    """(tier, x, y) of every filled fish cell, in reading order."""
    offset = grid_offset(frame)
    cells: list[tuple[str, int, int]] = []
    for row in range(GRID_ROWS):
        y = GRID_ROW0 + offset + round(GRID_PITCH * row)
        for x in GRID_COLUMNS:
            if _fish_cell_filled(frame, x, y):
                cells.append((_fish_tier_of_cell(frame, x, y), x, y))
    return cells


FISH_WATER_CONFIRM = 0.55


def _water_of_cell(icons, frame, x: int, y: int, index: IngredientIndex) -> str:
    """'sea' / 'fresh' when the icon clearly says so, '' when it stays unclear."""
    families = set(icons.names())
    sea_names = [name for name in index.names_with_any_tag({"sea_fish"}) if name in families]
    fresh_names = [name for name in index.names_with_any_tag({"freshwater_fish"}) if name in families]
    sea = icons.match(frame, x, y, sea_names) if sea_names else None
    fresh = icons.match(frame, x, y, fresh_names) if fresh_names else None
    # A weak match must not overrule the page order: only a clear one counts.
    sea_ok = bool(sea and sea.score >= FISH_WATER_CONFIRM)
    fresh_ok = bool(fresh and fresh.score >= FISH_WATER_CONFIRM)
    if sea_ok and not fresh_ok:
        return "sea"
    if fresh_ok and not sea_ok:
        return "fresh"
    return ""


def _fish_cell_by_order(runtime: Runtime, slot: Ingredient, icons, index: IngredientIndex) -> tuple[int, int] | None:
    """The cell that holds the fish the slot needs, chosen by its place in the page.

    淡水 / 未说明 takes the first fish of its quality band, 海水 takes the last
    one (the freshwater fish come first inside a band).  A cell whose icon
    clearly belongs to the other water is skipped instead of being used; when
    no cell of the band is left at all, the slot is reported as missing.
    """
    tier = _fish_tier(slot)
    wants_sea = _fish_wants_sea(slot)
    wanted_water = "sea" if wants_sea else "fresh"
    if wants_sea:
        _picker_last_row(runtime)  # sea fish sit at the end of their band
    else:
        _picker_to_first_row(runtime)
    for _page in range(FISH_SCAN_PAGES):
        if runtime.stopped:
            return None
        frame = runtime.capture()
        cells = [cell for cell in _fish_cells_on_screen(frame) if cell[0] == tier]
        ordered = list(reversed(cells)) if wants_sea else cells
        unclear: tuple[int, int] | None = None
        for _tier_name, x, y in ordered[:3]:
            water = _water_of_cell(icons, frame, x, y, index)
            if water == wanted_water:
                return (x, y)  # the icon agrees with the page order
            if water:
                runtime.log(f"格子({x},{y}) 明确是另一种水域的鱼，不拿来充数。", detail=True)
                continue
            if unclear is None:
                # The page order is the main signal; an unreadable icon is only
                # remembered, so a clearly correct fish later in the band wins.
                unclear = (x, y)
                runtime.log(f"格子({x},{y}) 水域读不出，先记下，继续找更明确的。", detail=True)
        if unclear is not None:
            runtime.log(f"同档里没有更明确的鱼，按页序用格子({unclear[0]},{unclear[1]})。", detail=True)
            return unclear
        # Look further towards the band: down for its first fish, up for its last.
        moved = _picker_page(runtime, up=wants_sea)
        if moved == 0:
            return None
    return None


def picker_categories(slot: Ingredient) -> tuple[str, ...]:
    """Picker categories worth opening for ``slot``, most specific first."""
    tags = requirement_tags(slot)
    order: list[str] = []
    if tags & {"flower"}:
        order.append(CATEGORY_FLOWER)
    if tags & {"mushroom"}:
        order.append(CATEGORY_MUSHROOM)
    if tags & FRUIT_TAGS:
        order.append(CATEGORY_FRUIT)
    if tags & GRAIN_TAGS:
        order.append(CATEGORY_GRAIN)
    if tags & VEG_TAGS:
        order.append(CATEGORY_VEG)
    if tags & {"any_seafood", "shrimp", "crab", "shellfish", "lobster", "sea_urchin"}:
        order.append(CATEGORY_COAST)
    if tags & {"any_fish", "freshwater_fish", "sea_fish"}:
        order.append(CATEGORY_WATER)
    if tags & {"veg_dish", "meat_dish", "milk", "egg", "meat"}:
        order.append(CATEGORY_ALL)
    order.append(CATEGORY_ALL)
    return tuple(dict.fromkeys(order))


def tray_placeholders(frame) -> list[tuple[int, int]]:
    """Centres of the tray's empty-slot ``?`` circles, top to bottom."""
    if frame is None or getattr(frame, "ndim", 0) != 3 or frame.shape[0] < 720 or frame.shape[1] < 1280:
        return []
    x0, y0, x1, y1 = 1120, 110, 1275, 650
    roi = frame[y0:y1, x0:x1]
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    teal = (hsv[:, :, 0] >= 72) & (hsv[:, :, 0] <= 95) & (hsv[:, :, 1] >= 110) & (hsv[:, :, 2] >= 70) & (hsv[:, :, 2] <= 135)
    mask = cv2.morphologyEx(teal.astype(np.uint8) * 255, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    found: list[tuple[int, int]] = []
    for contour in contours:
        area = cv2.contourArea(contour)
        x, y, w, h = cv2.boundingRect(contour)
        if 1500 <= area <= 4200 and 48 <= w <= 78 and 48 <= h <= 78:
            (cx, cy), _ = cv2.minEnclosingCircle(contour)
            found.append((int(cx) + x0, int(cy) + y0))
    return sorted(found, key=lambda point: point[1])


def _tool_label(runtime: Runtime, frame=None) -> str:
    return _join(runtime, TOOL_LABEL_ROI, frame)


def _same_tool(wanted: str, label: str) -> bool:
    if not wanted or not label:
        return False
    return wanted in label or SequenceMatcher(None, wanted, label).ratio() >= 0.6


def select_tool(runtime: Runtime, cookware: str) -> bool:
    """Pick the recipe's cookware in the popup and confirm it by the button label."""
    wanted = normalize_recipe_text(cookware)
    if wanted not in TOOL_POINTS:
        return False
    for point in (TOOL_POINTS[wanted], TOOL_ALT_POINTS[wanted]):
        if _same_tool(wanted, _tool_label(runtime)):
            return True
        runtime.click(TOOL_BUTTON[0], TOOL_BUTTON[1], post_delay=0.5)
        runtime.click(point[0], point[1], post_delay=0.55)
        if _same_tool(wanted, _tool_label(runtime)):
            return True
    return False


def _fill_slot(
    runtime: Runtime,
    position: int,
    slot: Ingredient,
    index: IngredientIndex,
    icons,
) -> ResearchOutcome | None:
    """Open one empty tray slot and put a fitting item in it.  None on success."""
    placeholders = tray_placeholders(runtime.capture())
    # Slots are filled left to right and the tray lists them top to bottom, so
    # the top-most empty circle is always the slot being filled.
    fallback_x, fallback_y0, fallback_pitch = TRAY_FALLBACK
    point = placeholders[0] if placeholders else (fallback_x, fallback_y0 + fallback_pitch * position)
    runtime.click(point[0], point[1], post_delay=0.5)
    if not on_explore_screen(runtime):
        return ResearchOutcome(False, "ui_error", "选择槽位时探索页面意外关闭")

    for category in picker_categories(slot):
        if runtime.stopped:
            return ResearchOutcome(False, "stopped", "任务已停止")
        if not open_category(runtime, category):
            continue
        cell = find_item_cell(runtime, icons, slot, index, category)
        if cell is None:
            continue
        runtime.click(cell[0], cell[1], post_delay=PLACE_SETTLE)
        if not selection_badge(runtime.capture(), cell[0], cell[1]):
            # The page may still have been settling; one more click on the same
            # cell, then insist on the picked-count badge before going on.
            runtime.click(cell[0], cell[1], post_delay=PLACE_SETTLE)
        if not selection_badge(runtime.capture(), cell[0], cell[1]):
            return ResearchOutcome(
                False, "ui_error", f"放入「{slot.label}」后没看到已选标记（图标上方的数字和橙色减号）"
            )
        runtime.log(f"槽位 {position + 1} 需要「{slot.label}」，已选中并放入。")
        return None
    if runtime.stopped:
        return ResearchOutcome(False, "stopped", "任务已停止")
    if not on_explore_screen(runtime):
        return ResearchOutcome(False, "ui_error", "选择食材时探索页面意外关闭")
    return ResearchOutcome(False, "missing_ingredient", f"背包里没有符合「{slot.label}」的食材")


def _skip_step(runtime: Runtime, skip: CookingSkipController, frame) -> bool:
    """Skip the cooking cutscene / close the reward overlay, as the auto-cook loop does."""
    now = task_time.monotonic()
    skip.arm_from_cook_menu(now)
    decision = skip.step(
        frame, now, tab_visible=False, foreground=True, allow_standalone_reward=True, check_menu_guards=False,
    )
    if decision.action != "esc":
        return False
    if decision.kind == "skip":
        runtime.press_key(VK_ESCAPE, post_delay=0.08)
    else:
        runtime.click(
            SAFE_CONTINUE_CLICK[0], SAFE_CONTINUE_CLICK[1],
            post_delay=0.02 if decision.kind == "stage2" else 0.08,
        )
    skip.on_acted(decision, task_time.monotonic())
    return True


def _wait_result(runtime: Runtime, vision: CookingVision) -> str:
    """Wait for the exploration attempt to end: ``menu`` / ``failed`` / ``timeout`` / ``stopped``."""
    skip = CookingSkipController(vision, require_menu_gate=False)
    deadline = task_time.monotonic() + RESULT_TIMEOUT_SEC
    while not runtime.stopped:
        now = task_time.monotonic()
        frame = runtime.capture()
        if "仍需探索" in _join(runtime, RESULT_ROI, frame):
            return "failed"
        if not on_explore_screen(runtime, frame):
            if looks_like_cooking_menu(runtime, frame):
                return "menu"
            if _skip_step(runtime, skip, frame):
                runtime.sleep(0.15)
            else:
                # A result popup the templates do not know: press its confirm button.
                hit = runtime.find_text(CONFIRM_WORDS, frame=frame)
                if hit is not None:
                    runtime.click_box(hit.box, post_delay=0.4)
        if now >= deadline:
            return "timeout"
        runtime.sleep(0.3)
    return "stopped"


def leave_explore_screen(runtime: Runtime, vision: CookingVision) -> bool:
    """Get back to the cooking menu from whatever the explore flow left open."""
    skip = CookingSkipController(vision, require_menu_gate=False)
    for attempt in range(10):
        if runtime.stopped:
            return False
        frame = runtime.capture()
        if looks_like_cooking_menu(runtime, frame):
            return True
        hit = runtime.find_text(CONFIRM_WORDS, frame=frame)
        if hit is not None:
            runtime.click_box(hit.box, post_delay=0.5)
            continue
        if on_explore_screen(runtime, frame) or "仍需探索" in _join(runtime, RESULT_ROI, frame):
            runtime.click(BACK_POINT[0], BACK_POINT[1], post_delay=0.7)
            continue
        if _skip_step(runtime, skip, frame):
            runtime.sleep(0.15)
        elif attempt >= 4:
            # Unknown overlay: Esc is the game's usual way of closing one.
            runtime.press_key(VK_ESCAPE, post_delay=0.5)
        else:
            runtime.sleep(0.4)
    return looks_like_cooking_menu(runtime)


def _start_label(runtime: Runtime) -> str:
    return _join(runtime, START_ROI)


def run_research_recipe(
    runtime: Runtime,
    recipe: dict,
    vision: CookingVision,
    *,
    max_quality: str = "purple",
    index: IngredientIndex | None = None,
    expected: str = "",
) -> ResearchOutcome:
    """Unlock the dish that is currently selected on the cooking menu.

    Returns only after the cooking menu is back (or explains why it could not
    be reached).  A dish is never started unless every unknown slot was filled.
    ``expected`` is the dish the card was read as; the explore page names its
    dish, which catches a card that was misread before any ingredient is spent.
    """
    slots = parse_ingredients(recipe.get("ingredients"))
    cookware = str(recipe.get("cookware") or "").strip()
    if not slots:
        return ResearchOutcome(False, "unsupported", "菜谱表没有这道菜的食材数据")
    if not cookware:
        return ResearchOutcome(False, "unsupported", "菜谱表没有这道菜的厨具数据")
    index = index or IngredientIndex.load()
    cap_rank = QUALITY_CAP.get(max_quality, QUALITY_CAP["purple"])
    icons = IngredientIcons(app_root() / "resource" / "data" / "ingredient_icons.json")
    if len(icons) == 0:
        return ResearchOutcome(False, "unsupported", "缺少本地食材图标库（resource/data/ingredient_icons）")

    hit = runtime.find_text("探索菜肴", roi=STATUS_ROI) or runtime.find_text("探索菜肴")
    if hit is None:
        return ResearchOutcome(False, "ui_error", "没有找到「探索菜肴」按钮")
    runtime.click_box(hit.box, post_delay=0.8)
    if runtime.wait_for_text("探索菜肴", roi=HEADER_ROI, timeout=5.0) is None:
        return ResearchOutcome(False, "ui_error", "点击「探索菜肴」后没有进入探索页面")

    def leave(outcome: ResearchOutcome) -> ResearchOutcome:
        leave_explore_screen(runtime, vision)
        return outcome

    shown = header_name(runtime)
    if expected and shown:
        similarity = SequenceMatcher(None, normalize_recipe_text(shown), normalize_recipe_text(expected)).ratio()
        if similarity < 0.34:
            return leave(ResearchOutcome(False, "ui_error", f"探索页面打开的是「{shown}」，不是「{expected}」"))

    frame = runtime.capture()
    cells = slot_cells(runtime, frame)
    if not cells:
        runtime.sleep(0.4)
        cells = slot_cells(runtime)
    if not cells:
        return leave(ResearchOutcome(False, "ui_error", "探索页面没有识别到菜谱槽位"))
    unknown = [cell for cell in cells if cell.unknown]
    if not unknown:
        return leave(ResearchOutcome(False, "ui_error", "探索页面没有待补齐的槽位"))
    pairing = assign_slots(cells, slots)
    if len(pairing) < len(unknown):
        return leave(ResearchOutcome(False, "unsupported", "菜谱表的食材数与游戏槽位数对不上"))

    if runtime.stopped:
        return ResearchOutcome(False, "stopped", "任务已停止")
    if not select_tool(runtime, cookware):
        return leave(ResearchOutcome(False, "ui_error", f"无法把厨具切换为「{cookware}」"))

    for cell in unknown:
        if runtime.stopped:
            return ResearchOutcome(False, "stopped", "任务已停止")
        slot = pairing.get(cell.index)
        if slot is None:
            continue
        if any(TIER_ORDER[alternative.min_tier] > cap_rank for alternative in slot.alternatives):
            return leave(ResearchOutcome(False, "unsupported", f"「{slot.label}」超出所选的食材品质范围"))
        outcome = _fill_slot(runtime, cell.index, slot, index, icons)
        if outcome is not None:
            return leave(outcome)

    label = _start_label(runtime)
    if "食材不足" in label:
        return leave(ResearchOutcome(False, "rejected", "游戏提示食材不足，放入的食材不满足要求"))
    if "开始烹饪" not in label and "探索菜肴" not in label:
        return leave(ResearchOutcome(False, "ui_error", f"开始按钮状态异常（{label or '未识别'}）"))

    runtime.click(START_POINT[0], START_POINT[1], post_delay=0.6)
    result = _wait_result(runtime, vision)
    if result == "menu":
        return ResearchOutcome(True, "learned", "")
    if result == "failed":
        return leave(ResearchOutcome(False, "still_needed", "探索没有成功（仍需探索）"))
    if result == "stopped":
        return ResearchOutcome(False, "stopped", "任务已停止")
    return leave(ResearchOutcome(False, "timeout", "等待探索结算超时"))
