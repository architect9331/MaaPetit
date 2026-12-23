"""Offline tests for the shared visit and gift actions. No account screenshots."""

from types import SimpleNamespace as NS
from unittest.mock import Mock

import numpy as np
import pytest

from maapetit.agent.action import npc_chat as chat
from maapetit.agent.action import npc_visit as visit


def test_map_filters_exclusions_and_deduplicates_aliases(monkeypatch):
    names = ["云果", "缇卡", "媞卡", *visit.EXCLUDED, "未知"]
    runtime = Mock(stopped=False, capture_horizontal_scale=1.0)
    runtime.ocr.side_effect = [[NS(text=name)] for name in names]
    monkeypatch.setattr(visit.maps, "MAP_PORTRAIT_XS", range(len(names)))
    monkeypatch.setattr(visit.maps, "open_map", Mock(return_value=True))
    monkeypatch.setattr(
        visit.maps, "switch_map_category_tab", Mock(return_value=NS(clicked=True, detected_category="友邻"))
    )
    close = Mock()
    monkeypatch.setattr(visit.maps, "close_map_safe", close)
    monkeypatch.setattr(visit.maps, "slot_has_portrait", Mock(return_value=True))
    assert visit._scan_neighbors(runtime) == ["云果", "缇卡"]
    close.assert_called_once_with(runtime)


@pytest.mark.parametrize("mode", ["chat", "gift", "both"])
def test_visit_navigates_once(mode, monkeypatch):
    runtime = Mock(stopped=False)
    config = chat.parse_npc_chat_params(dict(target_mode="云果", max_rounds=1))
    probe = Mock(side_effect=["not_found", "in_dialogue", "in_dialogue"])
    nav = Mock(return_value=True)
    gift = Mock(return_value=(True, "ok"))
    session = Mock(return_value=NS(completed_rounds=1, exit_reason=""))
    monkeypatch.setattr(chat, "_try_open_nearby_dialogue", probe)
    monkeypatch.setattr(chat, "_track_and_navigate", nav)
    monkeypatch.setattr(chat, "_run_dialogue_session", session)
    monkeypatch.setattr(visit, "_give_gift", gift)
    assert visit._visit(runtime, None, None, config, mode)[0]
    assert nav.call_count == 1
    assert gift.call_count == int(mode != "chat")
    assert session.call_count == int(mode != "gift")
    if mode == "both":
        assert session.call_args.kwargs["hold_menu"]


def _screen(scale, **locations):
    frame = np.zeros((720, 1280, 3), dtype=np.uint8)
    for key, (x, y) in locations.items():
        ref = visit._template(key, scale)
        anchor = 0 if key in ("panel", "category") else 360
        y = round(anchor + (y - anchor) * scale)
        h, w = ref.shape
        frame[y : y + h, x : x + w] = ref[:, :, None]
    return frame


@pytest.mark.parametrize("scale", [1.0, 0.9])
@pytest.mark.parametrize("failure", ["", "wrong_name", "wrong_item", "pending"])
def test_gift_requires_verified_recipient_and_item(scale, failure, monkeypatch):
    runtime = Mock(stopped=False, capture_vertical_scale=scale, capture_horizontal_scale=1.0)
    cfg = chat.parse_npc_chat_params(dict(target_mode="云果"))
    menu = chat._FrameState(True, (), False, None, (chat.ChoiceItem("有礼物送你！", (870, 240, 150, 45)),))
    line = chat._FrameState(True, (), False, None, ())
    blank = chat._FrameState(False, (), False, None, ())
    states = iter([menu, line, line, blank])
    monkeypatch.setattr(chat, "_inspect_frame", lambda *a: next(states))
    monkeypatch.setattr(chat, "_check_dialogue_speaker", lambda *a: ("match", "云果"))
    config = dict(panel=(80, 24), category=(933, 17))
    empty = _screen(scale)
    grid = _screen(scale, **config)
    icon = _screen(scale, **config, icon=(1038, 324))
    detail = _screen(scale, **config, preview=(677, 83), title=(681, 215), give=(721, 462))
    frames = iter(
        [empty, empty]
        + [grid] * 30
        + [icon, detail, detail]
        + ([] if failure == "pending" else [empty, empty])
    )
    runtime.capture.side_effect = lambda: next(frames, detail)
    runtime.ui.is_main_hud.return_value = True

    def ocr(*, roi, frame):
        if roi[0] == 72:
            return [NS(text="赠礼：缇卡" if failure == "wrong_name" else "赠礼：云果")]
        if roi[0] == 636:
            return [NS(text="旷野木栅栏图纸" if failure == "wrong_item" else visit.FENCE)]
        return []

    runtime.ocr.side_effect = ocr
    ticks = iter(range(200))
    ok, _ = visit._give_gift(runtime, None, cfg, visit.FENCE, lambda: next(ticks))
    assert ok == (not failure)
    assert runtime.click_box.call_count == {"wrong_name": 1, "wrong_item": 2}.get(failure, 3)
    if failure != "wrong_name":
        scrolls = runtime.scroll_in_place.call_args_list + runtime.scroll.call_args_list
        assert len(scrolls) == 30
        assert all(c.kwargs["steps"] == 6 and c.args == (1020, 365) for c in scrolls)
    if not failure:
        assert runtime.press_key.call_count == 2


def test_combined_chat_leaves_menu_for_gift(monkeypatch):
    runtime = Mock(stopped=False)
    cfg = chat.parse_npc_chat_params(dict(target_mode="云果", max_rounds=1))
    menu = chat._FrameState(
        True,
        (),
        False,
        None,
        (
            chat.ChoiceItem("我们聊天吧？", (861, 181, 172, 44)),
            chat.ChoiceItem("有礼物送你！", (861, 241, 172, 44)),
            chat.ChoiceItem("晚点再聊。", (861, 310, 172, 44)),
        ),
    )
    bubble = chat._FrameState(True, (), False, None, ())
    monkeypatch.setattr(chat, "_inspect_frame", Mock(side_effect=[menu, bubble, menu]))
    monkeypatch.setattr(chat, "_find_text_input_cancel_box", Mock(return_value=None))
    ticks = iter(range(50))
    result = chat._run_dialogue_session(
        runtime,
        None,
        cfg,
        completed_rounds=0,
        consecutive_unavailable=0,
        clock=lambda: next(ticks),
        hold_menu=True,
    )
    assert result.completed_rounds == 1
    assert runtime.click_box.call_count == 1
    assert runtime.click_box.call_args.args[0] == menu.choices[0].box


def test_visit_options_are_opt_in():
    import json

    root = visit.RESOURCE.parent
    data = json.loads((root / "tasks/Routine.json").read_text("utf8"))
    tasks = {t["name"]: t for t in data["task"]}
    for name in ("npc_visit", "npc_gift"):
        assert not tasks[name]["default_check"]
        assert "NpcChat_Rounds" not in tasks[name]["option"]
    assert data["option"]["NpcVisit_Mode"]["default_case"] == "chat"
    choices = data["option"]["NpcVisit_Target"]["cases"]
    names = {
        c["pipeline_override"]["MaaPetit_NpcVisit"]["custom_action_param"]["target_mode"] for c in choices
    }
    assert {"all", "custom", "云果"} <= names
    assert visit.EXCLUDED.isdisjoint(names)
    assert (
        tasks["npc_gift"]["pipeline_override"]["MaaPetit_NpcVisit"]["custom_action_param"]["visit_mode"]
        == "gift"
    )
