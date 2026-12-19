"""L2 for the stove's recipe list (菜谱目录): tabs, recipe cards, the selected dish and scrolling.

Card geometry, the scroll thumb and the level padlocks reuse the stable edition's detectors in
``recipe_explore`` (#401/#812/#822), which work on the 1280x720 capture with its residual
squeeze. This module adds what a full recipe scan needs on top: each card's proficiency from
its bottom row, the tab header's ``unlocked/total`` count and the cooking level.
"""

from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass
from pathlib import Path
import re
import unicodedata
from typing import Any, cast

import cv2
import numpy as np

from maapetit.agent.action.recipe_explore import (
    _dimmed_catalog_cards,
    card_selected,
    catalog_cards,
    catalog_moved,
    catalog_overlap,
    catalog_thumb,
    locked_rows,
)
from maapetit.agent.action.recipe_hint import dish_title_roi, recipe_key
from maapetit.agent.game_view import hud_x
from maapetit.agent.img_types import Frame
from maapetit.agent.next.l1 import BasicOps, Observation
from maapetit.agent.next.l1.ops import text_key
from maapetit.paths import app_root
from maapetit.agent.task_control import TaskStopped

from .cooking_inventory import CATALOG_ROI, CookingInventoryVision, DetectionFailed

# (label, record category, x to click while the previous tab is open, header label x while open)
CATALOG_TABS = (
    ("简单", "simple", 80, 108),
    ("招牌", "signature", 282, 163),
    ("宴客", "banquet", 336, 218),
    ("秘制", "secret", 390, 273),
)
TAB_Y = 50
CARD_ROW_PITCH = 154  # from one row of recipe cards to the next
CARD_BELOW_CENTER = 78  # a card reaches this far below its centre
LIST_BOTTOM_MARGIN = 62  # the list ends this far above the bottom edge
LABEL_ROI = (0, 33, 62, 24)  # x comes from the tab
COUNT_ROI = (0, 55, 62, 18)
LEVEL_ROI = (994, 29, 36, 26)  # the number in the Lv badge, top right
TITLE_ROI = (450, 173, 230, 51)  # the selected dish's name on the centre panel
THUMB_TOP, THUMB_BOTTOM = 94, 651
PENDING = "pending"  # 待掌握: known recipe that was never cooked
DISH_ATLAS = app_root() / "resource" / "data" / "cuisine_dish_icons.npz"
DISH_CROP = 46  # half the square around a card's centre that holds its picture
DISH_SIZES = (54, 60, 65, 71)  # the picture's size on a 1280x720 card, a little either way
# A card counts as read from its picture when it matches this well and clearly beats the
# runner-up; on the recorded catalog the correct dish led by 0.16 or more, faded 待掌握 art included.
DISH_MIN_SCORE = 0.5
DISH_MIN_MARGIN = 0.13


@dataclass(frozen=True)
class CatalogCard:
    center: tuple[int, int]
    tier: int | str | None  # 1 入门, 2 掌握, 3 熟练, 4 完美, "pending" 待掌握, None unclear
    dimmed: bool  # mastered but short of ingredients


@dataclass(frozen=True)
class CatalogPage:
    cards: tuple[CatalogCard, ...]
    padlocks: int  # level-locked cards in view
    thumb: tuple[int, int] | None


def _hat_blobs(mask: np.ndarray[Any, np.dtype[np.bool_]]) -> int:
    count, _, stats, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8))
    return sum(1 for i in range(1, count)
               if stats[i, 4] >= 30 and 8 <= stats[i, 2] <= 20 and 6 <= stats[i, 3] <= 20 and stats[i, 0] > 0)


def card_tier(frame: Frame, center: tuple[int, int], scales: tuple[float, float] = (1.0, 1.0)) -> int | str | None:
    """Proficiency from the card's bottom row: the 待掌握 ribbon, the 完美 badge, or 1-3 chef hats."""
    sx, sy = scales
    cx, cy = center
    row = frame[cy + round(50 * sy):cy + round(72 * sy), cx - round(50 * sx):cx + round(50 * sx)]
    if row.shape[:2] != (22, 100):
        if not row.size:
            return None
        row = cv2.resize(row, (100, 22), interpolation=cv2.INTER_AREA)
    b, g, r = (row[..., i].astype(np.int16) for i in range(3))
    teal = int(np.count_nonzero((b > 125) & (b < 205) & (g > 130) & (g < 195) & (r > 45) & (r < 110)))
    if teal > 500:
        return PENDING
    gold = int(np.count_nonzero((r > 190) & (g > 130) & (g < 205) & (b < 120)))
    if gold > 300:
        return 4
    hats = _hat_blobs((g > 225) & (r > 225) & (b > 190))
    if not hats:  # a dimmed card greys its hats too
        gray = cv2.cvtColor(row, cv2.COLOR_BGR2GRAY).astype(np.int16)
        hats = _hat_blobs(gray > np.median(gray) + 18)
    return hats if 1 <= hats <= 3 else None


def parse_count(text: str) -> tuple[int, int] | None:
    """``"16/43"`` → (16, 43). NFKC turns a full-width slash into ``/``."""
    parts = re.sub(r"\s", "", unicodedata.normalize("NFKC", text)).split("/")
    if len(parts) == 2 and all(part.isdecimal() for part in parts):
        unlocked, total = int(parts[0]), int(parts[1])
        if 0 <= unlocked <= total <= 200:
            return unlocked, total
    return None


@dataclass(frozen=True)
class DishGuess:
    """The dish a card's picture matches best, how well, and by how much over the runner-up."""

    name: str | None
    score: float
    margin: float

    @property
    def confident(self) -> bool:
        return self.name is not None and self.score >= DISH_MIN_SCORE and self.margin >= DISH_MIN_MARGIN


class DishAtlas:
    """The wiki's dish pictures (``resource/data/cuisine_dish_icons.npz``), matched against a
    card's art. A card shows the same picture whatever the language, so this works for every
    client; the proficiency row under it is left out, and the 待掌握 cards' faded art still matches."""

    def __init__(self, path: Path = DISH_ATLAS):
        with np.load(path, allow_pickle=False) as data:
            self._icons = {str(name): icon for name, icon in zip(data["names"], data["icons"])}
        self._scaled: dict[tuple[str, float, float], list[tuple[Frame, Frame]]] = {}

    @classmethod
    def load(cls, path: Path = DISH_ATLAS) -> "DishAtlas | None":
        try:
            return cls(path)
        except (OSError, ValueError, KeyError):
            return None

    def __contains__(self, name: str) -> bool:
        return name in self._icons

    def _templates(self, name: str, scales: tuple[float, float]) -> list[tuple[Frame, Frame]]:
        sx, sy = scales
        key = (name, round(sx, 3), round(sy, 3))
        cached = self._scaled.get(key)
        if cached is None:
            icon = self._icons[name]
            cached = []
            for size in DISH_SIZES:
                w, h = max(8, round(size * sx)), max(8, round(size * sy))
                small = cv2.resize(icon, (w, h), interpolation=cv2.INTER_AREA)
                cached.append((np.ascontiguousarray(small[..., :3]), ((small[..., 3] > 128) * 255).astype(np.uint8)))
            self._scaled[key] = cached
        return cached

    def guess(self, frame: Frame, center: tuple[int, int], names: Collection[str],
              scales: tuple[float, float] = (1.0, 1.0)) -> DishGuess:
        sx, sy = scales
        cx, cy = center
        rx, ry = round(DISH_CROP * sx), round(DISH_CROP * sy)
        crop = frame[max(0, cy - ry):cy + ry, max(0, cx - rx):cx + rx]
        scores: list[tuple[float, str]] = []
        for name in names:
            if name not in self._icons:
                continue
            best = -1.0
            for template, mask in self._templates(name, scales):
                if template.shape[0] > crop.shape[0] or template.shape[1] > crop.shape[1]:
                    continue
                result = cv2.matchTemplate(crop, template, cv2.TM_CCOEFF_NORMED, mask=mask)
                result[~np.isfinite(result)] = -1.0
                best = max(best, float(result.max()))
            scores.append((best, name))
        if not scores:
            return DishGuess(None, 0.0, 0.0)
        scores.sort(reverse=True)
        runner_up = scores[1][0] if len(scores) > 1 else 0.0
        return DishGuess(scores[0][1], scores[0][0], scores[0][0] - runner_up)


class CookingCatalogVision:
    """L2 for the recipe list. Holds only an L1 ``BasicOps``."""

    def __init__(self, ops: BasicOps, dishes: DishAtlas | None = None):
        self._ops = ops
        self._dishes = dishes

    # ── passthroughs for the layer above ────────────────────────────────
    @property
    def stopped(self) -> bool:
        return self._ops.stopped

    def observe(self) -> Observation:
        return self._ops.observe()

    def wait(self, seconds: float) -> None:
        self._ops.wait(seconds)

    def log(self, text: str) -> None:
        self._ops.log(text)

    # ── detections ──────────────────────────────────────────────────────
    def _read(self, observation: Observation, roi: tuple[int, int, int, int], *, zoom: float = 2.0) -> list[str]:
        return [hit.text for hit in self._ops.read(observation.frame, roi, zoom=zoom)]

    def is_catalog(self, observation: Observation) -> bool:
        sx, sy = observation.scales
        x, y, w, h = CATALOG_ROI
        roi = (hud_x(x, sx), round(y * sy), round(w * sx), round(h * sy))
        return any("烹饪能力" in text_key(text) for text in self._read(observation, roi, zoom=1.0))

    def cooking_level(self, observation: Observation) -> int | None:
        sx, sy = observation.scales
        x, y, w, h = LEVEL_ROI
        roi = (hud_x(x, sx), round(y * sy), round(w * sx), round(h * sy))
        for text in self._read(observation, roi, zoom=3.0):
            digits = text_key(text)
            if digits.isdecimal() and 1 <= int(digits) <= 99:
                return int(digits)
        return None

    def tab_header(self, observation: Observation, index: int) -> tuple[bool, tuple[int, int] | None]:
        """Whether tab ``index`` is open, and its ``unlocked/total`` when shown (秘制 shows none)."""
        label, _, _, label_x = CATALOG_TABS[index]
        sx, sy = observation.scales

        def roi(base: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
            _, y, w, h = base
            return round(label_x * sx), round(y * sy), round(w * sx), round(h * sy)

        is_open = any(label in text_key(text) for text in self._read(observation, roi(LABEL_ROI)))
        counts = next(filter(None, map(parse_count, self._read(observation, roi(COUNT_ROI)))), None)
        return is_open, counts

    def thumb(self, observation: Observation) -> tuple[int, int] | None:
        """The list's scroll thumb (top, bottom) in reference y, or None when none shows."""
        return cast(tuple[int, int] | None, catalog_thumb(observation.frame, observation.scales))

    def page(self, observation: Observation) -> CatalogPage:
        frame, scales = observation.frame, observation.scales
        bright = catalog_cards(frame, scales, include_dimmed=False)
        cards = [CatalogCard((cx, cy), card_tier(frame, (cx, cy), scales), False) for cx, cy, _ in bright]
        cards += [CatalogCard((cx, cy), card_tier(frame, (cx, cy), scales), True)
                  for cx, cy in _dimmed_catalog_cards(frame, scales, bright)]
        cards.sort(key=lambda card: (card.center[1] // 15, card.center[0]))
        return CatalogPage(tuple(cards), len(locked_rows(frame, scales)), catalog_thumb(frame, scales))

    def identify(self, observation: Observation, card: CatalogCard, names: Collection[str]) -> DishGuess:
        """Which of ``names`` the card shows, from its picture alone (no click)."""
        if self._dishes is None:
            return DishGuess(None, 0.0, 0.0)
        return self._dishes.guess(observation.frame, card.center, names, observation.scales)

    def selected_name(self, observation: Observation, names: Collection[str]) -> str | None:
        """The dish named on the centre panel, if it is one of ``names``."""
        sx, sy = observation.scales
        roi = dish_title_roi(TITLE_ROI, sx, sy)
        for zoom in (1.0, 2.0):
            for text in self._read(observation, roi, zoom=zoom):
                name = recipe_key(text)
                if name in names:
                    return name
        return None

    def overlap(self, observation: Observation, page: CatalogPage, previous: dict[tuple[int, int], tuple[str, bool]],
                anchor: tuple[int, int, str] | None, prior_thumb: tuple[int, int] | None,
                names: Collection[str]) -> tuple[dict[tuple[int, int], tuple[str, bool]], str]:
        """Cards already read on the page before, from the kept selection or the thumb's travel
        (``recipe_explore.catalog_overlap``); never from icon similarity."""
        cards = [(card.center[0], card.center[1], card.tier == PENDING) for card in page.cards]
        scales = observation.scales

        def selected(frame: Frame) -> str | None:
            return self.selected_name(Observation(frame, scales), names)

        known, source = catalog_overlap(observation.frame, cards, previous, anchor, selected, scales, prior_thumb)
        return dict(cast(dict[tuple[int, int], tuple[str, bool]], known)), str(source)

    # ── commands and closed-loop actions ───────────────────────────────
    def open_tab(self, index: int) -> Observation:
        """Click a tab icon until its label shows in the header."""
        label, _, click_x, _ = CATALOG_TABS[index]
        observation = self._ops.observe()
        for _ in range(3):
            if self._ops.stopped:
                raise TaskStopped("任务已停止")
            if self.tab_header(observation, index)[0]:
                return observation
            sx, sy = observation.scales
            self._ops.click(round(click_x * sx), round(TAB_Y * sy), post_delay=0.6)
            observation = self._ops.observe()
        if self.tab_header(observation, index)[0]:
            return observation
        raise DetectionFailed(f"没能切换到「{label}」分类。")

    def settle(self, observation: Observation) -> Observation:
        """Wait for inertial scrolling to stop (``recipe_explore.settled_catalog``)."""
        before = self.page(observation)
        for _ in range(5):
            if self._ops.stopped:
                raise TaskStopped("任务已停止")
            self._ops.wait(0.1)
            fresh = self._ops.observe()
            after = self.page(fresh)
            if [c.center for c in after.cards] == [c.center for c in before.cards] and after.thumb == before.thumb:
                return fresh
            observation, before = fresh, after
        return observation

    def select(self, observation: Observation, card: CatalogCard) -> Observation | None:
        """Click a card and confirm its selection border."""
        x, y = card.center
        for _ in range(2):
            if self._ops.stopped:
                raise TaskStopped("任务已停止")
            if self._ops.click(x, y, post_delay=0.32).not_sent:
                return None
            for check in range(2):
                if check:
                    self._ops.wait(0.18)
                current = self._ops.observe()
                if card_selected(current.frame, x, y, current.scales):
                    return current
        return None

    def end_visible(self, page: CatalogPage, scales: tuple[float, float]) -> bool:
        """Positive evidence that a list with no thumb ends on this page: below its last row of
        cards there is room for a whole row, and it is empty (the Secret tab with few recipes)."""
        if page.thumb is not None or not page.cards or page.padlocks:
            return False
        lowest = max(card.center[1] for card in page.cards)
        return lowest + round((CARD_ROW_PITCH + CARD_BELOW_CENTER) * scales[1]) <= 720 - round(LIST_BOTTOM_MARGIN * scales[1])

    def scroll(self, observation: Observation, *, upward: bool = False) -> Observation | None:
        """Move the list one page and return the new observation.

        None means the end (the top when ``upward``) of the list in ``observation``: its thumb
        is at that end of the track, or it has no thumb and a drag that went out did not move
        it (a short list: nothing more to see, though its end was not seen). A list whose
        thumb is short of the end and that no attempt moved raises ``DetectionFailed``: that
        is not the end. Ask ``thumb(observation)`` to tell the two kinds of None apart.
        """
        thumb = catalog_thumb(observation.frame, observation.scales)
        if thumb and (thumb[0] <= THUMB_TOP if upward else thumb[1] >= THUMB_BOTTOM):
            return None
        start, end = (180, 562) if upward else (535, 260)
        attempts = (
            ("拖动列表", lambda: self._ops.drag(observation.panel_point(163, start), observation.panel_point(163, end),
                                            duration_ms=310, end_hold_ms=120)),
            ("前台滚轮", lambda: self._ops.native_wheel(*observation.panel_point(230, 375), delta=480 if upward else -480)),
        )
        tried = []
        for method, move in attempts:
            if self._ops.stopped:
                raise TaskStopped("任务已停止")  # a stop is not the end of the list
            command = move()
            if command.not_sent:
                tried.append(f"{method}没有发出")
                continue
            # Sent or uncertain: the screen says whether the list moved. If it did not, the next
            # way is safe to try, since it is checked the same way.
            current = self._ops.observe()
            moved = catalog_moved(observation.frame, current.frame, not upward, current.scales)
            if not moved and command.uncertain:
                # A drag refused midway can still be moving the list: look once more first.
                self._ops.wait(0.2)
                current = self._ops.observe()
                moved = catalog_moved(observation.frame, current.frame, not upward, current.scales)
            if moved:
                return current
            if thumb is None and command.sent:
                return None  # a short list without a thumb: nothing more to see
            tried.append(f"{method}没有滚动" + ("" if command.sent else "（输入没有确认发出）"))
        if thumb is None:
            return None
        direction = "向上" if upward else "向下"
        raise DetectionFailed(f"菜谱列表{direction}翻不动（滑块 {thumb[0]}–{thumb[1]}，{'、'.join(tried)}），"
                              "没有读完。请保持游戏在前台。")
