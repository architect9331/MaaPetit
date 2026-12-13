"""离线走位检查。路线只产生动作，模拟器只返回实际落点。"""
import math
import random
from unittest.mock import MagicMock

import numpy as np
import pytest

from maapetit.agent.orchard import OrchardError, Point, Tree
from maapetit.agent.orchard_map import OX, OY, Selection, cell, clear_segment, terrain, walkable
from maapetit.agent.orchard_navigation import Route, facing_steps


def landscape(points, blocked=()):
    image = np.full((OY+685, OX+1020, 3), (16, 104, 55), np.uint8)
    return terrain(image, Selection("test", points, list(blocked)))


def test_dark_shadows_do_not_override_water_unknown_or_marked_ground():
    image = np.full((OY+250, OX+370, 3), (16, 104, 55), np.uint8)
    shore, sea, shade, road = [Point(x, 140) for x in (130, 175, 220, 260)]
    for p, color in [(shore, (0, 0, 0)), (sea, (164, 93, 26)), (shade, (6, 16, 0))]:
        x, y = cell(p)
        image[y*6, x*6] = color
    grid, floor = terrain(image, Selection("test", [], [road]))
    for layer in (grid, floor):
        assert walkable(layer, shade)
        assert all(not walkable(layer, p) for p in (shore, sea, road))
        assert not clear_segment(layer, Point(145, 140), Point(190, 140))


def test_shortcut_checks_diagonal_neighbors():
    grid, _ = landscape([])
    a = Point(146, 136)
    b = Point(170, 160)
    x, y = cell(a)
    assert clear_segment(grid, a, b)
    grid[y, x+1] = 0
    assert not clear_segment(grid, a, b)
    assert not clear_segment(grid, b, a)


@pytest.mark.parametrize("heading", [-1, 1])
@pytest.mark.parametrize("side", [-1, 1])
def test_facing_uses_actual_gap_without_diagonal_input(heading, side):
    tree = Tree("T", Point(300, 130), side, 40)
    def turn(gap, approaching=False):
        steps = facing_steps(tree, Point(300-gap*side, 145), heading, 95, approaching=approaching)
        assert all(p.duration_ms <= 95 and not p.forward_ms and not p.dx and not p.dy for p in steps)
        return sum(p.right_ms for p in steps)*heading*side
    assert turn(8) < turn(14, True) < turn(14) < turn(17)
    with pytest.raises(OrchardError, match="站位"):
        turn(-1)


@pytest.mark.parametrize("heading", [-1, 1])
@pytest.mark.parametrize("selection", [True, False])
def test_two_full_rows_move_with_rotation_noise_and_skip_attempted(heading, selection):
    # 目标相距 40 像素，站位受树干自身占位限制。两种路线使用相同的执行反馈接口。
    points = [Point(460 + i, 155 + i * 34) for i in range(10)]
    points += [Point(500 + i, 156 + i * 34) for i in reversed(range(10))]
    trees = [Tree(str(i), p, -1 if i < 10 else 1, 40.) for i, p in enumerate(points)]
    grid, floor = landscape(points) if selection else (None, None)
    route = Route(trees, {"5"}, heading=heading, interval=95, grid=grid, floor=floor)
    at = Point(480, 171)
    rng = random.Random(247)
    commands = []
    def travel(pulses, goal):
        nonlocal at
        commands.append(pulses)
        v = 0j
        for p in pulses:
            assert 0 < p.duration_ms <= 95
            d = min(abs(p.right_ms), abs(p.forward_ms)) * (1 - math.sqrt(.5))
            v += complex(p.right_ms - math.copysign(d, p.right_ms), -p.forward_ms + math.copysign(d, p.forward_ms))
        delta = v / 25 * heading * complex(.94, .06)
        at = Point(at.x + delta.real + rng.uniform(-.6, .6), at.y + delta.imag + rng.uniform(-.6, .6))
        return at
    visited = []
    while route.remaining:
        visit = route.approach(at, travel)
        assert visit.at == at and visit.tree.name not in visited
        visited.append(visit.tree.name)
        at = Point(at.x + visit.tree.side*2, at.y)
    assert set(visited) == {t.name for t in trees} - {"5"}
    assert 18 <= len(commands) < 60
    assert route.history.history
    with pytest.raises(OrchardError, match="没有剩余"):
        route.approach(at, travel)


def test_refuse_stalls_and_wrong_direction():
    tree = Tree("T", Point(200, 150), -1, 40)
    start = Point(212, 134)
    for result, expected, calls in [(start, "无进展", 2), (Point(214, 110), "方向", 1)]:
        route = Route([tree], set(), heading=1, interval=120)
        travel = MagicMock(return_value=result)
        with pytest.raises(OrchardError, match=expected):
            route.approach(start, travel)
        assert travel.call_count == calls and list(route.remaining) == ["T"]
        assert not route.history.history


def test_exit_stays_on_approach_side_and_never_unblocks_forbidden_cells():
    first, second = Point(442, 180), Point(442, 215)
    trees = [Tree("A", first, 1, 40), Tree("B", second, 1, 40)]
    for blocked in (True, False):
        grid, floor = landscape([first, second])
        route = Route(trees, set(), heading=1, interval=150, grid=grid, floor=floor)
        initial = route.approach(Point(430, 195), MagicMock())
        assert initial.tree.side == 1
        at = Point(436, 195)
        x, y = cell(at)
        assert not grid[y, x]
        if blocked:
            floor[y, x] = 0
        before = grid.copy()
        travel = MagicMock(side_effect=lambda steps, dest: dest)
        if blocked:
            with pytest.raises(OrchardError, match="离开"):
                route.approach(at, travel)
            travel.assert_not_called()
        else:
            assert route.approach(at, travel).tree.name == "B"
            assert all(p.right_ms < 0 and p.forward_ms == 0 for p in travel.call_args_list[0].args[0])
        assert np.array_equal(grid, before)


def test_pickup_returns_to_own_side_without_chasing_neighbor_or_crossing_barrier():
    first = Tree("A", Point(420, 175), -1, 40)
    other = Tree("B", Point(457, 175), 1, 40)
    grid, floor = landscape([first.center, other.center])
    route = Route([first, other], set(), heading=1, interval=125, grid=grid, floor=floor)
    chosen = route.approach(first.stand(), MagicMock()).tree
    assert chosen.name == first.name
    back = route.pickup_step(chosen, Point(436, 190), along=False)
    assert back and all(p.right_ms < 0 and not p.forward_ms for p in back)
    along = route.pickup_step(chosen, Point(429, 185), along=True)
    assert along and all(p.forward_ms < 0 and not p.right_ms for p in along)
    assert not route.pickup_step(chosen, Point(440, 190), along=False)
    assert not route.pickup_step(other, other.stand(), along=True)
    assert not route.near_target(chosen, Point(440, 190))
    a = Point(429, 190)
    x, y = cell(a)
    floor[y, x] = 0
    assert not route.pickup_step(chosen, a, along=True)
    assert not route.near_target(chosen, a)
