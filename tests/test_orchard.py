"""林区执行只使用合成帧和输入替身。"""
from collections import Counter
import json
from pathlib import Path
import re
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import numpy as np
import pytest

from maapetit.agent.action import tree_chopping as tc
from maapetit.agent.action import tree_chopping_orchard as action
from maapetit.agent.action.tree_chopping_orchard import Controller, Options, run_orchard
from maapetit.agent.food_vision import FoodStatus
from maapetit.agent.game_view import GameViewport, REFERENCE_VIEWPORT
from maapetit.agent.orchard import OrchardError, Point, Pulse, Tree
from maapetit.agent.orchard_harvest import Attempt, HarvestLog
from maapetit.agent.task_control import TaskStopped
from tests.test_orchard_map import scene


def config(**overrides):
    return Options.parse({"route_style": "orchard_select", "orchard_code": "a123456789bc|642,174|", **overrides})


def test_blank_selection_only_scans_bad_code_and_unknown_mode_stop_before_input():
    assert config(orchard_code="").selection is None
    assert config().selection.trees == [Point(642, 174)]
    for params in ({"orchard_code": "invalid"}, {"route_style": "orchard"}, {"orchard_heading": "east"}):
        with pytest.raises(OrchardError):
            config(**params)


def fake_controller():
    c = Controller.__new__(Controller)
    c.opts = config()
    c.book = HarvestLog()
    c.rt = MagicMock(stopped=False, viewport=REFERENCE_VIEWPORT)
    c.adapter = MagicMock(generation=0)
    c.adapter.bindings.get.side_effect = lambda k: SimpleNamespace(kind="key", code=k)
    c.generation = 0
    return c


def test_simultaneous_pan_and_move():
    c = fake_controller()
    with patch.object(tc, "relative_camera", return_value=True) as move:
        c.pulse(Pulse(-70, 128, 103, -57, 128))
        assert [sum(call.args[i] for call in move.call_args_list) for i in (1,2)] == [103,-57]
    assert [s.args[0] for s in c.adapter.release_key.call_args_list] == ["left","forward"]
    assert sum(s.args[0] for s in c.adapter.wait.call_args_list) == pytest.approx(.128)


def test_focus_generation_stop_and_second_key_failure_release():
    c = fake_controller()
    c.adapter.wait.side_effect = TaskStopped()
    with pytest.raises(TaskStopped):
        c.pulse(Pulse(120,-120,duration_ms=120))
    assert {s.args[0] for s in c.adapter.release_key.call_args_list} == {"right","backward"}
    c.adapter.generation = 2
    with pytest.raises(OrchardError):
        c.pulse(Pulse(1, duration_ms=12))
    assert c.adapter._down.call_count == 2
    c = fake_controller()
    c.adapter._down.side_effect=[None,TaskStopped()]
    with pytest.raises(TaskStopped):
        c.pulse(Pulse(120,120,duration_ms=120))
    assert c.adapter.release_key.call_count == 2


def test_scan_has_no_swing_or_move():
    c = fake_controller()
    c.opts = config(orchard_code="")
    c.map_frame = MagicMock()
    c.harvest = MagicMock()
    c.walk = MagicMock()
    assert c.execute()
    c.map_frame.assert_called_once_with(scan=True)
    c.harvest.assert_not_called()
    c.walk.assert_not_called()


def test_map_opens_after_black_frames_and_waits_for_hud():
    c = fake_controller()
    c.vision = MagicMock()
    c.rt.capture_vertical_scale = 1.
    black = np.zeros((720,1280,3),np.uint8)
    world = scene()
    island = world.copy()
    island[20:60,1190:1230] = 255
    island[615:640,65:135] = (34,184,225)
    c.vision.is_tool_visible.side_effect = lambda frame, runtime: frame is world
    c.hud = lambda: world
    c.rt.capture.side_effect = [world,black,black,island,black,island,island,
                                island,island,black,island,world,world]
    with patch.object(tc, "_hold_binding_timed") as key:
        assert c.map_frame() is island
    assert [k.args[1] for k in key.call_args_list] == ["map","map"]


def test_map_already_open_uses_one_toggle():
    c = fake_controller()
    c.vision = MagicMock()
    c.rt.capture_vertical_scale = 1.
    world = scene()
    island = world.copy()
    island[20:60,1190:1230] = 255
    island[615:640,65:135] = (34,184,225)
    c.hud = lambda: world
    c.rt.capture.side_effect = [island]*5+[world,world]
    with patch.object(tc, "_hold_binding_timed") as key:
        assert c.map_frame() is island
    assert key.call_count == 1
    c.rt.capture.side_effect = None
    c.rt.capture.return_value = world
    with pytest.raises(OrchardError, match="地图切换超时"):
        c._wait_map(True)


def test_input_loss_releases_only_axes_still_held():
    c = fake_controller()
    c.adapter.wait.side_effect = [None, TaskStopped("focus")]
    with pytest.raises(TaskStopped):
        c.pulse(Pulse(-40, 120, duration_ms=120))
    assert [s.args[0] for s in c.adapter.release_key.call_args_list] == ["left", "forward"]


def test_interrupted_pickup_keeps_only_confirmed_pages(tmp_path):
    c = fake_controller()
    c.ledger = MagicMock(day="today")
    c.opts, c.folder = config(), tmp_path
    c.prompt = MagicMock(return_value=True)
    c.read_feed = MagicMock(side_effect=[
        (Counter(), None),
        (Counter({"碎木": 2}), None), (Counter({"碎木": 2}), None),
        (Counter({"热木": 1}), None),
    ])
    frame = scene()
    c.hud = MagicMock(side_effect=[frame, frame, frame, TaskStopped("focus")])
    tree = Tree("T", Point(640, 160), 1, 40.)
    attempt = c.book.begin(tree, tree.stand())
    attempt.reserved, attempt.levels = 3, (10, 9, 8)
    with pytest.raises(TaskStopped):
        c.collect(frame, attempt)
    result = json.loads((tmp_path / "last_run.json").read_text(encoding="utf8"))
    assert result["confirmed"] == {"T": {"碎木": 2}}
    assert result["by_item"] == {"碎木": 2}
    c.adapter.release_key.assert_called_once_with("interact")


@pytest.mark.parametrize("platform, info", [
    ("linux", {"type": "win32", "hwnd": 42}),
    ("win32", {"type": "linux", "hwnd": 42}),
    ("win32", {"type": "win32"}),
])
def test_wrong_platform_never_opens_a_map_or_allocates_an_input_adapter(monkeypatch, platform, info):
    rt = MagicMock()
    rt.controller.info = info
    monkeypatch.setattr(action.sys, "platform", platform)
    with patch.object(action, "Controller") as controller:
        assert not run_orchard(rt, {"route_style": "orchard_select"})
    controller.assert_not_called()
    rt._foreground_input.assert_not_called()
    assert "Windows" in rt.log.call_args.args[0]


def test_ultrawide_game_capture_stops_before_any_input_even_with_a_stale_profile():
    c = fake_controller()
    c.rt.viewport = GameViewport((3440, 1440), 0, 1440)
    c.rt.capture.return_value = scene()
    c.hud = MagicMock(return_value=scene())
    c.vision = MagicMock()
    with patch.object(tc, "_hold_binding_timed") as key:
        with pytest.raises(OrchardError, match="16:10"):
            c.map_frame()
    key.assert_not_called()
    c.rt.swipe.assert_not_called()


def test_non_chinese_map_never_starts_a_scan_or_moves():
    c = fake_controller()
    c.opts = config(orchard_code="")
    island = scene()
    island[20:60,1190:1230] = 255
    island[615:640,65:135] = (34,184,225)
    c.rt.capture.return_value = island
    c.rt.find_text.return_value = None
    c.scan, c.close_map, c.hud = MagicMock(), MagicMock(), MagicMock()
    with pytest.raises(OrchardError, match="简体中文"):
        c.execute()
    c.scan.assert_not_called()
    c.rt.swipe.assert_not_called()
    c.adapter._down.assert_not_called()


@pytest.mark.parametrize("operation", ["map", "pitch", "yaw"])
def test_cleanup_never_masks_the_original_error(operation):
    c = fake_controller()
    raw = scene()
    raw[20:60,1190:1230] = 255
    raw[615:640,65:135] = (34,184,225)
    c.rt.capture.return_value = raw
    primary, secondary = OrchardError("原始定位异常"), OrchardError("恢复失败")
    c.scan = c.hud = MagicMock(side_effect=primary)
    c.close_map = c.play = MagicMock(side_effect=secondary)
    c.pulse = MagicMock()
    with pytest.raises(OrchardError) as caught:
        if operation == "map":
            c.map_frame(scan=True)
        elif operation == "pitch":
            c.probe_canopy(raw)
        else:
            with c.swing_view(Tree("A", Point(644, 158), 1, 40), raw):
                pytest.fail("不可挥斧")
    assert caught.value is primary
    assert any("恢复失败" in note for note in caught.value.__notes__)


def test_axe_icon_hidden_during_swing_and_stop_safely():
    c = fake_controller()
    c.vision, c.food, c.dialogue, c.ledger = MagicMock(), MagicMock(), MagicMock(), MagicMock()
    c.ledger.count.return_value = 0
    c.food.inspect.return_value = FoodStatus(True, False, True)
    c.vision.is_tool_visible.side_effect = [False,False,True]
    c.dialogue.detect.return_value = None
    c.energy = MagicMock(side_effect=[None, None, 24, 23, 22, 22, 22])
    # 连击期间有 7 个体力检查点，松开后第 3 帧恢复操作界面。
    c.rt.capture.side_effect = [scene() for _ in range(10)]
    tree = Tree("T01",Point(620,160),-1,36)
    c.save_progress = MagicMock()
    attempt = Attempt(tree, tree.stand())
    c.swing(attempt, scene())
    assert attempt.hit
    c.ledger.count.assert_called_with(tree,reserve=True,batch=3)
    c.adapter.release_key.assert_called_once_with("primary_action")
    c.adapter.wait.side_effect=TaskStopped("test")
    with pytest.raises(TaskStopped):
        c.swing(Attempt(tree, tree.stand()), scene())
    assert c.adapter.release_key.call_count == 2


def test_uses_faster_exhaustion_check_without_a_fourth_swing():
    c = fake_controller()
    c.vision, c.food, c.dialogue, c.ledger = MagicMock(), MagicMock(), MagicMock(), MagicMock()
    c.ledger.count.return_value = 0
    c.food.inspect.side_effect = [FoodStatus(True, False, True), FoodStatus(True, True, True)]
    c.dialogue.detect.return_value = None
    c.rt.capture.side_effect = [scene(), scene(), scene()]
    c.energy = MagicMock(side_effect=[1, 1, 0, 0])
    c.save_progress = MagicMock()
    tree = Tree("A", Point(654, 159), 1, 40.)
    attempt = Attempt(tree, Point(642, 174))
    c.swing(attempt, scene())
    assert attempt.hit and attempt.levels[-1] == 0
    assert c.adapter.wait.call_count == 2
    c.ledger.count.assert_called_with(tree, reserve=True, batch=3)
    c.adapter.release_key.assert_called_once_with("primary_action")
    assert c.adapter._down.call_count == 1


def test_waits_for_a_stable_marker_after_open():
    c = fake_controller()
    c.rt.capture_vertical_scale = 1.
    frames = [scene() for _ in range(3)]
    c.rt.capture.side_effect = frames
    with patch.object(action, "map_open", return_value=True), patch.object(
        action, "player", side_effect=[Point(600, 185), Point(611, 185), Point(611.5, 185)]
    ):
        assert c._wait_map(True) is frames[-1]
    assert c.rt.capture.call_count == 3
    c.adapter._down.assert_not_called()


def test_low_stamina_requires_two_readings_and_a_verified_refill_before_swing():
    def runner(feed):
        c = fake_controller()
        c.opts = config(auto_eat=True)
        c.hud, c.food, c.vision, c.dialogue = MagicMock(), MagicMock(), MagicMock(), MagicMock()
        c.food.inspect_resident.return_value = FoodStatus(True, False, True)
        c.energy = MagicMock(side_effect=feed)
        return c
    with patch.object(tc, "_ensure_stamina", return_value=(True, 1, None)) as eat:
        runner([1, 16]).ensure_stamina()
        assert not eat.called
        runner([1, 1, 30]).ensure_stamina()
        assert eat.call_count == 1
        with pytest.raises(OrchardError, match="体力"):
            runner([2] * 10).ensure_stamina()
        assert eat.call_count == 2


def test_pans_a_short_distance_when_player_is_hidden_by_bottom_dock():
    c = fake_controller()
    c.opts = config(orchard_code="0123456789ab|1080,615|")
    shown = scene()
    shown[20:60, 1190:1230] = 255
    shown[615:640, 65:135] = (34, 184, 225)
    hidden = shown.copy()
    hidden[118:130, 615:666] = 0
    hidden[595:608, 1050:1110] = 245
    c.rt.capture_vertical_scale = 1.
    c.rt.capture.return_value = hidden
    c.rt.swipe.return_value = True
    c._wait_map = MagicMock(side_effect=[hidden, hidden, hidden, shown])
    c.close_map, c.hud = MagicMock(), MagicMock()
    with patch.object(action, "locate_player_on_map_4way", return_value={"found": False}) as spiral:
        assert c.map_frame() is shown
    assert c.rt.swipe.call_count == 2 and not spiral.called
    x1, y1, x2, y2 = c.rt.swipe.call_args.args
    assert 0 < y1 - y2 < 200 and 0 < x1 - x2 < 110
    c.close_map.assert_called_once()


def test_bottom_nameplate_can_trigger_short_pan_despite_unrelated_arrow_at_top():
    c = fake_controller()
    c.opts = config(orchard_code="0123456789ab|1100,615|")
    c.rt.capture_vertical_scale = 1.
    hidden = scene()
    hidden[20:60, 1190:1230] = 255
    hidden[615:640, 65:135] = (34, 184, 225)
    visible = hidden.copy()
    hidden[118:130, 615:666] = 0
    c.rt.capture.return_value = hidden
    c.rt.swipe.return_value = True
    c._wait_map = MagicMock(return_value=visible)
    with patch.object(action, "plan_pan_direction", return_value=("north", 200, "pull_off_screen")):
        assert c._short_pan(hidden) is None and not c.rt.swipe.called
        hidden[590:606, 1060:1130] = 245
        assert c._short_pan(hidden) is visible
    assert c.rt.swipe.call_count == 1 and c.rt.swipe.call_args.args[1] > c.rt.swipe.call_args.args[3]


@pytest.mark.parametrize("err", [PermissionError("denied"), TaskStopped("stop")])
def test_write_permission_hint_or_manual_stop_always_releases_inputs(monkeypatch, err):
    rt = MagicMock()
    rt.controller.info = {"type": "win32", "hwnd": 42}
    monkeypatch.setattr(action.sys, "platform", "win32")
    with patch.object(action, "Controller") as cls, patch.object(action, "progress_overlay"):
        controller = cls.return_value
        controller.opts = config(orchard_code="")
        controller.execute.side_effect = err
        if isinstance(err, PermissionError):
            assert not run_orchard(rt, {"route_style": "orchard_select"})
            assert "写入权限" in rt.log.call_args.args[0]
        else:
            with pytest.raises(TaskStopped, match="stop"):
                run_orchard(rt, {"route_style": "orchard_select"})
        controller.adapter.release.assert_called_once()


def test_single_map_entry_and_optional_code_share_the_same_task_contract():
    root = Path(__file__).resolve().parents[1]
    opts = json.loads((root / "tasks/TreeChopping.json").read_bytes())["option"]
    route = opts["TreeChopping_Route"]
    assert route["default_case"] == "line"
    cases = [case for case in route["cases"] if case["name"].startswith("orchard")]
    assert [case["name"] for case in cases] == ["orchard_select"]
    assert cases[0]["option"] == ["TreeChopping_OrchardCode", "TreeChopping_OrchardHeading", "TreeChopping_AutoEat"]
    code = opts["TreeChopping_OrchardCode"]["inputs"][0]
    assert code["default"] == "" and re.fullmatch(code["verify"], "")
    assert re.fullmatch(code["verify"], "01234abcdef0|125,140;-51,-53|212,110")
    for bad in ("abc", "01234abcdef0||", "01234abcdef0|1,,2|", "01234abcdef0|1,1|1,2;"):
        assert not re.fullmatch(code["verify"], bad)


def test_selected_tree_round_trip_counts_only_new_wood_then_skips_on_restart(tmp_path, monkeypatch):
    import maapetit.agent.account_state as acct
    from maapetit.agent.orchard import player
    from maapetit.agent.orchard_map import Atlas, publish

    monkeypatch.setattr(acct, "STATE_PATH", tmp_path / "account.json")
    island = scene()
    island[118:130, 615:666] = 0
    island[131:143, 616:667] = 245
    path = publish(tmp_path, Atlas(island), player(island))
    token = json.loads(path.read_text("utf8").split("const data=", 1)[1].split(";\n", 1)[0])["version"]
    c = fake_controller()
    c.opts = config(orchard_code=token + "|654,159|")
    c.folder, c.ledger = tmp_path, action.Ledger(tmp_path)
    world = np.full_like(island, (137, 59, 90))
    c.map_frame = MagicMock(return_value=island)
    c.rt.capture.return_value = world
    c.vision, c.dialogue, c.food = MagicMock(), MagicMock(), MagicMock()
    c.food.inspect_resident.return_value = FoodStatus(False, False, False)
    c.food.inspect.return_value = FoodStatus(True, False, True)
    c.dialogue.detect.return_value = None
    c.energy = MagicMock(side_effect=[11, 10, 9, 8, 8])
    now = 0.
    presses = []

    def wait(seconds, **kwargs):
        nonlocal now
        now += seconds

    def read_feed(_):
        pickup = [t for k, t in presses if k == "interact"]
        if pickup and 1.05 <= now - pickup[-1] <= 2:
            return Counter({"碎木": 1} if len(pickup) == 1 else {"热木": 3}), None
        return Counter(), None

    c.adapter.wait.side_effect = c.rt.sleep.side_effect = wait
    c.adapter._down.side_effect = lambda key: presses.append((key.code, now))
    c.read_feed = read_feed
    def prompt(_):
        # 开场有旧掉落，之后每完成一次连击出现一组新掉落。
        keys = [key for key, _ in presses]
        return keys.count("interact") == keys.count("primary_action")

    c.prompt = prompt
    monkeypatch.setattr(action, "time", SimpleNamespace(monotonic=lambda: now))
    monkeypatch.setattr(tc, "ensure_axe_equipped", lambda *a: True)
    monkeypatch.setattr(tc, "_ensure_walk_mode", lambda *a: None)
    assert c.execute()
    assert [k for k, _ in presses if k != "right"] == ["interact", "primary_action", "interact"]
    snapshot = json.loads((tmp_path / "last_run.json").read_text("utf8"))
    assert snapshot["confirmed"] == {"T01": {"热木": 3}}
    assert snapshot["unassigned"] == {"碎木": 1}
    c.ledger, c.book = action.Ledger(tmp_path), HarvestLog()
    before = presses.copy()
    assert c.execute() and not c.book.total and presses == before
    c.map_frame.assert_called_once()


def test_zero_template_recovers_exhausted_frame_without_a_digit_but_not_a_toast():
    c = fake_controller()
    c.food = MagicMock()
    c.rt.capture_vertical_scale = 1.
    c.rt.ocr.return_value = []
    c.food.inspect.side_effect = [FoodStatus(True, True, True), FoodStatus(False, True, True),
                                  FoodStatus(True, False, True, low_stamina_toast=True)]
    assert c.energy(scene()) == 0
    assert c.energy(scene()) is None
    assert c.energy(scene()) is None


def test_visible_but_unreadable_stamina_does_not_grant_an_attempt():
    c = fake_controller()
    c.food = MagicMock()
    c.food.inspect_resident.return_value = FoodStatus(True, False, True)
    c.energy = MagicMock(return_value=None)
    c.hud = MagicMock(return_value=scene())
    with pytest.raises(OrchardError, match="体力"):
        c.ensure_stamina()
    c.adapter._down.assert_not_called()


def test_short_pan_uses_the_matching_bottom_label_even_when_a_distant_point_is_first():
    c = fake_controller()
    c.opts = config(orchard_code="0123456789ab|580,-90;1100,607;230,610|")
    hidden = scene()
    hidden[118:130, 615:666] = 0
    hidden[590:607, 194:266] = 255
    c.drag = MagicMock()
    c._wait_map = MagicMock(return_value=scene())
    with patch.object(action, "plan_pan_direction", return_value=("north", 200, "pull_off_screen")):
        assert c._short_pan(hidden) is not None
    start, end = c.drag.call_args.args
    assert start[0] < end[0] and start[1] > end[1]


def test_a_contradictory_digit_does_not_get_replaced_by_the_zero_template():
    c = fake_controller()
    c.rt.capture_vertical_scale = 1.
    c.food = MagicMock()
    c.food.inspect.return_value = FoodStatus(True, True, True)
    c.rt.ocr.return_value = [SimpleNamespace(text="12", score=.97)]
    assert c.energy(scene()) is None
