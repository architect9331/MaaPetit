"""OCR-based recipe/furniture list selection shared by crafting tasks.

Both the cooking menu and the DIY furniture handbook show the available
recipes as a scrollable list of name labels.  The game has no search box, so
the only reliable way to prepare a task without asking the user to click the
right recipe first is to locate the name via OCR and scroll the list until it
is found.
"""
from __future__ import annotations

import re
from collections.abc import Iterable

from maapetit.agent.daily.runtime import OCRHit, Runtime

FULL_ROI = (0, 0, 1280, 720)
DEFAULT_SCROLL_POINT = (220, 360)
DEFAULT_SCROLL_DY = -120
DEFAULT_SCROLL_STEPS = 3
MAX_SCROLLS_DOWN = 10
MAX_SCROLLS_UP = 20

# Fixed 3x3 recipe-card centers at the 1280x720 cooking-menu reference size.
# These are deliberately card centers, not OCR text anchors: a recipe card in
# the cooked-dish menu shows only its dish art and proficiency hats, so its name
# is only available after selecting the card and reading the detail panel.
COOKING_CARD_CENTERS = (
    (96, 162), (251, 162), (405, 162),
    (96, 382), (251, 382), (405, 382),
    (96, 602), (251, 602), (405, 602),
)
COOKING_DETAIL_ROI = (430, 40, 280, 430)
COOKING_SCROLL_POINT = (220, 360)
COOKING_SCROLLBAR_X = 437

_PUNCT_RE = re.compile(
    r"[\s\u3000·・:：,，.。!！?？'\"“”‘’()（）\[\]【】<>《》\-—_/\\]+"
)


def normalize_recipe_text(text: str) -> str:
    """Normalize OCR output for name comparison.

    OCR frequently inserts spaces between CJK glyphs and occasionally returns
    full-width punctuation.  Recipe names never rely on either, so stripping
    both makes exact matching stable without losing meaningful characters.
    """
    return _PUNCT_RE.sub("", text or "").casefold()


def merge_ocr_lines(hits: Iterable[OCRHit]) -> list[OCRHit]:
    """Merge horizontally adjacent OCR boxes into single visual lines.

    PaddleOCR can split a long recipe name (e.g. ``梦幻海岸虾鱼筵``) into two
    boxes.  Merging by row keeps the full name searchable.
    """
    rows: list[list[OCRHit]] = []
    for hit in sorted(hits, key=lambda item: (item.box[1], item.box[0])):
        center_y = hit.box[1] + hit.box[3] / 2
        placed = False
        for row in rows:
            anchor = row[-1]
            anchor_y = anchor.box[1] + anchor.box[3] / 2
            gap = hit.box[0] - (anchor.box[0] + anchor.box[2])
            if (abs(center_y - anchor_y) <= max(anchor.box[3], hit.box[3]) * 0.6
                    and -4 <= gap <= 60):
                row.append(hit)
                placed = True
                break
        if not placed:
            rows.append([hit])
    merged: list[OCRHit] = []
    for row in rows:
        row.sort(key=lambda item: item.box[0])
        x = min(item.box[0] for item in row)
        y = min(item.box[1] for item in row)
        right = max(item.box[0] + item.box[2] for item in row)
        bottom = max(item.box[1] + item.box[3] for item in row)
        merged.append(
            OCRHit(
                text="".join(item.text for item in row),
                box=(x, y, right - x, bottom - y),
                score=min(item.score for item in row),
            )
        )
    return merged


def find_recipe_hit(
    hits: Iterable[OCRHit],
    name: str,
    *,
    max_x_ratio: float = 0.62,
) -> OCRHit | None:
    """Return the best OCR hit for ``name`` in the recipe list.

    Exact matches win over substring matches; among equal matches the leftmost
    (and then topmost) hit wins because recipe lists sit on the left side while
    the selected recipe's description is shown on the right.
    """
    target = normalize_recipe_text(name)
    if not target:
        return None
    exact: list[OCRHit] = []
    partial: list[OCRHit] = []
    for hit in merge_ocr_lines(hits):
        text = normalize_recipe_text(hit.text)
        if not text:
            continue
        if text == target:
            exact.append(hit)
        elif len(target) >= 3 and target in text:
            partial.append(hit)
    candidates = [
        hit for hit in (exact or partial)
        if hit.box[0] + hit.box[2] / 2 <= 1280 * max_x_ratio
    ] or (exact or partial)
    if not candidates:
        return None
    return min(candidates, key=lambda hit: (hit.box[0], hit.box[1]))


def _frame_contains(hits: Iterable[OCRHit], keywords: Iterable[str]) -> bool:
    wanted = [normalize_recipe_text(word) for word in keywords]
    merged = merge_ocr_lines(hits)
    return any(
        word and word in normalize_recipe_text(hit.text)
        for hit in merged
        for word in wanted
    )


def select_recipe_by_name(
    runtime: Runtime,
    name: str,
    *,
    require_text: str | Iterable[str] | None = None,
    scroll_point: tuple[int, int] = DEFAULT_SCROLL_POINT,
    scroll_dy: int = DEFAULT_SCROLL_DY,
    scroll_steps: int = DEFAULT_SCROLL_STEPS,
    max_down: int = MAX_SCROLLS_DOWN,
    max_up: int = MAX_SCROLLS_UP,
    scan_delay: float = 0.25,
) -> bool:
    """Locate and click a recipe/furniture name, scrolling the list if needed.

    ``require_text`` is a safety gate: when supplied, at least one of the given
    strings must be visible in the current frame.  This prevents the helper
    from scrolling the open world when the user forgot to open the cooking or
    DIY handbook screen.
    """
    if not isinstance(name, str) or not name.strip():
        return True
    name = name.strip()

    frame = runtime.capture()
    hits = runtime.ocr(frame=frame)
    if require_text is not None:
        required = [require_text] if isinstance(require_text, str) else require_text
        if not _frame_contains(hits, required):
            runtime.log("未检测到烹饪/家具制作界面，已跳过自动选菜谱。")
            return False
    hit = find_recipe_hit(hits, name)
    if hit is not None:
        runtime.click_box(hit.box, post_delay=0.55)
        runtime.log(f"已自动选择「{name}」。")
        return True

    # The list may already be scrolled anywhere: sweep down to the bottom, then
    # sweep back up past the original position to cover the whole list.
    scans = 0
    for direction, limit in ((-1, max_down), (1, max_up)):
        for index in range(limit):
            if runtime.stopped:
                return False
            runtime.scroll(
                scroll_point[0],
                scroll_point[1],
                dy=scroll_dy * direction,
                steps=scroll_steps,
                post_delay=0.35,
            )
            frame = runtime.capture()
            hits = runtime.ocr(frame=frame)
            scans += 1
            hit = find_recipe_hit(hits, name)
            if hit is not None:
                runtime.click_box(hit.box, post_delay=0.55)
                runtime.log(f"已自动选择「{name}」（滚动 {scans} 次后找到）。")
                return True
            runtime.sleep(scan_delay)
    runtime.log(f"未在列表中自动找到「{name}」，请手动选择后重新启动任务。")
    return False


def _detail_has_name(runtime: Runtime, name: str, *, frame=None) -> bool:
    target = normalize_recipe_text(name)
    if not target:
        return False
    hits = runtime.ocr(roi=COOKING_DETAIL_ROI, frame=frame)
    return any(target == normalize_recipe_text(hit.text) or target in normalize_recipe_text(hit.text)
               for hit in hits)


def select_cooking_recipe_by_grid(
    runtime: Runtime,
    name: str,
    *,
    max_pages: int = 8,
    post_click_delay: float = 0.42,
    scroll_dy: int = -120,
) -> bool:
    """Select a cooked-dish recipe by scanning the 3x3 card grid.

    The cooking menu lists cards by dish image only; card labels are not exposed
    as text.  We therefore click each card, read the detail panel's recipe name
    and stop when it matches.  Scrolling one page at a time covers the category.
    """
    if not isinstance(name, str) or not name.strip():
        return True
    name = name.strip()

    # The currently selected card is already shown in the detail panel.
    if _detail_has_name(runtime, name):
        runtime.log(f"已选中「{name}」。")
        return True

    for page in range(max(1, max_pages)):
        for x, y in COOKING_CARD_CENTERS:
            if runtime.stopped:
                return False
            runtime.click(x, y, post_delay=post_click_delay)
            if _detail_has_name(runtime, name):
                runtime.log(f"已自动选择菜谱「{name}」（第 {page + 1} 页）。")
                return True
        if page + 1 >= max_pages:
            break
        runtime.scroll(
            COOKING_SCROLL_POINT[0],
            COOKING_SCROLL_POINT[1],
            dy=scroll_dy,
            steps=1,
            post_delay=0.45,
        )
        runtime.sleep(0.35)

    runtime.log(f"未在菜谱卡片列表中找到「{name}」，请确认当前页签与菜谱名称。")
    return False
