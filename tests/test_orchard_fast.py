"""同列定时走位只省去离树定位，下一次挥斧仍需实测位置与独立收据。"""
import pytest

import numpy as np

from maapetit.agent.orchard import OrchardError, Point, Tree
from maapetit.agent.orchard_map import OX, OY, Selection, cell, terrain
from maapetit.agent.orchard_navigation import Route
from maapetit.agent.task_control import FocusLost
from tests.test_orchard import config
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
