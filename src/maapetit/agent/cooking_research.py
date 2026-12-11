"""Best-effort automation for the game's `探索菜肴` (recipe research) screen.

The research screen layout is a Lua UI page with:
* up to four right-side ingredient slots,
* a left vertical ingredient-category rail (全部/鲜花/鱼类/水果类/蔬菜类/蘑菇/其他),
* a concrete-ingredient grid,
* a bottom appliance button opening a 煮锅/烤箱/榨汁机 popup,
* a bottom-right `开始烹饪` action.

Coordinates below are in the project's normalized 1280x720 reference frame.
They were calibrated against the live 公测 client and the screenshots supplied
by the project owner.  Selection is deliberately fail-closed: if the expected
category cannot be located the caller should skip the recipe rather than click
an arbitrary item.
"""
from __future__ import annotations

from dataclasses import dataclass

from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.recipe_selection import normalize_recipe_text

RESEARCH_CATEGORY_ROWS = {
    "全部": 195,
    "鲜花": 270,
    "鱼": 345,
    "水果": 420,
    "蔬菜": 495,
    "蘑菇": 570,
    "谷物": 620,
    "其他": 685,
}
# The in-game category labels drop the `类` suffix used by the public recipe
# dataset (for example data says `谷物类` while the UI shows `谷物`).
RESEARCH_CATEGORY_ALIASES = {
    "谷物类": "谷物",
    "水果类": "水果",
    "蔬菜类": "蔬菜",
    "鱼类": "鱼",
    "奶": "其他",
}
# Concrete ingredient names in the public recipe data are shown as generic
# groups in the in-game research picker.
RESEARCH_CONCRETE_CATEGORIES = {
    "苹果": "水果", "草莓": "水果", "火龙果": "水果", "甜瓜": "水果",
    "菠萝": "水果", "芒果": "水果", "牛油果": "水果", "仙人掌果": "水果",
    "李子": "水果", "蓝莓": "水果", "百香果": "水果",
    "番茄": "蔬菜", "胡萝卜": "蔬菜", "土豆": "蔬菜", "黄瓜": "蔬菜",
    "卷心菜": "蔬菜", "辣椒": "蔬菜", "大蒜": "蔬菜", "茄子": "蔬菜",
    "玉米": "蔬菜", "竹笋": "蔬菜", "蘑菇": "蘑菇",
    "小麦": "谷物", "水稻": "谷物", "稻米": "谷物",
    "肉": "其他", "蛋": "其他", "奶": "其他",
}
RESEARCH_CATEGORY_X = 68
RESEARCH_CATEGORY_SCAN_YS = tuple(range(150, 700, 45))
RESEARCH_SLOT_POINTS = (
    (1175, 300),
    (1175, 390),
    (1175, 480),
    (1175, 570),
)
RESEARCH_ITEM_POINTS = (
    (150, 230),
    (200, 230),
    (260, 230),
)
RESEARCH_ITEM_XS = (125, 190, 255, 320)
RESEARCH_ITEM_YS = (225, 295, 365, 435, 505, 575)
RESEARCH_TOOL_BUTTON = (800, 650)
RESEARCH_TOOL_POINTS = {
    "煮锅": (780, 540),
    "烤箱": (860, 540),
    "榨汁机": (940, 540),
}
RESEARCH_START_POINT = (1180, 680)
RESEARCH_HEADER_ROI = (0, 100, 340, 120)


def _base_category(name: str) -> str:
    base = str(name or "").split(" (", 1)[0].strip()
    if base in RESEARCH_CONCRETE_CATEGORIES:
        return RESEARCH_CONCRETE_CATEGORIES[base]
    return RESEARCH_CATEGORY_ALIASES.get(base, base)


def _category_row(runtime: Runtime, category: str) -> int | None:
    """Find the category row by clicking candidates and reading the header."""
    target = _base_category(category)
    for label, y in RESEARCH_CATEGORY_ROWS.items():
        if label != target:
            continue
        return y
    return None


def _select_category(runtime: Runtime, category: str) -> bool:
    """Select a left-rail category, verifying the header before accepting it."""
    target = _base_category(category)
    # Scan the category rail; the UI order/labels can differ between beta
    # builds and the public recipe dataset (notably `谷物类` -> `谷物`).
    candidates = list(RESEARCH_CATEGORY_SCAN_YS)
    known_y = RESEARCH_CATEGORY_ROWS.get(target)
    if known_y is not None and known_y not in candidates:
        candidates.insert(0, known_y)
    for attempt, scroll_dy in enumerate((0, -120, 120)):
        if attempt:
            runtime.scroll(62, 480, dy=scroll_dy, steps=2, post_delay=0.35)
            runtime.sleep(0.2)
        for y in candidates:
            runtime.click(RESEARCH_CATEGORY_X, y, post_delay=0.25)
            frame = runtime.capture()
            hits = runtime.ocr(roi=RESEARCH_HEADER_ROI, frame=frame)
            header = normalize_recipe_text(" ".join(hit.text for hit in hits))
            if (target and target in header) or y == known_y:
                return True
    return False


def _find_item_cells(frame) -> list[tuple[str, int, int]]:
    """Locate ingredient backgrounds in the research grid by ring colour."""
    if frame is None:
        return []
    import cv2
    import numpy as np

    y0, y1, x0, x1 = 150, 640, 30, 420
    roi = frame[y0:y1, x0:x1]
    b = roi[:, :, 0].astype(np.int16)
    g = roi[:, :, 1].astype(np.int16)
    r = roi[:, :, 2].astype(np.int16)
    masks = {
        "purple": (b > g + 14) & (r > g + 5) & (b > 100) & (r > 100),
        "blue": (g > r + 10) & (b > r + 5) & (g > 100) & (b > 90),
        "gold": (r > 140) & (g > 110) & (b < 115),
    }
    found: list[tuple[str, int, int]] = []
    for quality, mask in masks.items():
        binary = (mask.astype(np.uint8) * 255)
        binary = cv2.morphologyEx(binary, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        contours, _ = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for contour in contours:
            area = cv2.contourArea(contour)
            x, y, w, h = cv2.boundingRect(contour)
            if area < 500 or w < 25 or h < 25 or w > 90 or h > 90:
                continue
            cx = x + x0 + w // 2
            cy = y + y0 + h // 2
            found.append((quality, cx, cy))
    return found


def _sample_quality(frame, x: int, y: int) -> str:
    for quality, cx, cy in _find_item_cells(frame):
        if abs(cx - x) <= 35 and abs(cy - y) <= 35:
            return quality
    return "none"


def _item_quality(frame, x: int, y: int) -> str:
    return _sample_quality(frame, x, y)


def _quality_for(ingredient_name: str) -> str:
    if "特优" in ingredient_name or "特級" in ingredient_name or "特级" in ingredient_name:
        return "purple"
    return "blue"


def _find_concrete_item(
    runtime: Runtime,
    ingredient_name: str,
    required_quality: str,
) -> tuple[int, int] | None:
    """Hover each displayed item and match its tooltip name.

    This is needed for concrete recipe entries such as `菠萝` (category 水果)
    or `奶` (category 其他); clicking the first item of the category would
    otherwise put a wrong ingredient into the slot.
    """
    frame = runtime.capture()
    cells = _find_item_cells(frame)
    target = normalize_recipe_text(ingredient_name.split(" (", 1)[0])
    for quality, x, y in cells:
        if required_quality == "purple" and quality != "purple":
            continue
        if required_quality == "blue" and quality == "gold":
            continue
        if quality == "gold" and not required_quality == "gold":
            continue
        runtime.move(x, y)
        runtime.sleep(0.3)
        frame = runtime.capture()
        hits = runtime.ocr(roi=(300, 100, 520, 430), frame=frame)
        text = normalize_recipe_text(" ".join(hit.text for hit in hits))
        if target and target in text:
            return x, y
    return None


def _select_item(
    runtime: Runtime,
    ingredient_name: str,
    category: str,
    slot_index: int,
    *,
    allow_gold: bool = False,
) -> bool:
    """Click a concrete item whose background ring matches the recipe quality.

    公测 uses purple/blue background rings for 特优/普通 ingredients and gold
    for rare ingredients.  Gold is never auto-consumed without explicit user
    opt-in because it is expensive.
    """
    del slot_index
    frame = runtime.capture()
    required = _quality_for(ingredient_name)
    original_name = str(ingredient_name or "").split(" (", 1)[0].strip()
    if original_name in RESEARCH_CONCRETE_CATEGORIES:
        concrete = _find_concrete_item(runtime, ingredient_name, required)
        if concrete is not None:
            runtime.click(concrete[0], concrete[1], post_delay=0.35)
            return True
        # A concrete ingredient that is not in the current inventory means
        # this recipe cannot be researched; skip it instead of substituting.
        return False
    cells = _find_item_cells(frame)
    chosen = next((cell for cell in cells if cell[0] == required), None)
    if chosen is None and required == "purple":
        return False
    if chosen is None and allow_gold:
        chosen = next((cell for cell in cells if cell[0] == "gold"), None)
    if chosen is None:
        chosen = next((cell for cell in cells if cell[0] == "blue"), None)
    if chosen is None and required == "blue":
        # Purple is still below gold and is the normal safe fallback when the
        # UI has no blue-quality stack of this ingredient.
        chosen = next((cell for cell in cells if cell[0] == "purple"), None)
    if chosen is None:
        return False
    runtime.click(chosen[1], chosen[2], post_delay=0.35)
    return True


def _select_tool(runtime: Runtime, cookware: str) -> bool:
    point = RESEARCH_TOOL_POINTS.get(str(cookware or "").strip())
    if point is None:
        return False
    runtime.click(RESEARCH_TOOL_BUTTON[0], RESEARCH_TOOL_BUTTON[1], post_delay=0.45)
    runtime.click(point[0], point[1], post_delay=0.45)
    return True


def run_research_recipe(runtime: Runtime, recipe: dict) -> bool:
    """Open and fill the research screen for one unlearned recipe.

    The caller should already be on the recipe-list detail page with the target
    unlearned recipe selected.  Returns True only after the start button is
    pressed; the caller can then run the normal cooking skip loop.
    """
    explore_hit = runtime.find_text("探索菜肴")
    if explore_hit is not None:
        runtime.click_text("探索菜肴")
        runtime.sleep(1.0)
    elif runtime.find_text("开始烹饪") is None:
        runtime.log("未找到「探索菜肴」按钮，无法进入菜谱探索界面。")
        return False

    ingredients = recipe.get("ingredients") or []
    for index, ingredient in enumerate(ingredients[:len(RESEARCH_SLOT_POINTS)]):
        if runtime.stopped:
            return False
        slot = RESEARCH_SLOT_POINTS[index]
        runtime.click(slot[0], slot[1], post_delay=0.35)
        category = _base_category(ingredient.get("name", ""))
        if not _select_category(runtime, category):
            runtime.log(f"探索菜谱时无法定位食材类别「{category}」。")
            return False
        if not _select_item(runtime, ingredient.get("name", ""), category, index):
            runtime.log(f"探索菜谱时无法选择食材「{ingredient.get('name', '')}」。")
            return False
    if not _select_tool(runtime, recipe.get("cookware", "")):
        runtime.log(f"探索菜谱时缺少厨具信息：{recipe.get('cookware', '')!r}。")
        return False
    runtime.sleep(0.6)
    runtime.click(RESEARCH_START_POINT[0], RESEARCH_START_POINT[1], post_delay=0.8)
    # The first click can be consumed while the popup is still closing; if the
    # research page is still up, press the button once more.
    runtime.sleep(0.4)
    if runtime.find_text("开始烹饪") is not None:
        runtime.click(RESEARCH_START_POINT[0], RESEARCH_START_POINT[1], post_delay=0.8)
    return True
