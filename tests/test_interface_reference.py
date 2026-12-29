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

    for part in fragments:
        for option in part.get("option", {}).values():
            for case in option.get("cases", []):
                assert set(case.get("option", [])) <= options


def test_custom_names_belong_only_to_custom_cases():
    routine = load("tasks/Routine.json")
    for parent, child in (("Nav_Mode", "Nav_CustomNpc"), ("NpcChat_Target", "NpcChat_CustomName"),
                          ("NpcChat_Rounds", "NpcChat_CustomRounds")):
        task = next(item for item in routine["task"] if parent in item.get("option", []))
        assert child not in task["option"]
        cases = routine["option"][parent]["cases"]
        assert [c["name"] for c in cases if child in c.get("option", [])] == ["custom"]
