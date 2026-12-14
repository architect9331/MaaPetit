"""林区短程导航。只接收地图观测和已执行动作，不持有游戏窗口或输入设备。"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
import math

from .img_types import Frame
from .orchard import MotionHistory, OrchardError, Point, Pulse, Tree, aligned, movement
from .orchard_flow import Transfer
from .orchard_map import cell, clear_segment, next_stop, walkable

# 只有完整执行并重新定位的动作才能进入位移历史。
Travel = Callable[[tuple[Pulse, ...], Point], Point]


@dataclass(frozen=True)
class Approach:
    tree: Tree
    at: Point
    facing: tuple[Pulse, ...]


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


def _waypoint(grid: Frame, at: Point, tree: Tree, path: list[Point]) -> Point:
    goal = tree.stand()
    if _in_range(at, goal) and clear_segment(grid, at, goal):
        return goal
    for point in reversed(path[:9]):
        if _in_range(at, point) and clear_segment(grid, at, point):
            return point
    raise OrchardError("无法确认下一段路线的地面")


class Route:
    """每次只交付一棵已对齐的树。执行方反馈实际落点，走位期间保持同一目标。"""

    def __init__(self, trees: list[Tree], attempted: set[str], *, heading: int, interval: int,
                 grid: Frame | None = None, floor: Frame | None = None, adaptive: bool = False):
        if (grid is None) != (floor is None) or (grid is not None and floor is not None and grid.shape != floor.shape):
            raise OrchardError("地面与树木地图不一致")
        self.trees = trees
        self.remaining = {t.name: t.center for t in trees if t.name not in attempted}
        self.heading, self.interval = heading, interval
        self.grid, self.floor = grid, floor
        self.history = MotionHistory(separate_axes=adaptive)
        self.overshoots = 0
        self.hold_transfer = False
        self.last: Tree | None = None

    def _check_landing(self, start: Point, goal: Point, at: Point) -> None:
        if not self.history.separate_axes or start.distance(goal) < 15:
            return
        distance = start.distance(goal)
        beyond = ((goal.x - start.x) * (at.x - goal.x) + (goal.y - start.y) * (at.y - goal.y)) / distance
        self.overshoots = self.overshoots + 1 if beyond > max(5., distance * .18) else 0
        if self.overshoots >= 2:
            self.history.history.clear()
            self.hold_transfer = True
            self.overshoots = 0

    def _near_tree(self, tree: Tree, a: Point, b: Point) -> bool:
        """只忽略当前树自身的占位，水边、禁行区和相邻树始终有效。"""
        if self.floor is not None and not clear_segment(self.floor, a, b):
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
        if self.grid is None or walkable(self.grid, at):
            return at
        if tree is None or tree.side * (tree.center.x - at.x) < -2:
            raise OrchardError("起点不在已知可通行区域")
        x, y = cell(at)
        tx, ty = cell(tree.foot())
        if abs(x - tx) + abs(y - ty) > 1:
            raise OrchardError("起点不在已知可通行区域")
        # 量化误差或惯性可能让人物落在刚接近的树干内。只能沿来路退出，不能打通障碍。
        for _ in range(2):
            for distance in (15, 13, 11):
                dest = Point(tree.center.x - tree.side * distance, at.y)
                if walkable(self.grid, dest) and self._near_tree(tree, at, dest):
                    break
            else:
                break
            pulses = tuple(movement(at, dest, self.heading, self.interval))
            if not pulses:
                break
            new = travel(pulses, dest)
            if new.distance(dest) > 10 or tree.side * (at.x - new.x) < 1:
                break
            at = new
            if walkable(self.grid, at):
                return at
        raise OrchardError("无法安全离开上一棵树，请确认位置")

    def approach(self, start: Point, travel: Travel, *,
                 prepare: Callable[[tuple[Pulse, ...]], tuple[Pulse, ...]] | None = None) -> Approach:
        if not self.remaining:
            raise OrchardError("没有剩余树位")
        at = self._depart(start, self.last, travel)
        if self.grid is None:
            tree = next(t for t in self.trees if t.name in self.remaining)
            path = []
        else:
            tree, path = next_stop(self.grid, at, self.remaining)
        stalls = 0
        approaching = False
        backed_out = False
        for _ in range(45):
            if aligned(at, tree, self.trees):
                # 树干中心自带阴影，且碰撞后人物不会穿入中心。只检查贴近树干前的地面。
                gap = tree.side * (tree.center.x - at.x)
                edge = Point(at.x + tree.side * max(0., gap - 8.), at.y)
                if not self._near_tree(tree, at, edge):
                    raise OrchardError("到树干之间存在障碍")
                face = facing_steps(tree, at, self.heading, self.interval, approaching=approaching)
                del self.remaining[tree.name]
                self.last = tree
                return Approach(tree, at, face)
            dest = tree.stand()
            if self.grid is not None:
                dest = _waypoint(self.grid, at, tree, path)
            elif not _in_range(at, dest):
                # 双排模式跳过已砍树位以后，两次停靠之间可能跨好几棵树。
                scale = 36 / at.distance(dest)
                dest = Point(at.x + (dest.x - at.x) * scale, at.y + (dest.y - at.y) * scale)
            corrected = self.history.correct(at, dest)
            if self.grid is not None and not clear_segment(self.grid, at, corrected):
                corrected = dest
            pulses = tuple(movement(at, corrected, self.heading, self.interval))
            if not pulses:
                raise OrchardError("站位过近且无法确认朝向")
            if prepare is not None:
                pulses = prepare(pulses)
            new = travel(pulses, dest)
            self.history.record(tree, at, new, pulses, self.heading)
            self._check_landing(at, dest, new)
            stalls = stalls + 1 if new.distance(at) < 2 else 0
            if stalls >= 2 and not aligned(new, tree, self.trees):
                raise OrchardError("连续两次移动无进展，请检查朝向、地形和障碍")
            if not stalls and new.distance(dest) > max(12., at.distance(dest) * .8):
                raise OrchardError("移动方向或距离与计划不符，请重新定位")
            approaching = tree.side * (new.x - at.x) > max(2., abs(new.y - at.y))
            at = new
            if self.grid is not None and not aligned(at, tree, self.trees):
                if not walkable(self.grid, at) and not backed_out:
                    at = self._depart(at, tree, travel)
                    approaching = False
                    backed_out = True
                tree, path = next_stop(self.grid, at, {tree.name: tree.center}, preferred=tree)
        raise OrchardError("未能确认正对树干的站位")

    def preview(self, visit: Approach) -> Transfer | None:
        """尝试预走同排相邻的一段，不删除下一棵，也不用预估坐标替代下一次定位。"""
        tree = visit.tree
        if not self.remaining or self.last != tree or abs(visit.at.y - tree.foot().y) > 5:
            return None
        if self.hold_transfer:
            self.hold_transfer = False
            return None
        if self.grid is None:
            other = next(t for t in self.trees if t.name in self.remaining)
        else:
            try:
                other, _ = next_stop(self.grid, tree.stand(), self.remaining)
            except OrchardError:
                return None
        dx = other.center.x - tree.center.x
        dy = other.foot().y - visit.at.y
        if (tree.side != other.side or abs(dx) > 7 or not 25 <= abs(dy) <= 46
                or abs(visit.at.x - tree.center.x) < 7):
            return None
        # 挥斧后可能紧贴树干。先从近侧退出，留给下一次地图核对一段制动距离。
        edge = Point(tree.center.x - 6 * tree.side, visit.at.y)
        exit_at = Point(tree.stand().x, visit.at.y)
        goal = Point(other.stand().x, other.stand().y - math.copysign(3., dy))
        corrected = self.history.correct(exit_at, goal)
        if not self._near_tree(tree, edge, exit_at):
            return None
        if self.grid is not None and not all(clear_segment(self.grid, exit_at, pt) for pt in (goal, corrected)):
            return None
        if self.grid is None and not self._near_tree(tree, exit_at, goal):
            return None
        exit_steps = movement(edge, exit_at, self.heading, self.interval)
        forward = movement(exit_at, corrected, self.heading, self.interval)
        steps = tuple(exit_steps + forward)
        if not exit_steps or not forward or sum(p.duration_ms for p in steps) > 1350:
            return None
        return Transfer(tree, other, steps)

    def rejoin(self, segment: Transfer, at: Point, travel: Travel) -> Point:
        """提前移动后只信新地图。若落在下一棵的占位边缘，按它的进入侧退出。"""
        target = segment.next_tree
        if self.last != segment.tree or self.remaining.get(target.name) != target.center:
            raise OrchardError("提前走位的目标已失效")
        self._check_landing(segment.tree.stand(), target.stand(), at)
        if self.grid is None or walkable(self.grid, at):
            return at
        x, y = cell(at)
        tx, ty = cell(target.foot())
        if abs(x - tx) + abs(y - ty) <= 1:
            return self._depart(at, target, travel)
        return self._depart(at, segment.tree, travel)

    def near_target(self, tree: Tree, at: Point) -> bool:
        if self.last != tree or at.distance(tree.foot()) > 15:
            return False
        return (self._near_tree(tree, at, at)
                and all(t.name == tree.name or at.distance(t.foot()) > at.distance(tree.foot()) + 2
                        for t in self.trees))

    def pickup_step(self, tree: Tree, at: Point, *, along: bool) -> tuple[Pulse, ...]:
        """命中却无回执时，先回到近侧，再沿树干向南查找。每次都需新的地图位置。"""
        gap = tree.side * (tree.center.x - at.x)
        cross = at.y - tree.foot().y
        if self.last != tree or not 0 <= gap <= 23 or abs(cross) > 11:
            return ()
        if any(t.name != tree.name and at.distance(t.foot()) <= at.distance(tree.foot()) + 2
               for t in self.trees):
            return ()
        if not along and gap > 10:
            dest = Point(tree.center.x - tree.side * 7, at.y)
        elif along and cross < 6 and gap <= 13:
            dest = Point(at.x, min(at.y + 12, tree.foot().y + 9))
        else:
            return ()
        if not self._near_tree(tree, at, dest):
            return ()
        return tuple(movement(at, dest, self.heading, self.interval))
