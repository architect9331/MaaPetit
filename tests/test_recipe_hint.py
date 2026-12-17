import json
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest

from maapetit.agent.action import recipe_hint as hint

from maapetit.agent.action.recipe_hint import overlay_frame, read_dish, recipe_card, recipe_key
from maapetit.agent.game_view import DisplayProfile


ROOT = Path(__file__).resolve().parents[1]


def test_reads_pending_card_and_manual_exploration_picker():
    frame = np.zeros((720, 1280, 3), dtype=np.uint8)
    runtime = Mock()
    vision = Mock()
    vision.detect_explore_button.return_value = object()
    runtime.ocr.return_value = [SimpleNamespace(score=0.99, text="番茄烤薯饼")]

    assert read_dish(runtime, vision, frame) == "番茄烤薯饼"
    assert runtime.ocr.call_args.kwargs["frame"].shape == (96, 390, 3)

    vision.detect_explore_button.return_value = None
    vision.detect_cook_button.return_value = object()
    runtime.ocr.side_effect = [
        [SimpleNamespace(score=0.99, text="探索菜肴")],
        [SimpleNamespace(score=0.99, text="恬恬米果酿")],
        [SimpleNamespace(score=0.99, text="自由烹饪")],
    ]
    assert read_dish(runtime, vision, frame) == "恬恬米果酿"
    assert read_dish(runtime, vision, frame) == ""


def test_letterboxed_and_ultrawide_frames_are_normalized():
    frame = np.full((1200, 1920, 3), 180, dtype=np.uint8)
    frame[:60] = frame[-60:] = 0
    normalized = overlay_frame(frame, DisplayProfile.FULLSCREEN)
    assert normalized is not None and normalized.shape == (720, 1280, 3)
    assert normalized.min() == 180
    assert overlay_frame(frame, DisplayProfile.WINDOWED) is None

    frame = np.full((1440, 3440, 3), 180, dtype=np.uint8)
    normalized = overlay_frame(frame, DisplayProfile.ULTRAWIDE)
    assert normalized is not None and normalized.shape == (720, 1280, 3)


def test_hint_preserves_recipe_quality_and_has_no_automation_options():
    recipes = json.loads((ROOT / "resource/data/cuisine_recipes.json").read_bytes())
    recipe = next(recipe for recipe in recipes if recipe_key(recipe["name"]) == recipe_key("海鲜 大铺面"))
    assert "海鲜 ×1  特优（紫色）" in recipe_card(recipe)

    cooking = json.loads((ROOT / "tasks/Cooking.json").read_bytes())
    hint, = [task for task in cooking["task"] if task["name"].startswith("recipe_")]
    assert hint["name"] == "recipe_hint"
    assert hint["controller"] == ["petit_windows"]
    assert hint["default_check"] is False
    assert not hint.get("option")
    pipeline = json.loads((ROOT / "resource/pipeline/common.json").read_bytes())
    assert pipeline[hint["entry"]]["custom_action"] == "maapetit.recipe_hint"


@pytest.mark.parametrize("exit_reason", ["stop", "closed", "exception"])
def test_overlay_hides_on_focus_loss_and_cleans_up(monkeypatch, exit_reason):
    runtime = Mock(stopped=False)
    runtime.controller.info = {"type": "win32", "hwnd": 42}
    runtime.display_profile = DisplayProfile.WINDOWED
    runtime.controller.cached_image = np.zeros((720, 1280, 3), dtype=np.uint8)
    window = Mock()
    window.game_is_foreground.return_value = True
    overlay = window.Overlay.return_value
    monkeypatch.setitem(sys.modules, "maapetit.agent._win32_progress_window", window)
    monkeypatch.setattr(hint.sys, "platform", "win32")
    monkeypatch.setattr(hint, "Runtime", Mock(return_value=runtime))
    monkeypatch.setattr(hint, "CookingVision", Mock())
    monkeypatch.setattr(hint, "read_dish", Mock(return_value="番茄烤薯饼"))

    def advance_poll(_interval):
        if overlay.display.call_count and window.game_is_foreground.return_value:
            window.game_is_foreground.return_value = False
            return
        if window.game_is_foreground.return_value:
            return  # The first OCR observation must be confirmed by another frame.
        assert overlay.hide.call_count == 2
        if exit_reason == "exception":
            raise OSError("poll failed")
        if exit_reason == "closed":
            window.game_exists.return_value = False
        else:
            runtime.stopped = True

    monkeypatch.setattr(hint, "wait_for_poll", advance_poll)
    run = hint.RecipeHintAction.run.__wrapped__
    if exit_reason == "exception":
        with pytest.raises(OSError, match="poll failed"):
            run(hint.RecipeHintAction(), None, None)
    else:
        assert run(hint.RecipeHintAction(), None, None)

    overlay.display.assert_called_once()
    overlay.close.assert_called_once()
    window.restore_dpi.assert_called_once_with(window.configure_dpi.return_value)
    assert runtime.controller.post_screencap.call_count == 2
    runtime.sleep.assert_not_called()
    runtime.click.assert_not_called()
    runtime.press_key.assert_not_called()
