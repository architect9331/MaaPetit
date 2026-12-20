"""短步纠偏和补捡边界。"""
from unittest.mock import MagicMock

import numpy as np
import pytest

from maapetit.agent.orchard import Point, Tree
from maapetit.agent.orchard_map import OX, OY, Selection, cell, terrain
from maapetit.agent.orchard_navigation import Route
from maapetit.agent.task_control import TaskStopped
from tests.test_orchard import fake_controller
from tests.test_orchard_sweep import run_field


def test_no_reachable_pickup_step_outside_receipt_range_keeps_the_return_pending():
    c = fake_controller()
    c.hud, c.ledger = MagicMock(), MagicMock()
    c.prompt = lambda f: False
    tree = Tree("T01", Point(650, 205), 1, 40.)
    g, f = terrain(np.full((OY+360, OX+720, 3), (25, 135, 56), np.uint8),
                   Selection("test", [tree.center], []))
    _, y = cell(Point(662, 230))
    f[y:, :] = g[y:, :] = 0
    route = Route([tree], {"T01"}, heading=1, interval=160, grid=g, floor=f)
    at = Point(666, 220)
    travel = MagicMock(return_value=at)
    assert c.check_other_side(tree, at, route, travel) == at
    travel.assert_not_called()
    c.ledger.defer.assert_called_once_with(tree)
    c.ledger.checked.assert_not_called()


def make_lane(x=650, y=211, heading=1, side=1):
    trees = [Tree("T01", Point(650, 175), side, 40.), Tree("T02", Point(x, y), side, 40.)]
    canvas = np.full((OY+360, OX+720, 3), (25, 135, 56), np.uint8)
    grid, floor = terrain(canvas, Selection("0123456789ab", [t.center for t in trees], []))
    route = Route(trees, {"T01"}, heading=heading, interval=160, grid=grid, floor=floor)
    route.last = trees[0]
    route.last_stand = trees[0].stand()
    return route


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


def test_resume_collects_at_the_second_pending_tree_before_moving(tmp_path, monkeypatch):
    cases = [(3, "热木")] * 2

    def stop_before_return(cuts):
        if cuts == 2:
            raise TaskStopped("pause")

    with pytest.raises(TaskStopped):
        run_field(tmp_path, monkeypatch, cases, stops=stop_before_return)
    c, cuts, done = run_field(tmp_path, monkeypatch, cases, resume_drop=Point(661, 201.5))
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
