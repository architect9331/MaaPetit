"""Build ``resource/data/bag_items.json``: what the backpack scan can find in the tabs other than 家具 and 服装.

One item per line: the game's id, its name, its quality (1 to 5, 0 where no table of the repository
has it) and 1 when another item has the same picture. A scan opens every cell of such an item to
read its name; any other item it opens once and then knows by its look (``seen_cells``).

The names are those of ``client/src/data/gametaItemNames.json``, so run ``sync_gameta_item_names.py``
first after a game update. What looks the same is in ``living_alike.json`` (``build_living_atlas.py``). ``material_prices.json`` has the qualities, and the name the game shows
where the two differ (碎石 is 石制 in the other table). Of two items with one name, only the first is
listed, unless the qualities of both are known and differ (竹子 is a wood and a plant).

Usage: uv run --no-project python scripts/build_bag_items.py [--check]
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "resource/data"
TARGET = DATA / "bag_items.json"
# The groups of ids that can be in the backpack, by their thousands: tools, materials, creatures,
# plants, tickets, crops, grounds of the planet, dishes, recipes and the cards of furniture (创想卡).
GROUPS = {20, 22, 25, 27, 30, 41, 42, 43, 44, 48, 50, 51, 52, 53, 54, 56, 90, 111, 112, 120, 121, 122, 200, 201,
          1110, 1111, 2000, 2010, 2040, 2110, 2140, 11140, 11145, 11150}
NO_ITEM = re.compile("test|测试|废弃|占位|范围|预注册")
# One picture for many: the seedlings of all flowers, buildings, and what no source here has a picture
# of (withered plants, recipes, blueprints).
SHARED = re.compile("花苗[0-9]*$|^枯萎|^菜谱|^秘方|^蓝图|的建筑")
OF_A_CHARACTER = 48  # creatures of a story, drawn like the common one, which is the one people have
HARDLY_DIFFER = {"迎客松苗", "迎客松幼苗"}  # in the game; the second has no icon
# Cards show their furniture at half its size: pieces whose icons are this much alike (in percent).
SAME_CARD = 88


def load(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def item_list() -> str:
    """The text of ``TARGET``."""
    priced = {item["id"]: item for item in load(DATA / "material_prices.json")["items"]}
    living = {name for section in load(DATA / "living_items.json").values() for _, name, _ in section}
    pairs = load(DATA / "living_alike.json")
    alike = {name for one, other, percent in pairs["furniture"] if percent >= SAME_CARD for name in (one, other)}
    names = {int(number): name for number, name in load(ROOT / "client/src/data/gametaItemNames.json").items()}
    names |= {number: item["name"] for number, item in priced.items()}
    ids: dict[str, int] = {}
    for number in sorted(names, key=lambda number: (number not in priced, number)):  # of two with one name
        name = names[number]
        if number // 1000 in GROUPS and name not in living and not NO_ITEM.search(name):
            ids.setdefault(name, number)

    of_a_character = {name for name, number in ids.items() if number // 1000 == OF_A_CHARACTER}
    same = {name for one, other, _ in pairs["goods"] if not {one, other} & of_a_character for name in (one, other)}

    def shares_its_picture(name: str) -> bool:
        return (SHARED.search(name) is not None or name in same | HARDLY_DIFFER | of_a_character
                or name.removeprefix("创想卡：") in alike)

    def quality(number: int) -> int:
        return int(priced[number]["quality"]) + 1 if number in priced else 0

    twins = {number: item["name"] for number, item in priced.items()
             if ids.get(item["name"], number) in priced and quality(number) != quality(ids.get(item["name"], number))
             and number // 1000 in GROUPS}
    listed = {number: name for name, number in ids.items()} | twins
    rows = [[number, name, quality(number), int(shares_its_picture(name))] for number, name in sorted(listed.items())]
    return "[\n" + ",\n".join(" " + json.dumps(row, ensure_ascii=False) for row in rows) + "\n]\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="Only say whether the file is up to date")
    if parser.parse_args().check:
        current = TARGET.is_file() and TARGET.read_text(encoding="utf-8") == item_list()
        raise SystemExit(None if current else f"{TARGET.name} is out of date: run this script again.")
    TARGET.write_text(item_list(), encoding="utf-8", newline="\n")
    print(f"{TARGET.name}: {len(load(TARGET))} items")
