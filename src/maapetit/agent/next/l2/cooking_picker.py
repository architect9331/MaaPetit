"""L2 for choosing what goes into one ingredient slot of the selected dish (recorded 2026-12-18).

Clicking a slot on the right of the cooking screen opens the picker: the title reads
``需放入<类>`` and the left list shows every ingredient, the ones the slot does not accept
greyed out. A stack in use carries an orange ``N −`` badge (``−`` takes one unit back out);
clicking a stack puts one unit into the active slot and opens a small bar under its card,
``− n +``, with the slot's count in a yellow bubble. Each slot shows ``placed/portions``
under its icon, and the arrow at the top right goes back to the cooking screen.

Swapping a slot, as players do it: take the game's units out with the badge ``−`` (the
badge counts every slot's use of that stack), click the wanted stack, then ``+`` up to the
batch. The same ingredient has one stack per star level and quality; the stars sit at the
stack's upper left. The real cursor stays where it last clicked and can hide that badge.

The list itself is the free-cooking list, so cells, rings and the minus badge reuse the
inventory detectors (``cooking_inventory``, ``recipe_vision.minus_centers``).
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from pathlib import Path
import unicodedata

import cv2
import numpy as np

from maapetit.agent.game_view import hud_x
from maapetit.agent.img_types import Frame
from maapetit.agent.next.l1 import BasicOps, Command, Observation
from maapetit.agent.next.l1.ops import text_key
from maapetit.agent.recipe_inventory import INVENTORY_TABS
from maapetit.agent.recipe_vision import IngredientAtlas, minus_centers, stack_stars

from .cooking_inventory import (
    LIST_AREA,
    CookingInventoryVision,
    DetectionFailed,
    cell_centers,
    identify,
)

TITLE_ROI = (100, 26, 260, 40)  # 需放入<类>, top left
TITLE_WORD = "需放入"
BACK_HUD = (1222, 40)  # the arrow at the top right
SLOT_ICON_SIZES = (44, 50, 56)
SLOT_ICON_CROP = 36  # half the square around a slot's centre that holds its icon
SLOT_COUNT_BOX = (-8, 14, 52, 22)  # "placed/portions" under a slot icon, from its centre
EMPTY_SLOT_RADIUS = 25  # an empty slot is a dark disc with the category's outline and no count
EMPTY_SLOT_DARK = 0.5
BADGE_TO_CELL = (-13, 24)  # a stack's centre from its minus badge
POPUP_AREA = (520, 90, 760, 700)  # where the "− n +" bar opens, right of the list
POPUP_SPAN = 221  # from its "−" to its "+"
STEP_DELAY = 0.18


@dataclass(frozen=True)
class SlotIcon:
    name: str | None
    score: float
    margin: float

    @property
    def sure(self) -> bool:
        return self.name is not None and self.score >= 0.55 and self.margin >= 0.08


@dataclass(frozen=True)
class ListCell:
    name: str | None
    rank: int  # background colour: 0 white, 1 blue, 2 purple, 3 gold
    center: tuple[int, int]  # frame coordinates
    stars: int = 0
    count: int | None = None  # units owned, the number at the lower right (read when asked)


@dataclass(frozen=True)
class PopupBar:
    minus: tuple[int, int]
    plus: tuple[int, int]
    count: int | None


def _bubble_count(ops: BasicOps, frame: Frame, box: tuple[int, int, int, int]) -> int | None:
    """The number in a yellow bubble inside ``box`` (x0, y0, x1, y1)."""
    x0, y0, x1, y1 = box
    band = frame[max(0, y0):y1, max(0, x0):x1]
    if band.size == 0:
        return None
    hsv = cv2.cvtColor(band, cv2.COLOR_BGR2HSV)
    yellow = ((hsv[..., 0] >= 15) & (hsv[..., 0] <= 35) & (hsv[..., 1] >= 90) & (hsv[..., 2] >= 170)).astype(np.uint8)
    count, _, stats, _ = cv2.connectedComponentsWithStats(yellow)
    for index in sorted(range(1, count), key=lambda i: -stats[i, cv2.CC_STAT_AREA])[:2]:
        bx, by, bw, bh, area = (int(v) for v in stats[index])
        if area < 100 or bw > 90 or bh > 60:
            continue
        for roi in ((x0 + bx + 6, y0 + by + 2, max(8, bw - 12), max(8, bh - 9)),
                    (x0 + bx - 4, y0 + by - 2, bw + 8, bh + 4)):
            for hit in ops.read(frame, roi, zoom=2.0, min_score=0.3):
                digits = "".join(ch for ch in unicodedata.normalize("NFKC", hit.text) if ch.isdecimal())
                if digits and 1 <= int(digits) <= 99:
                    return int(digits)
    return None


class IngredientPicker:
    """L2 for one slot's picker. Holds only an L1 ``BasicOps`` and the ingredient pictures."""

    def __init__(self, ops: BasicOps, inventory: CookingInventoryVision, icons_path: Path):
        self._ops = ops
        self._inventory = inventory
        self._atlas = IngredientAtlas(icons_path)
        with np.load(icons_path, allow_pickle=False) as data:
            self._icons = {str(name): icon for name, icon in zip(data["names"], data["icons"])}
        self._scaled: dict[tuple[str, float, float], list[tuple[Frame, Frame]]] = {}

    # ── detections ──────────────────────────────────────────────────────
    def is_open(self, observation: Observation) -> bool:
        sx, sy = observation.scales
        x, y, w, h = TITLE_ROI
        roi = (round(x * sx), round(y * sy), round(w * sx), round(h * sy))
        return any(TITLE_WORD in text_key(hit.text) for hit in self._ops.read(observation.frame, roi, min_score=0.5))

    def _templates(self, name: str, scales: tuple[float, float]) -> list[tuple[Frame, Frame]]:
        sx, sy = scales
        key = (name, round(sx, 3), round(sy, 3))
        if key not in self._scaled:
            icon = self._icons[name]
            pairs = []
            for size in SLOT_ICON_SIZES:
                small = cv2.resize(icon, (max(8, round(size * sx)), max(8, round(size * sy))), interpolation=cv2.INTER_AREA)
                pairs.append((np.ascontiguousarray(small[..., :3]), ((small[..., 3] > 128) * 255).astype(np.uint8)))
            self._scaled[key] = pairs
        return self._scaled[key]

    def slot_icon(self, observation: Observation, center: tuple[int, int], candidates: Collection[str]) -> SlotIcon:
        """Which of ``candidates`` the slot (or the list stack) at ``center`` shows, from its icon.

        A masked match of the whole icon: it also names a stack whose badge covers a corner of
        the icon, which the list reader (``identify``) leaves unnamed."""
        sx, sy = observation.scales
        cx, cy = center
        rx, ry = round(SLOT_ICON_CROP * sx), round(SLOT_ICON_CROP * sy)
        crop = observation.frame[max(0, cy - ry):cy + ry, max(0, cx - rx):cx + rx]
        scores = []
        for name in candidates:
            if name not in self._icons:
                continue
            best = -1.0
            for template, mask in self._templates(name, observation.scales):
                if template.shape[0] > crop.shape[0] or template.shape[1] > crop.shape[1]:
                    continue
                result = cv2.matchTemplate(crop, template, cv2.TM_CCOEFF_NORMED, mask=mask)
                result[~np.isfinite(result)] = -1.0
                best = max(best, float(result.max()))
            scores.append((best, name))
        if not scores:
            return SlotIcon(None, 0.0, 0.0)
        scores.sort(reverse=True)
        runner_up = scores[1][0] if len(scores) > 1 else 0.0
        return SlotIcon(scores[0][1], scores[0][0], scores[0][0] - runner_up)

    def slot_counts(self, observation: Observation, center: tuple[int, int]) -> tuple[int, int] | None:
        """``placed/portions`` under a slot's icon."""
        dx, dy, w, h = SLOT_COUNT_BOX
        roi = (center[0] + dx, center[1] + dy, w, h)
        for hit in self._ops.read(observation.frame, roi, zoom=2.0, min_score=0.3):
            text = unicodedata.normalize("NFKC", hit.text).replace(" ", "")
            parts = text.split("/")
            if len(parts) == 2 and all(part.isdecimal() for part in parts):
                return int(parts[0]), int(parts[1])
        return None

    def slot_empty(self, observation: Observation, center: tuple[int, int]) -> bool:
        """The slot holds nothing: its disc is dark (only the category outline) and has no count."""
        sx, sy = observation.scales
        rx, ry = round(EMPTY_SLOT_RADIUS * sx), round(EMPTY_SLOT_RADIUS * sy)
        cx, cy = center
        disc = observation.frame[max(0, cy - ry):cy + ry, max(0, cx - rx):cx + rx]
        if disc.size == 0:
            return False
        value = cv2.cvtColor(disc, cv2.COLOR_BGR2HSV)[..., 2]
        return float((value < 80).mean()) >= EMPTY_SLOT_DARK

    def cells(self, observation: Observation, names: Collection[str],
              candidates: Collection[str] = (), *, counts: bool = False) -> list[ListCell]:
        """Stacks in view, named only when they are one of ``names`` (cheaper than a full read).

        A stack in use carries a badge over its icon; such a stack is named by matching it
        against ``candidates`` (the names the slot accepts) instead."""
        panel = observation.panel()
        badged = [stack for _, stack in self.badges(observation)] if candidates else []
        found = []
        for rank, center, clipped in cell_centers(panel):
            if clipped:
                continue
            name = identify(panel, self._atlas, center, rank)
            point = observation.panel_point(*center)
            if name is None and any(abs(point[0] - x) <= 14 and abs(point[1] - y) <= 14 for x, y in badged):
                guess = self.slot_icon(observation, point, candidates)
                name = guess.name if guess.score >= 0.6 and guess.margin >= 0.04 else None
            if name not in names:
                found.append(ListCell(None, rank, observation.panel_point(*center)))
                continue
            count = self._inventory.count_at(panel, center, observation.scales[0]) if counts else None
            found.append(ListCell(name, rank, observation.panel_point(*center), stack_stars(panel, center), count))
        return found

    def badges(self, observation: Observation) -> list[tuple[tuple[int, int], tuple[int, int]]]:
        """(minus button, its stack's centre) for every stack in use, in frame coordinates."""
        panel = observation.panel()
        left, top, right, bottom = LIST_AREA
        found = []
        for x, y in minus_centers(panel[top:bottom, left + 20:right + 1]):
            px, py = left + 20 + x, top + y
            found.append((observation.panel_point(px, py),
                          observation.panel_point(px + BADGE_TO_CELL[0], py + BADGE_TO_CELL[1])))
        return found

    def popup(self, observation: Observation) -> PopupBar | None:
        """The ``− n +`` bar of the stack just clicked: its "+" is a white cross on a dark disc."""
        frame = observation.frame
        sx, sy = observation.scales
        x0, y0, x1, y1 = POPUP_AREA
        x0, x1 = round(x0 * sx), round(x1 * sx)
        y0, y1 = round(360 + (y0 - 360) * sy), round(360 + (y1 - 360) * sy)
        area = frame[y0:y1, x0:x1]
        if area.size == 0:
            return None
        hsv = cv2.cvtColor(area, cv2.COLOR_BGR2HSV)
        white = ((hsv[..., 1] <= 60) & (hsv[..., 2] >= 225)).astype(np.uint8)
        count, _, stats, centroids = cv2.connectedComponentsWithStats(white)
        for index in range(1, count):
            bx, by, bw, bh, area_px = (int(v) for v in stats[index])
            if not (12 <= bw <= 26 and 12 <= bh <= 26 and abs(bw - bh) <= 5):
                continue
            fill = area_px / float(bw * bh)
            if not 0.3 <= fill <= 0.62:
                continue
            # A cross: its centre row and column are bright, its corners are not.
            patch = white[by:by + bh, bx:bx + bw]
            if patch[bh // 2, :].mean() < 0.7 or patch[:, bw // 2].mean() < 0.7 or patch[:3, :3].mean() > 0.3:
                continue
            px, py = x0 + int(centroids[index][0]), y0 + int(centroids[index][1])
            # The disc around it is dark.
            ring = frame[max(0, py - 16):py + 17, max(0, px - 16):px + 17]
            if ring.size == 0 or float(np.median(cv2.cvtColor(ring, cv2.COLOR_BGR2HSV)[..., 2])) > 160:
                continue
            minus = (px - round(POPUP_SPAN * sx), py)
            bubble = _bubble_count(self._ops, frame, (minus[0] - 10, py - 46, px - 10, py - 6))
            return PopupBar(minus, (px, py), bubble)
        return None

    # ── commands ────────────────────────────────────────────────────────
    def diagnostic(self, reason: str, observation: Observation, details: dict[str, object]) -> None:
        self._ops.diagnostic("cooking_picker", reason, observation, dict(details))

    def click(self, point: tuple[int, int], *, delay: float = STEP_DELAY) -> Command:
        return self._ops.click(*point, post_delay=delay)

    def back(self, observation: Observation) -> Command:
        return self._ops.click(hud_x(BACK_HUD[0], observation.scales[0]), round(BACK_HUD[1] * observation.scales[1]),
                               post_delay=0.5)

    def scroll(self, observation: Observation, *, upward: bool = False) -> Observation | None:
        return self._inventory.scroll(observation, upward=upward)

    def show_tab(self, tab: int) -> bool:
        """Switch the list to tab ``tab`` (``INVENTORY_TABS`` index, 0 is 全部). The list opens on
        the tab used last; an ingredient's own tab is much shorter to walk than 全部."""
        try:
            self._inventory.select_category(tab, INVENTORY_TABS[tab][0])
        except DetectionFailed:
            return False
        return True


def slot_names(recipe_slots: Sequence[Sequence[str]], index: int) -> list[str]:
    return list(dict.fromkeys(recipe_slots[index])) if 0 <= index < len(recipe_slots) else []
