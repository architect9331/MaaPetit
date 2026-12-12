"""Explore pending cooking cards through the visible Windows cooking UI."""
from contextlib import contextmanager
from itertools import permutations
import hashlib
import json
import sys

import cv2
import numpy as np
from maa.custom_action import CustomAction

from .recipe_hint import APPLIANCES, RecipeHintAction, recipe_card, recipe_key
from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.cooking_vision import CookingVision, normalize_cook_max_quality
from maapetit.agent.daily.runtime import RESOURCE, Runtime
from maapetit.agent.recipe_survey import read_exploration_picker
from maapetit.agent.registration import agent_action


def _color_mask(image, low, high):
    return cv2.inRange(image, np.asarray(low, dtype=np.uint8), np.asarray(high, dtype=np.uint8))


class IngredientAtlas:
    def __init__(self, path):
        with np.load(path) as data:
            self.names = data["names"].tolist()
            self.templates = []
            for icon in data["icons"]:
                small = cv2.resize(icon, (24, 24), interpolation=cv2.INTER_AREA)
                self.templates.append(small)
        templates = np.asarray(self.templates, dtype=np.float32)[:, 5:19, 2:22]
        alpha = templates[:, :, :, 3:] / 255
        self.backgrounds = {
            color: templates[:, :, :, :3] * alpha + np.asarray(color, np.float32) * (1 - alpha)
            for color in SWATCHES
        }

    def identify(self, frame, center, color):
        x, y = center
        expected = self.backgrounds[tuple(color)]
        scores = np.full(len(expected), np.inf)
        for side in (50, 54, 58, 62, 66):
            crop = frame[y-side//2:y+side//2, x-side//2:x+side//2]
            if crop.shape[:2] != (side, side):
                continue
            actual = cv2.resize(crop, (24, 24), interpolation=cv2.INTER_AREA)[5:19, 2:22]
            scores = np.minimum(scores, np.abs(expected - actual).mean(axis=(1, 2, 3)))
        a, b = np.argsort(scores)[:2]
        if scores[a] < 16 and scores[b] - scores[a] > 3:
            return self.names[a]
        return None


SWATCHES = [(198,203,203), (187,181,132), (165,133,159), (60,166,207)]


QUALITY_KEYS = ("white", "blue", "purple", "gold")
SLOT_QUALITY = ("normal", "blue", "purple", "gold")
QUALITY_LABELS = ("白色", "蓝色", "紫色", "金色")


def slot_ranks(requirement, limit):
    if requirement == "normal":
        return tuple(range(limit + 1))
    if requirement in SLOT_QUALITY:
        rank = SLOT_QUALITY.index(requirement)
        if rank <= limit:
            return (rank,)
    return ()


def verified_slots(report, ranks, limit):
    return (report.allowed and len(report.slots) == len(ranks)
            and all(0 <= rank <= limit for rank in ranks)
            and sorted(slot.rarity for slot in report.slots) == sorted(SLOT_QUALITY[r] for r in ranks))


def selected_ingredients(frame, atlas, allowed, limit=1):
    """A selected stack has an orange minus badge that breaks its colour contour."""
    mask = _color_mask(frame[136:658, 99:378], (40, 90, 195), (100, 165, 255))
    for contour in cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]:
        left, top, w, h = cv2.boundingRect(contour)
        if not (19 <= w <= 25 and 16 <= h <= 22):
            continue
        x, y = left + 99 + w // 2 - 13, top + 136 + h // 2 + 23
        if not (169 <= y <= 625 and 130 <= x <= 345):
            continue
        rim = frame[y, [x-31, x+31]].astype(np.int16)
        if np.max(np.abs(rim - (225, 254, 255))) > 16:
            continue
        for rank, color in enumerate(SWATCHES[:limit+1]):
            sides = frame[y, [x-25, x+25]].astype(np.int16)
            if np.max(np.abs(sides - color)) > 14:
                continue
            name = atlas.identify(frame, (x, y), np.array(color, dtype=np.float32))
            if name in allowed and not any(word in name for word in ("巨型", "巨大", "特大")):
                yield rank, name, (x, y)


def inventory(frame, atlas, allowed, *, limit=1):
    yield from selected_ingredients(frame, atlas, allowed, limit)
    area = frame[136:658, 79:377]
    for rank, color in enumerate(SWATCHES):
        if rank > limit:
            break
        mask = _color_mask(area, tuple(v-14 for v in color), tuple(v+14 for v in color))
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for contour in contours:
            x,y,w,h = cv2.boundingRect(contour)
            if not (51 <= w <= 62 and 51 <= h <= 62):
                continue
            center = (79+x+w//2, 136+y+h//2)
            name = atlas.identify(frame, center, np.array(color, dtype=np.float32))
            if name in allowed and not any(word in name for word in ("巨型","巨大","特大")):
                yield rank, name, center


# Category bar positions relative to its first fully visible icon.
INVENTORY_TABS = (
    ("全部", set()),
    ("水果类", set("any_fruit apple avocado blue_fruit blueberry cactus_fruit dragon_fruit green_fruit mango melon passion_fruit pineapple plum red_fruit strawberry yellow_fruit".split())),
    ("鲜花", {"flower"}),
    ("水生生物", {"any_fish", "freshwater_fish", "sea_fish"}),
    ("海岸生物", {"any_seafood", "crab", "lobster", "sea_urchin", "shellfish", "shrimp"}),
    ("谷物", {"any_grain", "corn", "rice", "wheat"}),
    ("蔬菜类", set("any_veg bamboo_shoot cabbage carrot chili cucumber eggplant garlic green_veg mushroom potato red_veg tomato yellow_veg".split())),
    ("其他", {"egg", "meat", "milk"}),
)


TAB_ALIASES = {
    "水果": 1, "鲜花类": 2, "花卉": 2, "鱼类": 3,
    "赶海生物": 4, "海鲜": 4, "拾潮生物": 4,
    "谷物类": 5, "蔬菜": 6, "其他食材": 7,
}


def category_index(text):
    return next((i for i, (label, _) in enumerate(INVENTORY_TABS) if label == text),
                TAB_ALIASES.get(text))


def inventory_tabs(accepts):
    """A slot can allow multiple categories. Never include the unfiltered list."""
    tags = set(accepts)
    if tags & {"veg_dish", "meat_dish"}:
        # Mixed dishes accept ingredients from all groups. Try short lists first.
        return (1, 5, 6, 2, 7, 4, 3)
    return tuple(i for i, (_, group) in enumerate(INVENTORY_TABS) if tags & group)


def tab_position(frame, current, target, free):
    """Return (y, is_arrow) for the moving category strip, in 720p coordinates."""
    top, bottom = (133, 596) if free else (215, 640)

    def arrow(y):
        hsv = cv2.cvtColor(frame[y-8:y+8, 56:76], cv2.COLOR_BGR2HSV)
        return cv2.countNonZero(_color_mask(hsv, (15, 32, 215), (42, 255, 255))) >= 90

    up, down = arrow(top), arrow(bottom)
    first = 180 if free else 252
    if up and not down:
        first = bottom - 29 - 7 * 65
    # The active icon has a 50 px dark surround. It moves with the strip.
    if current is not None:
        mask = _color_mask(frame[top:bottom, 33:95], (0, 30, 55), (75, 94, 123))
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for contour in contours:
            x, y, w, h = cv2.boundingRect(contour)
            if 44 <= w <= 55 and 44 <= h <= 55 and abs(x + w // 2 - 31) <= 4:
                first = top + y + h // 2 - current * 65
                break
    y = first + target * 65
    if y < top + 20:
        return (top, True) if up else None
    if y > bottom - 20:
        return (bottom, True) if down else None
    return y, False


def select_inventory_tab(rt, capture, read_category, target, free):
    if target not in range(0 if free else 1, len(INVENTORY_TABS)):
        return None
    frame = capture()
    for attempt in range(5):
        category = read_category(frame)
        current = category_index(category)
        if current == target:
            return frame
        point = tab_position(frame, current, target, free)
        if rt.stopped or point is None:
            break
        y, is_arrow = point
        if is_arrow:
            # The chevrons indicate overflow. The strip itself is draggable.
            direction = 1 if y < 300 else -1
            rt.swipe(64, 390, 64, 390 + direction * 178,
                     duration_ms=265, end_hold_ms=110, post_delay=.22)
            frame = capture()
            continue
        x = 63
        if attempt % 2 == 0 or not native_inventory_input(rt, x, y):
            if rt.stopped:
                return None
            rt.click(x, y)
        frame = capture()
        if category_index(read_category(frame)) == target:
            return frame
        rt.sleep(.2)
        frame = capture()
    if category_index(read_category(frame)) == target:
        return frame
    rt.log(f"未能切换到「{INVENTORY_TABS[target][0]}」，当前识别为「{read_category(frame)}」。")
    return None


TOOL_CENTERS = {"pot": 767, "oven": 856, "juicer": 945}


def open_appliance(frame):
    """Locate the small yellow checked circle on the expanded appliance menu."""
    for tool, center in TOOL_CENTERS.items():
        x = center + 35
        patch = frame[503:535, x-16:x+16]
        hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
        mask = _color_mask(hsv, (17, 110, 205), (35, 230, 255))
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for contour in contours:
            _, _, w, h = cv2.boundingRect(contour)
            if 24 <= w <= 31 and 24 <= h <= 31 and cv2.contourArea(contour) > 440:
                return tool
    return None


def prepare_appliance(rt, capture, appliance, tool):
    frame = capture()
    current = open_appliance(frame)
    if current is None and APPLIANCES[tool] not in appliance(frame):
        if not rt.click(827, 666):
            return False
        frame = capture()
        current = open_appliance(frame)
        if current is None:
            return False
    if current is not None and current != tool:
        if not rt.click(TOOL_CENTERS[tool], 550):
            return False
        frame = capture()
    if open_appliance(frame) is not None:
        # Some game builds keep the picker open after selecting a tool.
        if not rt.click(827, 666):
            return False
        frame = capture()
    return open_appliance(frame) is None and APPLIANCES[tool] in appliance(frame)


def inventory_thumb(frame):
    # The narrow list track sits to the right of the four ingredient columns.
    column = frame[135:657, 385, :3].astype(np.int16)
    target = np.array([184, 207, 212], dtype=np.int16)
    rows = np.flatnonzero(np.max(np.abs(column - target), axis=1) <= 9)
    if len(rows) >= 12 and rows[-1] - rows[0] < len(rows) + 8:
        return int(rows[0]) + 135, int(rows[-1]) + 135
    return None


class InventoryStalled(RuntimeError):
    """The list has not been fully searched."""


def native_inventory_input(rt, x, y, wheel=0):
    """Retry a missed category click or wheel tick in the foreground game only."""
    if sys.platform != "win32" or not isinstance(rt, Runtime) or rt.stopped:
        return False
    from maapetit.agent.navigation.controller import send_mouse
    import ctypes
    from ctypes import wintypes

    adapter = rt._foreground_input()
    viewport = rt._input_viewport()
    if not adapter.foreground():
        return False
    point = adapter._window_point_coords(*viewport.to_capture(x, y), ref_size=viewport.frame_size)
    if not point:
        return False
    _, sx, sy, _, _ = point
    u = adapter.user32
    with adapter._per_monitor_dpi():
        if not u.SetCursorPos(sx, sy):
            rt.log("Windows 未能移动鼠标，请检查游戏与测试版的运行权限是否一致。")
            return False
        rt.sleep(.08 if wheel else .18)
        pos = wintypes.POINT()
        if (rt.stopped or not adapter.foreground() or not u.GetCursorPos(ctypes.byref(pos))
                or abs(pos.x - sx) > 3 or abs(pos.y - sy) > 3
                or u.WindowFromPoint(pos) != adapter.hwnd):
            rt.log(f"鼠标未停在游戏目标位置，预期 ({sx}, {sy})，实际 ({pos.x}, {pos.y})。")
            return False
        ok = send_mouse(u, 0x0800, data=wheel) if wheel else adapter.click_mouse(0, seconds=.12)
        rt.sleep(.25 if wheel else .45)
        return ok


def scroll_inventory(rt, capture, frame, *, free=False, upward=False):
    """Advance only after seeing the thumb move in the requested direction."""
    thumb = inventory_thumb(frame)
    top = 140 if free else 213
    if not thumb:
        track = frame[216:624, 385, :3].astype(np.int16)
        if np.count_nonzero(np.max(np.abs(track - (204, 225, 228)), axis=1) <= 3) > 80:
            raise InventoryStalled("检测到食材滚动轨道，但未识别到滑块，尚未查完。")
        return frame if upward else None
    lo, hi = thumb
    if upward and lo <= top:
        return frame
    if not upward and hi >= 654:
        return None
    mid = (lo + hi) // 2
    step = max(10, int((hi - lo) * .68))
    end = top - 5 if upward else min(656, mid + step)
    dy = 120 if upward else -120
    # Four ticks leave at least one row of overlap at the reference scale.
    ticks = 8 if upward else 4
    attempts = [
        ("前台滚轮", lambda: native_inventory_input(rt, 204, 382, wheel=dy * ticks)),
        ("滚轮", lambda: rt.scroll(204, 382, dy=dy, steps=ticks, step_interval=.04, post_delay=.23)),
        ("拖动滑块", lambda: rt.swipe(385, mid, 385, end, duration_ms=450)),
        ("拖动列表", lambda: rt.swipe(237, 425, 237, 610 if upward else 240, duration_ms=520)),
    ]
    for method, move in attempts:
        if rt.stopped:
            raise InventoryStalled("已停止查找食材。")
        sent = move()
        if not sent:
            continue
        refreshed = capture()
        after = inventory_thumb(refreshed)
        if not after or (sent and after == thumb):
            rt.sleep(.14)
            refreshed = capture()
            after = inventory_thumb(refreshed)
        if not after or abs((after[1] - after[0]) - (hi - lo)) > 4:
            raise InventoryStalled("食材滚动条发生异常变化，无法确认查找进度。")
        delta = after[0] - lo
        rt.log(f"食材列表{method}：滑块 {lo} → {after[0]}")
        if not upward and delta > (hi - lo + 1) * .88:
            raise InventoryStalled("食材滚动跨度过大，可能漏过一行，已停止查找。")
        if delta * (-1 if upward else 1) > 0:
            return refreshed
        if delta:
            raise InventoryStalled("食材列表向反方向移动，已停止查找。")
    raise InventoryStalled(f"食材列表未滚动（滑块 {lo}–{hi}），尚未查完。请保持游戏在前台，并检查运行权限。")


def inventory_pages(rt, capture, frame, free):
    for _ in range(48):
        thumb = inventory_thumb(frame)
        if not thumb or thumb[0] <= (140 if free else 213):
            break
        frame = scroll_inventory(rt, capture, frame, free=free, upward=True)
    else:
        raise InventoryStalled("食材列表未能回到顶部。")
    for _ in range(48):
        yield frame
        frame = scroll_inventory(rt, capture, frame, free=free)
        if frame is None:
            return
    raise InventoryStalled("食材列表未到底，已达到翻页上限。")


@contextmanager
def progress_overlay(runtime):
    info = runtime.controller.info
    hwnd = info.get("hwnd") if isinstance(info, dict) else None
    if sys.platform != "win32" or not hwnd:
        yield lambda text: None
        return

    from maapetit.agent.recipe_hint_window import (
        Overlay, configure_dpi, game_is_foreground, service_messages,
    )

    configure_dpi()
    overlay = Overlay()

    def show(text):
        service_messages()
        if game_is_foreground(hwnd):
            overlay.display(hwnd, text)
        else:
            overlay.hide()

    try:
        yield show
    finally:
        overlay.close()


def matches_combination(chosen, groups):
    return len(chosen) == len(groups) and any(
        all(item in group for item, group in zip(order, groups))
        for order in permutations(chosen)
    )


def remove_button(frame, center):
    """Confirm both the orange badge and its horizontal cream minus."""
    x, y = center
    x0, y0 = x + 6, y - 42
    patch = frame[y0:y-8, x0:x+43]
    mask = _color_mask(patch, (40, 90, 195), (100, 165, 255))
    for contour in cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]:
        left, top, w, h = cv2.boundingRect(contour)
        if not (23 <= w <= 31 and 19 <= h <= 27):
            continue
        cx, cy = left + w // 2, top + h // 2
        bar = patch[cy-1:cy+2, cx-5:cx+6]
        if cv2.countNonZero(_color_mask(bar, (160, 205, 220), (255, 255, 255))) >= 24:
            return x0 + cx, y0 + cy
    return None


def clear_ingredients(rt, vision, capture, frame):
    """Remove existing selections from the bottom up, rechecking after each click."""
    slots = vision.inspect_slots(frame).slots
    if not slots:
        return True
    rt.log(f"正在移除已放入的 {len(slots)} 份食材。")
    while slots:
        if rt.stopped or vision.detect_high_quality_warning(frame):
            return False
        point = remove_button(frame, slots[-1].center)
        if not point or not rt.click(*point):
            return False
        for _ in range(5):
            if rt.stopped:
                return False
            frame = capture()
            remaining = vision.inspect_slots(frame).slots
            if len(remaining) < len(slots):
                rt.sleep(.15)
                frame = capture()
                remaining = vision.inspect_slots(frame).slots
                if len(remaining) < len(slots):
                    slots = remaining
                    break
            rt.sleep(.15)
        else:
            return False
    rt.log("食材槽已清空，继续自动选料。")
    return True


def catalog_cards(frame):
    """Locate complete recipe cards by their cream frame and pending ribbon."""
    mask = _color_mask(frame[85:658, :430], (201, 232, 233), (245, 255, 255))
    cards = []
    for contour in cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]:
        x, y, w, h = cv2.boundingRect(contour)
        if not (114 <= w <= 127 and 136 <= h <= 148):
            continue
        cx, cy = x + w // 2, y + 85 + 64
        ribbon = frame[cy+45:cy+69, cx-52:cx+42]
        pending = cv2.countNonZero(_color_mask(ribbon, (125,130,45), (204,194,109))) > 750
        cards.append((cx, cy, pending))
    return sorted(cards, key=lambda c: (c[1] // 15, c[0]))


def card_selected(frame, x, y):
    edges = frame[y-52:y+36, x-66:x+67]
    mask = _color_mask(edges, (15,85,145), (95,165,226))
    return all(cv2.countNonZero(side) >= 100 for side in (mask[:, :8], mask[:, -8:]))


def card_image(frame, x, y):
    return frame[y-27:y+27, x-27:x+27].copy()


def same_card(first, second):
    score = cv2.matchTemplate(first, second[5:-5, 5:-5], cv2.TM_SQDIFF)
    return float(score.min()) < 44 * 44 * 3 * 5**2


def catalog_thumb(frame):
    """Find the translucent scroll thumb by contrast against both sides of its track."""
    strip = frame[86:658, 428:444, :3].astype(np.float32).mean(axis=2)
    left = strip[:, 4:7].mean(axis=1) - strip[:, :2].mean(axis=1)
    right = strip[:, 10:12].mean(axis=1) - strip[:, 14:].mean(axis=1)
    bright = (left > 3) & (right > 3) & (left + right > 36)
    mask = cv2.morphologyEx(bright.astype(np.uint8)[:, None], cv2.MORPH_CLOSE,
                            np.ones((12, 1), np.uint8))
    rows = np.flatnonzero(mask)
    runs = np.split(rows, np.flatnonzero(np.diff(rows) > 1) + 1)
    longest = max(runs, key=len)
    if len(longest) < 35:
        return None
    return int(longest[0]) + 86, int(longest[-1]) + 86


def locked_rows(frame):
    """Find padlocks centred on the three columns of level-gated cards."""
    mask = _color_mask(frame[85:658, :430], (58, 98, 128), (76, 112, 146))
    rows = []
    for contour in cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]:
        x, y, w, h = cv2.boundingRect(contour)
        if not (14 <= w <= 23 and 17 <= h <= 26):
            continue
        if min(abs(x + w // 2 - col) for col in (99, 231, 362)) <= 4:
            rows.append(y + 85 + h // 2)
    return sorted(rows)


def catalog_moved(before, after, down):
    first, last = catalog_thumb(before), catalog_thumb(after)
    if first and last and abs((first[1] - first[0]) - (last[1] - last[0])) <= 12:
        return (last[0] - first[0]) * (1 if down else -1) > 3
    # Ignore animated backgrounds, selection borders and incidental OCR changes.
    cards = catalog_cards(before)
    if not cards:
        locks = locked_rows(before)
        other = locked_rows(after)
        return bool(locks) and (len(locks) != len(other) or any(
            abs(a - b) > 4 for a, b in zip(locks, other)))
    same = sum(same_card(card_image(before, x, y), card_image(after, x, y))
               for x, y, _ in cards)
    return same * 2 < len(cards)


def shift_catalog(rt, capture, frame, down):
    """Return the next page, or None at an edge or after a stalled movement."""
    thumb = catalog_thumb(frame)
    if rt.stopped or (thumb and (thumb[1] >= 651 if down else thumb[0] <= 94)):
        return None
    start, end = (535, 260) if down else (180, 562)
    rt.swipe(163, start, 163, end, duration_ms=310, end_hold_ms=120, post_delay=.25)
    current = capture()
    if catalog_moved(frame, current, down):
        return current
    # Retry only when the thumb positively shows there is still room to scroll.
    now = catalog_thumb(current)
    if (not rt.stopped and now and (now[1] < 651 if down else now[0] > 94)
            and native_inventory_input(rt, 230, 375, wheel=-480 if down else 480)):
        current = capture()
        if catalog_moved(frame, current, down):
            return current
    return None


def catalog_walk(rt, capture, frame, down):
    """Keep advancing while there is measurable progress, independent of list length."""
    furthest = None
    untracked = set()
    while not rt.stopped:
        thumb = catalog_thumb(frame)
        if thumb:
            position = thumb[0] if down else -thumb[0]
            if furthest is not None and position <= furthest:
                return
            furthest = position
        else:
            # Detect cycles if the thumb disappears against a bright background.
            cards = catalog_cards(frame)
            signature = tuple((x, y // 5, cv2.resize(card_image(frame, x, y), (4, 4)).tobytes())
                              for x, y, _ in cards) or tuple(locked_rows(frame))
            if signature in untracked:
                return
            untracked.add(signature)
        yield frame
        if rt.stopped:
            return
        current = capture() if down else frame
        frame = shift_catalog(rt, capture, current, down)
        if frame is None:
            return


CATALOG_TABS = (("简单", "simple", 80), ("招牌", "signature", 282), ("宴客", "banquet", 336))


def category_locked(frame, read):
    # An entirely gated tab has a level message instead of the card grid.
    if catalog_cards(frame) or locked_rows(frame):
        return False
    message = "".join(read(frame, (60, 360, 315, 50)))
    return "烹饪能力" in message and "级后解锁" in message


def settled_catalog(rt, capture, frame):
    """Wait for inertial scrolling to finish before taking card coordinates."""
    for _ in range(5):
        if rt.stopped:
            raise InventoryStalled("已停止扫描。")
        rt.sleep(.10)
        fresh = capture()
        if catalog_cards(frame) == catalog_cards(fresh) and catalog_thumb(frame) == catalog_thumb(fresh):
            return fresh
        frame = fresh
    return frame


def scan_catalog(rt, vision, is_catalog, selected, pending, show, *, recipes=None,
                 records=None, read=None, on_record=None):
    """In unlock mode, inspect only cards with a pending ribbon. Only deduplicate by confirmed name, never by icon."""
    if records is None:
        records = {}

    def capture():
        frame = rt.capture()
        if rt.stopped or not is_catalog(frame):
            raise InventoryStalled("已离开菜谱列表，停止扫描。")
        return frame

    def inspect(cx, cy):
        # The food icon animates. Re-locate the cell by its frame, never by its pixels.
        reason = "未定位到完整卡片"
        for attempt in range(2):
            current = capture()
            cell = next(((x, y) for x, y, waiting in catalog_cards(current)
                         if (not pending or waiting) and abs(x - cx) <= 6 and abs(y - cy) < 60), None)
            if cell is None:
                rt.sleep(.15)
                continue
            x, y = cell
            if rt.stopped or not rt.click(x, y, post_delay=.32):
                reason = "点击未成功"
                continue
            rt.log(f"「{label}」第 {page} 屏第 {index} 张 · 已点击 ({x}, {y}) · 第 {attempt+1} 次")
            for check in range(2):
                if check:
                    rt.sleep(.18)
                current = capture()
                if not card_selected(current, x, y):
                    reason = "未确认选中边框"
                    continue
                name = selected(current)
                if not name or (recipes is not None and recipes.get(name, {}).get("category") != category):
                    reason = "未识别出本分类菜名"
                    continue
                if vision.detect_explore_button(current):
                    return name, True
                if vision.detect_cook_button(current):
                    return name, False
                reason = f"{name} 的制作或探索按钮未确认"
        rt.log(f"「{label}」第 {page} 屏第 {index} 张 ({cx}, {cy}) · {reason}")
        return None

    for tab, (label, category, x) in enumerate(CATALOG_TABS, 1):
        capture()
        title = (f"查找{label}待掌握菜谱" if pending else f"核对{label}菜谱") + f" · 分类 {tab}/3"
        show(title)
        if not rt.click(x, 50):
            raise InventoryStalled("未能切换菜谱分类。")
        first = capture()
        if read and category_locked(first, read):
            message = f"「{label}」分类尚未达到解锁等级，跳过整类。"
            rt.log(message)
            show(message)
            continue
        total = sum(r["category"] == category for r in (recipes or {}).values())
        found = {}
        locked = False
        for frame in catalog_walk(rt, capture, first, False):
            pass
        if rt.stopped:
            return
        for page, frame in enumerate(catalog_walk(rt, capture, frame, True), 1):
            frame = settled_catalog(rt, capture, frame)
            cards = catalog_cards(frame)
            if not cards and len(locked_rows(frame)) < 2:
                rt.sleep(.25)
                frame = capture()
                cards = catalog_cards(frame)
            if not cards:
                if read and category_locked(frame, read):
                    locked = True
                    break
                if len(locked_rows(frame)) >= 2:
                    show(f"{title}\n本屏为等级锁定菜谱，跳过")
                    continue
                raise InventoryStalled(f"「{label}」第 {page} 屏未确认卡片或等级锁，停止扫描。")
            if pending:
                cards = [card for card in cards if card[2]]
                rt.log(f"「{label}」第 {page} 屏发现 {len(cards)} 张待掌握卡片。")
                if not cards:
                    show(f"{title} · 第 {page} 屏\n本屏没有待掌握菜谱")
                    continue
            for index, (cx, cy, _) in enumerate(cards, 1):
                show(f"{title} · 第 {page} 屏\n正在核对第 {index}/{len(cards)} 张 · 已记录 {len(found)} 道")
                result = inspect(cx, cy)
                if not result:
                    continue
                name, is_pending = result
                if name in records:
                    rt.log(f"「{label}」第 {page} 屏第 {index} 张 · {name} 已在本轮记录")
                    continue
                found[name] = records[name] = is_pending
                if on_record:
                    on_record(name, is_pending)
                status = "待掌握" if is_pending else "已掌握"
                count = sum(found.values())
                progress = (f"已找到 {count} 道待掌握菜谱" if pending else
                            f"已记录 {len(found)}/{total} · 已掌握 {len(found)-count} · 待掌握 {count}")
                show(f"{title} · 第 {page} 屏\n{name} · {status}\n{progress}")
                rt.log(f"「{label}」第 {page} 屏 · {name} · {status}（{len(found)}/{total}）")
                if is_pending == pending:
                    yield name
        if not rt.stopped:
            count = sum(found.values())
            summary = (f"{label} · 已记录 {len(found)}/{total} · 已掌握 {len(found)-count} · 待掌握 {count}"
                       if not locked else f"{label} · 分类未解锁")
            if pending and not locked:
                summary = f"{label} · 本轮找到 {count} 道待掌握菜谱"
            rt.log(summary)
            show(summary)


def back_to_catalog(rt, vision, name, header, is_catalog):
    """Only leave the same exploration picker. Never back out of unknown dialogs."""
    if rt.stopped:
        return False
    frame = rt.capture()
    if vision.detect_high_quality_warning(frame):
        return False
    if is_catalog(frame):
        return True
    if header(frame) != name or rt.stopped or not rt.click(1221, 40):
        return False
    for _ in range(8):
        if rt.stopped:
            return False
        if is_catalog(rt.capture()):
            return True
        rt.sleep(.2)
    return False


def skip_cutscene(rt, vision, frame):
    if rt.stopped or not vision.detect_skip(frame) or vision.detect_cook_button(frame):
        return False
    # Another cooking helper can dismiss the cutscene between frames.
    current = rt.capture()
    return bool(not rt.stopped and vision.detect_skip(current) and not vision.detect_cook_button(current)
                and rt.press_key(0x1B, post_delay=.2))


def plan_ingredients(groups, stock, accept=None, *, requirements=None, limit=1):
    """Reserve units for constrained slots first so flexible slots cannot use them up."""
    if requirements is None:
        requirements = ["normal"] * len(groups)
    if len(requirements) != len(groups):
        return None
    choices = [sorted(key for key, count in stock.items()
                      if count > 0 and key[1] in group and key[0] in slot_ranks(req, limit))
               for group, req in zip(groups, requirements)]
    order = sorted(range(len(groups)), key=lambda i: len(choices[i]))
    if any(not options for options in choices):
        return None
    remaining = stock.copy()
    plan: list[tuple[int, str]] = [(-1, "")] * len(groups)

    tried = set()

    def reserve(pos):
        if len(tried) >= 256:
            return False
        if pos == len(order):
            if accept is None:
                return True
            items = tuple(sorted(plan))
            if items in tried:
                return False
            tried.add(items)
            return accept(items)
        i = order[pos]
        for key in choices[i]:
            if remaining[key] <= 0:
                continue
            plan[i] = key
            remaining[key] -= 1
            if reserve(pos + 1):
                return True
            remaining[key] += 1
        return False

    return plan if reserve(0) else None


def stack_count(frame, center, read):
    x, y = center
    number = read(frame, (x + 10, y + 8, 23, 18))
    return int(number) if number.isdecimal() and 0 < int(number) <= 9999 else 1


def alternative_recipes(name, recipes, slots):
    """Only consider competitors requiring the same or higher ingredient quality."""
    dish = recipes[name]
    tier = max(SLOT_QUALITY.index(i["quality"]) for i in dish["ingredients"])
    conflicts = []
    for other, groups in slots.items():
        if other == name or other not in recipes or len(groups) != len(slots[name]):
            continue
        recipe = recipes[other]
        if recipe["appliance"] != dish["appliance"]:
            continue
        if any("veg_dish" in i["accepts"] for i in recipe["ingredients"]):
            continue
        requirements = [i["quality"] for i in recipe["ingredients"]]
        if requirements and max(SLOT_QUALITY.index(q) for q in requirements) >= tier:
            conflicts.append((groups, requirements))
    return conflicts


def conflicting_plan(plan, conflicts):
    for groups, requirements in conflicts:
        if any(all(item in group and rank in slot_ranks(req, 3)
                   for (rank, item), group, req in zip(order, groups, requirements))
               for order in permutations(plan)):
            return True
    return False


def drink_ingredients(recipes, slots):
    """For mixed drinks use foods explicitly listed by ordinary juicer recipes."""
    allowed = set()
    for name, recipe in recipes.items():
        if recipe["appliance"] != "juicer":
            continue
        for slot, group in zip(recipe["ingredients"], slots.get(name, [])):
            tabs = inventory_tabs(slot["accepts"])
            if tabs and set(tabs) <= {1, 2, 5, 6, 7}:
                allowed.update(group)
    return allowed


def batch_candidates(recipes, slots, stock, excluded, supported, limit=1, *, blocked=None):
    drink_items = drink_ingredients(recipes, slots)
    candidates = []
    for name, recipe in recipes.items():
        if name in excluded or not supported(name):
            continue
        conflicts = alternative_recipes(name, recipes, slots)
        generic = any("veg_dish" in i["accepts"] for i in recipe["ingredients"])
        rejected = (blocked or {}).get(recipe["appliance"], set())
        available = {k: count for k, count in stock.items() if k[1] not in rejected}
        if generic and recipe["appliance"] == "juicer":
            available = {k: count for k, count in available.items() if k[1] in drink_items}
        plan = plan_ingredients(slots[name], available, lambda items: not conflicting_plan(items, conflicts),
                                requirements=[i["quality"] for i in recipe["ingredients"]], limit=limit)
        if plan:
            candidates.append((generic, len(plan), sum(k[0] for k in plan), name, plan))
    return [(name, plan) for _, _, _, name, plan in sorted(candidates)]


def scan_free_inventory(rt, capture, read_category, atlas, read, show, limit):
    """Visit each specific tab once, without a preliminary all-items pass."""
    allowed = set(atlas.names)
    stock = {}

    def scan(tab):
        label = INVENTORY_TABS[tab][0]
        show(f"自由烹饪 · 切换到「{label}」")
        first = select_inventory_tab(rt, capture, read_category, tab, True)
        if first is None:
            raise InventoryStalled(f"未能进入「{label}」。")
        for page_no, frame in enumerate(inventory_pages(rt, capture, first, True), 1):
            if category_index(read_category(frame)) != tab:
                raise InventoryStalled("盘点期间分类变化。")
            title = f"盘点「{label}」 · 第 {page_no} 屏"
            show(f"{title}\n识别可用食材 · 已记录 {len(stock)} 种")
            recent = []
            for rank, item, center in inventory(frame, atlas, allowed, limit=3):
                if rt.stopped:
                    raise InventoryStalled("已停止盘点。")
                count = stack_count(frame, center, read)
                if rank > limit:
                    quality = QUALITY_LABELS[rank]
                    show(f"{title}\n{item} ×{count} · {quality}跳过\n已记录 {len(stock)} 种可用食材")
                    continue
                key = (rank, item)
                # Avoid counting the same stack on overlapping pages twice.
                stock[key] = max(count, stock.get(key, 0))
                recent.append(f"{item} ×{count} · {QUALITY_LABELS[rank]}")
                show("\n".join([title, f"正在核对：{recent[-1]}", *recent[-4:-1],
                                f"已记录 {len(stock)} 种可用食材"]))
            rt.log(f"{title}：" + ("、".join(recent) or "未发现可用食材"))
    for tab in range(1, len(INVENTORY_TABS)):
        if rt.stopped:
            raise InventoryStalled("已停止盘点。")
        try:
            scan(tab)
        except InventoryStalled as missing:
            if rt.stopped:
                raise
            rt.log(f"「{INVENTORY_TABS[tab][0]}」盘点不完整：{missing}")
    return stock


def history_path(uid):
    if not uid.startswith("uid") or not uid[3:].isdecimal() or len(uid) < 9:
        return None
    key = hashlib.sha256(uid.encode()).hexdigest()[:20]
    return RESOURCE.parent / "config" / "recipe_history" / (key + ".json")


def load_names(path):
    if not path.exists():
        return set()
    names = json.loads(path.read_text(encoding="utf8"))
    if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
        raise ValueError("菜谱记录格式错误")
    return set(names)


def save_names(path, names):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(sorted(names), ensure_ascii=False), encoding="utf8")
    tmp.replace(path)


def ingredient_missing(label, ingredient, ranks, observed):
    quality = "、".join(QUALITY_LABELS[i] for i in ranks)
    found = "、".join(sorted(observed)) or "无"
    return f"「{label}」未识别到{ingredient}（要求{quality}），同类已识别品质：{found}。"


def result_page(vision, frame, texts, name):
    """Recognize only screens shown after a confirmed cooking click."""
    reward = vision.detect_reward(frame)
    if reward:
        return "获得物品", reward.click_point, False
    if vision.detect_cook_button(frame) or vision.detect_explore_button(frame):
        return None
    if "探索成功" in texts(frame, (28, 26, 190, 65)):
        title = "".join(texts(frame, (129, 156, 309, 47)))
        return "探索成功", (970, 420), recipe_key(name) == title
    message = "".join(texts(frame, (352, 539, 575, 50)))
    if "第一次做出" in message and recipe_key(name) in message:
        return "首次制作", (640, 610), True
    return None


class RejectedIngredient(Exception):
    """The game explicitly declined the submission without cooking."""


def rejected_ingredient(message, appliance, plan):
    item, separator, tail = message.partition("无法放入")
    if separator and tail.startswith(appliance) and item in {name for _, name in plan}:
        return item
    return None


def finish_cooking(rt, vision, name, texts, show, returned, free, *, allow_rare=False,
                   check_rejection=None):
    sent_escape = verified = confirmed_rare = False
    clicks = {}
    last = -10
    for step in range(70):
        if rt.stopped:
            return False
        frame = rt.capture()
        warning = vision.detect_high_quality_warning(frame)
        if warning:
            if not allow_rare or confirmed_rare or clicks:
                rt.log("高品质提示与已核实的食材不符，已停止。")
                return False
            fresh = vision.detect_high_quality_warning(rt.capture())
            if not fresh:
                continue
            if rt.stopped or fresh.confirm_point != warning.confirm_point or not rt.click(*fresh.confirm_point):
                return False
            confirmed_rare = True
            rt.log("已核实槽位符合食材品质上限，确认高品质制作。")
            continue
        if check_rejection and not clicks and not sent_escape and vision.detect_cook_button(frame):
            rejected = check_rejection(frame)
            if rejected:
                raise RejectedIngredient(rejected)
        if not clicks and not sent_escape and skip_cutscene(rt, vision, frame):
            sent_escape = True
            rt.log("已按 Esc 跳过制作动画。")
            continue
        page = result_page(vision, frame, texts, name)
        if page:
            label, point, matched = page
            verified |= matched
            if clicks.get(label, 0) < 3 and (label not in clicks or step - last >= 4):
                # Recheck before clicking in case the resident cooking helper advanced it.
                fresh = rt.capture()
                if (not rt.stopped and not vision.detect_high_quality_warning(fresh)
                        and result_page(vision, fresh, texts, name) == page):
                    show(f"{name} · {label}\n正在自动继续")
                    if rt.click(*point):
                        rt.log(f"已点击「{label}」继续。")
                        clicks[label] = clicks.get(label, 0) + 1
                        last = step
        elif returned(frame) and (not free or verified or clicks or sent_escape):
            if free and not verified:
                if "获得物品" not in clicks:
                    rt.sleep(.3)
                    continue
                rt.log("已领取产物，未确认新解锁。")
                return "unverified"
            rt.log(f"已验证制作结果：{name}")
            return True
        rt.sleep(.3)
    rt.log("本次已发出一次制作指令，未确认结算完成。")
    return False


def wait_for_cooking(rt, show, ready):
    waiting = None
    while not rt.stopped:
        frame = rt.capture()
        if rt.stopped:
            return False
        message = ready(frame)
        if not message:
            return True
        if waiting != message:
            rt.log(message.replace("\n", " "))
            waiting = message
        show(message)
        rt.sleep(.5)
    return False


@agent_action("maapetit.recipe_explore")
class RecipeExploreAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param)
        if params.get("mode") == "hint":
            return RecipeHintAction().run_overlay(context)
        # Sequential pipeline overrides replace custom_action_param as a whole.
        # Use attach for the independent quality selector so it cannot reset the mode.
        node = context.get_node_data(argv.node_name) or {}
        settings = node.get("attach") or {}
        if "max_quality" in settings:
            params = {**params, "max_quality": settings["max_quality"]}
        rt = Runtime(context)
        with progress_overlay(rt) as show:
            return self.explore(rt, params, show)

    def explore(self, rt, params, show):
        verify_entry = params.get("verify_entry") is True
        free_target = None
        mode = params.get("mode", "current")
        batch = mode == "catalog" and not params.get("one_dish")
        pending_batch = mode == "pending"
        max_quality = "white" if params.get("ordinary_only") is True else normalize_cook_max_quality(params.get("max_quality"))
        limit = QUALITY_KEYS.index(max_quality)
        rt.log(f"本次食材品质上限：{QUALITY_LABELS[limit]}。")
        rt.log("开始批量自由烹饪。" if batch else "开始批量解锁菜谱。" if pending_batch else "开始单道制作。")
        vision = CookingVision()
        data = RESOURCE / "data"
        load = lambda file: json.loads((data / file).read_text(encoding="utf-8"))
        recipes = {r["name"]: r for r in load("cuisine_recipes.json")}
        slots = load("cuisine_slot_items.json")
        unlocks = load("cuisine_unlocks.json")
        atlas = IngredientAtlas(data / "cuisine_ingredient_icons.npz")

        def texts(frame, roi):
            return [recipe_key(h.text) for h in rt.ocr(frame=frame, roi=roi) if h.score >= .75]

        def selected(frame):
            name = next((n for n in texts(frame, (450, 173, 230, 51)) if n in recipes), None)
            if not name:
                name = enlarged_text(frame, (450, 173, 230, 51))
            return name if name in recipes else None

        def enlarged_text(frame, roi):
            x, y, w, h = roi
            crop = cv2.resize(frame[y:y+h, x:x+w], None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
            return next(iter(texts(crop, (0, 0, w * 2, h * 2))), "")

        def header(frame):
            if not vision.detect_cook_button(frame):
                return None
            name = read_exploration_picker(lambda roi: enlarged_text(frame, roi))
            return name if name in recipes else None

        def free_screen(frame):
            return "退出自由烹饪" in texts(frame, (65, 654, 153, 44))

        def inventory_category(frame):
            roi = (99, 111, 145, 29) if free_target or batch else (99, 181, 145, 29)
            return enlarged_text(frame, roi)

        failure_reason = ""

        def is_catalog(frame):
            return "烹饪能力" in texts(frame, (1038, 12, 115, 35))

        def stop(message):
            nonlocal failure_reason
            failure_reason = message
            rt.log(message)
            return False

        def supported(dish):
            groups = slots.get(dish, [])
            recipe = recipes[dish]
            unlock = unlocks.get(dish)
            return bool(
                groups and len(groups) == len(recipe["ingredients"])
                and recipe["appliance"] in APPLIANCES and unlock and "邻友" not in unlock
                and all(slot_ranks(slot["quality"], limit) for slot in recipe["ingredients"])
            )

        def explore_one(plan=None, expected=None):
            nonlocal submitted, history_error
            submitted = False
            frame = rt.capture()
            if free_target:
                if not free_screen(frame):
                    if "切换至自由烹饪" not in texts(frame, (50, 650, 174, 53)):
                        return stop("请在菜谱列表或自由烹饪界面启动该模式。")
                    if not rt.click(36, 686) or not free_screen(rt.capture()):
                        return stop("未确认已进入自由烹饪。")
            elif not header(frame) and not vision.detect_explore_button(frame):
                return stop("请在菜谱列表选中一道待掌握的菜谱。")
            name = free_target or header(frame)
            entry = None
            if not name:
                name = selected(frame)
                entry = vision.detect_explore_button(frame)
                if not name or not entry:
                    return stop("请选中一道待掌握的菜谱后启动自动探索。")
            if expected and name != expected:
                return stop("菜谱选择发生变化，取消本次选料。")
            rt.log(f"正在探索：{name}")
            recipe = recipes[name]
            groups = slots.get(name, [])
            if not supported(name):
                return stop("该菜需要食谱、更高的食材品质上限或补齐配方资料。")

            show(f"自由烹饪 · {name}" if free_target else f"正在进入「{name}」的选料页")
            if entry:
                current = rt.capture()
                fresh_entry = vision.detect_explore_button(current)
                if rt.stopped or not fresh_entry or selected(current) != name:
                    return stop("当前选中菜谱有变化，已取消点击。")
                if not rt.click(*fresh_entry.click_point):
                    return stop("点击「探索菜肴」未成功。")
            card = recipe_card(recipe) + f"\n食材上限 · {QUALITY_LABELS[limit]}"
            show(f"{card}\n正在检查厨具和食材")

            def capture():
                frame = rt.capture()
                matches_page = free_screen(frame) if free_target else header(frame) == name
                if rt.stopped or not matches_page:
                    raise InventoryStalled("探索页面发生变化，停止操作。")
                return frame

            def appliance(frame):
                return texts(frame,(776,650,100,43))

            frame = capture()
            if verify_entry:
                rt.log(f"已进入「{name}」的探索选料页。")
                return True
            if not clear_ingredients(rt, vision, capture, frame):
                return stop("未能确认食材槽已清空，本菜不再继续投料。")
            tool = recipe["appliance"]
            if not prepare_appliance(rt, capture, appliance, tool):
                return stop("厨具切换或收起失败，请检查底部厨具选择栏。")
            conflicts = alternative_recipes(name, recipes, slots) if free_target else []
            chosen = []
            for i, group in enumerate(groups):
                show(f"{card}\n正在寻找第 {i+1}/{len(groups)} 份食材")
                frame = capture()
                if len(vision.inspect_slots(frame).slots) != i:
                    return stop("食材槽数量与本次选择不符。")
                if plan:
                    group = [plan[i][1]]
                ingredient = recipe["ingredients"][i]
                tabs = inventory_tabs(ingredient["accepts"])
                if not tabs:
                    return stop(f"尚未配置「{ingredient['label']}」的食材分类。")
                best = None
                searched = []
                observed = set()
                ranks = slot_ranks(ingredient["quality"], limit)
                if plan:
                    if plan[i][0] not in ranks:
                        return stop("库存计划与食材品质要求不一致。")
                    ranks = (plan[i][0],)
                    # The global scan yields item names. Use their specific tabs for selection.
                    if len(tabs) > 1:
                        tabs = item_tabs.get(plan[i][1], tabs)
                for tab in tabs:
                    label = INVENTORY_TABS[tab][0]
                    show(f"{card}\n正在切换到「{label}」")
                    frame = select_inventory_tab(rt, capture, inventory_category, tab, bool(free_target))
                    if frame is None:
                        continue
                    searched.append(label)
                    wanted = plan[i][1] if plan else ingredient["label"]
                    show(f"{card}\n在「{label}」寻找{wanted} · {i+1}/{len(groups)}")
                    rt.log(f"在「{label}」查找{ingredient['label']}。")
                    # Check the visible page before rewinding, especially for repeated slots.
                    def candidates_on(page):
                        items = list(inventory(page, atlas, group, limit=3))
                        observed.update(QUALITY_LABELS[r] for r, _, _ in items)
                        return [item for item in items if item[0] in ranks]

                    best = min(candidates_on(frame), default=None)
                    if best and (best[0] == ranks[0] or not inventory_thumb(frame)):
                        break
                    # Remember a usable higher rank even if an intermediate rank is absent.
                    # Only revisit the list if its best stack has scrolled out of view.
                    for frame in inventory_pages(rt, capture, frame, bool(free_target)):
                        if category_index(inventory_category(frame)) != tab:
                            return stop("食材分类发生变化。")
                        current = min(candidates_on(frame), default=None)
                        if current and (not best or current[0] <= best[0]):
                            best = current
                        if best and best[0] == ranks[0]:
                            break
                    if best and best not in candidates_on(frame):
                        target_rank = best[0]
                        best = None
                        for frame in inventory_pages(rt, capture, frame, bool(free_target)):
                            if category_index(inventory_category(frame)) != tab:
                                return stop("食材分类发生变化。")
                            best = min((item for item in candidates_on(frame)
                                        if item[0] == target_rank), default=None)
                            if best:
                                break
                    if best:
                        break
                if not best and len(tabs) == 1 and searched:
                    rt.sleep(.4)
                    frame = capture()
                    if category_index(inventory_category(frame)) != tab:
                        return stop("复查时食材分类发生变化。")
                    best = min(candidates_on(frame), default=None)
                if not best and len(tabs) == 1 and searched:
                    # Let the inventory settle after a category switch or a stack change.
                    show(f"{card}\n再次确认「{label}」中的{ingredient['label']}")
                    rt.sleep(.4)
                    frame = capture()
                    if category_index(inventory_category(frame)) != tab:
                        return stop("复查时食材分类发生变化。")
                    best = min((item for item in inventory(frame, atlas, group, limit=limit)
                                if item[0] in ranks), default=None)
                if not best and len(searched) != len(tabs):
                    return stop(f"未能查完「{ingredient['label']}」的指定分类，请检查左侧分类栏。")
                if best:
                    confirmed = capture()
                    if category_index(inventory_category(confirmed)) != tab or best not in inventory(confirmed, atlas, group, limit=limit):
                        return stop("分类或食材位置已变化。")
                if not best:
                    return stop(ingredient_missing("、".join(searched), ingredient["label"], ranks, observed))
                rt.click(*best[2])
                report = vision.inspect_slots(capture(),max_quality=max_quality)
                chosen.append(best[:2])
                if not verified_slots(report, [rank for rank, _ in chosen], limit):
                    return stop("选料后槽位或品质不符。")
                rt.log(f"已选第 {i+1} 份食材：{best[1]}（{QUALITY_LABELS[best[0]]}）")
            frame = capture()
            btn = vision.detect_cook_button(frame)
            report = vision.inspect_slots(frame,max_quality=max_quality)
            ranks_used = [rank for rank, _ in chosen]
            if (not btn or not btn.enabled or len(chosen) != len(groups)
                    or not verified_slots(report, ranks_used, limit) or APPLIANCES[tool] not in appliance(frame)):
                return stop("未确认制作条件。")
            if any("份" in t and t!="可烹饪1份" for t in texts(frame,(1000,575,240,67))):
                return stop("检测到多份制作，请切换为一份。")
            if free_target and conflicting_plan(chosen, conflicts):
                return stop("这组食材可能做出其他菜肴，已停在制作前。")
            show(f"{card}\n投料 · " + "、".join(item for _, item in chosen))
            if not rt.click(*btn.click_point):
                return stop("开始烹饪的点击未成功。")
            submitted = True
            if free_target:
                attempted.add(name)
                try:
                    save_names(attempts_file, attempted)
                except OSError:
                    rt.log("未能保存尝试记录，结算后暂停。")
                    history_error = True

            def returned(frame):
                if free_target:
                    return free_screen(frame) or is_catalog(frame)
                return (is_catalog(frame) and selected(frame) == name
                        and vision.detect_cook_button(frame) and not vision.detect_explore_button(frame))

            def rejection(frame):
                message = enlarged_text(frame, (510, 164, 263, 35))
                return rejected_ingredient(message, APPLIANCES[tool], chosen)

            result = finish_cooking(rt, vision, name, texts, show, returned, bool(free_target),
                                    allow_rare=limit >= 2 and any(r >= 2 for r in ranks_used),
                                    check_rejection=rejection if free_target else None)
            if result is True and not free_target:
                remember(name, False)
            return result

        submitted = False
        item_tabs = {}
        def enter_catalog():
            frame = rt.capture()
            if rt.stopped:
                return False
            if is_catalog(frame):
                return True
            if free_screen(frame):
                if not clear_ingredients(rt, vision, free_capture, frame):
                    return False
                if rt.stopped or not rt.click(36, 686):
                    return False
            else:
                dish = header(frame)
                if not dish or not back_to_catalog(rt, vision, dish, header, is_catalog):
                    return False
            return is_catalog(rt.capture())

        def free_capture():
            frame = rt.capture()
            if rt.stopped or not free_screen(frame):
                raise InventoryStalled("已离开自由烹饪，停止盘点。")
            return frame

        def enter_free():
            frame = rt.capture()
            if free_screen(frame):
                return True
            picker = header(frame)
            if picker and not back_to_catalog(rt, vision, picker, header, is_catalog):
                return False
            if rt.stopped or not is_catalog(rt.capture()) or not rt.click(36, 686):
                return False
            return free_screen(rt.capture())

        def startup_prompt(frame):
            if batch or pending_batch:
                if is_catalog(frame) or free_screen(frame) or header(frame):
                    return ""
            else:
                if header(frame) or (vision.detect_explore_button(frame) and selected(frame)):
                    return ""
                if is_catalog(frame) or free_screen(frame):
                    return "等待选择菜谱\n请在普通烹饪中选中一道待掌握菜谱"
            return "等待进入烹饪界面\n请打开烹饪界面，识别后自动继续"

        history_error = False
        reuse = False
        history = set()
        archived = set()
        records = {}

        def remember(name, waiting):
            if not waiting and name not in history:
                history.add(name)
                if account:
                    try:
                        save_names(account, archived | history)
                    except OSError as error:
                        raise InventoryStalled("无法保存已掌握菜谱，暂停以免重复制作。") from error

        try:
            if not wait_for_cooking(rt, show, startup_prompt):
                return False
            account = history_path("".join(texts(rt.capture(), (1140, 699, 128, 21))))
            if not account:
                account = history_path("".join(texts(rt.capture(), (1130, 695, 150, 25))))
            if account:
                pending_file = account.with_suffix(".pending.json")
                attempts_file = account.with_suffix(".attempts.json")
                try:
                    archived = load_names(account)
                    attempted = load_names(attempts_file) - archived
                except (ValueError, OSError) as error:
                    return stop(f"读取账号菜谱记录失败（{type(error).__name__}），暂停以免重复制作。")
                history = archived.copy()
                reuse = batch and pending_file.is_file()
                if reuse:
                    try:
                        waiting = load_names(pending_file) - history
                    except (ValueError, OSError) as error:
                        return stop(f"待掌握记录无法读取（{type(error).__name__}），请用批量解锁菜谱刷新。")
                    records = {name: True for name in waiting if name in recipes}
            elif batch:
                return stop("无法识别账号，不能核对制作历史，已暂停以免重复消耗。")
            else:
                rt.log("未识别账号，本次普通探索无法保存跨任务记录。")
            if not batch and not pending_batch:
                return explore_one() is True

            if reuse:
                message = f"复用当前账号菜谱 · 已掌握 {len(history)} 道 · 待掌握 {len(records)} 道"
                rt.log(message + "，跳过菜谱扫描。")
                show(message + "\n准备盘点食材")
            else:
                rt.log("仅点击带「待掌握」标记的菜谱。" if pending_batch else "逐张核对并刷新当前账号的菜谱记录。")
                if not enter_catalog():
                    return stop("无法确认普通菜谱界面，停止批量操作。")
                catalog = scan_catalog(rt, vision, is_catalog, selected, pending_batch, show,
                                       recipes=recipes, records=records, read=texts, on_record=remember)
            if pending_batch:
                completed = skipped = 0
                for dish in catalog:
                    if not supported(dish):
                        skipped += 1
                        rt.log(f"跳过「{dish}」，需要食谱、更高的食材品质上限或更多配方资料。")
                        continue
                    try:
                        result = explore_one(expected=dish)
                    except InventoryStalled as error:
                        result = stop(str(error))
                    if result is True:
                        completed += 1
                        continue
                    rt.log(f"跳过「{dish}」：{failure_reason}")
                    show(f"跳过「{dish}」\n{failure_reason}")
                    if not back_to_catalog(rt, vision, dish, header, is_catalog):
                        return stop("未确认已返回菜谱列表，停止继续选料。")
                    skipped += 1
                rt.log(f"批量解锁完成：解锁 {completed} 道，跳过 {skipped} 道。")
            elif not reuse:
                for _ in catalog:
                    pass
            if rt.stopped:
                return False
            if not reuse and account and records:
                remaining = {name for name, waiting in records.items() if waiting} - history
                try:
                    save_names(account, archived | history)
                    save_names(pending_file, remaining)
                except OSError as error:
                    return stop(f"保存本轮菜谱记录失败（{type(error).__name__}）。")
                rt.log(f"已保存本次核对的 {len(records)} 道菜谱，仍待掌握 {len(remaining)} 道。")
            if pending_batch:
                return True
        except InventoryStalled as error:
            return stop(str(error))
        except (ValueError, OSError) as error:
            return stop(f"菜谱扫描中断（{type(error).__name__}）：{error}")

        if rt.stopped or not enter_free():
            return stop("请在自由烹饪界面启动批量解锁。")
        try:
            start = free_capture()
            if not clear_ingredients(rt, vision, free_capture, start):
                return stop("未能清空自由烹饪食材槽。")
            if verify_entry:
                return True
            rt.log(f"已记录掌握 {len(history)} 道，另有 {len(attempted)} 道已尝试，本次不重复制作。")
            stock = scan_free_inventory(rt, free_capture, inventory_category, atlas,
                                        enlarged_text, show, limit)
        except InventoryStalled as error:
            return stop(str(error))
        if not stock:
            return stop("本次未识别到可用食材，没有开始制作。")

        for dish, groups in slots.items():
            if dish not in recipes:
                continue
            for slot, group in zip(recipes[dish]["ingredients"], groups):
                tabs = inventory_tabs(slot["accepts"])
                if len(tabs) == 1:
                    for item in group:
                        item_tabs[item] = tabs
        completed = uncertain = skipped = 0
        rt.log(f"盘点完成：{len(stock)} 种可用食材。综合菜谱和本地记录，排除 {len(history | attempted)} 道。")
        # Never infer an unlearned catalog dish from missing OCR or level-locked pages.
        visible_categories = {category for _, category, _ in CATALOG_TABS}
        def eligible(name):
            return supported(name) and (
                recipes[name]["category"] not in visible_categories or records.get(name) is True
            )

        queue = batch_candidates(recipes, slots, stock, history | attempted, eligible, limit)
        if not queue:
            reason = "当前库存、品质上限和解锁记录下没有可制作的新菜谱，本次未消耗食材。"
            rt.log(reason)
            show(f"盘点完成 · 可用食材 {len(stock)} 种\n没有匹配的新菜谱 · 未消耗食材")
            rt.sleep(2)
            return True
        rt.log(f"根据现有食材匹配到 {len(queue)} 道候选菜谱，逐道核对。")
        blocked = {}
        retried = set()
        for name, initial_plan in queue:
            if rt.stopped:
                return False
            plan = initial_plan
            tool = recipes[name]["appliance"]
            if any(stock[key] < plan.count(key) or key[1] in blocked.get(tool, ()) for key in plan):
                choices = batch_candidates(recipes, slots, stock, set(recipes) - {name}, eligible,
                                           limit, blocked=blocked)
                if not choices:
                    skipped += 1
                    continue
                plan = choices[0][1]
            free_target = name
            if not enter_free():
                return stop("未返回自由烹饪，暂停后续制作。")
            rt.log(f"自由烹饪「{name}」：" + "、".join(item for _, item in plan))
            try:
                result = explore_one(plan)
            except RejectedIngredient as error:
                item = str(error)
                attempted.discard(name)
                try:
                    save_names(attempts_file, attempted)
                except OSError:
                    return stop("无法撤销被拒绝的制作记录，暂停选料。")
                blocked.setdefault(tool, set()).add(item)
                reason = f"{item}无法放入{APPLIANCES[tool]}"
                rt.log(f"「{name}」{reason}，未计为制作。")
                show(f"{name} · {reason}\n清空槽位并重新配料")
                try:
                    if not clear_ingredients(rt, vision, free_capture, free_capture()):
                        return stop("未确认食材槽已清空，暂停选料。")
                except InventoryStalled as exc:
                    return stop(str(exc))
                if name not in retried:
                    retried.add(name)
                    choices = batch_candidates(recipes, slots, stock, set(recipes) - {name},
                                               eligible, limit, blocked=blocked)
                    if choices:
                        queue.append(choices[0])
                        rt.log(f"「{name}」已重新配料，排到本轮末尾再试一次。")
                        continue
                skipped += 1
                rt.log(f"「{name}」无可用替代或已重试，继续下一道。")
                continue
            except InventoryStalled as error:
                result = stop(str(error))
            if rt.stopped:
                return False
            if not result:
                if submitted or not free_screen(rt.capture()):
                    return stop("无法确认结算或当前界面，已停止继续投料。")
                skipped += 1
                rt.log(f"跳过「{name}」：{failure_reason}")
                continue
            for key in plan:
                stock[key] -= 1
            if history_error:
                return stop("无法保存本地尝试记录，请检查目录写入权限。")
            if result == "unverified":
                rt.log(f"「{name}」已尝试，未确认新解锁，后续不重复制作。")
                uncertain += 1
                continue
            completed += 1
            history.add(name)
            attempted.discard(name)
            try:
                save_names(account, archived | history)
                save_names(attempts_file, attempted)
                save_names(pending_file, {n for n, waiting in records.items() if waiting} - history)
            except OSError:
                return stop("无法更新本地菜谱记录，暂停后续制作。")
        rt.log(f"自由烹饪结束：确认 {completed} 道，未核实 {uncertain} 道，跳过 {skipped} 道。")
        return True
