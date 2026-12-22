import json
from pathlib import Path

from maapetit.agent.action.recipe_hint import recipe_card
from maapetit.agent.cooking_text import CookingText
from maapetit.agent.next.l3.cooking_stove import CookRun
from maapetit.agent.next.l4.cooking_auto_cook import STOP_TEXT, _done
from maapetit.agent.next.l4.cooking_inventory_scan import InventoryTally, _progress as inventory_progress
from maapetit.agent.next.l4.cooking_recipe_scan import _progress as recipe_progress


def test_vietnamese_overlay_uses_client_locale_and_keeps_ocr_names(monkeypatch):
    monkeypatch.setattr("maapetit.agent.cooking_text.mxu_config", lambda root: {"settings": {"language": "vi-VN"}})
    text = CookingText.load()
    root = Path(__file__).resolve().parents[1]
    recipes = json.loads((root / "resource/data/cuisine_recipes.json").read_text(encoding="utf8"))
    for recipe in recipes:
        name = recipe["name"]
        assert text(name) != name
        assert recipe_card(recipe, text).startswith(text(name))
        assert recipe_card(recipe).startswith(name)
        assert all(text(slot["label"]) != slot["label"] for slot in recipe["ingredients"])
    assert "Món Đơn Giản" in recipe_progress("简单", 0, t=text)
    assert "trang 3" in inventory_progress(InventoryTally(), 3, t=text)


def test_missing_or_other_locale_falls_back_to_original(monkeypatch):
    monkeypatch.setattr("maapetit.agent.cooking_text.locale.getlocale", lambda: ("en_US", "UTF-8"))
    for settings in ({}, {"language": "zh-CN"}, {"language": "unknown"}):
        monkeypatch.setattr("maapetit.agent.cooking_text.mxu_config", lambda root: {"settings": settings})
        assert CookingText.load()("煮锅") == "煮锅"

def test_progress_counts_and_stop_reasons_follow_the_task_locale(monkeypatch):
    monkeypatch.setattr("maapetit.agent.cooking_text.mxu_config", lambda root: {"settings": {"language": "system"}})
    monkeypatch.setattr("maapetit.agent.cooking_text.locale.getlocale", lambda: ("vi_VN", "UTF-8"))
    text = CookingText.load()
    run = CookRun(rounds=2, portions=7)
    assert _done(run, 12, t=text) == "Đã nấu 7/12 phần (2 vòng)"
    assert _done(run, 0, 3, text) == "Đã xong 2/3 vòng"
    assert _done(run, 0, t=text) == "Đã xong 2 vòng"
    assert all(text(reason) != reason for reason in STOP_TEXT.values())
    assert text.detail("背包已满") == "Túi đã đầy"
    assert text.detail("unknown diagnostic") == "Xem chi tiết trong nhật ký."
    assert CookingText().detail("unknown diagnostic") == "unknown diagnostic"
    assert text("正在为第 {slot} 格{action}「{name}」", slot=1, action=text("选择"), name=text("鲑鱼")) == (
        "Chọn Cá Hồi Chinook cho ô 1"
    )
