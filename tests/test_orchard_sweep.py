"""整排巡收。回放观测，不访问真实游戏窗口。"""
from collections import Counter

from maapetit.agent.orchard import Point, Tree
from maapetit.agent.orchard_harvest import HarvestLog


def test_progress_distinguishes_partial_work_from_confirmed_full_stamina_drop():
    log = HarvestLog()
    for i, (levels, wood) in enumerate([((2, 1, 0), 1), ((7, 6, 5, 4), 0),
                                        ((4, 4), 0), ((8, 7, 6, 5), 2)]):
        tree = Tree(f"T{i}", Point(654, 159 + i * 36), 1, 40.)
        attempt = log.begin(tree, tree.stand())
        attempt.reserved, attempt.levels = 3, levels
        if wood:
            log.receive(Counter({"碎木": wood}), attempt)
    saved = log.snapshot()
    assert [r["observed_cost"] for r in saved["attempts"]] == [2, 3, None, 3]
    assert [r["status"] for r in saved["attempts"]] == ["partial", "no_receipt", "unconfirmed", "verified"]
    assert saved["confirmed"] == {"T0": {"碎木": 1}, "T3": {"碎木": 2}}
    assert saved["total_wood"] == 3


def test_reverse_pickup_goes_around_the_trunk_and_preserves_chopping_queue():
    import numpy as np
    from maapetit.agent.orchard_map import OX, OY, Selection, clear_segment, terrain
    from maapetit.agent.orchard_navigation import Route
    trees = [Tree(f"T{i}", Point(650, 190 + i * 35), 1, 40.) for i in range(3)]
    tile = np.full((OY + 330, OX + 740, 3), (17, 131, 70), np.uint8)
    grid, floor = terrain(tile, Selection("test", [t.center for t in trees], []))
    route = Route(trees, set(), heading=1, interval=160, grid=grid, floor=floor)
    at = trees[1].stand()
    stops = []
    def travel(steps, goal):
        nonlocal at
        assert steps and clear_segment(grid, at, goal)
        at = goal
        stops.append(at)
        return at
    front = route.approach(at, travel)
    before = dict(route.remaining)
    rear = route.approach(at, travel, back_of=front.tree)
    assert rear.tree.center == front.tree.center and rear.tree.side == -front.tree.side
    assert rear.at.x > 650 and route.near_target(rear.tree, rear.at)
    assert not rear.facing and route.remaining == before
    assert len(stops) >= 2 and any(abs(p.y-front.tree.foot().y) >= 8 for p in stops)


def run_field(folder, monkeypatch, observations, *, rear=(), start_energy=30, stops=None):
    """模拟定位和屏幕观测。正式控制器规划、分配次数、决策及保存结果。"""
    from unittest.mock import MagicMock
    import numpy as np
    import maapetit.agent.account_state as acct
    from maapetit.agent.action import tree_chopping_orchard as action
    from maapetit.agent.orchard_map import OX, OY, Selection
    from tests.test_orchard import fake_controller, scene
    monkeypatch.setattr(acct, "STATE_PATH", folder/"account.json")
    monkeypatch.setattr(action.tc, "ensure_axe_equipped", lambda *a: True)
    monkeypatch.setattr(action.tc, "_ensure_walk_mode", lambda *a: None)
    frame = scene()
    frame[322:470, 585:695] = (124, 69, 75)  # 主流程回放中角色可见，遮挡在专项用例中注入。
    canvas = np.full((OY+440, OX+800, 3), (21, 147, 65), np.uint8)
    monkeypatch.setattr(Selection, "load", lambda s, d: (frame, canvas))
    points = [Point(650, 175+i*36) for i in range(len(observations))]
    at = Point(638, 190)
    monkeypatch.setattr(action, "locate", lambda *a: at)
    c = fake_controller()
    c.opts = action.Options.parse(dict(route_style="orchard_select", orchard_limit=len(points),
        orchard_pace="sweep", orchard_code="demo|"+";".join(f"{q.x},{q.y}" for q in points)+"|"))
    c.folder, c.ledger = folder, action.Ledger(folder)
    c.vision = MagicMock()
    c.rt.capture_vertical_scale = 1.
    c.rt.capture.return_value = frame
    c.map_frame, c.hud = lambda: frame, lambda: frame
    c.ensure_stamina = c.play = c.peek = c.probe_canopy = MagicMock()
    cuts = []
    behind = set(rear)
    stamina = start_energy
    visible = None
    def swing(attempt, image):
        nonlocal stamina, visible
        i = points.index(attempt.tree.center)
        cuts.append(i)
        attempt.reserved = 3
        c.ledger.count(attempt.tree, reserve=True, batch=3)
        c.timing.swing_at[attempt.tree.name] = c.timing.start+len(cuts)
        cost, visible = observations[i]
        attempt.levels = (stamina, stamina-cost)
        stamina -= cost
        return image
    def position(base, goal, canvas):
        nonlocal at, visible
        if stops:
            stops(len(cuts))
        if goal not in [p.tree_foot() for p in points]:
            at = goal
        for i in list(behind):
            if at.distance(Point(662, 190+i*36)) < 2:
                visible = "热木"
                behind.remove(i)
        return at
    def collect(image, attempt=None, *, recovery=False):
        nonlocal visible
        wood = Counter({"碎木": 3}) if visible == "碎木" else Counter({"热木": 1}) if visible == "热木" else Counter()
        if visible:
            c.book.receive(wood, attempt, recovery=recovery)
            visible = None
        return wood
    c.position, c.swing, c.collect = position, swing, collect
    c.prompt, c.feed = lambda f: bool(visible), lambda f: Counter()
    return c, cuts, c.execute()


def test_one_miss_does_not_abort_remaining_trees_or_count_as_completed(tmp_path, monkeypatch):
    c, cuts, complete = run_field(tmp_path, monkeypatch, [(0, None), (3, "碎木")])
    assert cuts == [0, 1] and not complete
    assert c.book.confirmed == {"T02": {"碎木": 3}}
    again, retried, _ = run_field(tmp_path, monkeypatch, [(0, None), (3, "碎木")])
    assert not retried and not again.book.attempts


def test_mango_only_prompts_immediate_look_behind_before_the_next_tree(tmp_path, monkeypatch):
    c, cuts, complete = run_field(tmp_path, monkeypatch, [(3, "芒果"), (3, "碎木")], rear=[0])
    assert complete and cuts == [0, 1]
    assert c.book.confirmed == {"T01": {"热木": 1}, "T02": {"碎木": 3}}
    assert not c.book.attempts[0].direct
    assert c.book.attempts[0].recovered == {"热木": 1}


def test_low_stamina_requires_two_readings_and_a_verified_refill_before_swing():
    from unittest.mock import MagicMock, patch
    import pytest
    from maapetit.agent.action.tree_chopping_orchard import tc
    from maapetit.agent.food_vision import FoodStatus
    from maapetit.agent.orchard import OrchardError
    from tests.test_orchard import config, fake_controller
    def runner(feed):
        c = fake_controller()
        c.opts = config(orchard_pace="sweep", auto_eat=True)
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


def test_return_pass_recovers_drops_without_crediting_a_previous_tree(tmp_path, monkeypatch):
    import json
    c, cuts, complete = run_field(tmp_path, monkeypatch, [(3, "热木"), (3, "碎木")], rear=[0])
    assert cuts == [0, 1] and complete
    assert c.book.confirmed == {"T01": {"热木": 1}, "T02": {"碎木": 3}}
    assert c.book.total == {"热木": 2, "碎木": 3}
    saved = json.loads((tmp_path/"last_sweep.json").read_text(encoding="utf8"))
    assert saved["unassigned"] == {"热木": 1}
    assert saved["timing"]["return_checks"] == saved["timing"]["return_wood"] == 1
    other, repeat, _ = run_field(tmp_path, monkeypatch, [(3, "热木"), (3, "碎木")], rear=[0])
    assert not repeat and not other.book.total


def test_interrupted_sweep_resumes_pickups_without_swinging_again(tmp_path, monkeypatch):
    import pytest
    from maapetit.agent.task_control import TaskStopped
    def interrupt(cuts):
        if cuts:
            raise TaskStopped("lost focus")
    with pytest.raises(TaskStopped, match="lost focus"):
        run_field(tmp_path, monkeypatch, [(3, "热木")], rear=[0], stops=interrupt)
    c, cuts, _ = run_field(tmp_path, monkeypatch, [(3, "热木")], rear=[0])
    assert not cuts and not c.book.confirmed
    assert c.book.total == {"热木": 1}
    assert c.timing and c.timing.return_checks == 1
    again, _, _ = run_field(tmp_path, monkeypatch, [(3, "热木")], rear=[0])
    assert not again.book.total


def test_return_uses_a_nearby_free_cell_if_the_exact_back_stand_is_blocked():
    import numpy as np
    from maapetit.agent.orchard_map import OX, OY, Selection, cell, clear_segment, terrain
    from maapetit.agent.orchard_navigation import Route
    t = Tree("A", Point(650, 190), 1, 40.)
    tile = np.full((OY+330, OX+740, 3), (17, 131, 70), np.uint8)
    grid, floor = terrain(tile, Selection("test", [t.center], []))
    back = Point(662, 205)
    x, y = cell(back)
    grid[y, x] = floor[y, x] = 0
    route = Route([t], {"A"}, heading=1, interval=160, grid=grid, floor=floor)
    at = t.stand()
    def travel(steps, goal):
        nonlocal at
        assert clear_segment(grid, at, goal)
        at = goal
        return at
    visit = route.approach(at, travel, back_of=t)
    assert visit.at.x > t.center.x and visit.at.distance(t.foot()) <= 17 and cell(visit.at) != (x, y)
    assert not visit.facing


def test_blocked_reverse_side_stays_pending_but_other_trees_are_harvested(tmp_path, monkeypatch):
    from maapetit.agent.action import tree_chopping_orchard as action
    from maapetit.agent.orchard_map import cell, terrain
    def edge(image, selected):
        grid, floor = terrain(image, selected)
        x, _ = cell(Point(650, 190))
        grid[:, x+1:] = floor[:, x+1:] = 0
        return grid, floor
    monkeypatch.setattr(action, "terrain", edge)
    c, cuts, done = run_field(tmp_path, monkeypatch, [(3, "芒果"), (3, "碎木")], rear=[0])
    assert cuts == [0, 1] and not done and c.book.total == {"碎木": 3}
    assert c.timing and c.timing.return_blocked == 1
    assert c.journal and c.journal.records[(650, 175)].pending


def test_sweep_starts_neighboring_column_at_its_end_instead_of_cutting_across():
    import numpy as np
    from maapetit.agent.orchard_map import OX, OY, Selection, terrain
    from maapetit.agent.orchard_navigation import Route
    trees = [Tree("A1", Point(1034, 172), -1, 40.),
             Tree("B1", Point(998, 164), -1, 40.), Tree("B2", Point(1001, 196), -1, 40.)]
    tile = np.full((OY+306, OX+1200, 3), (22, 100, 58), np.uint8)
    grid, floor = terrain(tile, Selection("demo", [t.center for t in trees], []))
    route = Route(trees, {"A1"}, heading=1, interval=160, grid=grid, floor=floor, sweep=True)
    route.last = trees[0]
    visit = route.approach(Point(1044, 187), lambda steps, goal: goal)
    assert visit.tree.name == "B1" and list(route.remaining) == ["B2"]


def test_approach_slows_before_a_stand_beside_unknown_terrain():
    import numpy as np
    from maapetit.agent.orchard_map import OX, OY, Selection, cell, terrain, walkable
    from maapetit.agent.orchard_navigation import Route
    tile = np.full((OY+356, OX+840, 3), (21, 147, 65), np.uint8)
    t = Tree("A", Point(650, 210), 1, 40.)
    grid, floor = terrain(tile, Selection("test", [t.center], []))
    x, y = cell(t.stand())
    grid[y+1, x] = floor[y+1, x] = 0
    route = Route([t], set(), heading=1, interval=160, grid=grid, floor=floor, sweep=True)
    at = Point(638, 185)
    goals = []
    def step(_, goal):
        nonlocal at
        goals.append(goal)
        at = Point(goal.x, goal.y + .11 * (goal.y - at.y))
        assert walkable(floor, at)
        return at
    visit = route.approach(at, step)
    assert len(goals) >= 2 and visit.tree == t


def test_sweep_is_available_without_changing_default_behavior():
    import json
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    entry = json.loads((root/"tasks/TreeChopping.json").read_bytes())["option"]["TreeChopping_OrchardPace"]
    assert [case["name"] for case in entry["cases"]] == ["steady", "flow", "sweep"]
    assert entry["default_case"] == "steady"


def test_three_consecutive_missing_hits_stop_the_rest_of_the_route(tmp_path, monkeypatch):
    import json
    import pytest
    from maapetit.agent.orchard import OrchardError
    with pytest.raises(OrchardError, match="连续"):
        run_field(tmp_path, monkeypatch, [(0, None)] * 4)
    attempts = json.loads((tmp_path/"last_sweep.json").read_text("utf8"))["attempts"]
    assert len(attempts) == 3 and all(not item["confirmed"] for item in attempts)


def test_picker_distinguishes_reserved_partial_and_received_after_reopening(tmp_path, monkeypatch):
    import json
    import maapetit.agent.account_state as acct
    from maapetit.agent.action.tree_chopping_orchard import Ledger
    from maapetit.agent.orchard_map import Atlas, publish
    from tests.test_orchard import scene
    monkeypatch.setattr(acct, "STATE_PATH", tmp_path/"account.json")
    ledger = Ledger(tmp_path)
    file = publish(tmp_path, Atlas(scene(), 1.), Point(640, 162))
    def payload():
        return json.loads(file.read_text("utf8").split("const data=", 1)[1].split(";\n", 1)[0])
    version = payload()["version"]
    book = HarvestLog()
    for i, (levels, wood) in enumerate([((15, 12), 2), ((4, 2), 1), ((3, 0), 0), ((), 0)]):
        t = Tree(str(i), Point(622, 156+33*i), 1, 40.)
        ledger.count(t, reserve=True, batch=3)
        a = book.begin(t, t.stand())
        a.reserved, a.levels = 3, levels
        if wood:
            book.receive(Counter({"碎木": wood}), a)
    ledger.refresh_picker(version, book)
    ledger.count(Tree("extra", Point(658, 155), -1, 40.), reserve=True, batch=3)
    Ledger(tmp_path).refresh_picker(version)
    status = payload()["progress"]
    assert status["day"] == ledger.day
    assert [p[2] for p in status["trees"]] == ["verified", "partial", "no_receipt", "unconfirmed", "reserved"]
    assert [p[3] for p in status["trees"]] == [2, 1, 0, 0, 0]
    assert status["trees"][0][:2] == [622, 156]
    assert ledger.account not in file.read_text("utf8")
    # 另一张地图不能覆盖当前页，也不能把旧收获标作新的。
    original = file.read_bytes()
    ledger.refresh_picker("other-map")
    assert file.read_bytes() == original


def test_first_departure_can_lag_but_never_press_through_a_barrier():
    import numpy as np
    import pytest
    from maapetit.agent.orchard import OrchardError
    from maapetit.agent.orchard_map import OX, OY, Selection, cell, terrain
    from maapetit.agent.orchard_navigation import Route
    a = Tree("A", Point(650, 190), 1, 40.)
    b = Tree("B", Point(650, 226), 1, 40.)
    frame = np.full((OY+350, OX+750, 3), (24, 132, 55), np.uint8)
    grid, floor = terrain(frame, Selection("test", [a.center, b.center], []))
    start = Point(644, 205)
    def trial(block=False):
        r = Route([a, b], {a.name}, heading=1, interval=160, grid=grid, floor=floor, sweep=True)
        r.last = a
        def move(steps, goal):
            actions.append(steps)
            if block or len(actions) == 1:
                return start
            return goal
        return r.approach(start, move)
    actions = []
    assert trial().tree.name == b.name
    assert all(s.right_ms < 0 and s.forward_ms == 0 for leg in actions[:2] for s in leg)
    actions.clear()
    with pytest.raises(OrchardError):
        trial(True)
    assert len(actions) == 2
    actions.clear()
    x, y = cell(start)
    floor[y, x] = 0
    with pytest.raises(OrchardError):
        trial(True)
    assert not actions


def test_sweep_replans_a_single_measured_overshoot_only_on_clear_ground():
    import numpy as np
    import pytest
    from maapetit.agent.orchard import OrchardError
    from maapetit.agent.orchard_map import OX, OY, Selection, cell, terrain
    from maapetit.agent.orchard_navigation import Route
    t = Tree("A", Point(650, 210), 1, 40.)
    image = np.full((OY+332, OX+760, 3), (21, 143, 60), np.uint8)
    grid, floor = terrain(image, Selection("demo", [t.center], []))
    start = Point(638, 205)
    def test_step(end):
        route = Route([t], set(), heading=1, interval=155, grid=grid, floor=floor, sweep=True)
        def travel(steps, goal):
            seen.append(goal)
            return end if len(seen) == 1 else goal
        return route.approach(start, travel)
    seen = []
    assert test_step(Point(638, 242)).tree == t and len(seen) == 2
    for bad in [Point(638, 188), Point(666, 240)]:
        seen.clear()
        with pytest.raises(OrchardError, match="方向"):
            test_step(bad)
        assert len(seen) == 1
    x, y = cell(Point(638, 237))
    grid[y, x] = floor[y, x] = 0
    seen.clear()
    with pytest.raises(OrchardError):
        test_step(Point(638, 242))
    assert len(seen) == 1


def test_shifted_map_needs_distributed_landmarks_and_still_checks_motion_range(monkeypatch):
    import cv2
    import numpy as np
    import pytest
    from maapetit.agent import orchard_map
    from maapetit.agent.orchard import OrchardError, locate, player
    from tests.test_orchard import scene
    base = np.random.default_rng(19).integers(0, 100, (720, 1280, 3), np.uint8)
    base[85:475, 555:780] = scene()[85:475, 555:780]
    live = cv2.warpAffine(base, np.float32([[1, 0, -259], [0, 1, 47]]), (1280, 720))
    current = player(live)
    with pytest.raises(OrchardError):
        locate(base, live, current, 1.)
    # 只在初次定位时解除原始屏幕坐标限制，真实走位仍有离目标的距离上限。
    actual = locate(base, live, None, 1., orchard_map.local_canopy_fit)
    assert actual.distance(player(base)) < 3
    with pytest.raises(OrchardError):
        locate(base, live, Point(230, 215), 1., orchard_map.local_canopy_fit)
    monkeypatch.setattr(orchard_map, "candidates", lambda frame: [Point(635, i) for i in range(92, 375, 24)])
    with pytest.raises(OrchardError):
        locate(base, live, None, 1., orchard_map.local_canopy_fit)


def test_braking_tries_shorter_safe_legs_along_a_narrow_passage():
    import numpy as np
    from maapetit.agent.orchard_map import cell, clear_segment
    from maapetit.agent.orchard_navigation import Route
    # 斜线穿过狭窄拐角时，第一次试探的减速点可能落在被挡的邻格边界上。
    t = Tree("B", Point(644, 193), -1, 40.)
    grid = np.ones((285, 400), np.uint8)
    x, y = cell(Point(632, 208))
    grid[y:y+2, x-1] = 0
    grid[y+6, x-1:x+1] = 0
    at = Point(620.15, 250.4)
    r = Route([t], {"B"}, heading=1, interval=160, grid=grid, floor=grid.copy(), sweep=True)
    jumps = []
    def move(steps, dest):
        nonlocal at
        assert clear_segment(grid, at, dest)
        jumps.append(at.distance(dest))
        at = dest
        return at
    r.approach(at, move, back_of=t)
    assert len(jumps) > 1 and max(jumps) < 35


def test_sweep_departs_on_the_actual_side_if_the_player_ended_past_the_trunk():
    import numpy as np
    from maapetit.agent.orchard_map import OX, OY, Selection, terrain, walkable
    from maapetit.agent.orchard_navigation import Route
    tree = Tree("B", Point(638, 164), -1, 40.)
    other = Tree("N", Point(637, 196), -1, 40.)
    grid, floor = terrain(np.full((OY + 300, OX + 800, 3), (25, 107, 41), np.uint8),
                          Selection("demo", [tree.center, other.center], []))
    start = Point(635.5, 172)
    assert not walkable(grid, start) and walkable(floor, start)
    route = Route([tree, other], {"B"}, heading=1, interval=160, grid=grid, floor=floor, sweep=True)
    route.last = tree
    goals = []
    def move(steps, goal):
        goals.append(goal)
        return goal
    visit = route.approach(start, move)
    assert goals[0].x < start.x and goals[0].y == start.y
    assert visit.tree.name == "N"


def test_only_retrace_to_the_observed_stand_from_an_isolated_dark_tint():
    import numpy as np
    import pytest
    from maapetit.agent.orchard import OrchardError
    from maapetit.agent.orchard_map import OX, OY, STEP, Selection, cell, terrain, walkable
    from maapetit.agent.orchard_navigation import Route
    a = Tree("A", Point(684, 271), -1, 40.)
    b = Tree("B", Point(681, 237), -1, 40.)
    first, after = Point(697.5, 286), Point(701.5, 284.5)
    for color, allowed in [((56, 36, 25), True), ((201, 120, 58), False), ((0, 0, 0), False)]:
        canvas = np.full((OY+366, OX+791, 3), (23, 140, 50), np.uint8)
        x, y = cell(after)
        canvas[y*STEP-2:y*STEP+3, x*STEP-2:x*STEP+3] = color
        grid, floor = terrain(canvas, Selection("test", [a.center, b.center], []))
        assert walkable(grid, first) and not walkable(floor, after)
        before = grid.copy()
        route = Route([a, b], set(), heading=1, interval=160, grid=grid, floor=floor, sweep=True, atlas=canvas)
        goals = []
        def move(_, goal):
            goals.append(goal)
            return goal
        assert route.approach(first, move).tree == a
        if allowed:
            assert route.approach(after, move).tree == b
            assert goals[0] == first
        else:
            with pytest.raises(OrchardError):
                route.approach(after, move)
            assert not goals
        assert np.array_equal(before, grid) and not walkable(floor, after)


def test_aim_uses_independent_three_point_receipts_by_side_map_and_heading(tmp_path):
    from maapetit.agent.orchard_sweep import AimCalibration
    model = AimCalibration(tmp_path, "acct", "map", 1)
    for i, dy in enumerate((2, 3, 2, -6)):
        t = Tree(str(i), Point(650, 150+i*36), -1, 40.)
        book = HarvestLog()
        a = book.begin(t, Point(662, t.foot().y+dy))
        a.reserved, a.levels = 3, (15, 14, 13, 12)
        book.receive(Counter({"热木": 1}), a)
        for _ in range(3):
            model.observe(a)
        assert model.offset(-1) == (2 if i == 3 else None)
    for i in range(6):
        other = Tree("right", Point(690, 150+i*32), 1, 40.)
        a = HarvestLog().begin(other, other.stand())
        a.reserved, a.levels = 3, (8, 5) if i%2 else (9, 8)
        if not i%2:
            a.direct["碎木"] = 1
        model.observe(a)
    model.save()
    assert AimCalibration(tmp_path, "acct", "map", 1).offset(-1) == 2
    assert model.offset(1) is None
    assert AimCalibration(tmp_path, "acct", "new", 1).offset(-1) is None
    assert AimCalibration(tmp_path, "other", "map", 1).offset(-1) is None
    assert AimCalibration(tmp_path, "acct", "map", -1).offset(-1) is None


def test_sweep_adjusts_from_measured_aim_without_moving_onto_forbidden_ground():
    import numpy as np
    from maapetit.agent.orchard_map import OX, OY, Selection, cell, terrain
    from maapetit.agent.orchard_navigation import Route
    image = np.full((OY+400, OX+900, 3), (18, 135, 53), np.uint8)
    tree = Tree("T", Point(659, 180), -1, 40.)
    grid, floor = terrain(image, Selection("test", [tree.center], []))
    at = Point(672, 192)
    goals = []
    def walk(steps, goal):
        assert all(not s.right_ms and s.forward_ms < 0 for s in steps)
        goals.append(goal)
        return goal
    def approach(offset):
        r = Route([tree], set(), heading=1, interval=160, grid=grid, floor=floor, sweep=True,
                  aim=lambda side: offset if side == -1 else None)
        return r.approach(at, walk)
    assert approach(None).at == at and not goals
    fixed = approach(2.5)
    assert goals == [Point(672, 197.5)] and fixed.at == goals[0]
    assert all(s.right_ms < 0 and not s.forward_ms for s in fixed.facing)
    x, y = cell(goals[0])
    grid[y, x] = floor[y, x] = 0
    goals.clear()
    assert approach(2.5).at == at and not goals


def test_actual_controller_keeps_verified_stands_for_future_runs_only(tmp_path, monkeypatch):
    from maapetit.agent.orchard_sweep import AimCalibration
    c, cuts, done = run_field(tmp_path, monkeypatch, [(3, "碎木")] * 4 + [(1, "热木")])
    assert done and len(cuts) == 5
    calibration = AimCalibration(tmp_path, c.ledger.account, "demo", 1)
    assert len(calibration.samples) == 4 and calibration.offset(1) == 0
    assert calibration.offset(-1) is None


def test_adjustment_never_slides_through_the_tree_when_too_close():
    import numpy as np
    from maapetit.agent.orchard_map import OX, OY, Selection, terrain, clear_segment
    from maapetit.agent.orchard_navigation import Route
    t = Tree("T", Point(638, 164), -1, 40.)
    image = np.full((OY+300, OX+740, 3), (18, 135, 50), np.uint8)
    grid, floor = terrain(image, Selection("map", [t.center], []))
    at = Point(645, 174.5)
    assert not clear_segment(grid, at, Point(645, 181.5))
    route = Route([t], set(), heading=1, interval=160, grid=grid, floor=floor, sweep=True, aim=lambda side: 2.5)
    legs = []
    def move(steps, goal):
        nonlocal at
        assert clear_segment(grid, at, goal) and all(p.right_ms >= 0 for p in steps)
        legs.append(goal)
        at = goal
        return at
    visit = route.approach(at, move)
    assert len(legs) == 2 and legs[0].x > 645 and legs[0].y == 174.5
    assert visit.at == legs[1] and visit.at.y == 181.5
    assert all(s.right_ms < 0 for s in visit.facing)


def test_skip_position_adjustment_when_standing_at_the_edge_of_reach():
    from unittest.mock import MagicMock
    import numpy as np
    from maapetit.agent.orchard_navigation import Route
    tree = Tree("T", Point(650, 162), 1, 40.)
    grid = np.ones((300, 392), np.uint8)
    r = Route([tree], set(), heading=1, interval=160, grid=grid, floor=grid.copy(),
              sweep=True, aim=lambda side: .5)
    move = MagicMock(side_effect=AssertionError("extra input at edge of reach"))
    at = Point(633.5, 173.5)
    assert r.approach(at, move).at == at
    move.assert_not_called()


def test_sweep_reaches_safe_offset_when_both_default_stands_are_blocked():
    import numpy as np
    from maapetit.agent.orchard import aligned
    from maapetit.agent.orchard_map import cell, clear_segment, walkable
    from maapetit.agent.orchard_navigation import Route
    tree = Tree("edge", Point(648, 200), 1, 40.)
    grid = np.ones((200, 300), dtype=np.uint8)
    for side in (1, -1):
        x, y = cell(Tree(tree.name, tree.center, side, 40.).stand())
        grid[y, x] = 0
    before = grid.copy()
    route = Route([tree], set(), heading=1, interval=160, grid=grid,
                  floor=grid.copy(), sweep=True)
    start = Point(616, 228)
    visit = route.approach(start, lambda steps, goal: goal)
    assert aligned(visit.at, visit.tree, [tree]) and visit.facing
    assert clear_segment(grid, start, visit.at) and walkable(grid, visit.at)
    assert np.array_equal(grid, before)


def test_sweep_checks_last_step_to_trunk_before_committing_to_a_stand():
    import numpy as np
    from maapetit.agent.orchard_map import cell, clear_segment
    from maapetit.agent.orchard_navigation import Route
    tree = Tree("edge", Point(650, 200), 1, 40.)
    floor = np.ones((200, 300), dtype=np.uint8)
    x, y = cell(Point(642, 215))
    floor[y, x] = 0
    grid = floor.copy()
    grid[y, x + 1] = 0
    assert not clear_segment(floor, tree.stand(), Point(642, 215))
    route = Route([tree], set(), heading=1, interval=160, grid=grid, floor=floor, sweep=True)
    visit = route.approach(Point(614, 215), lambda steps, goal: goal)
    edge = Point(tree.center.x - visit.tree.side * 8, visit.at.y)
    assert visit.facing and clear_segment(floor, visit.at, edge)
    assert visit.at != tree.stand()


def test_sweep_detours_once_around_a_step_hidden_by_a_canopy():
    import numpy as np
    from maapetit.agent.orchard import aligned
    from maapetit.agent.orchard_map import OX, OY, Selection, cell, clear_segment, terrain
    from maapetit.agent.orchard_navigation import Route
    tree = Tree("step", Point(650, 245), -1, 40.)
    atlas = np.full((OY + 330, OX + 740, 3), (17, 131, 70), np.uint8)
    grid, floor = terrain(atlas, Selection("test", [tree.center], []))
    before = grid.copy()
    route = Route([tree], set(), heading=1, interval=160, grid=grid, floor=floor, sweep=True)
    at = Point(662, 232)
    x, y = cell(at)
    actual = grid.copy()
    actual[y + 1, x - 1:x + 2] = 0
    stops = []
    def travel(steps, goal):
        nonlocal at
        if not clear_segment(actual, at, goal):
            stops.append(goal)
            return at
        at = goal
        return at
    visit = route.approach(at, travel)
    assert len(stops) == 2 and aligned(visit.at, visit.tree, [tree])
    assert visit.facing and not route.remaining
    assert np.array_equal(grid, before) and floor[y + 1, x]


def test_calibration_skips_a_clear_stand_if_its_approach_margin_is_blocked():
    from unittest.mock import MagicMock
    import numpy as np
    from maapetit.agent.orchard_map import cell
    from maapetit.agent.orchard_navigation import Route
    tree = Tree("edge", Point(674, 166), 1, 40.)
    floor = np.ones((200, 300), dtype=np.uint8)
    x, y = cell(Point(666, 180))
    floor[y, x] = 0
    start = Point(661, 185)
    route = Route([tree], set(), heading=1, interval=160, grid=floor.copy(), floor=floor,
                  sweep=True, aim=lambda _: .5)
    move = MagicMock(return_value=Point(660, 180))
    visit = route.approach(start, move)
    move.assert_not_called()
    assert visit.at == start and visit.facing


def test_sweep_holds_a_clear_side_view_during_the_swing_then_restores_heading():
    from unittest.mock import MagicMock
    from maapetit.agent.orchard_navigation import Approach
    from tests.test_orchard import config, fake_controller
    from tests.test_orchard_flow import woods, shifted
    hidden = woods()
    hidden[322:470, 585:695] = (35, 112, 43)
    clear = shifted(hidden, 87, 0)
    clear[322:470, 585:695] = (120, 56, 61)
    c = fake_controller()
    c.opts = config(orchard_pace="sweep")
    c.ensure_stamina = c.peek = c.collect = c.save_progress = MagicMock()
    c.prompt, c.feed = lambda _: False, lambda _: Counter()
    tree = Tree("T", Point(638, 164), -1, 40.)
    yaw, observed = [], []
    def turn(p):
        assert not p.forward_ms and not p.right_ms and not p.dy
        yaw.append(p.dx)
    def swing(attempt, frame):
        observed.append(sum(yaw))
        assert frame is clear
        return clear
    c.hud = lambda: clear if sum(yaw) <= -260 else hidden
    c.pulse, c.swing = turn, swing
    c.harvest(Approach(tree, tree.stand(), ()), MagicMock(), MagicMock())
    assert len(observed) == 1 and -320 <= observed[0] <= -260
    assert sum(yaw) == 0 and len(yaw) <= 4


def test_sweep_aborts_before_second_side_when_camera_did_not_return():
    from unittest.mock import MagicMock
    import pytest
    from maapetit.agent.orchard import OrchardError
    from tests.test_orchard import config, fake_controller
    from tests.test_orchard_flow import woods, shifted
    base = woods()
    base[322:470, 585:695] = (35, 112, 43)
    other = shifted(base, 28, 0)
    other[322:470, 585:695] = (35, 112, 43)
    c = fake_controller()
    c.opts = config(orchard_pace="sweep")
    c.pulse, c.hud = MagicMock(), MagicMock(return_value=other)
    with pytest.raises(OrchardError, match="回正"):
        with c.swing_view(Tree("T", Point(600, 300), 1, 40.), base):
            pytest.fail("镜头偏移时不应挥斧")
    assert c.pulse.call_count == 4 and not c.book.attempts


def test_side_view_never_spends_an_attempt_on_occlusion_or_sends_input_after_focus_loss():
    from unittest.mock import MagicMock
    import pytest
    from maapetit.agent.orchard import OrchardError
    from maapetit.agent.task_control import TaskStopped
    from tests.test_orchard import config, fake_controller
    from tests.test_orchard_flow import woods
    scene = woods()
    scene[322:470, 585:695] = (35, 112, 43)
    c = fake_controller()
    c.opts = config(orchard_pace="sweep")
    c.pulse, c.hud = MagicMock(), MagicMock(return_value=scene)
    tree = Tree("T", Point(600, 300), 1, 40.)
    with pytest.raises(OrchardError, match="遮挡"):
        with c.swing_view(tree, scene):
            pytest.fail("不应进入挥斧阶段")
    turns = [call.args[0].dx for call in c.pulse.call_args_list]
    assert len(turns) == 8 and sum(turns) == 0 and not c.book.attempts
    c.pulse.reset_mock()
    def lose_focus():
        c.adapter.foreground.return_value = False
        raise TaskStopped("focus")
    c.hud.side_effect = lose_focus
    with pytest.raises(TaskStopped):
        with c.swing_view(tree, scene):
            pytest.fail("失焦后不应继续")
    assert c.pulse.call_count == 2 and not c.book.attempts


def test_hidden_step_does_not_cause_repeated_detours_or_change_the_source_map():
    from unittest.mock import MagicMock
    import numpy as np
    import pytest
    from maapetit.agent.orchard import OrchardError
    from maapetit.agent.orchard_navigation import Route
    tree = Tree("step", Point(650, 245), -1, 40.)
    grid = np.ones((200, 300), np.uint8)
    start = Point(662, 232)
    for sweep in (False, True):
        route = Route([tree], set(), heading=1, interval=160, grid=grid, floor=grid, sweep=sweep)
        stuck = MagicMock(return_value=start)
        with pytest.raises(OrchardError, match="无进展"):
            route.approach(start, stuck)
        assert stuck.call_count == (4 if sweep else 2)
        assert grid.all() and route.remaining == {tree.name: tree.center}


def test_blocked_return_picks_up_visible_wood_once_without_crediting_the_tree():
    from unittest.mock import MagicMock
    import numpy as np
    import pytest
    from maapetit.agent.orchard import OrchardError
    from maapetit.agent.orchard_navigation import Route
    from tests.test_orchard import config, fake_controller, scene
    c = fake_controller()
    c.opts = config(orchard_pace="sweep")
    tree = Tree("edge", Point(650, 180), 1, 40.)
    attempt = c.book.begin(tree, tree.stand())
    attempt.reserved, attempt.levels = 3, (10, 9, 8, 7)
    grid = np.zeros((200, 300), np.uint8)
    route = Route([tree], {tree.name}, heading=1, interval=160, grid=grid, floor=grid, sweep=True)
    frame = scene()
    c.hud, c.prompt = MagicMock(return_value=frame), MagicMock(return_value=True)
    def collect(image, selected=None, *, recovery=False):
        assert image is frame and selected is None and recovery
        c.book.receive(Counter({"热木": 1}), selected, recovery=True)
    c.collect = MagicMock(side_effect=collect)
    move = MagicMock()
    with pytest.raises(OrchardError, match="起点"):
        c.check_other_side(tree, tree.stand(), route, move, immediate=attempt)
    assert c.collect.call_count == 1 and not move.called and not attempt.confirmed
    assert c.book.snapshot()["unassigned"] == {"热木": 1}


def test_sweep_pans_a_short_distance_when_player_is_hidden_by_bottom_dock():
    from unittest.mock import MagicMock
    import maapetit.agent.action.tree_chopping_orchard as action
    from tests.test_orchard import fake_controller, scene
    c = fake_controller()
    c.opts = action.Options.parse(dict(route_style="orchard_select", orchard_code="v|1080,615|",
                                       orchard_pace="sweep"))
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
    from unittest.mock import patch
    with patch.object(action, "locate_player_on_map_4way", return_value={"found": False}) as spiral:
        assert c.map_frame() is shown
    assert c.rt.swipe.call_count == 2 and not spiral.called
    x1, y1, x2, y2 = c.rt.swipe.call_args.args
    assert 0 < y1 - y2 < 200 and 0 < x1 - x2 < 110
    c.close_map.assert_called_once()


def test_resume_near_edge_reuses_the_stitched_map_and_rejects_distant_matches(monkeypatch):
    import numpy as np
    import pytest
    from maapetit.agent.action import tree_chopping_orchard as action
    from maapetit.agent.orchard import OrchardError
    from maapetit.agent.orchard_map import OX, OY
    from tests.test_orchard import fake_controller, scene
    c = fake_controller()
    c.opts = action.Options.parse(dict(route_style="orchard_select", orchard_code="v|1000,600|",
                                       orchard_pace="sweep"))
    c.rt.capture_vertical_scale = 1.
    base, live = scene(), scene()
    atlas = np.zeros((720 + 2 * OY, 1280 + 2 * OX, 3), np.uint8)
    observed = Point(628, 376)
    def match(ref, current, goal, scale, refine):
        assert current is live
        if ref is base:
            raise OrchardError("树冠参照不足")
        assert np.shares_memory(ref, atlas) and refine is action.local_canopy_fit
        return observed
    monkeypatch.setattr(action, "locate", match)
    assert c.map_position(base, live, None, atlas) == Point(988, 616)
    observed = Point(473, 376)
    with pytest.raises(OrchardError, match="偏离"):
        c.map_position(base, live, None, atlas)


def test_blocked_return_does_not_interact_after_focus_loss_or_without_a_pickup_prompt():
    from unittest.mock import MagicMock
    import pytest
    from maapetit.agent.orchard import OrchardError
    from maapetit.agent.orchard_map import RouteBlocked
    from tests.test_orchard import fake_controller, scene
    c = fake_controller()
    c.hud, c.prompt, c.collect = MagicMock(return_value=scene()), MagicMock(return_value=False), MagicMock()
    tree = Tree("edge", Point(650, 180), 1, 40.)
    route = MagicMock()
    route.approach.side_effect = RouteBlocked("受阻")
    with pytest.raises(RouteBlocked, match="受阻"):
        c.check_other_side(tree, tree.stand(), route, MagicMock())
    c.adapter.foreground.return_value = False
    c.prompt.return_value = True
    with pytest.raises(OrchardError, match="焦点"):
        c.check_other_side(tree, tree.stand(), route, MagicMock())
    c.collect.assert_not_called()
    assert c.hud.call_count == 1


def test_bottom_nameplate_can_trigger_short_pan_despite_unrelated_arrow_at_top():
    from unittest.mock import MagicMock, patch
    import maapetit.agent.action.tree_chopping_orchard as action
    from tests.test_orchard import fake_controller, scene
    c = fake_controller()
    c.opts = action.Options.parse(dict(route_style="orchard_select", orchard_code="v|1100,615|",
                                       orchard_pace="sweep"))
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
