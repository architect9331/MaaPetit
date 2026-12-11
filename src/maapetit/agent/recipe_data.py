"""Local recipe and ingredient data used to plan cooking (no network access).

``resource/data`` ships the public recipe table and the material table with its
``cookingTags``.  A recipe slot is a requirement label such as ``水果类 (特优)``;
a picker item satisfies it when one of its tags is in the requirement and its
quality tier lies inside the allowed range.  Everything is read from local files,
so the feature works offline.
"""
from __future__ import annotations

import difflib
import json
import re
from dataclasses import dataclass
from pathlib import Path

from maapetit.paths import app_root

# Quality tiers from lowest to highest.  Crops named 瘦小X sit below the normal
# blue tier; everything else with quality 0 (fish, flowers, ...) is normal.
TIER_ORDER = {"low": 0, "normal": 1, "purple": 2, "gold": 3}
QUALITY_CAP = {"blue": TIER_ORDER["normal"], "purple": TIER_ORDER["purple"], "gold": TIER_ORDER["gold"]}

# Category tags behind a requirement label (base name without quality suffix).
LABEL_TAGS: dict[str, tuple[str, ...]] = {
    "水果类": ("any_fruit",),
    "蔬菜类": ("any_veg",),
    "谷物类": ("any_grain",),
    "鱼类": ("any_fish",),
    "海鲜": ("any_seafood",),
    "虾类": ("shrimp",),
    "蟹类": ("crab",),
    "贝类": ("shellfish",),
    "龙虾": ("lobster",),
    "海胆": ("sea_urchin",),
    "河鱼": ("freshwater_fish",),
    "淡水鱼": ("freshwater_fish",),
    "海鱼": ("sea_fish",),
    "鲜花": ("flower",),
    "蘑菇": ("mushroom",),
    "素食": ("veg_dish",),
    "荤菜": ("meat_dish",),
    "红色水果": ("red_fruit",),
    "黄色水果": ("yellow_fruit",),
    "绿色水果": ("green_fruit",),
    "蓝色水果": ("blue_fruit",),
    "红色蔬菜": ("red_veg",),
    "黄色蔬菜": ("yellow_veg",),
    "绿色蔬菜": ("green_veg",),
    "小麦": ("wheat",),
    "稻米": ("rice",),
    "水稻": ("rice",),
    "玉米": ("corn",),
    "番茄": ("tomato",),
    "土豆": ("potato",),
    "胡萝卜": ("carrot",),
    "黄瓜": ("cucumber",),
    "卷心菜": ("cabbage",),
    "辣椒": ("chili",),
    "大蒜": ("garlic",),
    "茄子": ("eggplant",),
    "竹笋": ("bamboo_shoot",),
    "甜瓜": ("melon",),
    "菠萝": ("pineapple",),
    "芒果": ("mango",),
    "苹果": ("apple",),
    "草莓": ("strawberry",),
    "蓝莓": ("blueberry",),
    "火龙果": ("dragon_fruit",),
    "百香果": ("passion_fruit",),
    "牛油果": ("avocado",),
    "李子": ("plum",),
    "仙人掌果": ("cactus_fruit",),
    "奶": ("milk",),
    "牛奶": ("milk",),
    "蛋": ("egg",),
    "鸡蛋": ("egg",),
    "肉": ("meat",),
}

# Tags that all mean the same broad family, used for keyword fallbacks.
_TAG_KEYWORDS: tuple[tuple[str, str], ...] = (
    ("蟹", "crab"), ("虾", "shrimp"), ("龙虾", "lobster"), ("海胆", "sea_urchin"),
    ("贝", "shellfish"), ("海鱼", "sea_fish"), ("河鱼", "freshwater_fish"),
    ("海鲜", "any_seafood"), ("鱼", "any_fish"), ("花", "flower"), ("果", "any_fruit"),
    ("谷", "any_grain"), ("麦", "wheat"), ("稻", "rice"), ("菇", "mushroom"),
    ("奶", "milk"), ("蛋", "egg"), ("肉", "meat"), ("素食", "veg_dish"),
    ("蔬", "any_veg"),
)

_QUALITY_SUFFIX = re.compile(r"[\(（]\s*(特优|顶级)\s*[\)）]")
_SPACE = re.compile(r"\s+")
_PUNCT = re.compile(r"[\s\u3000·・:：,，.。!！?？'\"“”‘’()（）\[\]【】<>《》\-—_/\\]+")
# Characters the OCR model regularly confuses in tooltip names.
_CHAR_FIXES = str.maketrans({"黃": "黄", "蘋": "苹", "藍": "蓝", "龍": "龙", "雞": "鸡", "鱸": "鲈"})
QUALITY_PREFIXES: tuple[tuple[str, str], ...] = (
    ("梦幻果王", "gold"), ("果王", "gold"), ("丰硕", "purple"), ("奇异", "purple"), ("瘦小", "low"),
)


@dataclass(frozen=True)
class Requirement:
    """One acceptable alternative for a recipe slot, e.g. ``水果类 (特优)``."""

    label: str
    tags: frozenset[str]
    min_tier: str  # lowest tier that counts: normal | purple | gold


@dataclass(frozen=True)
class Ingredient:
    """One recipe slot: what it needs and how many units."""

    label: str
    count: int
    alternatives: tuple[Requirement, ...]


@dataclass(frozen=True)
class Item:
    """Something that can appear in the in-game ingredient picker."""

    name: str
    tags: frozenset[str]
    tier: str  # low | normal | purple | gold

    @property
    def rank(self) -> int:
        return TIER_ORDER[self.tier]


def _clean(text: object) -> str:
    return _SPACE.sub("", str(text or "")).translate(_CHAR_FIXES)


def parse_alternative(label: str) -> Requirement | None:
    """Parse a single requirement such as ``鱼类`` or ``水果类 (特优)``."""
    text = _clean(label)
    if not text:
        return None
    min_tier = "normal"
    match = _QUALITY_SUFFIX.search(text)
    if match is not None:
        min_tier = "purple" if match.group(1) == "特优" else "gold"
        text = _QUALITY_SUFFIX.sub("", text)
    tags = LABEL_TAGS.get(text)
    if tags is None:
        base = text[:-1] if text.endswith("类") and len(text) > 1 else text
        tags = LABEL_TAGS.get(base)
    if tags is None:
        tags = tuple(tag for keyword, tag in _TAG_KEYWORDS if keyword in text)
    if not tags:
        return None
    return Requirement(label, frozenset(tags), min_tier)


def parse_ingredients(ingredients: object) -> list[Ingredient]:
    """Turn a recipe's raw ``ingredients`` list into slots with their alternatives."""
    slots: list[Ingredient] = []
    if not isinstance(ingredients, list):
        return slots
    for entry in ingredients:
        if not isinstance(entry, dict):
            continue
        label = _clean(entry.get("name", ""))
        alternatives = tuple(
            requirement
            for requirement in (parse_alternative(part) for part in re.split(r"或|/|、", label))
            if requirement is not None
        )
        if not alternatives:
            continue
        try:
            count = max(1, int(entry.get("count", 1) or 1))
        except (TypeError, ValueError):
            count = 1
        slots.append(Ingredient(label, count, alternatives))
    return slots


def _tier_of(name: str, quality: object) -> str:
    try:
        value = int(quality)
    except (TypeError, ValueError):
        value = 0
    if value >= 3:
        return "gold"
    if value == 2:
        return "purple"
    if value == 1:
        return "normal"
    return "low" if name.startswith("瘦小") else "normal"


class IngredientIndex:
    """Lookup of picker tooltip names against the material table."""

    def __init__(self, items: dict[str, Item]):
        self._by_name = items

    @classmethod
    def load(cls, path: Path | None = None) -> "IngredientIndex":
        data_path = path or (app_root() / "resource" / "data" / "material_prices.json")
        try:
            raw = json.loads(data_path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError, TypeError):
            raw = {}
        entries = raw.get("items") if isinstance(raw, dict) else raw
        items: dict[str, Item] = {}
        if isinstance(entries, list):
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                name = _clean(entry.get("name", ""))
                if not name:
                    continue
                tags = frozenset(str(tag) for tag in (entry.get("cookingTags") or []) if tag)
                known = items.get(name)
                if known is not None:
                    tags = known.tags | tags
                items[name] = Item(name, tags, _tier_of(name, entry.get("quality", 0)))
        return cls(items)

    def lookup(self, display_name: object) -> Item | None:
        """Resolve a tooltip name; quality prefixes on unknown names still set the tier."""
        name = _clean(display_name)
        if not name:
            return None
        found = self._by_name.get(name)
        if found is not None:
            return found
        for prefix, tier in QUALITY_PREFIXES:
            if name.startswith(prefix) and name != prefix:
                stripped = name[len(prefix):]
                base = self._by_name.get(stripped) or self._by_name.get(name)
                if base is not None:
                    return Item(name, base.tags, tier)
        return None

    def names_with_any_tag(self, tags: set[str]) -> list[str]:
        """Names of the owned-material table that carry any of ``tags``."""
        return [item.name for item in self._by_name.values() if item.tags & tags]

    def match(self, display_name: object) -> Item | None:
        """Resolve a tooltip reading, tolerating the OCR's usual character slips.

        A misread character must not turn into a wrong ingredient: a fuzzy hit
        is only taken when it is close and no other name is nearly as close.
        """
        item = self.lookup(display_name)
        if item is not None:
            return item
        key = _clean(display_name)
        if len(key) < 2:
            return None
        ranked = sorted(
            ((difflib.SequenceMatcher(None, name, key).ratio(), name) for name in self._by_name),
            reverse=True,
        )
        if not ranked:
            return None
        best, runner_up = ranked[0][0], (ranked[1][0] if len(ranked) > 1 else 0.0)
        close_enough = best >= 0.8 or (len(key) <= 4 and best >= 0.6)
        if close_enough and runner_up < best - 0.08:
            return self._by_name[ranked[0][1]]
        return None


def requirement_tags(ingredient: Ingredient) -> set[str]:
    return set().union(*(alternative.tags for alternative in ingredient.alternatives))


def item_preference(ingredient: Ingredient, item: Item, cap_rank: int) -> int | None:
    """How well an item fills a slot: ``0`` is the exact quality asked for, larger is a costlier stand-in, ``None`` does not fit.

    瘦小 crops are never picked: the game draws them below the normal tier and
    whether a plain slot accepts them is not confirmed, so a failed exploration
    is not risked for them.
    """
    if item.tier == "low" or item.rank > cap_rank:
        return None
    # Distance above the asked-for tier; a lower tier than asked never counts.
    levels = [
        item.rank - TIER_ORDER[alternative.min_tier]
        for alternative in ingredient.alternatives
        if alternative.tags & item.tags and item.rank >= TIER_ORDER[alternative.min_tier]
    ]
    return min(levels) if levels else None


def slot_accepts_any(ingredient: Ingredient, allowed: set[str]) -> bool:
    """True when at least one allowed category can fill this slot."""
    return any(alternative.tags & allowed for alternative in ingredient.alternatives)


def load_recipe_catalog(path: Path | None = None) -> dict[str, dict]:
    """Return the public recipe table keyed by dish name."""
    data_path = path or (app_root() / "resource" / "data" / "cooking_recipes.json")
    try:
        raw = json.loads(data_path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, TypeError):
        return {}
    if not isinstance(raw, list):
        return {}
    return {
        str(item.get("name", "")).strip(): item
        for item in raw
        if isinstance(item, dict) and str(item.get("name", "")).strip()
    }


def _key(text: object) -> str:
    return _PUNCT.sub("", str(text or "")).casefold()


def match_recipe_name(text: object, names) -> str | None:
    """Find the catalog name an OCR reading of the detail panel refers to."""
    target = _key(text)
    if not target:
        return None
    exact = [name for name in names if _key(name) == target]
    if exact:
        return exact[0]
    inside = [name for name in names if len(_key(name)) >= 3 and _key(name) in target]
    if inside:
        return max(inside, key=lambda name: len(_key(name)))
    # A misread character should not turn into a wrong dish: accept a fuzzy hit
    # only when it is close and no other name is nearly as close.
    ranked = sorted(
        ((difflib.SequenceMatcher(None, _key(name), target).ratio(), name) for name in names),
        reverse=True,
    )
    if not ranked:
        return None
    best, runner_up = ranked[0][0], (ranked[1][0] if len(ranked) > 1 else 0.0)
    # Short names lose a third of their score per wrong character, so they get a lower bar.
    close_enough = best >= 0.8 or (len(target) <= 4 and best >= 0.6)
    if close_enough and runner_up < best - 0.1:
        return ranked[0][1]
    return None
