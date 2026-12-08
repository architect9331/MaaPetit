from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CJK_RE = re.compile(r"[\u4e00-\u9fff]")
TRANSLATABLE_FIELDS = {"welcome", "description", "contact", "label", "pattern_msg", "min_filled_msg"}


def _read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def _collect_dollar_keys(node, found: set[str], raw_cjk: list[tuple[str, str]], path: str = ""):
    if isinstance(node, list):
        for idx, item in enumerate(node):
            _collect_dollar_keys(item, found, raw_cjk, f"{path}[{idx}]")
    elif isinstance(node, dict):
        for key, value in node.items():
            sub_path = f"{path}.{key}" if path else key
            if isinstance(value, str) and key in TRANSLATABLE_FIELDS:
                if value.startswith("$"):
                    found.add(value[1:])
                elif CJK_RE.search(value):
                    raw_cjk.append((sub_path, value))
            else:
                _collect_dollar_keys(value, found, raw_cjk, sub_path)


class I18nIntegrityTests(unittest.TestCase):
    def test_interface_languages_complete_and_clean(self):
        interface = _read_json(ROOT / "interface.json")
        languages = interface.get("languages")
        self.assertIsInstance(languages, dict)
        self.assertIn("zh_cn", languages)
        self.assertIn("en_us", languages)

        zh = _read_json(ROOT / languages["zh_cn"])
        en = _read_json(ROOT / languages["en_us"])

        self.assertEqual(set(zh.keys()), set(en.keys()), "zh_cn and en_us key sets must match")

        cjk_in_en = {k: v for k, v in en.items() if CJK_RE.search(v)}
        self.assertEqual(cjk_in_en, {}, f"Unexpected CJK characters in en_us.json: {cjk_in_en}")

        referenced: set[str] = set()
        raw_cjk: list[tuple[str, str]] = []
        _collect_dollar_keys(interface, referenced, raw_cjk, "interface.json")
        for imported in interface.get("import", []):
            _collect_dollar_keys(_read_json(ROOT / imported), referenced, raw_cjk, imported)

        self.assertEqual(raw_cjk, [], f"Untranslated CJK text in interface/tasks/options: {raw_cjk}")
        missing_zh = referenced - set(zh.keys())
        missing_en = referenced - set(en.keys())
        unused_zh = set(zh.keys()) - referenced
        self.assertEqual(missing_zh, set(), f"Missing keys in zh_cn.json: {sorted(missing_zh)}")
        self.assertEqual(missing_en, set(), f"Missing keys in en_us.json: {sorted(missing_en)}")
        self.assertEqual(unused_zh, set(), f"Unused keys in zh_cn.json: {sorted(unused_zh)}")

    def test_cuisine_recipes_en_covers_all_dishes(self):
        recipes_src = (ROOT / "client/src/utils/cuisineRecipes.ts").read_text(encoding="utf-8")
        marker = "export const CUISINE_RECIPES: ReadonlyArray<CuisineRecipe> = "
        start = recipes_src.index(marker) + len(marker)
        end = recipes_src.index(";\n\nfunction isZhLocale")
        recipes = json.loads(recipes_src[start:end])

        en_src = (ROOT / "client/src/utils/cuisineRecipesEn.ts").read_text(encoding="utf-8")
        missing_names = [r["name"] for r in recipes if f"'{r['name']}':" not in en_src]
        self.assertEqual(missing_names, [], f"Missing English dish names: {missing_names}")

        missing_notes = sorted({r["note"] for r in recipes if r["note"] and f"'{r['note']}':" not in en_src})
        self.assertEqual(missing_notes, [], f"Missing English recipe notes: {missing_notes}")

        missing_buffs = sorted({r["buffLabel"] for r in recipes if r["buffLabel"] and f"'{r['buffLabel']}':" not in en_src})
        self.assertEqual(missing_buffs, [], f"Missing English buff labels: {missing_buffs}")

        missing_slots = sorted({
            slot["label"]
            for r in recipes
            for slot in r["ingredients"]
            if f"'{slot['label']}':" not in en_src
        })
        self.assertEqual(missing_slots, [], f"Missing English slot labels: {missing_slots}")

        missing_tags = sorted({
            tag
            for r in recipes
            for tag in r["tags"]
            if f"'{tag}':" not in en_src
        })
        self.assertEqual(missing_tags, [], f"Missing English tag labels: {missing_tags}")

        ids = [r["id"] for r in recipes]
        self.assertEqual(len(ids), len(set(ids)), "Duplicate recipe IDs found")
        self.assertEqual(
            [r["name"] for r in recipes if r["stamina"] is None],
            [],
            "All recipes should have confirmed stamina values",
        )
        self.assertEqual(
            [r["name"] for r in recipes if "price" in r],
            [],
            "Recipes should derive material cost dynamically instead of hardcoding static price",
        )
        self.assertEqual(
            [
                r["name"]
                for r in recipes
                if r.get("buffChance") is not None
                and (not isinstance(r["buffChance"], int) or not (1 <= r["buffChance"] <= 100))
            ],
            [],
            "Buff chances must be null or integer percentages between 1 and 100",
        )

    def test_material_prices_dataset_integrity(self):
        data = _read_json(ROOT / "resource/data/material_prices.json")
        items = data.get("items")
        self.assertIsInstance(items, list)
        self.assertGreater(len(items), 500)

        by_id = {}
        for item in items:
            iid = item["id"]
            self.assertNotIn(iid, by_id, f"Duplicate material id: {iid}")
            by_id[iid] = item
            sell_prices = item["sellPrices"]
            if item["category"] in ("aquatic", "coastal", "terrestrial"):
                self.assertEqual(len(sell_prices), 3, f"Creature must have 3 star prices: {item['name']}")
                self.assertTrue(0 < sell_prices[0] <= sell_prices[1] <= sell_prices[2])
            else:
                self.assertEqual(len(sell_prices), 1, f"Non-creature must have 1 base price: {item['name']}")
                self.assertGreater(sell_prices[0], 0)

        for shop_item_id in (2000050, 2000051, 2000052):
            self.assertEqual(by_id[shop_item_id].get("buyPrice"), 10)

        slots = _read_json(ROOT / "resource/data/cooking_ingredients.json")["slots"]
        for item in items:
            self.assertRegex(item.get("pinyin", ""), r"^[a-z]+$",
                             f"Missing/invalid pinyin for {item['name']}")
            self.assertRegex(item.get("pinyinInitials", ""), r"^[a-z]+$",
                             f"Missing/invalid pinyin initials for {item['name']}")
        self.assertEqual(len(slots), 49, "Cooking ingredient table must cover all 49 slot tags")
        for tag, slot_def in slots.items():
            ids = slot_def["materialIds"]
            self.assertGreater(len(ids), 0, f"Empty cooking slot: {tag}")
            for mid in ids:
                self.assertIn(mid, by_id, f"Cooking slot {tag} references unknown material: {mid}")
            min_cost = min(
                by_id[mid].get("buyPrice", by_id[mid]["sellPrices"][0]) for mid in ids
            )
            self.assertGreater(min_cost, 0, f"Cooking slot {tag} has non-positive min cost")
        for tag in ("any_fruit", "any_veg", "flower"):
            categories = {by_id[mid]["category"] for mid in slots[tag]["materialIds"]}
            self.assertNotIn("crop", categories, f"Cooking slot {tag} must not include grown crops")
        for tag in ("wheat", "rice", "any_grain"):
            categories = {by_id[mid]["category"] for mid in slots[tag]["materialIds"]}
            self.assertEqual(categories, {"crop"}, f"Cooking slot {tag} must use normal crops")
        self.assertEqual(slots["meat"]["materialIds"], [2000050])
        self.assertEqual(slots["egg"]["materialIds"], [2000051])
        self.assertEqual(slots["milk"]["materialIds"], [2000052])

        crop_ts = (ROOT / "client/src/utils/cropPlantingData.ts").read_text(encoding="utf-8")
        crop_matches = re.findall(
            r'"(?:id|fruitId)":\s*(\d+),\s*\n\s*"name":\s*"([^"]+)"[\s\S]{0,260}?"price":\s*(\d+)',
            crop_ts,
        )
        self.assertGreater(len(crop_matches), 200)
        for sid, name, price in crop_matches:
            iid, expected = int(sid), int(price)
            self.assertIn(iid, by_id, f"Crop item missing in material_prices.json: {iid} {name}")
            self.assertEqual(
                by_id[iid]["sellPrices"][0],
                expected,
                f"Price mismatch for {iid} {name}",
            )


if __name__ == "__main__":
    unittest.main()
