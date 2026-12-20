"""用已观测的走位复核镜头方向、短步和受阻后的安全站位。"""
import cv2
import numpy as np
import pytest

from maapetit.agent import orchard_map
from maapetit.agent.orchard import OrchardError, Point, Tree, aligned
from maapetit.agent.orchard_navigation import Route


def _short_route():
    tree = Tree("first", Point(485, 260), 1, 40.)
    grid = np.ones((360, 500), np.uint8)
    return Route([tree], set(), heading=1, interval=160, grid=grid, floor=grid.copy()), tree


def test_default_route_does_not_inject_a_calibration_step():
    tree = Tree("first", Point(485, 260), 1, 40.)
    grid = np.ones((360, 500), np.uint8)
    route = Route([tree], set(), heading=1, interval=160, grid=grid, floor=grid.copy())
    start = Point(414, 275)
    goals = []

    def travel(steps, goal):
        goals.append(goal)
        return goal

    route.approach(start, travel)
    assert goals[0].distance(start) > 18


@pytest.mark.parametrize("side", [-1, 1])
def test_first_diagonal_drift_checks_the_reverse_and_the_corrected_step(side):
    route, tree = _short_route()
    start = Point(414, 275)
    actual = Point(424, 275 + side * 10)
    calls = []

    def travel(steps, target):
        calls.append(([route.history.orient(p) for p in steps], target))
        if len(calls) == 1:
            return actual
        return target

    visit = route.approach(start, travel, fast=True)
    assert aligned(visit.at, tree, [tree])
    assert calls[0][1] == Point(428, 275)
    assert calls[1][1] == start
    assert all(p.right_ms < 0 and not p.forward_ms for p in calls[1][0])
    assert start.distance(calls[2][1]) == pytest.approx(16)
    assert all(p.right_ms > 0 and p.forward_ms == side * p.right_ms for p in calls[2][0])
    assert all(route.history.orient(p).forward_ms == side * p.right_ms for p in visit.facing)


@pytest.mark.parametrize(("offset", "keys"), [
    ((0, 14), (0, 1)), ((-10, 10), (-1, 1)), ((-14, 0), (-1, 0)),
    ((-10, -10), (-1, -1)), ((0, -14), (0, -1)),
])
def test_facing_the_coast_needs_a_measured_round_trip_before_reorienting(offset, keys):
    route, tree = _short_route()
    start = Point(414, 275)
    calls = []

    def travel(steps, target):
        actual = [route.history.orient(p) for p in steps]
        calls.append(actual)
        if len(calls) == 1:
            return Point(start.x + offset[0], start.y + offset[1])
        if len(calls) == 2:
            assert target == start
            assert all(p.right_ms < 0 and p.forward_ms == 0 for p in actual)
        return target

    visit = route.approach(start, travel, fast=True)
    assert aligned(visit.at, tree, [tree])
    for command in [*calls[2], *(route.history.orient(p) for p in visit.facing)]:
        assert (command.right_ms, command.forward_ms) == tuple(k * command.duration_ms for k in keys)


@pytest.mark.parametrize("angle", [19, -23, 62, 111, -156])
def test_round_trip_compensates_camera_angles_between_key_directions(angle):
    import math

    route, tree = _short_route()
    at = Point(414, 275)
    origin = at
    path = []

    def travel(steps, target):
        nonlocal at
        delta = 0j
        for step in steps:
            cmd = route.history.orient(step)
            shared = min(abs(cmd.right_ms), abs(cmd.forward_ms)) * (1 - math.sqrt(.5))
            delta += complex(cmd.right_ms - math.copysign(shared, cmd.right_ms),
                             -cmd.forward_ms + math.copysign(shared, cmd.forward_ms))
        change = delta * complex(math.cos(math.radians(angle)), math.sin(math.radians(angle))) / 25
        at = Point(at.x + change.real, at.y + change.imag)
        path.append(at)
        return at

    visit = route.approach(at, travel, fast=True)
    assert aligned(visit.at, tree, [tree])
    assert path[1].distance(origin) < 1
    assert path[2].distance(Point(origin.x + 16, origin.y)) < 1


def test_canopy_tilt_waits_until_the_reoriented_short_step_is_measured():
    from maapetit.agent.orchard_camera import look_while_walking

    route, tree = _short_route()
    moves = []

    def travel(steps, goal):
        moves.append(steps)
        return Point(424, 265) if len(moves) == 1 else goal

    visit = route.approach(Point(414, 275), travel, prepare=look_while_walking, fast=True)
    assert aligned(visit.at, tree, [tree])
    assert all(not (p.dx or p.dy) for steps in moves[:3] for p in steps)
    assert any(p.dy for steps in moves[3:] for p in steps)


def test_a_faster_return_can_use_the_visible_segment_behind_the_origin():
    route, tree = _short_route()
    start = Point(414, 275)
    calls = []

    def travel(steps, goal):
        calls.append((steps, goal))
        if len(calls) == 1:
            return Point(414, 283)
        if len(calls) == 2:
            return Point(414, 269)
        return goal

    visit = route.approach(start, travel, fast=True)
    assert calls[2][1] == start
    assert all(0 < p.right_ms <= 200 and not p.forward_ms for p in calls[2][0])
    assert aligned(visit.at, tree, [tree])


@pytest.mark.parametrize("failure", ["sideways", "far", "still_short", "new_obstacle"])
def test_return_correction_is_limited_and_requires_visible_ground(failure):
    route, _ = _short_route()
    origin = Point(414, 275)
    calls = []

    def travel(steps, goal):
        calls.append(goal)
        if len(calls) == 1:
            return Point(414, 289)
        if len(calls) == 2:
            if failure == "sideways":
                return Point(419, 275)
            if failure == "far":
                return Point(414, 284)
            return Point(414, 280)
        if failure == "new_obstacle":
            x, y = orchard_map.cell(origin)
            route.grid[y, x] = route.floor[y, x] = 0
            return origin
        return Point(414, 280)

    with pytest.raises(OrchardError, match="回程|起步位置"):
        route.approach(origin, travel, fast=True)
    assert len(calls) == (2 if failure in ("sideways", "far") else 3)
    assert "first" in route.remaining


def test_slow_but_consistent_short_steps_require_a_third_measured_direction():
    route, tree = _short_route()
    start = Point(414, 275)
    calls = []

    def travel(steps, goal):
        calls.append(goal)
        if len(calls) == 1:
            return Point(414, 283)
        return goal

    visit = route.approach(start, travel, fast=True)
    assert calls[1] == start
    assert calls[2].distance(start) == pytest.approx(16)
    assert aligned(visit.at, tree, [tree])


def test_short_return_finishes_with_one_checked_step_on_the_same_path():
    route, tree = _short_route()
    origin = Point(414, 275)
    moves = []

    def travel(steps, goal):
        moves.append((steps, goal))
        if len(moves) == 1:
            return Point(424, 265)
        if len(moves) == 2:
            return Point(417, 272)
        return goal

    visit = route.approach(origin, travel, fast=True)
    assert aligned(visit.at, tree, [tree])
    assert moves[2][1] == origin
    assert 70 <= sum(p.duration_ms for p in moves[2][0]) <= 150
    assert all(p.right_ms < 0 and not p.forward_ms for p in moves[2][0])
    assert moves[3][1].distance(origin) == pytest.approx(16)


def test_overshoot_retraces_the_measured_return_before_heading_verification():
    route, tree = _short_route()
    origin = Point(414, 275)
    calls = []

    def travel(steps, goal):
        calls.append((steps, goal))
        if len(calls) == 1:
            return Point(422, 267)
        if len(calls) == 2:
            return Point(411, 278)
        return goal

    visit = route.approach(origin, travel, fast=True)
    assert aligned(visit.at, tree, [tree])
    assert calls[2][1] == origin
    assert all(0 < p.right_ms <= 200 and not p.forward_ms for p in calls[2][0])
    assert calls[3][1].distance(origin) == pytest.approx(16)


def test_round_trip_can_straddle_the_threshold_for_starting_a_probe():
    route, tree = _short_route()
    start = Point(414, 275)
    path = []

    def travel(steps, goal):
        path.append(goal)
        if len(path) == 1:
            return Point(428, 278)
        if len(path) == 2:
            return Point(414, 276)
        return goal

    visit = route.approach(start, travel, fast=True)
    assert path[1] == start
    assert path[2].distance(Point(414, 276)) == pytest.approx(16)
    assert aligned(visit.at, tree, [tree])


@pytest.mark.parametrize("unsafe", ["lost", "new_obstacle", "wrong_heading"])
def test_return_cannot_authorize_a_swing_without_consistent_positions(unsafe):
    route, _ = _short_route()
    start = Point(414, 275)
    actual = Point(424, 265)
    calls = []

    def travel(steps, target):
        calls.append(target)
        if len(calls) == 1:
            return actual
        if len(calls) == 2:
            if unsafe == "lost":
                return actual
            if unsafe == "new_obstacle":
                x, y = orchard_map.cell(start)
                route.grid[y, x] = route.floor[y, x] = 0
            return start
        return Point(415, 259)

    with pytest.raises(OrchardError):
        route.approach(start, travel, fast=True)
    assert len(calls) == (3 if unsafe == "wrong_heading" else 2)
    assert "first" in route.remaining


@pytest.mark.parametrize("unknown", [False, True])
def test_leaving_a_tree_recovers_from_clipping_its_footprint_on_the_next_leg(unknown):
    first = Tree("first", Point(555, 293), 1, 40.)
    second = Tree("second", Point(595, 296), 1, 40.)
    floor = np.ones((360, 500), np.uint8)
    grid = floor.copy()
    for tree in (first, second):
        cv2.circle(grid, orchard_map.cell(tree.foot()), 1, (0,), -1)
    route = Route([first, second], set(), heading=1, interval=160, grid=grid, floor=floor)
    stand, clipped = Point(540.5, 309.5), Point(551.5, 301)
    assert not orchard_map.walkable(grid, clipped)
    assert route.approach(stand, lambda steps, goal: goal, fast=True).tree.name == "first"
    goals = []

    def travel(steps, goal):
        goals.append(goal)
        return clipped if len(goals) == 1 else goal

    if unknown:
        x, y = orchard_map.cell(clipped)
        floor[y, x] = 0
        with pytest.raises(OrchardError):
            route.approach(stand, travel, fast=True)
        assert len(goals) == 1
        assert "second" in route.remaining
        return

    visit = route.approach(stand, travel, fast=True)
    assert goals[1].x < clipped.x and goals[1].y == clipped.y
    assert visit.tree.name == "second"
    assert not orchard_map.walkable(grid, clipped)


def test_long_diagonal_departure_from_an_open_plaza_checks_heading_first():
    grid = np.ones((360, 500), np.uint8)
    tree = Tree("shore", Point(556, 379), 1, 40.)
    route = Route([tree], set(), heading=1, interval=160, grid=grid, floor=grid.copy())
    origin = Point(414, 275)
    targets = []

    def travel(steps, goal):
        targets.append(goal)
        return goal

    visit = route.approach(origin, travel, fast=True)
    assert targets[0] == Point(428, 275)
    assert aligned(visit.at, tree, [tree])


@pytest.mark.parametrize("direction", [-1, 1])
def test_resuming_near_either_side_of_a_trunk_uses_the_measured_side(direction):
    tree = Tree("first", Point(650, 175), 1, 40.)
    floor = np.ones((360, 500), np.uint8)
    grid = floor.copy()
    cv2.circle(grid, orchard_map.cell(tree.foot()), 1, (0,), -1)
    route = Route([tree], set(), heading=1, interval=160, grid=grid, floor=floor)
    at = Point(650 - direction * 6, 190)
    checks = []

    def confirm(steps, goal):
        assert not steps
        checks.append(goal)
        return at

    visit = route.approach(at, confirm, fast=True)
    assert visit.tree.side == direction and checks == [at]


@pytest.mark.parametrize("case", ["stable", "unknown", "moved", "visited"])
def test_resume_at_the_edge_of_a_trunk_requires_a_second_stable_fix(case):
    tree = Tree("first", Point(555, 290), 1, 40.)
    other = Tree("other", Point(595, 293), 1, 40.)
    floor = np.ones((360, 500), np.uint8)
    grid = floor.copy()
    for item in (tree, other):
        cv2.circle(grid, orchard_map.cell(item.foot()), 1, (0,), -1)
    at = Point(546, 305.5)
    assert not orchard_map.walkable(grid, at)
    if case == "unknown":
        x, y = orchard_map.cell(at)
        floor[y, x] = 0
    route = Route([tree, other], {"first"} if case == "visited" else set(), heading=1, interval=160,
                  grid=grid, floor=floor)
    checks = []

    def confirm(steps, goal):
        assert not steps
        checks.append(goal)
        return Point(546, 320 if case == "moved" else 305)

    if case == "stable":
        visit = route.approach(at, confirm, fast=True)
        assert visit.tree == tree and visit.at == Point(546, 305)
        assert checks == [at]
    else:
        with pytest.raises(OrchardError):
            route.approach(at, confirm, fast=True)
        assert "other" in route.remaining
    assert not orchard_map.walkable(grid, at)


def test_regular_heading_never_reverses_the_first_move():
    route, tree = _short_route()
    history = []

    def travel(steps, target):
        history.extend(route.history.orient(p) for p in steps)
        return target

    visit = route.approach(Point(414, 275), travel, fast=True)
    assert aligned(visit.at, tree, [tree])
    assert all(p.right_ms > 0 and p.forward_ms == 0 for p in history)


def test_new_ground_cannot_reopen_detected_obstacles():
    route, _ = _short_route()
    grid, floor = route.grid, route.floor
    at = Point(414, 275)
    x, y = orchard_map.cell(at)
    grid[y+3, x] = floor[y+3, x] = 0
    assert route._avoid_stall(at, Point(at.x+15, at.y))
    assert not route.grid[y, x+1] and grid[y, x+1]
    grid[y+3, x] = floor[y+3, x] = 1
    route.refresh_terrain(grid, floor)
    assert route.grid[y+3, x] and route.floor[y+3, x]
    assert not route.grid[y, x+1] and not route.floor[y, x+1]
    assert grid[y, x+1] and floor[y, x+1]
