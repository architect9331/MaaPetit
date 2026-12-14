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
