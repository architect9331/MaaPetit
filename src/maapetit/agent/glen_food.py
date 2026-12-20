"""Read individual servings in the shop's seven-column dish picker."""
from __future__ import annotations

from collections.abc import Callable, Iterator
from dataclasses import dataclass
import re

import cv2
import numpy as np

from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.glen_sell_vision import (
    GridSlot, detect_grid_slots, detect_tile_selected, is_glen_sell_screen,
    read_number, read_selected_quantity, slot_visual_signature,
)
from maapetit.agent.glen_shop import deselect_slot, is_supported_16x9_viewport, safe_click
from maapetit.agent.img_types import Frame


class Unreadable(ValueError):
    """A price, quantity or stack identity could not be verified."""


def require(condition: object, message: str) -> None:
    if not condition:
        raise Unreadable(message)


def wait_frame(rt: Runtime, ready: Callable[[Frame], bool]) -> Frame:
    frame = rt.capture()
    for _ in range(10):
        if ready(frame) or rt.stopped:
            break
        rt.sleep(.1)
        frame = rt.capture()
    return frame


def wheel(rt: Runtime, x: int, y: int, ticks: int) -> Frame:
    require(rt.scroll_in_place(x, y, dy=120 if ticks > 0 else -120, steps=abs(ticks)), "滚动失败")
    rt.sleep(.55)
    return rt.capture()


def picker_open(frame: Frame) -> bool:
    # Both dark footer buttons and the light sheet. Never click a stale Confirm.
    return all(float(frame[y:y+6, x:x+6].mean()) < 105 for x, y in ((486, 550), (837, 550))) and all(
        float(frame[y:y+6, x:x+6].mean()) > 185 for x, y in ((303, 215), (962, 448), (635, 508))
    )


@dataclass(frozen=True)
class Cell:
    x: int
    y: int
    price: int


def price_rows(rt: Runtime, frame: Frame) -> list[list[Cell]]:
    require(picker_open(frame), "未检测到逐份选择窗口")
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    gold = cv2.inRange(hsv, np.array([12, 110, 165], dtype=np.uint8), np.array([32, 255, 255], dtype=np.uint8))
    coins = sorted(
        (int(y + h // 2), int(x + w))
        for x, y, w, h, area in cv2.connectedComponentsWithStats(gold)[2]
        if 313 < x < 944 and 201 <= y <= 442 and 14 <= w <= 21 and 14 <= h <= 21 and area >= 115
    )
    rows: list[list[Cell]] = []
    for y, right in coins:
        # The coin and the number are centered together, so the offset depends on digit count.
        dark = frame[y-8:y+9, right+1:right+49, 2] < 155
        cols = np.flatnonzero(dark.any(axis=0))
        if len(cols) < 3 or cols[0] > 6:
            continue
        width = int(cols[-1]) + 5
        price, _ = read_number(rt.context, frame, roi=(right+1, y-11, width, 22), min_score=.82)
        if not price:
            crop = frame[y-10:y+11, right+1:right+width+1]
            price, _ = read_number(rt.context, cv2.resize(crop, None, fx=3, fy=3), min_score=.65)
        require(price, "单价识别失败")
        if not rows or y - rows[-1][0].y > 6:
            rows.append([])
        rows[-1].append(Cell(right - 10 + width // 2, y, int(price or 0)))
    for row in rows:
        row.sort(key=lambda cell: cell.x)
        require(len(row) <= 7 and all(abs(c.x - (365 + i*91.5)) < 12 for i, c in enumerate(row)), "逐份价格缺列")
    require(rows, "未找到单价")
    return rows


def servings(rt: Runtime, frame: Frame, count: int, total: int,
             keep: set[int] | None = None, expected: list[int] | None = None) -> list[int]:
    prices: list[int] = []
    # Three wheel ticks advance almost exactly two rows. At the lower stop the
    # final page overlaps. Anchor that page by the known stack size, not its text.
    while True:
        rows = price_rows(rt, frame)
        remaining = count - len(prices)
        if remaining <= 14:
            rows = rows[-((remaining + 6) // 7):]
        else:
            require(len(rows) == 2 and all(len(row) == 7 for row in rows), "逐份列表页不完整")
        for row in rows:
            for cell in row:
                index = len(prices)
                if expected is not None:
                    require(index < len(expected) and expected[index] == cell.price, "单价已变化")
                if keep and index in keep:
                    require(picker_open(rt.capture()), "逐份选择已关闭")
                    require(safe_click(rt, cell.x, cell.y - 49, post_delay=.13), "取消勾选失败")
                prices.append(cell.price)
        if len(prices) >= count or remaining <= 14:
            break
        frame = wheel(rt, 641, 329, -3)
    require(len(prices) == count and sum(prices) == total, "逐份数量或总价不符")
    return prices


def normalize(name: str) -> str:
    return re.sub(r"[\W_]", "", name.casefold())



def filter_food(rt: Runtime) -> None:
    frame = rt.capture()
    require(is_supported_16x9_viewport(rt)[0] and is_glen_sell_screen(rt, frame), "请在 16:9 格连商店出售界面开始")
    empty = "".join(h.text for h in rt.ocr(frame=frame, roi=(635, 600, 220, 100)))
    require(re.search("选择出售物品|選擇出售物品|selectitems", normalize(empty)) and not re.search(r"\d", empty),
            "请先清空待售列表")
    require(safe_click(rt, 1220, 215, post_delay=.55), "切换消耗品失败")
    require(safe_click(rt, 948, 680, post_delay=.55), "打开筛选失败")
    frame = wheel(rt, 945, 520, -5)
    hits = rt.ocr(frame=frame, roi=(840, 350, 214, 308))
    food = next((h for h in hits if normalize(h.text) in {"food", "食物", "食品", "料理", "美食"}), None)
    require(food is not None, "未找到食物筛选")
    if food:
        require(safe_click(rt, 948, food.box[1] + food.box[3] // 2, post_delay=.65), "筛选失败")
    frame = wheel(rt, 1035, 350, 10)
    require(is_glen_sell_screen(rt, frame), "商店界面已变化")


def grid_rows(frame: Frame) -> list[list[GridSlot]]:
    rows: dict[int, list[GridSlot]] = {}
    for s in detect_grid_slots(frame):
        rows.setdefault(s.row, []).append(s)
    return [row for row in rows.values() if min(s.cy for s in row) >= 78 and max(s.cy for s in row) <= 610]


def overlap(before: Frame, after: Frame, rows: list[list[GridSlot]], new: list[list[GridSlot]]) -> int:
    # Match only the preceding page's suffix. The same dish can occupy several stacks.
    candidates = []
    for n in range(1, min(len(rows), len(new)) + 1):
        errors = []
        for left, right in zip(rows[-n:], new[:n]):
            if len(left) != len(right):
                break
            for a, b in zip(left, right):
                errors.append(float(np.abs(slot_visual_signature(before, a) - slot_visual_signature(after, b)).mean()))
        else:
            candidates.append((float(np.mean(errors)), n))
    require(candidates and min(candidates)[0] < 30, "背包翻页未能对齐")
    return min(candidates)[1]


def grid(rt: Runtime) -> Iterator[tuple[int, GridSlot]]:
    frame = rt.capture()
    rows = grid_rows(frame)
    skip = index = 0
    for _ in range(30):
        for row in rows[skip:]:
            for slot in row:
                yield index, slot
                index += 1
        if not rows or len(rows[-1]) < 4:
            return
        before = rt.capture()
        frame = wheel(rt, 1035, 350, -5)
        new = grid_rows(frame)
        skip = overlap(before, frame, rows, new)
        if skip == len(rows) == len(new):
            return
        rows = new
    raise Unreadable("背包滚动次数超限")


def amount(rt: Runtime, frame: Frame) -> int:
    # Price badge moves with the slider when selecting part of a stack.
    gold = cv2.inRange(cv2.cvtColor(frame[389:428, 600:865], cv2.COLOR_BGR2HSV),
                       np.array([15, 110, 150], dtype=np.uint8), np.array([32, 255, 255], dtype=np.uint8))
    for x, y, w, h, _ in cv2.connectedComponentsWithStats(gold)[2]:
        if w >= 44 and 22 <= h <= 35:
            roi = (int(x)+625, int(y)+389, int(w)-24, int(h))
            value, _ = read_number(rt.context, frame, roi=roi, min_score=.8)
            if value:
                return value
    raise Unreadable("未读到售价")


@dataclass(frozen=True)
class Dish:
    slot: int
    name: str
    stamina: int
    buff: bool
    perfect: bool
    prices: list[int]


def badges(frame: Frame, slot: GridSlot) -> tuple[bool, bool]:
    x, y = slot.cx, slot.cy
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    buff = cv2.inRange(hsv[y-31:y-10, x-31:x-10], np.array([33, 85, 125], dtype=np.uint8), np.array([85, 255, 255], dtype=np.uint8))
    perfect = cv2.inRange(frame[y+10:y+30, x-30:x-10], np.array([150, 215, 242], dtype=np.uint8), np.array([230, 255, 255], dtype=np.uint8))
    return cv2.countNonZero(buff) > 80, cv2.countNonZero(perfect) > 58


def inspect(rt: Runtime, index: int, slot: GridSlot, names: dict[str, str],
            target: tuple[Dish, set[int]] | None = None) -> Dish | None:
    before = rt.capture()
    require(not detect_tile_selected(before, slot.cx, slot.cy), "发现已勾选物品")
    buff, perfect = badges(before, slot)
    require(safe_click(rt, slot.cx, slot.cy, post_delay=.55), "选中失败")
    frame = wait_frame(rt, lambda img: detect_tile_selected(img, slot.cx, slot.cy))
    if not detect_tile_selected(frame, slot.cx, slot.cy):
        raise Unreadable("无法确认选中状态")
    retain = False
    try:
        hits = sorted(rt.ocr(frame=frame, roi=(550, 187, 322, 140)), key=lambda hit: hit.box[1])
        label = "".join(h.text for h in hits if h.box[1] < 244)
        name = names.get(normalize(label))
        if not name:
            return None
        energy = re.search(r"(?:strength|体力|體力|力气|力氣)\s*[+＋]?\s*(\d+)",
                           " ".join(h.text for h in hits), re.I)
        require(energy, f"{label} 未读到体力")
        stamina = int(energy[1]) if energy else 0
        count = read_selected_quantity(rt, frame, slot)
        if not count or count > 99 or not stamina:
            raise Unreadable(f"{label} 数量或体力异常")
        total = amount(rt, frame)
        keep: set[int] = set()
        expected = None
        if target:
            old, keep = target
            require((name, stamina, buff, perfect, count, total) ==
                    (old.name, old.stamina, old.buff, old.perfect, len(old.prices), sum(old.prices)),
                    "库存属性或价格已变化")
            expected = old.prices
        prices = [total]
        if count > 1:
            require(safe_click(rt, 829, 531, post_delay=.58), "打开逐份选择失败")
            popup = wait_frame(rt, picker_open)
            require(picker_open(popup), "未打开逐份选择")
            confirm = False
            try:
                prices = servings(rt, popup, count, total, keep, expected)
                confirm = bool(keep)
            finally:
                if not rt.stopped and picker_open(rt.capture()):
                    require(safe_click(rt, 753 if confirm else 521, 544, post_delay=.52), "关闭逐份选择失败")
            frame = wait_frame(rt, lambda img: not picker_open(img))
            require(not picker_open(frame), "逐份选择未关闭")
        if target:
            require(read_selected_quantity(rt, frame, slot) == count - len(keep) and
                    amount(rt, frame) == sum(p for i, p in enumerate(prices) if i not in keep),
                    "勾选数量或售价与方案不符")
            retain = True
        return Dish(index, name, stamina, buff, perfect, prices)
    finally:
        if not retain and not rt.stopped:
            current = wait_frame(rt, lambda img: not picker_open(img) and detect_tile_selected(img, slot.cx, slot.cy))
            if picker_open(current) or not detect_tile_selected(current, slot.cx, slot.cy) or not deselect_slot(rt, slot):
                raise Unreadable("无法确认已取消勾选，请检查商店待售列表")

