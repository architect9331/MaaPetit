"""Screen-reading helpers for the 《星布谷地》 cooking menu (1280x720 reference frame).

The menu lists dishes as a scrollable grid of picture cards: three per row and
about 3.7 rows visible between the difficulty ribbon and the bottom bar.  A card
shows only the dish art, so its name and state are read from the detail panel
after the card has been selected.

Rows are located in the frame on every page instead of assumed: the list does
not snap to the card grid, so the same row can sit anywhere inside the viewport.
Card frames are cream-coloured while the gaps between cards show the dark game
scene, which makes a per-column brightness profile a stable row detector.

The list ignores synthetic mouse-wheel input, so paging is done with a slow
drag.  The list swallows part of every drag, so a page asks for less than the
viewport can spare and nothing depends on the exact distance.  What must be
right is whether the list moved at all: that is read from the card rows and
their dish art, which the same rows a little further down the list do not share.
"""
from __future__ import annotations

import re
import time
from dataclasses import dataclass
from difflib import SequenceMatcher

import cv2
import numpy as np

from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.recipe_selection import normalize_recipe_text
from maapetit.paths import app_root

# Card viewport: below the difficulty ribbon, above the 切换至自由烹饪 bar.
VIEW_TOP = 92
VIEW_BOTTOM = 660
# Column spans of the card frames.  Columns never move; only rows scroll.
CARD_COLUMNS = ((38, 158), (168, 290), (299, 421))
ROW_PITCH = 153.5
CARD_HEIGHT = 148
# A row is about 148 px tall.  Cards at least this visible are safe to click and,
# with three-row page steps, guarantee every row is seen on two neighbouring pages.
MIN_CARD_HEIGHT = 96

# Difficulty ribbon: three tabs, each a round icon centred on y = 54.  The
# active tab grows in place into a banner with its name and unlock count and
# pushes the icons after it to the right, so a tab's icon is at one of four
# x positions depending on which tab is active.  Clicking the banner itself
# does nothing, which makes it safe to try every position in turn.
TAB_ICON_POINTS = ((78, 54), (135, 54), (282, 54), (337, 54))
TAB_NAMES = ("简单", "招牌", "宴客")
# Only the name line of the banner is read; the icons next to it OCR to noise.
TAB_LABEL_ROI = (100, 30, 180, 30)
TAB_NAME_MIN_SCORE = 0.5

# Detail panel of the selected card and the action area at the bottom right.
DETAIL_ROI = (440, 160, 300, 130)
NAME_LINE_MAX_Y = 224
STATUS_ROI = (980, 575, 300, 145)

# Cooking level badge at the top right of the menu, and the card marker that
# says a dish needs a higher level.  A locked card prints ``Lv. N`` at its top
# centre and a padlock at its bottom, and its button still reads 探索菜肴 — the
# card itself is the only place that tells a locked dish from an unlearned one.
LEVEL_ROI = (980, 2, 70, 56)
LEVEL_LABEL = "烹饪能力"
CARD_LEVEL_DX = 38
# The whole card viewport, read once per screen for the ``Lv. N`` markers.
CARD_GRID_ROI = (30, 80, 400, 580)
# A tab that is gated behind a level prints this instead of cards.
TAB_LOCK_MARKERS = ("烹饪能力达到", "级后解锁")
TAB_LOCK_LEVEL = 8

# Text that only exists on the cooking menu.  The open world shows a `烹饪 [F]`
# prompt as well, so `烹饪` alone does not prove the menu is open.
MENU_MARKERS = ("切换至自由烹饪", "烹饪能力")
FULL_MARKERS = ("今日熟练度已满", "今日提升熟练度已达上限")

DRAG_X = 229
# Two and a half rows per page.  A row is safe to click once 96 px of it are in
# view, so three rows per page would leave no room for a page that lands a
# little too far; with half a row of slack a page may overshoot by half a row
# before any dish could be skipped.
PAGE_ROWS = 2.5
PAGE_DISTANCE = round(ROW_PITCH * PAGE_ROWS)
DRAG_DURATION_MS = 700
DRAG_END_HOLD_MS = 350
# The list swallows the start of a drag (460 asked for, 416..446 moved) and
# never travels further than the pointer.  A match further out than that is one
# of the look-alike card rows one row further: dimmed cards differ so little
# that the same strip scores high a whole row away from where it really went.
DRAG_LOSS_MAX = 70
DRAG_OVERSHOOT_MAX = 40
# Strips of the old frame template-matched in the new one to measure a drag.
# After a page forward the bottom strip is still in view, after a drag back
# towards the start of the list the top strip is.  Only the outer card columns
# are compared: the pointer travels down the middle column and its hover
# highlight would otherwise change the picture between the frames.
SCROLL_STRIPS = ((VIEW_BOTTOM - 64, 64), (VIEW_TOP + 6, 90))
SCROLL_COLUMNS = (CARD_COLUMNS[0], CARD_COLUMNS[2])
SCROLL_MATCH_SCORE = 0.55
# A drag that leaves the list where it was (its end) must not pass for a drag of
# unknown length, so "unchanged" is decided on its own: the same card rows at the
# same place, showing the same dish art.  Half of the cards are enough, because
# the hover and selection highlights change how a few of them look.
STILL_ART_SIZE = 64
STILL_ART_DIFF = 12.0
STILL_ART_AGREE = 0.5
# Somewhere on the 3D scene, away from every card, to rest the pointer before a frame is kept for matching.
POINTER_PARK = (760, 250)
POINTER_SETTLE = 0.25
# Frames are kept for troubleshooting only while this folder exists under debug/.
FRAME_FOLDER = "cooking-frames"


@dataclass(frozen=True)
class Card:
    x: int
    y: int
    top: int
    bottom: int
    column: int

    @property
    def height(self) -> int:
        return self.bottom - self.top


@dataclass(frozen=True)
class DishReading:
    """What the menu says about the currently selected card."""

    name: str
    tag: str
    status: str
    state: str  # full | no_ingredients | unlearned | cookable | unknown


def _join(hits) -> str:
    return "".join(hit.text for hit in hits)


def _is_frame(frame) -> bool:
    return frame is not None and getattr(frame, "ndim", 0) == 3 and frame.shape[0] >= 720 and frame.shape[1] >= 1280


def frame_text(runtime: Runtime, frame=None) -> str:
    """Return the whole screen as one normalized OCR string."""
    if frame is None:
        frame = runtime.capture()
    return normalize_recipe_text(_join(runtime.ocr(frame=frame)))


def looks_like_cooking_menu(runtime: Runtime, frame=None) -> bool:
    """True only on the cooking menu itself (not on the world screen behind it)."""
    return any(marker in frame_text(runtime, frame) for marker in MENU_MARKERS)


def read_tab_label(runtime: Runtime, frame=None) -> str:
    """Return the name of the active difficulty tab (简单 / 招牌 / 宴客 ...)."""
    if frame is None:
        frame = runtime.capture()
    texts = [normalize_recipe_text(hit.text) for hit in runtime.ocr(roi=TAB_LABEL_ROI, frame=frame)]
    name, best = "", 0.0
    for text in texts:
        for candidate in TAB_NAMES:
            score = SequenceMatcher(None, text, candidate).ratio()
            if score > best:
                name, best = candidate, score
    if best >= TAB_NAME_MIN_SCORE:
        return name
    # A tab that is not in the list above: its name is the longest text on the banner.
    others = [
        text for text in texts if len(text) >= 2 and any("\u4e00" <= char <= "\u9fff" for char in text)
    ]
    return max(others, key=len) if others else ""


def card_markers(runtime: Runtime, frame=None) -> list[tuple[int, int, str]]:
    """State markers printed on the cards themselves, with a clickable centre.

    A card carries its own state in its top-left corner (``待掌握`` for a dish
    that is not learned yet, ``Lv. N`` for one above the cooking level), so one
    OCR pass over the grid tells the explore loop which cards to open without
    clicking the rest.
    """
    if frame is None:
        frame = runtime.capture()
    found: list[tuple[int, int, str]] = []
    for hit in runtime.ocr(roi=CARD_GRID_ROI, frame=frame):
        text = normalize_recipe_text(hit.text)
        if not text:
            continue
        x, y, w, h = hit.box
        found.append((x + w // 2, y + h * 3 // 4, text))
    return found


def read_dish_name(runtime: Runtime, frame=None) -> str:
    """The dish name on the detail panel, without reading the action button."""
    if frame is None:
        frame = runtime.capture()
    hits = sorted(runtime.ocr(roi=DETAIL_ROI, frame=frame), key=lambda hit: (hit.box[1], hit.box[0]))
    return normalize_recipe_text("".join(str(hit.text) for hit in hits if hit.box[1] + hit.box[3] / 2 < NAME_LINE_MAX_Y))


def read_cooking_level(runtime: Runtime, frame=None) -> int:
    """The cooking level printed at the top right, 0 when it cannot be read."""
    if frame is None:
        frame = runtime.capture()
    text = normalize_recipe_text(_join(runtime.ocr(roi=LEVEL_ROI, frame=frame)))
    digits = re.search(r"\d{1,2}", text)
    return int(digits.group()) if digits else 0


def level_marks(runtime: Runtime, frame=None) -> list[tuple[int, int, int]]:
    """Every card that prints ``Lv. N``: (x centre, y centre, required level).

    Read in one OCR pass over the whole card grid instead of one per card.  The
    number sits under the ``Lv.`` label, so the two hits are paired by position.
    """
    if frame is None:
        frame = runtime.capture()
    hits = runtime.ocr(roi=CARD_GRID_ROI, frame=frame)
    marks: list[tuple[int, int, int]] = []
    for hit in hits:
        text = normalize_recipe_text(hit.text)
        if not re.search(r"l[v y1]", text):
            continue
        x, y, w, h = hit.box
        level = 0
        digits = re.search(r"(\d{1,2})", text)
        if digits:
            level = int(digits.group())
        else:
            for other in hits:
                ox, oy, ow, _oh = other.box
                if abs((ox + ow // 2) - (x + w // 2)) <= 22 and -12 <= oy - (y + h) <= 42:
                    below = re.search(r"(\d{1,2})", str(other.text))
                    if below:
                        level = int(below.group())
                        break
        if level:
            marks.append((x + w // 2, y + h // 2, level))
    return marks


def card_level_mark(marks, card: Card) -> int:
    """The level the mark belonging to ``card`` asks for, 0 when it has none."""
    for x, y, level in marks:
        if abs(x - card.x) <= CARD_LEVEL_DX + 20 and card.top - 10 <= y <= card.bottom + 10:
            return level
    return 0


def tab_locked_notice(runtime: Runtime, frame=None) -> bool:
    """True when the open tab shows its level gate instead of cards."""
    text = frame_text(runtime, frame)
    return any(marker in text for marker in TAB_LOCK_MARKERS)


def _runs(mask, min_len: int) -> list[tuple[int, int]]:
    found: list[tuple[int, int]] = []
    start: int | None = None
    for index, value in enumerate(mask):
        if value and start is None:
            start = index
        elif not value and start is not None:
            if index - start >= min_len:
                found.append((start, index))
            start = None
    if start is not None and len(mask) - start >= min_len:
        found.append((start, len(mask)))
    return found


def find_cards(frame, min_height: int = 24) -> list[Card]:
    """Return the cards visible in the list viewport, top row first, left to right.

    Rows clipped by the viewport are returned with their visible extent, so a
    partially shown row still appears with a smaller ``height``.  Locked dishes
    are drawn dimmed; their frame is still neutral grey, unlike the scene behind.
    """
    if not _is_frame(frame):
        return []
    left, right = CARD_COLUMNS[0][0], CARD_COLUMNS[-1][1]
    region = frame[VIEW_TOP:VIEW_BOTTOM, left:right].astype(np.int16)
    low = region.min(axis=2)
    spread = region.max(axis=2) - low
    cream = ((low > 190) & (spread < 60)) | ((low > 128) & (spread < 26))
    cards: list[Card] = []
    for column, (x0, x1) in enumerate(CARD_COLUMNS):
        span = slice(x0 - left, x1 - left)
        # Close dips of a row or two (ribbons, badges) without touching the
        # ends of a card.  The five or six dark rows between two cards stay
        # apart; smearing the profile instead filled them and made whole rows
        # vanish from the list.
        profile = cream[:, span].sum(axis=1).astype(np.float32)
        present = cv2.morphologyEx(
            (profile > 4.0).astype(np.uint8).reshape(-1, 1), cv2.MORPH_CLOSE, np.ones((3, 1), np.uint8)
        ).ravel().astype(bool)

        x = (x0 + x1) // 2
        for start, end in _runs(present, min_height):
            top, bottom = start + VIEW_TOP, end + VIEW_TOP
            # Rows whose gap did not resolve: take them one card height apart.
            while bottom - top > ROW_PITCH:
                cards.append(Card(x, top + CARD_HEIGHT // 2, top, top + CARD_HEIGHT, column))
                top += round(ROW_PITCH)
            if end - (top - VIEW_TOP) >= min_height:
                cards.append(Card(x, (top + bottom) // 2, top, bottom, column))
    cards.sort(key=lambda card: (card.top, card.x))
    return cards


def clickable_cards(frame) -> list[Card]:
    """Cards that are visible enough to select without hitting the ribbon or the bottom bar."""
    return [
        card
        for card in find_cards(frame)
        if card.height >= MIN_CARD_HEIGHT and VIEW_TOP + 20 <= card.y <= VIEW_BOTTOM - 20
    ]


def has_row_below(frame) -> bool:
    """True when a row is cut off by the bottom edge, i.e. the list can still scroll."""
    return any(card.bottom >= VIEW_BOTTOM - 6 and card.height < ROW_PITCH - 20 for card in find_cards(frame))


def has_row_above(frame) -> bool:
    """True when a row is cut off by the top edge, i.e. the list is not at its first row."""
    return any(card.top <= VIEW_TOP + 2 and card.height < ROW_PITCH - 20 for card in find_cards(frame))


def classify_status(detail_text: str, status_text: str) -> str:
    """What the action button says, and nothing else.

    The button under the detail panel is the game's own verdict on the selected
    card: ``今日熟练度已满`` above a still-active ``开始烹饪``, ``开始烹饪`` alone,
    ``探索菜肴`` for a dish that is not learned yet, ``食材不足`` for one whose
    ingredients are gone.  The detail panel's ``待掌握`` tag is not used: a dish
    can carry it while the button still offers to cook it.
    """
    del detail_text  # kept in the signature: callers read both panels at once
    status = normalize_recipe_text(status_text)
    if any(marker in status for marker in FULL_MARKERS):
        return "full"
    if "探索菜肴" in status:
        return "unlearned"
    if "食材不足" in status:
        return "no_ingredients"
    if "开始烹饪" in status:
        return "cookable"
    return "unknown"


def read_selected_dish(runtime: Runtime, frame=None) -> DishReading:
    """Read the detail panel and the action area for the selected card."""
    if frame is None:
        frame = runtime.capture()
    detail = sorted(runtime.ocr(roi=DETAIL_ROI, frame=frame), key=lambda hit: (hit.box[1], hit.box[0]))
    name = "".join(hit.text for hit in detail if hit.box[1] + hit.box[3] / 2 < NAME_LINE_MAX_Y)
    tag = "".join(hit.text for hit in detail if hit.box[1] + hit.box[3] / 2 >= NAME_LINE_MAX_Y)
    status = _join(runtime.ocr(roi=STATUS_ROI, frame=frame))
    return DishReading(name, tag, status, classify_status(_join(detail), status))


def _outer_columns(frame, top: int, height: int):
    return np.concatenate([frame[top : top + height, x0:x1] for x0, x1 in SCROLL_COLUMNS], axis=1)


def _art(frame, card: Card):
    """The middle of a card: the dish picture, clear of the card's frame and ribbons."""
    half = STILL_ART_SIZE // 2
    return frame[max(0, card.y - half) : card.y + half, max(0, card.x - half) : card.x + half].astype(np.int16)


def list_is_unchanged(before, after) -> bool:
    """True when both frames show the same cards on the same rows.

    The rows of a list that did not move line up to within a few pixels and at
    least half of the cards still show the same dish picture.  The highlights
    on the cards that were hovered or clicked are allowed to differ.
    """
    old, new = find_cards(before), find_cards(after)
    if not old or not new:
        return len(old) == len(new)  # a list without cards has nothing to move
    # Cards are paired by where they are, not by order: whether the one under
    # the pointer is picked up as a card changes from frame to frame, and a
    # highlighted card's edge sits a few pixels off the others of its row.
    same = 0
    for a in old:
        for b in new:
            if a.column == b.column and abs(a.top - b.top) <= 5 and abs(a.bottom - b.bottom) <= 5:
                same += float(np.abs(_art(before, a) - _art(after, b)).mean()) < STILL_ART_DIFF
                break
    return same >= STILL_ART_AGREE * max(len(old), len(new))


def measure_scroll(before, after, expect: int = 0) -> tuple[int, float] | None:
    """How far the card list moved up between two frames (negative = down).

    ``expect`` is the distance that was asked for.  It selects the strip of the
    old frame that is still in view after such a move and limits how far from
    ``expect`` the answer may lie.  Returns ``(0, 1.0)`` when the list did not
    move at all and ``None`` when it moved but no place within that range
    matches.
    """
    if not _is_frame(before) or not _is_frame(after):
        return None
    if list_is_unchanged(before, after):
        return (0, 1.0)
    search = _outer_columns(after, VIEW_TOP, VIEW_BOTTOM - VIEW_TOP)
    strips = SCROLL_STRIPS if expect == 0 else SCROLL_STRIPS[:1] if expect > 0 else SCROLL_STRIPS[1:]
    if expect == 0:
        low, high = -(VIEW_BOTTOM - VIEW_TOP), VIEW_BOTTOM - VIEW_TOP
    elif expect > 0:
        low, high = expect - DRAG_LOSS_MAX, expect + DRAG_OVERSHOOT_MAX
    else:
        low, high = expect - DRAG_OVERSHOOT_MAX, expect + DRAG_LOSS_MAX
    best: tuple[int, float] | None = None
    for top, height in strips:
        template = _outer_columns(before, top, height)
        if float(template.std()) < 6.0:
            continue
        result = cv2.matchTemplate(search, template, cv2.TM_CCOEFF_NORMED)
        result = np.nan_to_num(result, nan=0.0, posinf=0.0, neginf=0.0)
        shifts = top - (VIEW_TOP + np.arange(result.shape[0]))
        result = np.where(((shifts >= low) & (shifts <= high))[:, None], result, 0.0)
        _, score, _, location = cv2.minMaxLoc(result)
        if score < SCROLL_MATCH_SCORE:
            continue
        shift = top - (VIEW_TOP + int(location[1]))
        if best is None or score > best[1]:
            best = (shift, float(score))
    return best


def drag_list(runtime: Runtime, distance: int, *, duration_ms: int = DRAG_DURATION_MS) -> None:
    """Drag the card list so its content moves ``distance`` px up (negative = down).

    A forward drag starts just above the bottom edge and a backward one ends
    just above it, so the press never lands on the difficulty ribbon.  The
    move is slow and pauses before release so the list does not keep
    scrolling on its own.
    """
    start = VIEW_BOTTOM - 60 if distance > 0 else VIEW_BOTTOM - 60 - PAGE_DISTANCE
    runtime.swipe(
        DRAG_X,
        start,
        DRAG_X,
        start - distance,
        duration_ms=max(200, duration_ms),
        end_hold_ms=DRAG_END_HOLD_MS,
        post_delay=0.55,
    )


def keep_frame(runtime: Runtime, tag: str, frame) -> None:
    """Save a frame for troubleshooting when ``debug/cooking-frames`` exists.

    Nothing leaves the machine: the folder is created by hand and only these
    JPEGs are written to it.
    """
    folder = app_root() / "debug" / FRAME_FOLDER
    if frame is None or not getattr(frame, "ndim", 0) or not folder.is_dir():
        return
    try:
        moment = time.localtime()
        name = f"{time.strftime('%H%M%S', moment)}{int((time.time() % 1) * 1000):03d}-{tag}.jpg"
        cv2.imwrite(str(folder / name), frame, [cv2.IMWRITE_JPEG_QUALITY, 90])
    except Exception:
        pass  # diagnostics must never get in the way of the task


def drag_and_measure(runtime: Runtime, distance: int, *, duration_ms: int = DRAG_DURATION_MS) -> int:
    """Drag the list once and report how far it moved up (negative = down).

    0 means the list stayed where it was.  ``distance`` means it moved, but by
    an amount that could not be read.
    """
    if distance == 0 or runtime.stopped:
        return 0
    # Rest the pointer away from the cards so no hover highlight differs between the frames.
    runtime.move(POINTER_PARK[0], POINTER_PARK[1])
    runtime.sleep(POINTER_SETTLE)
    before = runtime.capture()
    keep_frame(runtime, f"drag{distance:+d}-before", before)
    drag_list(runtime, distance, duration_ms=duration_ms)
    after = runtime.capture()
    keep_frame(runtime, f"drag{distance:+d}-after", after)
    moved = measure_scroll(before, after, distance)
    if moved is None:
        return 0 if list_is_unchanged(before, after) else distance
    return moved[0]


def scroll_by(runtime: Runtime, distance: int) -> int:
    """Move the list by ``distance`` px and return the distance it really moved.

    A return value near zero means the list is already at its limit (or the
    drag was ignored).
    """
    return drag_and_measure(runtime, distance)


def scroll_to_top(runtime: Runtime) -> None:
    """Drag the list back to its first row."""
    for _ in range(40):
        if runtime.stopped:
            return
        if scroll_by(runtime, -PAGE_DISTANCE) > -30:
            if not has_row_above(runtime.capture()):
                return
            # Rows are still hidden above although the list did not follow.
            if drag_and_measure(runtime, -PAGE_DISTANCE, duration_ms=1400) > -30:
                runtime.log("菜谱列表拖不回顶部，从当前位置开始扫描。", detail=True)
                return


# A quick way back to the first row: one long flick per step, nothing measured.
# Only used when the list has just re-sorted itself and must be read again from
# its start; the regular paging above stays slow and measured.
FAST_REWIND_DISTANCE = 500
FAST_REWIND_STEPS = 10


def fast_scroll_to_top(runtime: Runtime) -> None:
    """Flick the list back to its first row without measuring every step.

    Two frames in a row that show the same rows mean the list has stopped
    following the flicks, i.e. it is at its start.
    """
    runtime.move(POINTER_PARK[0], POINTER_PARK[1])
    previous = runtime.capture()
    for _ in range(FAST_REWIND_STEPS):
        if runtime.stopped:
            return
        if not has_row_above(previous):
            return
        runtime.swipe(
            DRAG_X,
            VIEW_BOTTOM - 40,
            DRAG_X,
            VIEW_BOTTOM - 40 - FAST_REWIND_DISTANCE,
            duration_ms=170,
            end_hold_ms=120,
            post_delay=0.35,
        )
        current = runtime.capture()
        if list_is_unchanged(previous, current):
            return
        previous = current


def scroll_page(runtime: Runtime) -> int:
    """Advance the list by one page and return the distance it really moved."""
    return scroll_by(runtime, PAGE_DISTANCE)
