"""同列定时走位只省去离树定位，下一次挥斧仍需实测位置与独立收据。"""
from collections import Counter
from unittest.mock import MagicMock

import numpy as np
import pytest

from maapetit.agent.orchard import OrchardError, Point, Tree
from maapetit.agent.orchard_map import OX, OY, Selection, cell, terrain
from maapetit.agent.orchard_navigation import Route
from maapetit.agent.task_control import FocusLost, TaskStopped
from tests.test_orchard import config, fake_controller
from tests.test_orchard_sweep import run_field


def test_fast_lane_is_explicit_and_strict():
    assert not config().fast
    assert config(orchard_fast=True).fast
    for invalid in ("false", 1, None):
        with pytest.raises(OrchardError):
            config(orchard_fast=invalid)


@pytest.mark.parametrize("fast", [False, True])
def test_straight_lane_confirms_every_landing_and_receipt(tmp_path, monkeypatch, fast):
    c, cuts, result = run_field(tmp_path, monkeypatch, [(3, "碎木")] * 4, fast=fast)
    assert result and cuts == [0, 1, 2, 3]
    assert c.book.attributed.total() == 12
    assert c.map_frame.call_count == (4 if fast else 7)
    assert c.rt.hold_key.call_count == (3 if fast else 0)
    for call in c.rt.hold_key.call_args_list:
        direction, duration = call.args
        assert direction == "backward" and .7 <= duration <= 1.1


def make_lane(x=650, y=211, heading=1, side=1):
    trees = [Tree("T01", Point(650, 175), side, 40.), Tree("T02", Point(x, y), side, 40.)]
    canvas = np.full((OY+360, OX+720, 3), (25, 135, 56), np.uint8)
    grid, floor = terrain(canvas, Selection("0123456789ab", [t.center for t in trees], []))
    route = Route(trees, {"T01"}, heading=heading, interval=160, grid=grid, floor=floor)
    route.last = trees[0]
    route.last_stand = trees[0].stand()
    return route


@pytest.mark.parametrize("heading,side,y,key", [(1, 1, 141, "forward"), (-1, -1, 141, "backward"),
                                                (-1, 1, 209, "forward"), (1, -1, 209, "backward")])
def test_lane_respects_heading_and_approach_side(heading, side, y, key):
    route = make_lane(y=y, heading=heading, side=side)
    step = route.lane_step()
    assert step and step.direction == key and step.tree.side == side
    assert step.milliseconds == 850
    assert "T02" in route.remaining


@pytest.mark.parametrize("x,y", [(650, 243), (650, 199), (664, 210), (688, 176)])
def test_no_blind_crossing_or_skipping_gaps(x, y):
    assert make_lane(x, y).lane_step() is None


def test_forbidden_ground_and_unverified_turn_disable_lane():
    route = make_lane()
    assert route.lane_step()
    x, y = cell(Point(637, 207))
    route.grid[y, x] = 0
    assert route.lane_step() is None
    route.grid[y, x] = 1
    route.history._verified = False
    assert route.lane_step() is None


@pytest.mark.parametrize("dy,dx,adjusted", [(-11, 3, 1008), (9, 0, 792), (1, 0, 900),
                                           (-18, 0, 900), (-11, 8, 900)])
def test_observed_pace_applies_only_to_next_straight_step(dy, dx, adjusted):
    route = make_lane()
    actual = route.lane_step()
    assert actual is not None
    route.observe_lane(actual, Point(actual.goal.x + dx, actual.goal.y + dy))
    second = actual.tree
    next_tree = Tree("T03", Point(650, 247), 1, 40.)
    route.trees.append(next_tree)
    route.last, route.last_stand = second, second.stand()
    route.remaining = {next_tree.name: next_tree.center}
    assert route.lane_step().milliseconds == adjusted
    route.remaining = {"T01": route.trees[0].center}
    assert route.lane_step().milliseconds == 900


@pytest.mark.parametrize("blocked,expected_ms", [(False, 992), (True, 800)])
def test_two_consistent_short_legs_correct_pace_only_with_clear_runout(blocked, expected_ms):
    route = make_lane(y=207)
    for i in [3, 4]:
        tree = Tree(f"T{i:02}", Point(650, 175 + (i - 1) * 32), 1, 40.)
        route.trees.append(tree)
        route.remaining[tree.name] = tree.center
    for short, expected in [(11, 800), (7, 896)]:
        step = route.lane_step()
        assert step and step.milliseconds == expected
        route.observe_lane(step, Point(step.goal.x, step.goal.y - short))
        route.approach(step.tree.stand(), lambda pulses, goal: goal, arrival=step.tree, refine=True)
    if blocked:
        x, y = cell(Point(637, 286))
        route.grid[y + 1, x] = 0
    third = route.lane_step()
    assert third and third.milliseconds == expected_ms
    assert "T04" in route.remaining


@pytest.mark.parametrize("dx,dy,allowed", [(0, -5, True), (0, -8, True), (0, -2, False),
                                          (2, -5, False), (0, 6, False)])
def test_short_progress_in_a_clear_corridor(dx, dy, allowed):
    route = make_lane()
    start, goal = Point(636, 224), Point(636, 185)
    new = Point(start.x + dx, start.y + dy)
    assert route._correctable(start, goal, new) == allowed
    x, y = cell(Point(636, 207))
    route.grid[y, x] = 0
    assert not route._correctable(start, goal, new)


def test_no_shortcut_after_missed_swing(tmp_path, monkeypatch):
    c, cuts, result = run_field(tmp_path, monkeypatch, [(0, None), (3, "碎木")], fast=True)
    assert not result and cuts == [0, 1]
    c.rt.hold_key.assert_not_called()
    assert set(c.book.confirmed) == {"T02"}


def test_picking_up_old_wood_after_turning_requires_facing_the_tree_again():
    c = fake_controller()
    c.opts = config(orchard_fast=True)
    c.ensure_stamina = c.save_progress = MagicMock()
    c.ledger = MagicMock()
    frame = np.zeros((720, 1280, 3), np.uint8)
    c.hud = lambda: frame
    c.feed = lambda image: Counter()
    route = make_lane(side=-1)
    tree = route.trees[1]
    events = []

    def position(pulses, expected):
        assert not pulses
        events.append("map")
        return tree.stand()

    def play(steps):
        assert all(p.right_ms < 0 and not p.forward_ms for p in steps)
        events.append("face")

    def collect(image, attempt=None, **kw):
        if not c.prompt(image):
            return 0
        assert attempt is None
        c.book.receive(Counter({"碎木": 1}), attempt)
        events.append("old")
        return 1

    def swing(attempt, image):
        events.append("swing")
        attempt.reserved, attempt.levels = 3, (5, 4, 3, 2)
        c.book.receive(Counter({"热木": 3}), attempt)
        return frame

    c.play, c.collect, c.swing = play, collect, swing
    c.prompt = lambda image: events == ["face"]
    visit = route.approach(tree.stand(), position, arrival=tree, refine=True)
    c.harvest(visit, route, position)
    assert events == ["face", "old", "map", "face", "swing"]
    assert c.book.confirmed == {"T02": {"热木": 3}}
    assert c.book.total == {"热木": 3, "碎木": 1}


@pytest.mark.parametrize("dx,dy", [(17, 0), (0, 5), (-8, 0)])
def test_pickup_moving_off_the_verified_side_blocks_the_swing(dx, dy):
    route = make_lane()
    tree = route.trees[1]
    stand = tree.stand()
    visit = route.approach(stand, lambda pulses, goal: goal, arrival=tree, refine=True)
    with pytest.raises(OrchardError, match="拾取"):
        route.face_after_pickup(visit, lambda pulses, goal: Point(stand.x + dx, stand.y + dy))
    assert route.last_stand == stand


def test_return_route_cuts_a_backtrack_without_changing_the_ledger_or_rear_side():
    route = make_lane()
    near = Tree("T03", Point(650, 247), 1, 40.)
    route.trees.append(near)
    route.remaining.clear()
    pending = route.trees.copy()
    start = Point(662, 263)
    ordered = route.pickup_order(start, pending)
    assert ordered == [near, pending[1], pending[0]]
    assert pending == route.trees and not route.remaining
    visit = route.approach(start, lambda steps, goal: goal, back_of=ordered[0])
    assert visit.at == start and visit.tree.side == -near.side and not visit.facing


def test_resume_collects_at_the_second_pending_tree_before_moving(tmp_path, monkeypatch):
    cases = [(3, "热木")] * 2

    def stop_before_return(cuts):
        if cuts == 2:
            raise TaskStopped("pause")

    with pytest.raises(TaskStopped):
        run_field(tmp_path, monkeypatch, cases, fast=True, stops=stop_before_return)
    c, cuts, done = run_field(tmp_path, monkeypatch, cases, fast=True, resume_drop=Point(661, 201.5))
    assert done and not cuts and not c.book.attempts
    assert c.book.snapshot()["unassigned"] == {"热木": 1}


def test_south_facing_return_checks_the_near_side_of_the_screen_once():
    c = fake_controller()
    route = make_lane(heading=-1)
    route.remaining.clear()
    tree = route.trees[1]
    foot = tree.foot()
    start = Point(foot.x + 14.5, foot.y + 4.5)
    here = start

    def travel(steps, goal):
        nonlocal here
        assert steps and all(not p.dx and not p.dy for p in steps)
        here = goal
        return goal

    c.ledger = MagicMock()
    c.hud = MagicMock()
    c.prompt = lambda frame: here.y <= foot.y - 8 and not c.collect.called
    c.collect = MagicMock(return_value=1)
    walk = MagicMock(side_effect=travel)
    c.check_other_side(tree, start, route, walk)
    assert walk.call_count == 1 and here.x > foot.x
    c.collect.assert_called_once_with(c.hud.return_value, None, recovery=True)
    c.ledger.checked.assert_called_once()


@pytest.mark.parametrize("obstacle", ["wall", "tree"])
def test_south_facing_return_never_crosses_an_unseen_edge_or_a_neighbour(obstacle):
    route = make_lane(heading=-1, side=-1)
    route.remaining.clear()
    tree = route.last = route.trees[1]
    if obstacle == "wall":
        _, y = cell(tree.foot())
        route.floor[:y, :] = route.grid[:y, :] = 0
    else:
        route.trees.append(Tree("other", Point(tree.center.x + 10, tree.center.y - 20), 1, 40.))
    move = MagicMock()
    assert route.front_pickup(tree, tree.stand(), move) is None
    move.assert_not_called()


def test_landing_short_requires_another_position_before_swing(tmp_path, monkeypatch):
    attempts = []
    def short_once(goal):
        attempts.append(goal)
        return Point(goal.x, goal.y - 11) if len(attempts) == 1 else goal
    c, cuts, result = run_field(tmp_path, monkeypatch, [(3, "碎木")] * 2, fast=True, landing=short_once)
    assert result and cuts == [0, 1] and len(attempts) >= 2
    assert abs(c.book.attempts[1].at.y - 226) <= 6


@pytest.mark.parametrize("lost", [False, True])
def test_interrupted_walk_does_not_reserve_the_next_tree(tmp_path, monkeypatch, lost):
    def stop(*args):
        if lost:
            raise FocusLost()
        return False
    with pytest.raises(FocusLost if lost else OrchardError):
        run_field(tmp_path, monkeypatch, [(3, "碎木")] * 2, fast=True, on_walk=stop)
    c, cuts, result = run_field(tmp_path, monkeypatch, [(3, "碎木")] * 2, fast=True)
    assert result and cuts == [1] and c.book.attributed.total() == 3


@pytest.mark.parametrize("offset", [-5, 5, 2])
def test_fast_lane_corrects_small_cross_track_error_before_turning(offset):
    route = make_lane()
    tree = route.trees[1]
    stand = tree.stand()
    calls = []

    def travel(pulses, goal):
        calls.append((pulses, goal))
        return goal

    start = Point(stand.x, stand.y + offset)
    visit = route.approach(start, travel, arrival=tree, refine=True)
    if abs(offset) > 4:
        assert len(calls) == 1 and calls[0][1] == stand
        assert all(p.forward_ms * offset > 0 and not p.right_ms for p in calls[0][0])
        assert visit.at == stand
    else:
        assert not calls and visit.at == start
    assert all(p.right_ms and not p.forward_ms for p in visit.facing)


@pytest.mark.parametrize("side,heading", [(1, -1), (-1, 1)])
def test_stuck_beside_trunk_uses_one_diagonal_and_confirms_landing(side, heading):
    route = make_lane(side=side, heading=heading)
    tree = route.trees[1]
    foot = tree.foot()
    visit = route.approach(tree.stand(), lambda steps, goal: goal, arrival=tree)
    near = Point(foot.x - side * 4.5, foot.y + 3.5)
    stuck = Point(foot.x - side * 5, foot.y + 3.5)
    landed = Point(foot.x - side * 11, foot.y - 3.5)
    travel = MagicMock(side_effect=[near, stuck, landed])
    result = route.realign(visit, travel, allow_diagonal=True)
    assert travel.call_count == 3 and result.at == landed == route.last_stand
    steps, target = travel.call_args.args
    assert steps and all(p.right_ms * side * heading < 0 and p.forward_ms * heading > 0 for p in steps)
    assert target.distance(landed) <= 3 and result.tree == tree
    assert all(p.right_ms * side * heading > 0 and not p.forward_ms for p in result.facing)


@pytest.mark.parametrize("case", ["disabled", "blocked", "reversed", "unverified", "missed"])
def test_diagonal_escape_stops_without_a_safe_route_and_a_verified_landing(case):
    route = make_lane(heading=-1)
    tree = route.trees[1]
    foot = tree.foot()
    visit = route.approach(tree.stand(), lambda steps, goal: goal, arrival=tree)
    near = Point(foot.x - (6.5 if case == "reversed" else 4.5), foot.y + 3.5)
    stuck = Point(foot.x - 5, foot.y + 3.5)
    if case == "unverified":
        route.history._verified = False
    calls = []

    def travel(steps, goal):
        calls.append(steps)
        if len(calls) == 1:
            return near
        if case == "blocked":
            x, y = cell(Point(foot.x - 12, foot.y - 3))
            route.grid[y, x] = 0
        return stuck

    with pytest.raises(OrchardError, match="未挥斧"):
        route.realign(visit, travel, allow_diagonal=case != "disabled")
    assert len(calls) == (3 if case == "missed" else 2)
    assert route.last_stand == visit.at


@pytest.mark.parametrize("heading,side", [(-1, 1), (1, -1)])
def test_alignment_can_finish_a_short_forward_move_before_facing(heading, side):
    route = make_lane(heading=heading, side=side)
    tree = route.trees[1]
    x, y = tree.center.x - 14 * side, tree.foot().y
    start = Point(x, y + 6.68 * heading)
    short = Point(x - .15 * side, y + 5.55 * heading)
    final = Point(x, y + 1.8 * heading)
    move = MagicMock(side_effect=[short, final])
    visit = route.approach(start, move, arrival=tree, refine=True)
    assert visit.at == final and visit.facing
    assert move.call_count == 2
    pulses, goal = move.call_args.args
    assert all(p.forward_ms > 0 and not p.right_ms for p in pulses)
    assert goal.y == y and goal.x == short.x


@pytest.mark.parametrize("case", ["reverse", "sideways", "stuck", "miss", "unverified", "blocked", "lost"])
def test_short_alignment_never_spends_a_swing_on_an_unverified_position(case):
    route = make_lane(heading=-1)
    tree = route.trees[1]
    foot = tree.foot()
    start = Point(foot.x - 14, foot.y - 6.7)
    calls = 0

    def travel(steps, goal):
        nonlocal calls
        calls += 1
        if calls > 1:
            if case == "lost":
                raise FocusLost()
            return start
        if case == "unverified":
            route.history._verified = False
        if case == "blocked":
            x, y = cell(goal)
            route.floor[y, x] = 0
        if case == "reverse":
            return Point(start.x, foot.y + 5.5)
        if case == "stuck":
            return start
        return Point(start.x + (2 if case == "sideways" else 0), foot.y - 5.5)

    with pytest.raises(FocusLost if case == "lost" else OrchardError):
        route.approach(start, travel, arrival=tree, refine=True)
    assert calls == (2 if case in ("lost", "miss") else 1)
    assert tree.name in route.remaining and route.last == route.trees[0]


def test_failed_alignment_leaves_tree_unattempted():
    route = make_lane()
    tree = route.trees[1]
    stand = tree.stand()
    start = Point(stand.x, stand.y + 5)
    with pytest.raises(OrchardError, match="对齐"):
        route.approach(start, lambda pulses, goal: start, arrival=tree, refine=True)
    assert tree.name in route.remaining and route.last == route.trees[0]


@pytest.mark.parametrize("gap,ok", [(17.1, True), (19, True), (21, False)])
def test_drift_to_outer_limit_only_allows_one_checked_step(gap, ok):
    route = make_lane()
    tree = route.trees[1]
    start = Point(tree.center.x - 16.9, tree.foot().y + 6)
    calls = []

    def drift(pulses, goal):
        calls.append(goal)
        if len(calls) == 1:
            return Point(tree.center.x - gap, tree.foot().y + 1.7)
        assert all(p.right_ms > 0 and not p.forward_ms for p in pulses)
        return goal

    if ok:
        visit = route.approach(start, drift, arrival=tree, refine=True)
        assert len(calls) == 2 and route._can_face(tree, visit.at)
    else:
        with pytest.raises(OrchardError, match="对齐"):
            route.approach(start, drift, arrival=tree, refine=True)
        assert len(calls) == 1 and tree.name in route.remaining
