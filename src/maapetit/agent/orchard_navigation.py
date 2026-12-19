"""林区短程导航。只接收地图观测和已执行动作，不持有游戏窗口或输入设备。"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, replace
import math

from .img_types import Frame
from .orchard import MotionHistory, OrchardError, Point, Pulse, Tree, aligned, movement
from .orchard_map import (NoStand, OX, OY, RouteBlocked, STEP, cell, clear_of_neighbours,
                          clear_segment, isolated_tint, next_stop, walkable)

# 只有完整执行并重新定位的动作才能进入位移历史。
Travel = Callable[[tuple[Pulse, ...], Point], Point]


class ShortPickup(RouteBlocked):
    """树脚复查只走了半程，但连续两次定位仍在当前树的安全一侧。"""

    def __init__(self, at: Point):
        super().__init__("未走到树脚，保留待捡记录")
        self.at = at


@dataclass(frozen=True)
class Approach:
    tree: Tree
    at: Point
    facing: tuple[Pulse, ...]


@dataclass(frozen=True)
class LaneStep:
    tree: Tree
    goal: Point
    direction: str
    milliseconds: int


def facing_steps(tree: Tree, at: Point, heading: int, interval: int, *,
                 approaching: bool = False) -> tuple[Pulse, ...]:
    """在树旁正对树干。延续同向横移时减去起步时间，不再追加固定的大步。"""
    if heading not in (-1, 1) or not 40 <= interval <= 200 or not aligned(at, tree, [tree]):
        raise OrchardError("未能确认正对树干的站位")
    gap = abs(tree.center.x - at.x)
    duration = round(min(385, max(90, gap * 23 - (65 if approaching else 20))))
    n = math.ceil(duration / min(180, interval))
    edges = [round(duration * i / n) for i in range(n + 1)]
    return tuple(Pulse(right_ms=tree.side * heading * (b - a), duration_ms=b - a)
                 for a, b in zip(edges, edges[1:]))


def _in_range(a: Point, b: Point) -> bool:
    # 为位移校正留出余量，长路线只执行看得清的第一小段。
    return abs(b.x - a.x) <= 36 and abs(b.y - a.y) <= 46 and a.distance(b) <= 48


def _waypoint(grid: Frame, at: Point, tree: Tree, path: list[Point], *, direct: bool = True) -> Point:
    goal = tree.stand()
    if direct and _in_range(at, goal) and clear_segment(grid, at, goal):
        return goal
    for point in reversed(path[:9]):
        if _in_range(at, point) and clear_segment(grid, at, point):
            return point
    if not path:
        # 量化后已在替代站位的格子内，但实际落点可能仍偏离树干几像素。
        x, y = cell(at)
        center = Point(x * STEP - OX, y * STEP - OY)
        if aligned(center, tree, [tree]) and clear_segment(grid, at, center):
            return center
    raise OrchardError("无法确认下一段路线的地面")


def _repeats_path(landings: list[Point]) -> bool:
    """识别两次相同的短距离折返，允许半格以内的定位误差。"""
    for period in (2, 3):
        if len(landings) < 2 * period + 1:
            continue
        path = landings[-(2 * period + 1):]
        if (path[0].distance(path[-1]) <= STEP / 2
                and any(p.distance(path[0]) > STEP / 2 for p in path[1:period])
                and all(path[i].distance(path[i + period]) <= STEP / 2 for i in range(period + 1))):
            return True
    return False


class Route:
    """每次只交付一棵已对齐的树。执行方反馈实际落点，走位期间保持同一目标。"""

    def __init__(self, trees: list[Tree], attempted: set[str], *, heading: int, interval: int,
                 grid: Frame, floor: Frame, atlas: Frame | None = None):
        if grid.shape != floor.shape:
            raise OrchardError("地面与树木地图不一致")
        self.trees = trees
        self.remaining = {t.name: t.center for t in trees if t.name not in attempted}
        self.heading, self.interval = heading, interval
        self.grid, self.floor = grid, floor
        self._detours: set[tuple[int, int]] = set()
        self.atlas = atlas
        self.last_stand: Point | None = None
        self.history = MotionHistory()
        self._first_move = True
        self.overshoots = 0
        self.last: Tree | None = None
        self._pace: tuple[Tree, str, float] | None = None

    def _check_landing(self, start: Point, goal: Point, at: Point) -> None:
        if start.distance(goal) < 15:
            return
        distance = start.distance(goal)
        beyond = ((goal.x - start.x) * (at.x - goal.x) + (goal.y - start.y) * (at.y - goal.y)) / distance
        self.overshoots = self.overshoots + 1 if beyond > max(5., distance * .18) else 0
        if self.overshoots >= 2:
            self.history.reset_estimates()
            self.overshoots = 0

    def _near_tree(self, tree: Tree, a: Point, b: Point) -> bool:
        """只忽略当前树自身的占位，水边、禁行区和相邻树始终有效。"""
        if not clear_segment(self.floor, a, b):
            return False
        for other in self.trees:
            if other.name == tree.name:
                continue
            foot = other.foot()
            if a.distance(foot) > a.distance(b) + 10:
                continue
            ox, oy = cell(foot)
            steps = max(1, math.ceil(a.distance(b)))
            for i in range(steps + 1):
                x, y = cell(Point(a.x + (b.x - a.x) * i / steps, a.y + (b.y - a.y) * i / steps))
                if abs(x - ox) + abs(y - oy) <= 1:
                    return False
        return True

    def _depart(self, at: Point, tree: Tree | None, travel: Travel) -> Point:
        if walkable(self.grid, at):
            return at
        previous = self.last_stand
        if (self.atlas is not None and previous is not None
                and tree is not None and tree == self.last and walkable(self.grid, previous)
                and 2 <= at.distance(previous) <= 8 and tree.side * (tree.center.x - at.x) >= 8
                and tree.side * (tree.center.x - previous.x) >= 8
                and isolated_tint(self.atlas, self.floor, at)):
            x, y = cell(at)
            px, py = cell(previous)
            if abs(px - x) + abs(py - y) == 1:
                # 不修改任一通行格。只允许回退到刚刚实际站过的相邻位置，必须再次开图确认。
                new = travel(tuple(movement(at, previous, self.heading, self.interval)), previous)
                if walkable(self.grid, new) and new.distance(previous) <= 5:
                    return new
                raise OrchardError("未能退回上一个有效站位")
        if (tree is not None and tree == self.last
                and walkable(self.floor, at) and tree.side * (tree.center.x - at.x) < -2):
            # 擦过树干后可能已经站到了另一侧。只从实测所在侧退出，不能横穿树干返回。
            tree = Tree(tree.name, tree.center, -tree.side, tree.spacing)
        if tree is None or tree.side * (tree.center.x - at.x) < -2:
            raise RouteBlocked("起点不在已知可通行区域")
        x, y = cell(at)
        tx, ty = cell(tree.foot())
        if abs(x - tx) + abs(y - ty) > 1:
            raise RouteBlocked("起点不在已知可通行区域")
        # 量化误差或惯性可能让人物落在刚接近的树干内。只能沿来路退出，不能打通障碍。
        for attempt in range(2):
            distances = (18, 16, 14, 12) if attempt else (15, 13, 11)
            for distance in distances:
                dest = Point(tree.center.x - tree.side * distance, at.y)
                if walkable(self.grid, dest) and self._near_tree(tree, at, dest):
                    break
            else:
                break
            pulses = tuple(movement(at, dest, self.heading, self.interval))
            if not pulses:
                break
            new = travel(pulses, dest)
            advance = tree.side * (at.x - new.x)
            if (not attempt and new.distance(at) < 2 and walkable(self.floor, new)
                    and (advance >= 0 or (new.distance(at) < .5 and cell(at) == cell(new)
                                          and tree.side * (tree.center.x - new.x) >= STEP))):
                # 同一格内不足半像素的配准抖动也可能是原地转身，只在明确同侧时补一次。
                at = new
                if walkable(self.grid, at):
                    return at
                continue
            if new.distance(dest) > 10 or advance < 1:
                break
            at = new
            if walkable(self.grid, at):
                return at
        raise RouteBlocked("无法安全离开上一棵树，请确认位置")

    def _can_face(self, tree: Tree, at: Point) -> bool:
        # 最后靠近的八像素以内是树干自身的碰撞范围。
        gap = tree.side * (tree.center.x - at.x)
        edge = Point(at.x + tree.side * max(0., gap - 8.), at.y)
        return aligned(at, tree, self.trees) and self._near_tree(tree, at, edge)

    def _can_recheck(self, tree: Tree, at: Point) -> bool:
        return (3 <= tree.side * (tree.center.x - at.x) <= 17 and abs(at.y - tree.foot().y) <= 8
                and at.distance(tree.foot()) <= 17 and self._near_tree(tree, at, at)
                and clear_of_neighbours(tree, at, self.trees))

    def observe_lane(self, step: LaneStep, landed: Point) -> None:
        """按已走过的距离校准同向下一段，不沿用转弯或明显偏航的数据。"""
        previous, self._pace = self._pace, None
        start = self.last_stand
        if (start is None or not self.history.straight_walk or landed.distance(step.goal) > 14
                or abs(landed.x - step.goal.x) > 5 or not walkable(self.grid, landed)):
            return
        planned = step.goal.y - start.y
        moved = landed.y - start.y
        if planned * moved <= 0 or abs(moved) < abs(planned) * .5:
            return
        # 定位有少量抖动，容差内保留本次速度。每段仍需重新确认人物落点。
        distance = abs(planned) if abs(moved - planned) <= 3 else abs(moved)
        # 连续同侧、同方向走短时逐段放宽补偿。单次异常最多增加 12%，累计不超过 24%。
        limit = 1.12
        if previous is not None and previous[:2] == (self.last, step.direction):
            limit = min(1.24, max(limit, previous[2] + .12))
        factor = max(.88, min(limit, step.milliseconds / (distance * 25)))
        self._pace = step.tree, step.direction, factor

    def _clear_lane(self, start: Point, end_y: float) -> bool:
        return all(clear_segment(self.grid, Point(start.x + dx, start.y), Point(start.x + dx, end_y))
                   for dx in (-2, 0, 2))

    def lane_step(self) -> LaneStep | None:
        """同侧相邻树之间只盲走一段。预估站位仅用于检查通道，不能授权挥斧。"""
        last, at = self.last, self.last_stand
        if last is None or at is None or not self.history.straight_walk:
            return None
        if abs(at.y - last.foot().y) > 4 or not self._can_face(last, at):
            return None
        # 挥斧后角色贴在树干的碰撞边界。检查通道两侧，不能跨越标记的禁行区。
        start = Point(last.center.x - last.side * 13, at.y)
        choices = []
        for candidate in self.trees:
            if candidate.name not in self.remaining:
                continue
            dy = candidate.center.y - last.center.y
            if abs(candidate.center.x - last.center.x) > 5 or not 26 <= abs(dy) <= 42:
                continue
            tree = replace(candidate, side=last.side)
            goal = Point(start.x, tree.foot().y)
            if not self._can_face(tree, goal) or not clear_of_neighbours(tree, goal, self.trees):
                continue
            if not self._clear_lane(start, goal.y):
                continue
            ms = round(abs(goal.y - at.y) * 25)
            if 550 <= ms <= 1100:
                direction = "forward" if dy * self.heading < 0 else "backward"
                if self._pace is not None and self._pace[:2] == (last, direction):
                    adjusted = min(1100, max(550, round(ms * self._pace[2])))
                    # 走速突然恢复时，额外按键也不能把角色带入禁行格。
                    runout = goal.y + math.copysign((adjusted - ms) / 25, dy)
                    if adjusted <= ms or self._clear_lane(goal, runout):
                        ms = adjusted
                choices.append(LaneStep(tree, goal, direction, ms))
        return min(choices, key=lambda step: step.milliseconds, default=None)

    def _successor(self, grid: Frame, at: Point) -> tuple[Tree, list[Point]]:
        """同列相邻树优先，走到尽头再找同一行的邻列。无路时退回全局寻路。"""
        if self.last:
            last = self.last.center
            adjacent, across = {}, {}
            for name, point in self.remaining.items():
                dx, dy = abs(point.x - last.x), abs(point.y - last.y)
                if dx <= 9 and 24 <= dy <= 46:
                    adjacent[name] = point
                if dy <= 13 and 28 <= dx <= 50:
                    across[name] = point
            for subset in (adjacent, across):
                if subset:
                    try:
                        tree, path = next_stop(grid, at, subset, trees=self.trees, can_face=self._can_face)
                        if len(path) <= 15:
                            return tree, path
                    except NoStand:
                        continue
        return next_stop(grid, at, self.remaining, trees=self.trees, can_face=self._can_face)

    def _brake(self, at: Point, goal: Point, tree: Tree) -> Point:
        """靠近未知区时先在安全段内减速，复测后用短步完成最后一段。"""
        x, y = cell(goal)
        if (x > 0 and y > 0 and x + 1 < self.floor.shape[1] and y + 1 < self.floor.shape[0]
                and self.floor[y-1:y+2, x-1:x+2].all()):
            return goal
        # 格子边缘距离禁行区可能不到一个像素。用仍可对齐的格心消除取整误差。
        center = Point(x * STEP - OX, y * STEP - OY)
        if aligned(center, tree, self.trees) and clear_segment(self.grid, at, center):
            goal = center
        if at.distance(goal) <= 19:
            return goal
        distance = at.distance(goal)
        # 格角量化可能拒绝第一处减速点。沿原线每次再退一格，保留可核验的短步。
        for margin in range(14, math.ceil(distance - 4), STEP):
            k = margin / distance
            intermediate = Point(goal.x + k * (at.x - goal.x), goal.y + k * (at.y - goal.y))
            if clear_segment(self.grid, at, intermediate):
                return intermediate
        raise OrchardError("靠近未知区域时找不到安全减速点")

    def _correctable(self, start: Point, goal: Point, end: Point) -> bool:
        """允许一次同向但步长异常的复位。横向漂移、反向与越过不明区域均停止。"""
        if not clear_segment(self.grid, start, end) or not clear_segment(self.grid, end, goal):
            return False
        planned = complex(goal.x - start.x, goal.y - start.y)
        moved = complex(end.x - start.x, end.y - start.y)
        if not planned or abs(moved) < 2:
            return False
        ratio = moved / planned
        if end.distance(goal) > 24:
            # 刚转向时短按可能只走出一小段。只放行同向、明显前进且尚未到达的情况。
            if abs(moved) < 4 or abs(planned) > 46 or ratio.real >= 1:
                return False
        return .05 <= ratio.real <= 1.9 and abs(ratio.imag) <= min(.2, ratio.real * .3)

    def _avoid_stall(self, at: Point, goal: Point) -> bool:
        """只在本次巡收里封住受阻方向的相邻格，保留原始地图和所有禁行区。"""
        if not walkable(self.grid, at):
            return False
        x, y = cell(at)
        dx, dy = goal.x - at.x, goal.y - at.y
        if max(abs(dx), abs(dy)) < STEP * .75 or min(abs(dx), abs(dy)) > .6 * max(abs(dx), abs(dy)):
            return False
        if abs(dx) > abs(dy):
            cells = [(x + (1 if dx > 0 else -1), y + k) for k in (-1, 0, 1)]
        else:
            cells = [(x + k, y + (1 if dy > 0 else -1)) for k in (-1, 0, 1)]
        h, w = self.grid.shape
        if not all(0 <= u < w and 0 <= v < h for u, v in cells):
            return False
        self._detours.update(cells)
        self.refresh_terrain(self.grid, self.floor)
        self.history.reset_estimates()
        return True

    def refresh_terrain(self, grid: Frame, floor: Frame) -> None:
        """名牌移开后可以补充新地面，本轮已确认的卡点始终保留。"""
        if not self._detours:
            self.grid, self.floor = grid, floor
            return
        self.grid, self.floor = grid.copy(), floor.copy()
        for x, y in self._detours:
            self.grid[y, x] = self.floor[y, x] = 0

    def _initial_step(self, at: Point, dest: Point) -> Point | None:
        """首段以横移为主时先短走，确认镜头方向。试走路线不通时沿用原计划。"""
        if not self._first_move or self.last is not None:
            return None
        self._first_move = False
        dx, dy = dest.x - at.x, dest.y - at.y
        if abs(dx) <= 18:
            return None
        if abs(dy) > .55 * abs(dx):
            # 远距离斜向出发时，仅在周围地面开阔的情况下试走，避免误入水边或树干。
            if at.distance(dest) < 32 or not all(
                clear_segment(self.grid, at, Point(at.x + 14 * math.cos(i * math.pi / 4),
                                                   at.y + 14 * math.sin(i * math.pi / 4)))
                for i in range(8)
            ):
                return None
        trial = Point(at.x + math.copysign(14, dx), at.y)
        return trial if clear_segment(self.grid, at, trial) else None

    def _verify_return(self, tree: Tree, at: Point, new: Point,
                       pulses: tuple[Pulse, ...], travel: Travel) -> Point:
        if not clear_segment(self.grid, new, at) or any(p.forward_ms or p.dx or p.dy for p in pulses):
            raise RouteBlocked("无法确认起步回程，停止走位")
        reverse = tuple(Pulse(-p.right_ms, duration_ms=p.duration_ms) for p in reversed(pulses))
        actual = travel(reverse, at)
        if not clear_segment(self.grid, new, actual):
            raise RouteBlocked("回程经过未知地面，停止走位")
        landed = actual
        if 4 < actual.distance(at) <= 8 and clear_segment(self.grid, actual, at):
            # 只修正沿原路少走或多走的部分，横向偏离或卡住时不追加动作。
            outward = complex(new.x - at.x, new.y - at.y)
            residual = complex(actual.x - at.x, actual.y - at.y) * outward.conjugate() / abs(outward)
            progress = abs(outward) - residual.real
            if 7 <= progress <= 20 and abs(residual.imag) <= min(2., progress * .2):
                duration = min(200, round(25 * abs(residual.real)))
                direction = reverse[0].right_ms * residual.real
                correction = Pulse(int(math.copysign(duration, direction)), duration_ms=duration)
                landed = travel((correction,), at)
                if not clear_segment(self.grid, actual, landed):
                    raise RouteBlocked("回程补步偏离原路，停止走位")
        if landed.distance(at) > 4 or not clear_segment(self.grid, new, landed):
            raise RouteBlocked("未能回到刚才的起步位置，停止走位")
        self.history.confirm_return(tree, new, actual, reverse, self.heading, landed=landed)
        return landed

    def _align(self, tree: Tree, at: Point, travel: Travel) -> tuple[Point, bool]:
        """先消除纵向偏差。实际走短或漂到通道外沿时，最多再补一步。"""
        goal = Point(at.x, tree.foot().y)
        if not self._near_tree(tree, at, goal) or not self._can_face(tree, goal):
            raise RouteBlocked("树旁没有安全的对齐空间，未挥斧")
        new = travel(tuple(movement(at, goal, self.heading, self.interval)), goal)
        rest = goal.y - new.y
        if (4 < abs(rest) <= STEP and abs(new.x - at.x) <= 1.5
                and (goal.y - at.y) * rest > 0 and abs(rest) + 1 <= abs(goal.y - at.y)
                and self.history.straight_walk and self._near_tree(tree, at, new)
                and self._can_face(tree, new) and clear_of_neighbours(tree, new, self.trees)):
            # 短按可能只完成起步。仅补剩余的纵向距离，必须重新观测才能转身。
            target = Point(new.x, goal.y)
            if (self._near_tree(tree, new, target) and self._can_face(tree, target)
                    and clear_of_neighbours(tree, target, self.trees)):
                landed = travel(tuple(movement(new, target, self.heading, self.interval)), target)
                if (landed.distance(target) <= 4 and self._near_tree(tree, new, landed)
                        and self._can_face(tree, landed) and clear_of_neighbours(tree, landed, self.trees)):
                    return landed, False
                raise RouteBlocked("补步后未确认与树干对齐，未挥斧")
        if new.distance(goal) > 4 or not self._near_tree(tree, at, new):
            raise RouteBlocked("未确认与树干对齐，未挥斧")
        if self._can_face(tree, new):
            return new, False

        gap = tree.side * (tree.center.x - new.x)
        edge = Point(tree.stand().x, new.y)
        if (17 < gap <= 19 and new.distance(edge) <= 7 and clear_segment(self.grid, new, edge)
                and self._can_face(tree, edge) and clear_of_neighbours(tree, edge, self.trees)):
            land = travel(tuple(movement(new, edge, self.heading, self.interval)), edge)
            if (land.distance(edge) <= 4 and self._can_face(tree, land)
                    and clear_of_neighbours(tree, land, self.trees) and self._near_tree(tree, new, land)):
                return land, True
        raise RouteBlocked("未确认与树干对齐，未挥斧")

    def approach(self, start: Point, travel: Travel, *,
                 prepare: Callable[[tuple[Pulse, ...]], tuple[Pulse, ...]] | None = None,
                 back_of: Tree | None = None, arrival: Tree | None = None, refine: bool = False) -> Approach:
        """折返只能去已处理树位的另一侧，不生成朝向动作，也不消耗待砍队列。"""
        targets, required_side = self.remaining, None
        check_face = self._can_face if back_of is None else self._can_recheck
        if back_of is not None:
            if (back_of.name in targets
                    or not any(t.name == back_of.name and t.center == back_of.center for t in self.trees)):
                raise OrchardError("缺少已处理的树位或折返地图")
            targets, required_side = {back_of.name: back_of.center}, -back_of.side
        if not targets:
            raise OrchardError("没有剩余树位")
        if arrival is not None:
            if back_of is not None or targets.get(arrival.name) != arrival.center:
                raise OrchardError("直行目标与待砍树位不一致")
            if self._can_face(arrival, start) and clear_of_neighbours(arrival, start, self.trees):
                at, tree, path = start, arrival, []
            else:
                at = self._depart(start, arrival, travel)
                tree, path = next_stop(self.grid, at, {arrival.name: arrival.center}, trees=self.trees,
                                       preferred=arrival, can_face=check_face)
        elif self.last is None and back_of is None and not walkable(self.grid, start):
            # 首次定位时人物可能已经站在目标树旁，树干占位不等于不可通行的地面。
            x, y = cell(start)
            nearby = []
            for candidate in self.trees:
                tx, ty = cell(candidate.foot())
                if (candidate.name in targets and abs(x - tx) + abs(y - ty) <= 1
                        and self._can_face(candidate, start) and clear_of_neighbours(candidate, start, self.trees)):
                    nearby.append(candidate)
            if len(nearby) != 1:
                raise RouteBlocked("起点不在已知可通行区域")
            tree = nearby[0]
            at = travel((), start)
            if (at.distance(start) > 3 or not self._can_face(tree, at)
                    or not clear_of_neighbours(tree, at, self.trees)):
                raise RouteBlocked("未能复核起点旁的树位，未挥斧")
            path = []
        elif back_of is None:
            at = self._depart(start, self.last, travel)
            tree, path = self._successor(self.grid, at)
        else:
            at = self._depart(start, self.last, travel)
            try:
                tree, path = next_stop(self.grid, at, targets, trees=self.trees,
                                       required_side=required_side, can_face=check_face)
            except NoStand:
                # 背面不可达时，只从来路靠近树脚。保留原来的朝向，供执行层区分复查范围。
                required_side = back_of.side
                tree, path = next_stop(self.grid, at, targets, trees=self.trees,
                                       required_side=required_side, can_face=check_face)
        stalls = 0
        approaching = False
        backed_out = False
        detoured = False
        corrected_once = False
        landings = [at]
        for _ in range(45):
            if back_of is not None and self._can_recheck(tree, at):
                self.last = tree
                self.last_stand = at
                return Approach(tree, at, ())
            if back_of is None and self._can_face(tree, at):
                self.history.check_facing()
                if refine and abs(tree.foot().y - at.y) > 4:
                    at, approaching = self._align(tree, at, travel)
                face = facing_steps(tree, at, self.heading, self.interval, approaching=approaching)
                del self.remaining[tree.name]
                self.last = tree
                self.last_stand = at
                return Approach(tree, at, face)
            direct = (clear_of_neighbours(tree, tree.stand(), self.trees)
                      and check_face(tree, tree.stand()))
            dest = _waypoint(self.grid, at, tree, path, direct=direct)
            dest = self._brake(at, dest, tree)
            trial = self._initial_step(at, dest) if back_of is None else None
            if trial is not None:
                dest = trial
            short = self.history.verification_step(at, dest)
            if short != dest and not clear_segment(self.grid, at, short):
                raise RouteBlocked("镜头修正后的短步经过未知地面，停止走位")
            dest = short
            corrected = self.history.correct(at, dest)
            if not clear_segment(self.grid, at, corrected):
                corrected = dest
            pulses = tuple(movement(at, corrected, self.heading, self.interval))
            if not pulses:
                raise OrchardError("站位过近且无法确认朝向")
            # 转镜动作不能作为方向证据。先复核短步，后续长距离移动仍可调视角。
            if prepare is not None and trial is None and self.history.direction_verified:
                pulses = prepare(pulses)
            new = travel(pulses, dest)
            # 量化到相邻格时，实际站位可能落入目标自身的占位。仍须核对地面与其它树。
            clear_path = clear_segment(self.grid, at, new) or (
                new.distance(dest) <= 3 and check_face(tree, new) and self._near_tree(tree, at, new)
            )
            self.history.record(tree, at, new, pulses, self.heading, clear_path=clear_path, probe=trial is not None)
            if trial is not None and self.history.offset_detected:
                at = self._verify_return(tree, at, new, pulses, travel)
                tree, path = next_stop(self.grid, at, {tree.name: tree.center}, trees=self.trees,
                                       preferred=tree, can_face=check_face)
                continue
            self._check_landing(at, dest, new)
            landings.append(new)
            if _repeats_path(landings) and not check_face(tree, new):
                raise RouteBlocked("重复经过相同落点，请检查台阶和障碍")
            stalls = stalls + 1 if new.distance(at) < 2 else 0
            if stalls >= 2 and not check_face(tree, new):
                if (detoured or back_of is not None
                        or not self._avoid_stall(new, dest)):
                    raise RouteBlocked("连续两次移动无进展，请检查朝向、地形和障碍")
                # 保留当前目标，至多重规划一次。新路径必须绕开刚才的方向。
                at, stalls, detoured, approaching = new, 0, True, False
                landings = [at]
                tree, path = next_stop(self.grid, at, {tree.name: tree.center}, trees=self.trees,
                                       can_face=check_face)
                continue
            if not stalls and new.distance(dest) > max(12., at.distance(dest) * .8):
                if corrected_once or not self._correctable(at, dest, new):
                    raise OrchardError("移动方向或距离与计划不符，请重新定位")
                corrected_once = True
                self.history.reset_estimates()
            approaching = tree.side * (new.x - at.x) > max(2., abs(new.y - at.y))
            at = new
            if not check_face(tree, at):
                if not walkable(self.grid, at) and not backed_out:
                    obstacle = tree
                    if self.last is not None and self.last.name != tree.name and walkable(self.floor, at):
                        # 起步绕过上一棵时，少走几像素可能仍贴着它的树干。只从实测一侧退出。
                        x, y = cell(at)
                        tx, ty = cell(self.last.foot())
                        if abs(x - tx) + abs(y - ty) <= 1:
                            obstacle = self.last
                    at = self._depart(at, obstacle, travel)
                    approaching = False
                    backed_out = True
                tree, path = next_stop(self.grid, at, {tree.name: tree.center},
                                       trees=self.trees, preferred=tree, required_side=required_side,
                                       can_face=check_face)
        raise OrchardError("未能确认正对树干的站位")

    def face_after_pickup(self, visit: Approach, travel: Travel) -> Approach:
        """捡旧掉落会让角色转向。只从同一棵树的实测一侧短按回正。"""
        tree = visit.tree
        if tree != self.last or visit.at != self.last_stand or tree.name in self.remaining:
            raise RouteBlocked("拾取后树位已切换，未挥斧")
        self.history.check_facing()
        at = travel((), tree.foot())
        if (not self._can_face(tree, at) or abs(at.y - tree.foot().y) > 4
                or not clear_of_neighbours(tree, at, self.trees) or not self._near_tree(tree, visit.at, at)):
            raise RouteBlocked("拾取后无法确认原站位，未挥斧")
        gap = tree.side * (tree.center.x - at.x)
        duration = min(self.interval, round(90 + max(0., gap - 12) * 20))
        self.last_stand = at
        return Approach(tree, at, (Pulse(right_ms=tree.side * self.heading * duration, duration_ms=duration),))

    def realign(self, visit: Approach, travel: Travel, *, allow_diagonal: bool = False) -> Approach:
        """遮挡时先复测，从当前树干同侧退回通道。"""
        tree = visit.tree
        if tree != self.last or visit.at != self.last_stand or tree.name in self.remaining:
            raise OrchardError("树位已切换，停止调整")
        at = travel((), tree.foot())
        gap = tree.side * (tree.center.x - at.x)
        stand = Point(tree.center.x - tree.side * 14, tree.foot().y + self.heading)
        if (not 2 <= gap <= 12 or at.distance(stand) > 15
                or not self._near_tree(tree, at, stand) or not self._can_face(tree, stand)
                or not walkable(self.grid, stand) or not clear_of_neighbours(tree, stand, self.trees)):
            raise RouteBlocked("树旁没有安全的后退空间，未挥斧")
        new = travel(tuple(movement(at, stand, self.heading, self.interval)), stand)
        # 贴树直退可能只改变面向。同侧且几乎没动时，向树脚中线斜退一步并实测。
        cross = new.y - tree.foot().y
        if (allow_diagonal and self.history.straight_walk and at.distance(new) <= 2.5
                and tree.side * (at.x - new.x) >= -.5
                and 3 <= tree.side * (tree.center.x - new.x) < 8 and 2 <= abs(cross) <= 4
                and self._can_face(tree, new) and self._near_tree(tree, at, new)):
            diagonal = Point(new.x - tree.side * 7, tree.foot().y - math.copysign(3, cross))
            if (walkable(self.grid, diagonal) and self._can_face(tree, diagonal)
                    and clear_of_neighbours(tree, diagonal, self.trees) and self._near_tree(tree, new, diagonal)):
                steps = tuple(movement(new, diagonal, self.heading, self.interval))
                landed = travel(steps, diagonal)
                if landed.distance(diagonal) > 3 or not self._near_tree(tree, new, landed):
                    raise RouteBlocked("未确认斜退落点，未挥斧")
                new = landed
        # 原图能确认地面和其它树干的间距时，不因当前树的占位格取整而拒绝对齐。
        if (tree.side * (at.x - new.x) < 1 or abs(tree.foot().y - new.y) > 4
                or tree.side * (tree.center.x - new.x) < 8
                or not self._near_tree(tree, at, new) or not self._can_face(tree, new)
                or not clear_of_neighbours(tree, new, self.trees)):
            raise RouteBlocked("未确认退回通道并正对树干，未挥斧")
        self.last_stand = new
        return Approach(tree, new, facing_steps(tree, new, self.heading, self.interval))

    def _front_spots(self, tree: Tree, side: int) -> tuple[Point, ...]:
        foot = tree.foot()
        # 镜头朝南时，画面下方对应地图北侧。检查角色这边的树脚。
        return tuple(Point(foot.x + side * reach, foot.y + 10 * self.heading) for reach in (8., 10., 11.))

    def _pickup_range(self, tree: Tree, at: Point, side: int) -> bool:
        if self._nearest(tree, at, radius=15):
            return True
        # 不同拖图落点投影到同一格时会有小幅偏差。只核对原定拾取点，不扩大归属半径。
        return (self._nearest(tree, at, radius=15 + STEP / 2)
                and any(cell(goal) == cell(at) and goal.distance(at) <= STEP / 2
                        and self._nearest(tree, goal, radius=15) and clear_segment(self.grid, goal, at)
                        for goal in self._front_spots(tree, side)))

    def front_pickup(self, tree: Tree, at: Point, travel: Travel, *, verify_short: bool = False) -> Point | None:
        """背面没有提示时，只试一次靠近画面下方的树脚。折返不生成转身或挥斧动作。"""
        if (self.last != tree or tree.name in self.remaining or not self._can_recheck(tree, at)
                or not walkable(self.grid, at)):
            return None
        spots = self._front_spots(tree, -tree.side)
        # 从画面远端过来且只有树干自身挡路时，沿碰撞边缘外侧靠近。
        foot = tree.foot()
        if (foot.y - at.y) * self.heading >= STEP / 2 and self._near_tree(tree, at, spots[-1]):
            spots += (Point(foot.x - tree.side * 12, foot.y + 8 * self.heading),)
        for goal in spots:
            if (not 3 <= at.distance(goal) <= 19 or not clear_segment(self.grid, at, goal)
                    or not clear_of_neighbours(tree, goal, self.trees)
                    or not self.near_target(tree, goal)):
                continue
            steps = tuple(movement(at, goal, self.heading, self.interval))
            measured = travel(steps, goal)
            if (verify_short and 5 < measured.distance(goal) <= 9
                    and measured.distance(goal) + 1 < at.distance(goal)
                    and at.distance(measured) + measured.distance(goal) <= at.distance(goal) + 2
                    and self._near_tree(tree, at, measured)
                    and self._can_recheck(tree, measured) and self.near_target(tree, measured)):
                # 不追赶目标。只在同侧确实走短时原地复测，避免把漂移或撞墙当成已查过。
                confirmed = travel((), measured)
                if (confirmed.distance(measured) <= 2 and self._near_tree(tree, measured, confirmed)
                        and self._can_recheck(tree, confirmed) and self.near_target(tree, confirmed)):
                    self.last_stand = confirmed
                    raise ShortPickup(confirmed)
            if (measured.distance(goal) > 5 or not clear_segment(self.grid, at, measured)
                    or not clear_of_neighbours(tree, measured, self.trees)
                    or not self._pickup_range(tree, measured, -tree.side)):
                raise RouteBlocked("树前复查偏离站位，保留待捡记录")
            self.last_stand = measured
            return measured
        return None

    def pickup_order(self, at: Point, pending: list[Tree]) -> list[Tree]:
        """仅调整复查顺序。翻转前一段时，中间边长度不变，只需比较首尾的两条连接。"""
        if len(pending) < 2 or self.remaining or not walkable(self.grid, at):
            return pending
        spots = [replace(t, side=-t.side).stand() for t in pending]
        margin = 3 * STEP
        if at.distance(spots[0]) < margin:
            return pending

        def cost(a: Point, b: Point) -> float:
            distance = a.distance(b)
            if distance <= 48 and not clear_segment(self.grid, a, b):
                distance += margin
            return distance

        # 估算仅作排序，实际走位仍逐段寻路，起点、树侧与禁行格均重新检查。
        original = cost(at, spots[0])
        best, saving = 0, float(margin)
        for i, spot in enumerate(spots[1:], 1):
            if not walkable(self.grid, spot):
                continue
            gain = original - cost(at, spot)
            if i + 1 < len(spots):
                following = spots[i + 1]
                gain += cost(spot, following) - cost(spots[0], following)
            if gain > saving:
                best, saving = i, gain
        return pending[best::-1] + pending[best+1:] if best else pending

    def can_resume_pickup(self, tree: Tree, at: Point) -> bool:
        """仅在上一轮待查树的背面检查已有提示，禁止借此点确认命中。"""
        return (not self.remaining and self.last is None and walkable(self.grid, at)
                and any(t.name == tree.name and t.center == tree.center for t in self.trees)
                and tree.side * (at.x - tree.center.x) >= 3
                and clear_of_neighbours(tree, at, self.trees)
                and self._pickup_range(tree, at, tree.side))

    def near_target(self, tree: Tree, at: Point) -> bool:
        return self.last == tree and self._nearest(tree, at, radius=15)

    def _nearest(self, tree: Tree, at: Point, *, radius: float) -> bool:
        if at.distance(tree.foot()) > radius:
            return False
        return (self._near_tree(tree, at, at)
                and all(t.name == tree.name or at.distance(t.foot()) > at.distance(tree.foot()) + 2
                        for t in self.trees))
