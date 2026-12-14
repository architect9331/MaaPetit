"""Sync Vietnamese handbook names from the gameta.gg Petit Planet wiki.

Builds ``client/src/data/handbook/viNames.json``: a ``zh-CN name -> Vietnamese name``
lookup for neighbors, fish, bugs, shore creatures, crops, flowers and recipes,
plus Vietnamese flower family names keyed by the client's ``FlowerFamilyId``.

Entries are paired across locales by gameta's per-item URL slug, then matched to
the offline handbook data by Simplified Chinese name (falling back to English).

Usage: uv run --no-project python scripts/sync_handbook_vi_names.py
"""

from __future__ import annotations

import html
import json
import re
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HANDBOOK = ROOT / "client" / "src" / "data" / "handbook"
CACHE = ROOT / ".build" / "gameta"
OUTPUT = HANDBOOK / "viNames.json"
BASE = "https://gameta.gg/petit-planet"
CATEGORIES = ("neighbors", "fish", "bugs", "shore-creatures", "crops", "flowers", "recipes")
LOCALES = {"vi": "vi/", "zh": "zh-hans/", "en": ""}
ALT_PREFIX = {"vi": "Petit Planet ", "zh": "星布谷地 "}
FLOWER_GUIDES = {"breeding", "hair-dye"}
# gameta flower slug -> client FlowerFamilyId (client/src/utils/flowerHybrid.ts)
FLOWER_FAMILY_IDS = {
    "lily": "lily",
    "king-protea": "king_protea",
    "bellflower": "bellflower",
    "amaryllis": "amaryllis",
    "sunflower": "sunflower",
    "daisy": "daisy",
    "mooncycle-rose": "moon_rose",
    "dwarf-dahlia": "dahlia",
    "purple-stock": "violet",
    "canna": "canna",
    "moss-rose": "portulaca",
    "agapanthus": "agapanthus",
    "winter-adonis": "winter_adonis",
    "petunia": "petunia",
}
# The offline data shortens some Chinese flower family names inside variant names.
ZH_VARIANT_ALIASES = {"大花马齿苋": "马齿苋"}


def fetch(path: str, cache_name: str) -> str:
    cached = CACHE / cache_name
    if not cached.exists():
        request = urllib.request.Request(f"{BASE}/{path}", headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(request, timeout=30) as response:
            cached.write_bytes(response.read())
        time.sleep(1)
    return cached.read_text(encoding="utf-8")


def listing(category: str, locale: str) -> dict[str, str]:
    prefix = LOCALES[locale]
    page = fetch(f"{prefix}{category}/", f"{locale}-{category}.html")
    pattern = re.compile(rf'<a href="/petit-planet/{re.escape(prefix + category)}/([^/"]+)/"[^>]*>(.*?)</a>', re.S)
    names: dict[str, str] = {}
    headings: dict[str, str] = {}
    for slug, inner in pattern.findall(page):
        alt = re.search(r'alt="(?:Petit Planet|星布谷地) ([^"]+)"', inner)
        # Item tiles carry their name in the image alt; text-only links are category filters.
        if alt:
            names.setdefault(slug, html.unescape(alt.group(1)))
        elif "<" not in inner and inner.strip():
            headings.setdefault(slug, html.unescape(inner.strip()))
    if category == "flowers":
        # Flower families are grouped under a text heading; their first tile shows a colour variant.
        names.update({slug: name for slug, name in headings.items() if slug in names})
    return names


def detail_variants(category: str, slug: str, families: dict[str, dict[str, str]]) -> dict[str, str]:
    """Pair item names on a detail page (variants, seeds, qualities) by their order in both locales."""
    lists: dict[str, list[str]] = {}
    for locale in ("vi", "zh"):
        page = fetch(f"{LOCALES[locale]}{category}/{slug}/", f"{locale}-{category}-{slug}.html")
        alts = re.findall(rf'alt="{re.escape(ALT_PREFIX[locale])}([^"]+)"', page)
        family_names = set(families[locale].values())
        lists[locale] = [name for name in dict.fromkeys(html.unescape(a) for a in alts) if name not in family_names]
    if len(lists["vi"]) != len(lists["zh"]):
        raise ValueError(f"Variant count differs for {category}/{slug}: {lists}")
    return dict(zip(lists["zh"], lists["vi"], strict=True))


def norm(value: str | None) -> str:
    return re.sub(r"[\s·・'’\"]", "", value or "").lower()


def main() -> None:
    CACHE.mkdir(parents=True, exist_ok=True)
    pages = {cat: {loc: listing(cat, loc) for loc in LOCALES} for cat in CATEGORIES}

    by_zh: dict[str, str] = {}
    by_en: dict[str, str] = {}
    for category, locales in pages.items():
        for slug, vi in locales["vi"].items():
            if category == "flowers" and slug in FLOWER_GUIDES:
                continue
            if zh := locales["zh"].get(slug):
                by_zh.setdefault(zh, vi)
            if en := locales["en"].get(slug):
                by_en.setdefault(norm(en), vi)

    flower_families: dict[str, str] = {}
    for slug, family_id in FLOWER_FAMILY_IDS.items():
        if slug not in pages["flowers"]["vi"]:
            raise KeyError(f"gameta flower family '{slug}' ({family_id}) is missing from the Vietnamese flowers listing")
        flower_families[family_id] = pages["flowers"]["vi"][slug]
        for zh, vi in detail_variants("flowers", slug, pages["flowers"]).items():
            by_zh.setdefault(zh, vi)
            for full, short in ZH_VARIANT_ALIASES.items():
                if full in zh:
                    by_zh.setdefault(zh.replace(full, short), vi)

    for slug in pages["crops"]["vi"]:
        for zh, vi in detail_variants("crops", slug, pages["crops"]).items():
            by_zh.setdefault(zh, vi)

    # Cover handbook entries whose Chinese name differs from gameta by matching English.
    def add(zh: str, en: str | None) -> None:
        if zh not in by_zh and (vi := by_en.get(norm(en))):
            by_zh[zh] = vi

    creatures = json.loads((HANDBOOK / "creatures.json").read_text(encoding="utf-8"))
    for item in creatures["creatures"]:
        add(item["names"]["zh-CN"], item["names"]["en"])
    for neighbor in json.loads((HANDBOOK / "neighbors.json").read_text(encoding="utf-8")):
        add(neighbor["names"]["zh-CN"], neighbor["names"]["en"])
        add(neighbor["recipe"]["names"]["zh-CN"], neighbor["recipe"]["names"]["en"])
    cooking = json.loads((HANDBOOK / "cookingDetails.json").read_text(encoding="utf-8"))
    for zh, recipe in cooking["recipes"].items():
        add(zh, recipe.get("enName"))
    for item in cooking["items"].values():
        add(item["name"], item.get("enName"))
    # Crop names live in the planner catalog; English names and seeds come from cropDetails.json.
    crop_details = json.loads((HANDBOOK / "cropDetails.json").read_text(encoding="utf-8"))["crops"]
    catalog = (ROOT / "client" / "src" / "utils" / "cropPlantingData.ts").read_text(encoding="utf-8")
    for seed_id, zh in re.findall(r'"seedId": (\d+),\s*"name": "([^"]+)"', catalog):
        if crop := crop_details.get(seed_id):
            add(zh, crop.get("enName"))
            add(crop.get("seedName") or "", crop.get("seedEnName"))

    OUTPUT.write_text(
        json.dumps(
            {
                "source": "https://gameta.gg/petit-planet/vi/",
                "names": dict(sorted(by_zh.items())),
                "flowerFamilies": flower_families,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
        newline="\n",
    )
    print(f"Wrote {len(by_zh)} names and {len(flower_families)} flower families to {OUTPUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
