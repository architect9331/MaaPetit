"""A/B 共用核验口径。图像、时钟和输入均由测试提供，绝不连接游戏。"""
from collections import Counter
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import cv2
import numpy as np
import pytest

from maapetit.agent.action import tree_chopping_orchard as action
from maapetit.agent.action.tree_chopping_orchard import Ledger, Options, tc
from maapetit.agent.food_vision import FoodStatus
from maapetit.agent.orchard import OrchardError, Point, Pulse, Tree
from maapetit.agent.orchard_flow import MovingPickup, SceneTrack, Transfer, look_while_walking
from maapetit.agent.orchard_harvest import Attempt
from maapetit.agent.orchard_map import OX, OY, Selection, cell, terrain
from maapetit.agent.orchard_navigation import Route
from maapetit.agent.orchard_report import RunTiming
from maapetit.agent.task_control import TaskStopped
from tests.test_orchard import fake_controller, config, scene


def woods():
    f = np.full((720, 1280, 3), (38, 106, 54), np.uint8)
    rng = np.random.default_rng(4)
    for x, y in rng.integers((170, 148), (1100, 595), (500, 2)):
        cv2.rectangle(f, (x, y), (x+12, y+17), (18, 42, 79), -1)
        cv2.circle(f, (x+4, y+12), 3, (55, 96, 141), -1)
    return f


def shifted(f, dx, dy):
    return cv2.warpAffine(f, np.float32([[1, 0, dx], [0, 1, dy]]), (1280, 720), borderMode=cv2.BORDER_REFLECT)


def trees():
    return [Tree("T01", Point(654, 159), 1, 40), Tree("T02", Point(655, 194), 1, 40)]


def test_orchard_pace_defaults_and_options():
    assert config().pace == "steady"
    assert config(orchard_pace="flow").pace == "flow"
    with pytest.raises(OrchardError):
        config(orchard_pace="turbo")
    root = Path(__file__).resolve().parents[1]
    options = json.loads((root / "tasks/TreeChopping.json").read_bytes())["option"]
    key = "TreeChopping_OrchardPace"
    assert {c["name"] for c in options["TreeChopping_Route"]["cases"] if key in c["option"]} == {
        "orchard", "orchard_select"}
    assert options[key]["default_case"] == "steady"
    for lang in ("zh_cn", "en_us"):
        labels = json.loads((root / f"resource/i18n/{lang}.json").read_bytes())
        for case in options[key]["cases"]:
            assert labels[case["label"][1:]]
            assert case["pipeline_override"]["MaaPetit_TreeChopping"]["custom_action_param"]["orchard_pace"] == case["name"]


def test_scene_track_requires_consistent_direction_and_visible_landmarks():
    f = woods()
    track = SceneTrack(f)
    forward = Pulse(forward_ms=150, duration_ms=150)
    assert track.usable
    assert track.follows(SceneTrack(shifted(f, 1, 18)), forward)
    assert not track.follows(SceneTrack(shifted(f, 2, -16)), forward)
    assert not track.follows(SceneTrack(f), forward)
    assert not track.follows(SceneTrack(f*0), forward)
    assert not track.follows(SceneTrack(shifted(f, 1, 18)), Pulse(0, 150, 0, 12, 150))
    just_hud = np.zeros_like(f)
    just_hud[365:507, 25:275] = f[365:507, 25:275]
    assert not SceneTrack(just_hud).usable


def test_tilt_is_balanced_and_only_on_long_legs():
    steps = (Pulse(0, 150, duration_ms=150),) * 5
    moved = look_while_walking(steps)
    assert moved[0].dy > 0 and sum(p.dy for p in moved) == 0
    assert all(not p.dx for p in moved)
    assert [(p.right_ms, p.forward_ms, p.duration_ms) for p in steps] == [
        (p.right_ms, p.forward_ms, p.duration_ms) for p in moved]
    assert look_while_walking(steps[:2]) == steps[:2]


@pytest.mark.parametrize("heading", [-1, 1])
def test_transfer_has_no_effect_on_target_selection_and_respects_blocked_terrain(heading):
    first, next_tree = trees()
    image = np.full((OY+300, OX+850, 3), (16, 104, 55), np.uint8)
    grid, floor = terrain(image, Selection("demo", [first.center, next_tree.center], []))
    route = Route(trees(), set(), heading=heading, interval=160, grid=grid, floor=floor)
    visit = route.approach(first.stand(), MagicMock())
    before = dict(route.remaining)
    lead = route.preview(visit)
    assert lead and lead.next_tree == next_tree
    assert lead.steps[0].right_ms * heading < 0 and sum(s.forward_ms for s in lead.steps) * heading < 0
    assert dict(route.remaining) == before and route.last == first
    assert len(route.history.history) == 0
    x, y = cell(Point(642, 192))
    grid[y, x] = floor[y, x] = 0
    assert route.preview(visit) is None


@pytest.mark.parametrize("other", [
    Tree("B", Point(614, 159), -1, 40), Tree("B", Point(654, 231), 1, 40),
    Tree("B", Point(669, 193), 1, 40),
])
def test_no_early_departure_at_a_turn_or_gap(other):
    first = trees()[0]
    route = Route([first, other], set(), heading=1, interval=160)
    visit = route.approach(first.stand(), MagicMock())
    assert route.preview(visit) is None


def test_notifications_and_tracking_gate_every_step():
    f = woods()
    step = Pulse(0, 150, duration_ms=150)
    segment = Transfer(*trees(), (step, step, step, step))
    moving = MovingPickup(segment, 2)
    assert moving.next_step(f, 1.26, wood=1, prompt=False) is None
    assert moving.next_step(f, 1.6, wood=1, prompt=False) is None
    assert moving.next_step(f, 1.8, wood=2, prompt=True) is None
    assert moving.next_step(f, 2., wood=2, prompt=False) is None
    assert moving.next_step(f, 2.2, wood=2, prompt=False) == step
    assert moving.next_step(shifted(f, 0, 18), 2.4, wood=2, prompt=False) == step
    assert moving.next_step(shifted(f, 0, 18), 2.6, wood=2, prompt=False) is None
    assert moving.waiting and not moving.stopped and moving.sent == 2
    assert moving.next_step(shifted(f, 0, 18), 2.7, wood=2, prompt=False) is None
    assert moving.stopped and moving.sent == 2
    assert moving.next_step(shifted(f, 0, 40), 2.8, wood=3, prompt=False) is None
    moving = MovingPickup(segment, 1)
    moving.next_step(f, 1.4, wood=1, prompt=False)
    assert moving.next_step(f, 1.6, wood=1, prompt=False)
    assert moving.next_step(f, 1.9, wood=1, prompt=True) is None
    assert moving.stopped and moving.sent == 1


def test_no_movement_on_opaque_or_expired_frame():
    f = woods()
    segment = Transfer(*trees(), (Pulse(0, 160, duration_ms=160),))
    for image, at in [(f, 5.9), (f*0, 1.8)]:
        moving = MovingPickup(segment, 1)
        moving.next_step(f, 1.4, wood=1, prompt=False)
        assert moving.next_step(image, at, wood=1, prompt=False) is None
        assert moving.stopped and not moving.sent


def test_rejoin_uses_actual_next_tree_edge_and_keeps_obstacles():
    first, second = trees()
    image = np.full((OY+300, OX+850, 3), (16, 104, 55), np.uint8)
    grid, floor = terrain(image, Selection("test", [first.center, second.center], []))
    route = Route(trees(), set(), heading=1, interval=160, grid=grid, floor=floor)
    visit = route.approach(first.stand(), MagicMock())
    transfer = route.preview(visit)
    assert transfer
    at = Point(second.center.x - 6, second.foot().y)
    x, y = cell(at)
    assert not grid[y, x] and floor[y, x]
    walk = MagicMock(side_effect=lambda steps, goal: goal)
    rejoined = route.rejoin(transfer, at, walk)
    assert all(s.right_ms < 0 and not s.forward_ms for s in walk.call_args.args[0])
    assert route.remaining == {second.name: second.center}
    assert rejoined.x < at.x and not grid[y, x]
    floor[y, x] = 0
    walk.reset_mock()
    with pytest.raises(OrchardError):
        route.rejoin(transfer, at, walk)
    walk.assert_not_called()


def test_b_uses_faster_exhaustion_check_without_a_fourth_swing():
    c = fake_controller()
    c.opts = config(orchard_pace="flow")
    c.vision, c.food, c.dialogue, c.ledger = MagicMock(), MagicMock(), MagicMock(), MagicMock()
    c.timing = RunTiming(0.)
    c.ledger.count.return_value = 0
    c.food.inspect.side_effect = [FoodStatus(True, False, True), FoodStatus(True, True, True)]
    c.dialogue.detect.return_value = None
    c.rt.capture.side_effect = [scene(), scene(), scene()]
    c.energy = MagicMock(side_effect=[1, 1, 0, 0])
    c.save_progress = MagicMock()
    attempt = Attempt(trees()[0], Point(642, 174))
    c.swing(attempt, scene())
    assert attempt.hit and attempt.levels[-1] == 0
    assert c.timing.short_holds == 1
    c.ledger.count.assert_called_with(trees()[0], reserve=True, batch=3)
    c.adapter.release_key.assert_called_once_with("primary_action")
    assert c.adapter._down.call_count == 1


def test_receipt_windows_keep_late_wood_on_original_tree_during_transfer(tmp_path, monkeypatch):
    c = fake_controller()
    c.opts = config(orchard_pace="flow")
    c.ledger, c.folder = SimpleNamespace(day="sample"), tmp_path
    first, second = trees()
    attempt = c.book.begin(first, first.stand())
    attempt.reserved, attempt.levels = 3, (15, 14)
    step = Pulse(0, 160, duration_ms=160)
    c.moving = MovingPickup(Transfer(first, second, (step,) * 6), 1)
    f = woods()
    clock = 0.
    def advance(seconds, **kw):
        nonlocal clock
        clock += seconds
    monkeypatch.setattr(action, "time", SimpleNamespace(monotonic=lambda: clock))
    c.rt.sleep.side_effect = c.adapter.wait.side_effect = advance
    c.hud = lambda: shifted(f, 0, c.moving.sent * 14)
    c.prompt = lambda frame: clock < 1.
    c.read_feed = lambda frame: (Counter({"碎木": 1}) if 1.11 < clock < 1.8 else
                                 Counter({"热木": 1}) if 3.65 < clock < 4.29 else Counter(), None)
    result = c.collect(f, attempt)
    assert c.moving.sent == 6 and not c.moving.stopped
    assert len([a for a in c.adapter._down.call_args_list if a.args[0].code == "interact"]) == 1
    assert result == {"碎木": 1, "热木": 1}
    assert c.book.confirmed == {"T01": dict(result)}
    assert c.book.total == result
    assert clock < 6.2


def test_flow_releases_controls_on_interruption(tmp_path):
    c = fake_controller()
    c.opts = config(orchard_pace="flow")
    c.ledger, c.folder = SimpleNamespace(day="sample"), tmp_path
    first, second = trees()
    attempt = c.book.begin(first, first.stand())
    attempt.reserved, attempt.levels = 3, (15, 14)
    step = Pulse(0, 160, duration_ms=160)
    c.moving = MovingPickup(Transfer(first, second, (step,)), 1)
    c.moving.clear_since = .4
    c.adapter.wait.side_effect = [None, TaskStopped("manual stop")]
    f = woods()
    c.hud = MagicMock(return_value=f)
    c.prompt = MagicMock(side_effect=[True, False, False])
    c.read_feed = MagicMock(side_effect=[(Counter(), None)] + [(Counter({"热木": 1}), None)] * 2)
    with patch.object(action, "time", SimpleNamespace(monotonic=MagicMock(side_effect=[0., 1.4, 1.6]))):
        with pytest.raises(TaskStopped):
            c.collect(f, attempt)
    assert c.book.total == {"热木": 1}
    assert [s.args[0] for s in c.adapter.release_key.call_args_list] == ["interact", "forward"]
    assert not c.book.attempts[0].recovered


def test_comparison_uses_same_entrypoint_late_pages_and_daily_ledger(tmp_path, monkeypatch):
    """两组互不重叠的已选树。模拟运动和回执，执行真实的规划、长按、拾取及报告。"""
    import maapetit.agent.account_state as acct
    monkeypatch.setattr(acct, "STATE_PATH", tmp_path / "account.json")
    frame = scene()
    canvas = np.full((OY+720, OX+1280, 3), (23, 122, 46), np.uint8)
    monkeypatch.setattr(Selection, "load", lambda selection, folder: (frame, canvas))
    monkeypatch.setattr(tc, "ensure_axe_equipped", lambda *a: True)
    monkeypatch.setattr(tc, "_ensure_walk_mode", lambda *a: None)
    texture = woods()
    def replay(pace, x, *, stop=False):
        selected = Selection("demo", [Point(x, 159), Point(x, 194)], [])
        c = fake_controller()
        c.opts = Options("orchard_select", 160, 2, 1, False, selected, pace)
        c.folder, c.ledger = tmp_path, Ledger(tmp_path)
        c.vision, c.dialogue, c.food = MagicMock(), MagicMock(), MagicMock()
        c.dialogue.detect.return_value = None
        c.food.inspect.return_value = c.food.inspect_resident.return_value = FoodStatus(False, False, False)
        c.rt.capture_vertical_scale = 1.
        c.rt.capture.return_value = frame
        c.map_frame = lambda: frame
        monkeypatch.setattr(action, "locate", lambda *a: Point(x-12, 174))
        clock = 0.
        last_f = -10.
        shift = [0, 0]
        pressed = []
        def wait(dt, **kwargs):
            nonlocal clock
            clock += dt
        monkeypatch.setattr(action, "time", SimpleNamespace(monotonic=lambda: clock))
        c.rt.sleep.side_effect = c.adapter.wait.side_effect = wait
        def down(key):
            nonlocal last_f
            pressed.append(key.code)
            if key.code == "interact":
                last_f = clock
        c.adapter._down.side_effect = down
        def pulse(p):
            if c.moving is not None:
                if stop:
                    raise TaskStopped()
                shift[0] -= round(p.right_ms * .1)
                shift[1] += round(p.forward_ms * .1)
            wait(p.duration_ms/1000)
        c.pulse = pulse
        def position(base, goal, atlas):
            c.timing.map_reads += 1
            wait(1.8)
            if goal == selected.trees[0].tree_foot():
                return Point(x-12, 174)
            return goal
        c.position = position
        c.hud = lambda: shifted(texture, *shift)
        c.energy = MagicMock(side_effect=[8, 7, 7, 7, 7, 7, 6, 6, 6, 6])
        c.prompt = lambda f: pressed.count("primary_action") > pressed.count("interact")
        def feed(f):
            when = clock - last_f
            if 1.08 < when < 2.01:
                return Counter({"碎木": 1}), None
            if 3.64 < when < 4.25 and pressed.count("interact") == 1:
                return Counter({"热木": 1}), None
            return Counter(), None
        c.read_feed = feed
        assert c.execute()
        return c, pressed
    a, keys_a = replay("steady", 654)
    b, keys_b = replay("flow", 760)
    assert a.book.confirmed == b.book.confirmed == {"T01": {"碎木": 1, "热木": 1}, "T02": {"碎木": 1}}
    assert keys_a == keys_b == ["primary_action", "interact"] * 2
    assert a.timing.early_moves == 0 and b.timing.early_moves == 1
    assert a.timing.map_reads > b.timing.map_reads
    results = [json.loads((tmp_path / f"last_{p}.json").read_text("utf8")) for p in ("steady", "flow")]
    assert all(r["timing"]["completed"] and r["timing"]["swing_gaps"] == 1 for r in results)
    assert results[0]["timing"]["median_swing_gap_s"] > results[1]["timing"]["median_swing_gap_s"]
    assert len(list((tmp_path/"runs").glob("*.json"))) == 2
    page = (tmp_path / "comparison.html").read_text("utf8")
    assert all(f"last_{p}.json" in page for p in ("steady", "flow"))
    # 切换版本不允许再砍已尝试过的树，空任务也不会覆盖最后一次实测。
    _, again = replay("flow", 654)
    assert not again and len(list((tmp_path/"runs").glob("*.json"))) == 2
    with pytest.raises(TaskStopped):
        replay("flow", 862, stop=True)
    interrupted = json.loads((tmp_path / "last_flow.json").read_text("utf8"))
    assert not interrupted["timing"]["completed"] and interrupted["confirmed"] == {"T01": {"碎木": 1}}
    assert len(list((tmp_path/"runs").glob("*.json"))) == 3


def test_late_motion_keeps_the_old_anchor_without_an_extra_press():
    frame = woods()
    step = Pulse(forward_ms=150, duration_ms=150)
    move = MovingPickup(Transfer(*trees(), (step, step, step)), 1)
    assert move.next_step(frame, 1.2, wood=1, prompt=False) is None
    assert move.next_step(frame, 1.4, wood=1, prompt=False) == step
    assert move.next_step(frame, 1.6, wood=1, prompt=False) is None
    assert move.waiting and move.sent == 1
    assert move.next_step(shifted(frame, 0, 18), 1.8, wood=1, prompt=False) == step
    assert not move.waiting and move.sent == 2 and move.waits == 1
    assert move.next_step(frame, 2., wood=1, prompt=False) is None
    assert move.stopped and move.sent == 2


def test_b_waits_for_a_stable_marker_after_open():
    c = fake_controller()
    c.opts = config(orchard_pace="flow")
    c.rt.capture_vertical_scale = 1.
    c.timing = RunTiming(0.)
    frames = [scene() for _ in range(3)]
    c.rt.capture.side_effect = frames
    with patch.object(action, "map_open", return_value=True), patch.object(
        action, "player", side_effect=[Point(600, 185), Point(611, 185), Point(611.5, 185)]
    ):
        assert c._wait_map(True) is frames[-1]
    assert c.timing.landing_waits == 1 and c.rt.capture.call_count == 3
    c.adapter._down.assert_not_called()


def test_axis_calibration_does_not_apply_vertical_speed_to_a_side_step():
    from maapetit.agent.orchard import MotionHistory, movement
    history = MotionHistory(separate_axes=True)
    start, end = Point(300, 300), Point(300, 330)
    walk = tuple(movement(start, end, 1, 150))
    history.record(trees()[0], start, Point(300, 336), walk, 1)
    assert history.correct(start, end) == end
    history.record(trees()[1], start, Point(300, 336), walk, 1)
    assert history.correct(start, end).y == pytest.approx(325)
    assert history.correct(start, Point(330, 300)) == Point(330, 300)
    history.record(trees()[0], start, Point(300, 322), walk, 1)
    assert history.correct(start, end) == end


def test_two_overshoots_disable_only_next_transfer():
    first, _ = trees()
    route = Route(trees(), set(), heading=1, interval=160, adaptive=True)
    visit = route.approach(first.stand(), MagicMock())
    segment = route.preview(visit)
    assert segment is not None
    overshot = Point(643, 219)
    route.rejoin(segment, overshot, MagicMock())
    assert route.preview(visit) is not None
    route.rejoin(segment, overshot, MagicMock())
    assert route.preview(visit) is None
    assert route.preview(visit) is not None


def test_pitch_probe_uses_both_sides_and_never_backs_away_from_a_limit():
    frame = woods()
    anchor = SceneTrack(frame)
    assert abs(anchor.pitch_response(SceneTrack(shifted(frame, 0, 20)))) == pytest.approx(10, abs=1)
    assert anchor.pitch_response(SceneTrack(frame*0)) is None
    c = fake_controller()
    c.opts = config(orchard_pace="flow")
    c.hud = MagicMock(return_value=frame)
    c.prompt = MagicMock(return_value=False)
    c.pulse = MagicMock()
    c.probe_canopy(frame)
    assert [s.args[0].dy for s in c.pulse.call_args_list] == [60]


def test_pitch_probe_restores_view_after_pickup_and_aborts_on_focus_loss():
    frame = woods()
    c = fake_controller()
    c.opts = config(orchard_pace="flow")
    c.hud = MagicMock(side_effect=[shifted(frame, 0, 20), shifted(frame, 0, 44)])
    c.prompt = MagicMock(side_effect=[False, True])
    c.collect, c.pulse = MagicMock(), MagicMock()
    attempt = Attempt(trees()[0], Point(642, 174), reserved=3, levels=(12, 11))
    c.probe_canopy(frame, attempt)
    values = [s.args[0].dy for s in c.pulse.call_args_list]
    assert len(values) == 4 and sum(values) == 0 and values[1] != values[0]
    assert c.collect.call_args.args[1] is attempt and c.collect.call_args.kwargs["recovery"]
    c.pulse.reset_mock()
    c.adapter.foreground.return_value = False
    c.hud = MagicMock(side_effect=TaskStopped("focus"))
    with pytest.raises(TaskStopped):
        c.probe_canopy(frame, attempt)
    assert c.pulse.call_count == 1


def test_b_does_not_eat_again_on_a_stale_zero():
    c = fake_controller()
    c.opts = config(auto_eat=True, orchard_pace="flow")
    c.hud, c.food, c.vision, c.dialogue = MagicMock(), MagicMock(), MagicMock(), MagicMock()
    c.food.inspect_resident.return_value = FoodStatus(True, True, True)
    with patch.object(tc, "_ensure_stamina", return_value=(True, 1, None)) as eat:
        c.ensure_stamina()
        with pytest.raises(OrchardError, match="体力"):
            c.ensure_stamina()
        assert eat.call_count == 1
