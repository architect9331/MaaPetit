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


def test_chinese_and_unknown_locale_keep_original(monkeypatch):
    monkeypatch.setattr("maapetit.agent.cooking_text.locale.getlocale", lambda: ("en_US", "UTF-8"))
    for settings in ({"language": "zh-CN"}, {"language": "unknown"}):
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
    assert "unknown diagnostic" in text.detail("unknown diagnostic")
    assert CookingText().detail("unknown diagnostic") == "unknown diagnostic"
    assert text("正在为第 {slot} 格{action}「{name}」", slot=1, action=text("选择"), name=text("鲑鱼")) == (
        "Chọn Cá Hồi Chinook cho ô 1"
    )


def test_all_client_languages_translate_overlay_and_keep_error_context(monkeypatch):
    from maapetit.agent.action.recipe_explore import finish_batch
    from unittest.mock import Mock

    for lang in ("vi-VN", "en-US", "zh-TW", "ja-JP", "ko-KR"):
        monkeypatch.setattr("maapetit.agent.cooking_text.mxu_config", lambda root: {"settings": {"language": lang}})
        t = CookingText.load()
        assert t.words
        assert "item 123" in t.detail("item 123")
        assert t("正在检查厨具和食材") != "正在检查厨具和食材"
        output = []
        finish_batch(Mock(stopped=False), output.append, "批量解锁", "未发现待掌握菜谱", 4, 2, t=t)
        assert output and "4" in output[-1] and "2" in output[-1]
        assert "批量解锁" not in output[-1]


def test_release_cooking_names_match_source_for_all_languages(monkeypatch, tmp_path):
    import shutil
    import release

    data = tmp_path / "resource/data"
    data.mkdir(parents=True)
    shutil.copy(release.ROOT / "resource/data/cooking_overlay.json", data)
    release.write_cooking_names(tmp_path)
    bundle = json.loads((data / "cooking_overlay.json").read_text(encoding="utf8"))
    packed = json.loads((data / "cooking_names.json").read_text(encoding="utf8"))
    for lang in bundle["languages"]:
        monkeypatch.setattr("maapetit.agent.cooking_text.mxu_config", lambda root: {"settings": {"language": lang}})
        monkeypatch.setattr("maapetit.agent.cooking_text.app_root", lambda: release.ROOT)
        source = CookingText.load()
        monkeypatch.setattr("maapetit.agent.cooking_text.app_root", lambda: tmp_path)
        installed = CookingText.load()
        assert packed[lang]
        for name in packed[lang].keys() | bundle["messages"].keys():
            assert installed(name) == source(name)


def test_overlay_templates_keep_all_placeholders():
    from string import Formatter

    def fields(value):
        return sorted(key for _, key, _, _ in Formatter().parse(value) if key)

    data = Path(__file__).resolve().parents[1] / "resource/data"
    bundle = json.loads((data / "cooking_overlay.json").read_text(encoding="utf8"))
    for source, row in bundle["messages"].items():
        assert len(row) == len(bundle["languages"])
        for template in row:
            assert template.strip() and fields(template) == fields(row[0]), source
        if fields(source):
            assert fields(source) == fields(row[0])
