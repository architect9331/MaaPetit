import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


def test_interface_reference():
    manifest = load("interface.json")
    fragments = [load(path) for path in manifest["import"]]
    options = {key for part in fragments for key in part.get("option", {})}
    tasks = {task["name"]: task for part in fragments for task in part.get("task", [])}
    for part in fragments:
        for preset in part.get("preset", []):
            assert {item["name"] for item in preset["task"]} <= tasks.keys()
        for section in ("task", "pretask", "setting"):
            for item in part.get(section, []):
                assert set(item.get("option", [])) <= options
        assert set(part.get("global_option", [])) <= options

    keys = load("options/GameKeys.json")
    game_keys = {key for key in options if key.startswith("GameKey_")}
    assert game_keys <= set(keys["global_option"])
    assert game_keys <= set(keys["setting"][0]["option"])
    profile = load("options/Runtime.json")["option"]["GameDisplayProfile"]
    for locale in ("zh-cn", "en-us"):
        doc = (ROOT / "docs" / locale / "protocol/interface-schema.md").read_text(encoding="utf-8")
        for locale_key, path in manifest["languages"].items():
            assert f'"{locale_key}": "{path}"' in doc or f"`{locale_key}` → `{path}`" in doc
        for item in profile["cases"]:
            assert f"`{item['name']}`" in doc
        for controller in manifest["controller"]:
            assert controller["name"] in doc
        for key in options | tasks.keys():
            assert f"| `{key}` |" in doc, key
