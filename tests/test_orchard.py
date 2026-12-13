"""Synthetic frames and fake runtime only. No game input or private captures."""
from collections import Counter
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import cv2
import numpy as np
import pytest

from maapetit.agent.action import tree_chopping as tc
from maapetit.agent.action.tree_chopping_orchard import Controller, Ledger, Options, run_orchard
from maapetit.agent.orchard import (
    MotionHistory, OrchardError, Point, Pulse, Receipts, Tree, aligned, feed_text, locate, movement, plan, player, receipt_row,
    read_receipt, visible_score, wood_rows,
)
from maapetit.agent.orchard_map import Atlas, OX, OY, Selection, candidates, cell, ground, next_stop, publish
from maapetit.agent.orchard_harvest import Attempt, HarvestLog
from maapetit.agent.orchard_navigation import Route
from maapetit.agent.task_control import TaskStopped


def scene():
    frame = np.full((720, 1280, 3), (25, 52, 31), np.uint8)
    cv2.rectangle(frame, (615, 118), (665, 129), (233, 243, 254), -1)
    for x in (622, 658):
        for y in (156, 188, 221, 254, 289):
            cv2.rectangle(frame, (x-11,y-10), (x+11,y+10), (24,101,54), -1)
            cv2.rectangle(frame, (x-10,y+9), (x+10,y+16), (18,22,11), -1)
            cv2.rectangle(frame, (x-9,y-8), (x+8,y), (48,164,85), -1)
    return frame


def config(**kwargs):
    return Options.parse(dict(route_style="orchard", **kwargs))


def test_two_rows():
    f = scene()
    p = player(f)
    route = plan(f, p)
    assert len(route) == len({t.name for t in route}) == 10
    assert route[0].side == -route[-1].side
    assert route[4].center.y > route[3].center.y
    assert route[6].center.y < route[5].center.y
    assert len(candidates(f)) >= 10
    assert aligned(route[0].stand(), route[0], route)
    assert not aligned(route[1].stand(), route[0], route)
    with pytest.raises(OrchardError):
        plan(f * 0, p)
    cv2.rectangle(f, (220, 118), (270, 129), (251, 245, 246), -1)
    with pytest.raises(OrchardError):
        player(f)


def test_left_approach_is_same_target_as_placeholder():
    original = Tree("T01", Point(640,320), 1, 40.)
    chosen = Tree("T01", original.center, -1, 40.)
    assert aligned(chosen.stand(), chosen, [original])
    assert not aligned(chosen.stand(), chosen, [original, Tree("T02",Point(657,320),1,40.)])


def test_drag_and_static_buttons():
    initial = np.random.default_rng(3).integers(0, 155, (720, 1280, 3), dtype=np.uint8)
    cv2.rectangle(initial, (615, 238), (665, 249), (233, 243, 254), -1)
    other = cv2.warpAffine(initial, np.float32([[1, 0, -281], [0, 1, -79]]), (1280, 720))
    other[490:550,100:435] = initial[490:550,100:435]
    assert locate(initial, other, Point(640, 281), 1).distance(player(initial)) < 1.
    with pytest.raises(OrchardError):
        locate(initial, np.zeros_like(other), Point(640, 281), 1)


def test_click_picker_round_trip_and_stale_map(tmp_path):
    a = Atlas(scene(), 1.)
    page = publish(tmp_path, a, player(scene())).read_text(encoding="utf8")
    state = json.loads(page.split("const data=",1)[1].split(";\n",1)[0])
    code = state["version"] + "|625,220;661,254|651,200"
    selection = Selection.parse(code)
    base, canvas = selection.load(tmp_path)
    assert canvas.shape[0] > base.shape[0] and not base[118:129, 615:665].any()
    assert selection.trees == [Point(625,220),Point(661,254)] and len(selection.blocked) == 1
    (tmp_path/"atlas.png").write_bytes(b"stale")
    with pytest.raises(OrchardError, match="版本"):
        selection.load(tmp_path)


def test_nameplate_refresh_only_on_stationary_map():
    f = scene()
    atlas = Atlas(f, 1.)
    assert not atlas.image[OY+121, OX+625].any()
    later = f.copy()
    later[118:130,615:666] = (25,52,31)
    later[271:283,615:666] = (233,243,254)
    assert not atlas.add(later)
    assert len(atlas.frames) == 1
    assert tuple(atlas.image[OY+121, OX+625]) == (25,52,31)
    assert tuple(atlas.image[OY+275, OX+625]) != (233,243,254)
    assert not atlas.frames[0][0][121,625].any()


@pytest.mark.parametrize("bad", ["bad", "aaa||", "a|1,1;2,2|", "a|a,b|", "a|1,1|2,9000"])
def test_invalid_selection(bad):
    with pytest.raises(OrchardError):
        Selection.parse(bad)


def test_only_selected_reachable_stands_and_no_corner_cutting():
    sel = Selection.parse("a|82,80;160,80|130,80")
    screen = np.full((OY+240, OX+240, 3), (21,110,44), np.uint8)
    grid = ground(screen, sel)
    assert not grid[cell(sel.blocked[0])[1], cell(sel.blocked[0])[0]]
    tree, path = next_stop(grid, Point(42,80), {"first":sel.trees[0],"last":sel.trees[1]})
    assert tree.name == "first" and path and tree.center not in path
    grid[:,cell(Point(119,80))[0]] = 0
    with pytest.raises(OrchardError, match="可达"):
        next_stop(grid, Point(42,80), {"last":sel.trees[1]})
    grid[:] = 0
    x,y = cell(Point(42,80))
    grid[y,x] = grid[y+1,x+1] = 1
    with pytest.raises(OrchardError):
        next_stop(grid, Point(42,80), {"target":Point((x+1)*6-OX+12,(y+1)*6-OY-15)})


def test_ms_vectors():
    for heading in (-1,1):
        for interval in (40,93,200):
            pulses = movement(Point(0,0),Point(20,-12),heading,interval)
            assert sum(p.right_ms for p in pulses) == heading*624
            assert sum(p.forward_ms for p in pulses) == heading*424
            assert all(0 < p.duration_ms <= interval for p in pulses)
            assert all(p.right_ms and p.forward_ms for p in pulses)
    assert not movement(Point(0,0),Point(0,0),1,160)
    with pytest.raises(OrchardError):
        Pulse(250, duration_ms=100)
    with pytest.raises(OrchardError):
        config(orchard_interval_ms=201)


def test_feedback_tracks_only_moved_steps_and_filters_outliers():
    history = MotionHistory()
    tree = Tree("T01",Point(315,340),1,40)
    a = Point(300,340)
    goal = Point(332,340)
    actions = tuple(movement(a,goal,1,160))
    history.record(tree,a,a,actions,1)
    history.record(tree,a,Point(299,295),actions,1)
    history.record(tree,a,goal,actions+(Pulse(dx=10,duration_ms=40),),1)
    assert history.correct(a,goal) == goal
    for turn in range(9):
        history.record(tree,a,Point(334,347),actions,1)
    assert len(history.history)==6
    assert history.history[-1].commands == actions
    corrected = history.correct(a,goal)
    assert 326 < corrected.x < 332 and 332 < corrected.y < 337
    assert history.correct(a,Point(302,341)) == Point(302,341)


def test_selected_tree_keeps_preferred_side_unless_blocked():
    grid = np.ones((200,240), np.uint8)
    goal = Tree("picked",Point(176,205),-1,40)
    selection = {goal.name:goal.center}
    at = Point(171,246)
    tree, _ = next_stop(grid,at,selection,preferred=goal)
    assert tree == goal
    x,y = cell(goal.stand())
    grid[y,x]=0
    alt, _ = next_stop(grid,at,selection,preferred=goal)
    assert alt.center == goal.center and alt.side == 1


def fake_controller():
    c = Controller.__new__(Controller)
    c.opts = config()
    c.book = HarvestLog()
    c.rt = MagicMock(stopped=False)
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


def test_camera_score_and_undo():
    hidden = np.full((720,1280,3), (40,130,30), np.uint8)
    open_view = np.full_like(hidden, (140,42,160))
    assert visible_score(hidden) < .25 < visible_score(open_view)
    c = fake_controller()
    c.hud = lambda: open_view
    c.prompt = lambda f: False
    c.pulse = MagicMock()
    c.peek(hidden)
    actions = [call.args[0] for call in c.pulse.call_args_list]
    assert len(actions) == 2 and sum(a.dx for a in actions) == sum(a.dy for a in actions) == 0


def test_daily_budget_survives_restart(tmp_path,monkeypatch):
    import maapetit.agent.account_state as acct
    monkeypatch.setattr(acct,"STATE_PATH",tmp_path/"account.json")
    t = Tree("R01",Point(212,128),1,40)
    for n in [1,2,3]:
        assert Ledger(tmp_path).count(t,reserve=True) == n
    t2 = Tree("renumbered",Point(214,127),1,40)
    with pytest.raises(OrchardError):
        Ledger(tmp_path).count(t2,reserve=True)
    with patch("maapetit.agent.action.tree_chopping_orchard.server_day_key",return_value="next"):
        assert Ledger(tmp_path).count(t2)==0


def test_receipts_ignore_baseline_and_flicker():
    old = wood_rows(["碎木", "芒果", "树胶"])
    assert old == {"碎木":1}
    feed = Receipts(old)
    for _ in range(5):
        feed.observe(old)
    feed.observe(wood_rows(["热木×9"]))
    feed.observe(old)
    for _ in range(4):
        feed.observe(wood_rows(["碎木","碎木","热木 × 2","拾取"]))
    assert feed.total == Counter({"碎木":1,"热木":2})


def test_unrelated_highlight_in_second_row_does_not_block_next_receipt():
    empty = np.zeros((720, 1280, 3), np.uint8)
    cv2.putText(empty,"BG",(72,472),cv2.FONT_HERSHEY_SIMPLEX,.76,(244,241,240),2)
    frame = empty.copy()
    cv2.putText(frame,"AB",(72,421),cv2.FONT_HERSHEY_SIMPLEX,.76,(244,241,240),2)
    hits = [("碎木",.98,(70,401,42,23)), ("芒果",.99,(72,450,42,25))]
    receipts = Receipts(*read_receipt(frame,1,hits))
    receipts.observe(*read_receipt(empty,1,[]))
    for _ in range(3):
        receipts.observe(*read_receipt(frame,1,hits))
    assert receipts.total == {"碎木":1}


@pytest.mark.parametrize("scale", [1., .9])
def test_same_item_on_consecutive_pages_and_ocr_dropout(scale):
    def panel(present):
        f = np.zeros((720,1280,3),np.uint8)
        if present:
            cy = round(360+53*scale)
            cv2.putText(f, "AB", (71,cy+8), cv2.FONT_HERSHEY_SIMPLEX,.73,(235,237,246),2)
        return feed_text(f, scale)
    visible, empty = panel(True), panel(False)
    one = Counter({"碎木":1})
    tracker = Receipts(one, visible)
    for _ in range(6):
        tracker.observe(Counter(), visible)
    for _ in range(2):
        tracker.observe(one, visible)
    assert not tracker.total
    for n in range(3):
        tracker.observe(Counter(), empty)
        tracker.observe(one, visible)
        assert tracker.total.total()==n
        tracker.observe(one, visible)
        assert tracker.total.total()==n+1
    assert receipt_row((69,round(360+42*scale),43,round(23*scale)),scale)
    assert not receipt_row((12,400,43,23),scale)
    assert not receipt_row((69,370,43,23),scale)
    assert not receipt_row((0,352,310,192),scale)


def test_scan_has_no_swing_or_move():
    c = fake_controller()
    c.opts = Options.parse({"route_style":"orchard_scan"})
    c.map_frame = MagicMock()
    c.harvest = MagicMock()
    c.walk = MagicMock()
    assert c.execute()
    c.map_frame.assert_called_once_with(scan=True)
    c.harvest.assert_not_called()
    c.walk.assert_not_called()


@pytest.mark.parametrize("pace", ["steady", "flow"])
def test_map_opens_after_black_frames_and_waits_for_hud(pace):
    c = fake_controller()
    c.opts = config(orchard_pace=pace)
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


def test_manual_route_only_visits_selection_and_limit(tmp_path, monkeypatch):
    import maapetit.agent.account_state as acct
    monkeypatch.setattr(acct, "STATE_PATH", tmp_path / "account.json")
    f = scene()
    selected = Selection("demo", [Point(654, 159), Point(654, 194)], [])
    canvas = np.full((OY+720, OX+1280, 3), (23,122,46), np.uint8)
    c = fake_controller()
    c.opts = Options("orchard_select", 100, 1, 1, False, selected)
    c.vision = MagicMock()
    c.rt.capture_vertical_scale = 1.
    c.rt.capture.return_value = f
    c.folder, c.ledger = tmp_path, Ledger(tmp_path)
    visited = []
    c.map_frame = lambda: f
    c.position = lambda base, dest, canvas: dest
    c.harvest = lambda visit, route, travel: visited.append(visit.tree.center)
    with patch.object(Selection, "load", return_value=(f, canvas)), patch.object(tc, "ensure_axe_equipped",return_value=True), \
         patch.object(tc, "_ensure_walk_mode"), patch("maapetit.agent.action.tree_chopping_orchard.locate",return_value=Point(642,174)):
        assert c.execute()
    assert visited == [selected.trees[0]]


@pytest.mark.parametrize(("readings","amount","success"), [
    ([None, None, 29, 28, 27], 2, True), ([28]*5, 2, False), ([12, 12, 11, 10, 9], 0, False),
])
def test_harvest_requires_energy_and_new_wood(tmp_path, monkeypatch, readings, amount, success):
    import maapetit.agent.account_state as acct
    monkeypatch.setattr(acct, "STATE_PATH", tmp_path / "account.json")
    c = fake_controller()
    c.opts = config()
    c.vision, c.food, c.dialogue = MagicMock(), MagicMock(), MagicMock()
    c.food.inspect.return_value.hunger_zero = False
    c.dialogue.detect.return_value = None
    c.folder, c.ledger = tmp_path, Ledger(tmp_path)
    c.food.inspect_resident.return_value.hud_visible = False
    c.energy = MagicMock(side_effect=readings)
    c.hud = MagicMock(return_value=scene())
    c.feed = MagicMock(return_value=Counter())
    c.peek = MagicMock()
    c.prompt = MagicMock(return_value=False)
    def pickup(frame, attempt=None, *, recovery=False):
        items = Counter({"碎木": amount}) if amount and attempt else Counter()
        c.book.receive(items, attempt, recovery=recovery)
        return items
    c.collect = pickup
    tree = Tree("T01",Point(620,160),-1,36)
    route = Route([tree], set(), heading=1, interval=160)
    travel = MagicMock(return_value=tree.stand())
    visit = route.approach(tree.stand(), travel)
    if success:
        c.harvest(visit, route, travel)
        assert c.book.confirmed[tree.name] == {"碎木": 2}
    else:
        with pytest.raises(OrchardError, match="未确认体力下降|未核实木材到账"):
            c.harvest(visit, route, travel)
        assert not c.book.confirmed
        assert c.book.total.total() == amount
    assert c.ledger.count(tree) == 3
    assert sum(call.args[0].code == "primary_action" for call in c.adapter._down.call_args_list) == 1
    assert "primary_action" in [call.args[0] for call in c.adapter.release_key.call_args_list]


def test_axe_icon_hidden_during_swing_and_stop_safely():
    c = fake_controller()
    c.vision, c.food, c.dialogue, c.ledger = MagicMock(), MagicMock(), MagicMock(), MagicMock()
    c.ledger.count.return_value = 0
    c.food.inspect.return_value.hunger_zero = False
    c.vision.is_tool_visible.side_effect = [False,False,True]
    c.dialogue.detect.return_value = None
    c.energy = MagicMock(side_effect=[None, None, 24, 23, 22, 22, 22])
    c.rt.capture.side_effect = [scene() for _ in range(6)]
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


def test_task_options_and_stop():
    root = Path(__file__).resolve().parents[1]
    opts = json.loads((root/"tasks/TreeChopping.json").read_bytes())["option"]
    cases = {c["name"]: c for c in opts["TreeChopping_Route"]["cases"]}
    assert opts["TreeChopping_Route"]["default_case"]=="line"
    assert not cases["orchard_scan"]["option"]
    assert "TreeChopping_OrchardCode" in cases["orchard_select"]["option"]
    assert "TreeChopping_ChopHold" not in cases["orchard"]["option"]
    with patch("maapetit.agent.action.tree_chopping_orchard.Controller") as cls:
        ctrl=cls.return_value
        ctrl.execute.side_effect=TaskStopped()
        with pytest.raises(TaskStopped):
            run_orchard(MagicMock(),{"route_style":"orchard"})
        ctrl.adapter.release.assert_called_once()


@pytest.mark.parametrize(("numbers", "valid"), [
    ((11, 10, 9), True), ((30, 27), True), ((11, 11), False),
    ((20, 19, 20), False), ((16, 15, 7), False), ((1,), False), ((), False),
])
def test_receipt_attribution_and_stamina_evidence(numbers, valid):
    tree = Tree("T01", Point(600, 180), 1, 40)
    book = HarvestLog()
    book.receive(Counter({"碎木": 3}))
    attempt = book.begin(tree, tree.stand())
    attempt.reserved, attempt.levels = 3, numbers
    assert attempt.hit is valid
    assert not book.confirmed
    book.receive(Counter({"热木": 1}), attempt)
    book.receive(Counter({"碎木": 1}), attempt, recovery=True)
    assert attempt.confirmed is valid
    saved = book.snapshot()
    assert saved["unassigned"] == ({"碎木": 3} if valid else {"碎木": 4, "热木": 1})
    assert saved["total_wood"] == 5
    assert saved["confirmed"] == ({"T01": {"热木": 1, "碎木": 1}} if valid else {})
    with pytest.raises(OrchardError, match="重复"):
        book.begin(Tree("other", Point(602, 178), 1, 40), tree.stand())
    book.begin(Tree("T02", Point(600, 218), 1, 40), Point(588, 233))
    with pytest.raises(OrchardError, match="不符"):
        book.receive(Counter({"热木": 1}), attempt)
    assert book.total.total() == 5


def test_recovery_observes_position_before_each_move_and_never_repeats_swing():
    c = fake_controller()
    tree = Tree("T", Point(410, 215), -1, 40)
    route = Route([tree], set(), heading=1, interval=130)
    visit = route.approach(tree.stand(), MagicMock())
    attempt = c.book.begin(visit.tree, visit.at)
    attempt.levels, attempt.reserved = (12, 11, 10, 9), 3
    c.hud, c.swing = MagicMock(), MagicMock()
    c.prompt = MagicMock(side_effect=[False, False, True])
    c.collect = MagicMock()
    travel = MagicMock(side_effect=[Point(427, 225), Point(419, 226), Point(418, 238)])
    c.recover(attempt, route, travel)
    assert travel.call_args_list[0].args[0] == ()
    assert all(p.right_ms < 0 for p in travel.call_args_list[1].args[0])
    assert all(p.forward_ms < 0 for p in travel.call_args_list[2].args[0])
    c.swing.assert_not_called()
    c.collect.assert_called_once_with(c.hud.return_value, attempt, recovery=True)
    c.collect.reset_mock()
    c.prompt = MagicMock(side_effect=[False, True])
    c.recover(attempt, route, MagicMock(side_effect=[Point(425, 230), Point(438, 230)]))
    c.collect.assert_called_once_with(c.hud.return_value, None, recovery=True)


def test_late_third_page_and_ocr_dropout_cannot_end_early():
    tracker = Receipts(Counter())
    strip = np.zeros((109, 140), np.uint8)
    cv2.putText(strip, "AB", (33, 32), cv2.FONT_HERSHEY_SIMPLEX, .64, 255, 2)
    for page in range(3):
        for _ in range(2):
            tracker.observe(Counter({"碎木": 1}), strip)
        for _ in range(3):
            tracker.observe(Counter(), strip)
        assert not tracker.settled(4.8)
        for _ in range(3):
            tracker.observe(Counter(), np.zeros_like(strip))
        assert not tracker.settled(3.8)
    assert tracker.settled(4.3)
    assert tracker.total == {"碎木": 3}


def test_blinking_zero_needs_valid_food_hud_before_eating():
    from maapetit.agent.food_vision import FoodStatus
    c = fake_controller()
    c.opts = config(auto_eat=True)
    c.vision, c.food, c.dialogue, c.hud = MagicMock(), MagicMock(), MagicMock(), MagicMock()
    tree = Tree("T", Point(640, 158), -1, 40)
    c.book.begin(tree, tree.stand()).levels = (2, 1, 0)
    hidden = FoodStatus(False, False, False)
    faint = FoodStatus(True, False, True)
    zero = FoodStatus(True, True, True)
    c.food.inspect_resident.side_effect = [hidden, faint, zero]
    c.energy = MagicMock(return_value=None)
    with patch.object(tc, "_ensure_stamina", return_value=(True, 1, None)) as eat:
        c.ensure_stamina()
        assert eat.call_count == 1
        assert eat.call_args.kwargs["auto_eat"] and eat.call_args.kwargs["force_eat"]
        c.food.inspect_resident.side_effect = [hidden] * 4
        with pytest.raises(OrchardError, match="体力"):
            c.ensure_stamina()
        assert eat.call_count == 1
        c.food.inspect_resident.side_effect = [faint]
        c.energy.return_value = 12
        c.ensure_stamina()
        assert eat.call_count == 1


def test_execute_selection_from_planning_to_persisted_recovery_and_restart(tmp_path, monkeypatch):
    import maapetit.agent.account_state as acct
    from maapetit.agent.action import tree_chopping_orchard as action
    from maapetit.agent.food_vision import FoodStatus

    monkeypatch.setattr(acct, "STATE_PATH", tmp_path / "account.json")
    frame = scene()
    trees = [Point(654, 159), Point(654, 194)]
    selection = Selection("test-map", trees, [])
    canvas = np.full((OY+720, OX+1280, 3), (23, 122, 46), np.uint8)
    c = fake_controller()
    c.opts = Options("orchard_select", 120, 2, 1, False, selection)
    c.folder, c.ledger = tmp_path, Ledger(tmp_path)
    c.vision, c.dialogue, c.food = MagicMock(), MagicMock(), MagicMock()
    c.food.inspect_resident.return_value = FoodStatus(False, False, False)
    c.food.inspect.return_value.hunger_zero = False
    c.dialogue.detect.return_value = None
    c.rt.capture_vertical_scale = 1.
    c.rt.capture.return_value = frame
    c.hud = c.map_frame = lambda: frame
    now = 0.
    def wait(t, **kw):
        nonlocal now
        now += t
    c.adapter.wait.side_effect = c.rt.sleep.side_effect = wait
    monkeypatch.setattr(action, "time", SimpleNamespace(monotonic=lambda: now))
    actions = []
    last_press = -10.
    def down(key):
        nonlocal last_press
        actions.append(key.code)
        if key.code == "interact":
            last_press = now
    c.adapter._down.side_effect = down
    c.energy = MagicMock(side_effect=[10, 9, 9, 9, 9, 9, 8, 7, 6, 6])
    # 起步时有一个旧掉落，第一棵直接拾取，第二棵要重新定位并走到树身侧面。
    measurements = []
    def position(base, goal, atlas):
        measurements.append(goal)
        if actions.count("primary_action") == 2:
            return Point(646, 206 if measurements.count(goal) == 1 else 217)
        return goal
    def prompt(image):
        presses = actions.count("interact")
        swings = actions.count("primary_action")
        return presses == 0 or (presses == swings and (swings == 1 or measurements.count(trees[1].tree_foot()) >= 2))
    def read_feed(image):
        names = ("碎木", "热木", "猴面包木")
        wood = Counter()
        if 1.05 <= now-last_press <= 2.0:
            wood[names[actions.count("interact")-1]] = 1
        return wood, None
    c.prompt, c.read_feed, c.position = prompt, read_feed, position
    c.display = MagicMock()
    monkeypatch.setattr(tc, "relative_camera", MagicMock(return_value=True))
    with patch.object(Selection, "load", return_value=(frame, canvas)), \
         patch.object(tc, "ensure_axe_equipped", return_value=True), patch.object(tc, "_ensure_walk_mode"), \
         patch.object(action, "locate", return_value=Point(642, 174)):
        assert c.execute()
        snapshot = json.loads((tmp_path / "last_run.json").read_text(encoding="utf8"))
        assert snapshot["confirmed"] == {"T01": {"热木": 1}, "T02": {"猴面包木": 1}}
        assert snapshot["total_wood"] == 3 and snapshot["unassigned"] == {"碎木": 1}
        assert snapshot["attempts"][1]["recovered"] == {"猴面包木": 1}
        assert "已确认 2 / 2" in c.display.call_args.args[0]
        assert actions.count("primary_action") == 2 and actions.count("interact") == 3
        c.ledger, c.book = Ledger(tmp_path), HarvestLog()
        assert c.execute()
        assert not c.book.attempts and actions.count("primary_action") == 2
        assert json.loads((tmp_path / "last_run.json").read_text(encoding="utf8")) == snapshot


def test_input_loss_releases_only_axes_still_held():
    c = fake_controller()
    c.adapter.wait.side_effect = [None, TaskStopped("focus")]
    with pytest.raises(TaskStopped):
        c.pulse(Pulse(-40, 120, duration_ms=120))
    assert [s.args[0] for s in c.adapter.release_key.call_args_list] == ["left", "forward"]


def test_interrupted_pickup_keeps_only_confirmed_pages(tmp_path):
    c = fake_controller()
    c.ledger = SimpleNamespace(day="today")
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
