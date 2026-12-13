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
    OrchardError, Point, Pulse, Receipts, Tree, aligned, locate, movement, plan, player, visible_score, wood_rows,
)
from maapetit.agent.orchard_map import Atlas, OX, OY, Selection, candidates, cell, ground, next_stop, publish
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
        next_stop(grid, Point(42,80), {"target":Point((x+1)*6-OX+12,(y+1)*6-OY-2)})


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


def fake_controller():
    c = Controller.__new__(Controller)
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
    c.folder, c.ledger = tmp_path, Ledger(tmp_path)
    c.done, c.received, c.by_tree = [], Counter(), {}
    c.map_frame = lambda: f
    c.position = lambda base, dest, canvas: dest
    c.harvest = lambda t: c.done.append(t.center)
    with patch.object(Selection, "load", return_value=(f, canvas)), patch.object(tc, "ensure_axe_equipped",return_value=True), \
         patch.object(tc, "_ensure_walk_mode"), patch("maapetit.agent.action.tree_chopping_orchard.locate",return_value=Point(642,161)):
        assert c.execute()
    assert c.done == [selected.trees[0]]


@pytest.mark.parametrize(("readings","amount","success"), [
    ([None, 29, 28, 27], 2, True), ([28, 28, 28], 2, False), ([12, 11, 10, 9], 0, False),
])
def test_harvest_requires_energy_and_new_wood(tmp_path, monkeypatch, readings, amount, success):
    import maapetit.agent.account_state as acct
    monkeypatch.setattr(acct, "STATE_PATH", tmp_path / "account.json")
    c = fake_controller()
    c.opts = config()
    c.vision, c.food, c.dialogue = MagicMock(), MagicMock(), MagicMock()
    c.folder, c.ledger = tmp_path, Ledger(tmp_path)
    c.done, c.received, c.by_tree = [], Counter(), {}
    c.energy = MagicMock(side_effect=readings)
    c.hud = MagicMock(return_value=scene())
    c.feed = MagicMock(return_value=Counter())
    c.peek = MagicMock()
    c.prompt = MagicMock(return_value=False)
    # 依次模拟清理旧掉落、挥斧后的拾取，以及退一步后复查漏捡。
    c.collect = MagicMock(side_effect=[Counter(), Counter({"碎木": amount}) if amount else Counter(), Counter()])
    tree = Tree("T01",Point(620,160),-1,36)
    with patch.object(tc,"_ensure_stamina",return_value=(True,0,None)), patch.object(tc,"_tap_primary_action",return_value=True) as tap:
        if success:
            c.harvest(tree)
            assert c.by_tree[tree.name] == {"碎木":2}
        else:
            with pytest.raises(OrchardError):
                c.harvest(tree)
            assert c.done == []
        assert tap.call_count == c.ledger.count(tree) <= 3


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
