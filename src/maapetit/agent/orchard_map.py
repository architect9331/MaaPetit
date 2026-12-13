"""拼接 M 地图，生成本地选树页，按可见地面规划到树旁的路线。"""
from __future__ import annotations

import base64
from dataclasses import dataclass
import hashlib
import heapq
import json
import math
from pathlib import Path

import cv2
import numpy as np

from . import diagnostics
from .img_types import Frame
from .orchard import OrchardError, Point, Tree, player, project, register

# 第一张地图的原点映射到画布中部。仅拷贝可见地形，留黑区域不可走。
OX, OY = 1024, 800
STEP = 6


def candidates(frame: Frame) -> list[Point]:
    """地图树冠的亮顶与南侧暗面。只作为候选，不能确定树龄。"""
    b, g, r = cv2.split(frame.astype(np.float32))
    green = cv2.boxFilter(g - np.maximum(b, r), -1, (12, 9))
    bright = cv2.boxFilter(g, -1, (13, 8))
    below = np.roll(cv2.boxFilter(g, -1, (12, 5)), -16, axis=0)
    score = bright - below
    peaks = (score == cv2.dilate(score, np.ones((21, 21), np.uint8))) & (score > 43) & (green > 8)
    ys, xs = np.where(peaks)
    return [Point(int(x) + 1, int(y) + 3) for x, y in zip(xs, ys)
            if 92 < x < 1160 and 85 < y < 541 and not (x < 470 and y > 465)]


def sanitized(frame: Frame, scale: float) -> Frame:
    result, _ = diagnostics.diagnostic_image(frame, full_frame=True)
    try:
        p = player(frame, scale=scale)
    except OrchardError:
        p = None
    if p:
        x, y = int(p.x), round(p.y - 37 * scale)
        result[y-16:y+17, max(0, x-80):x+81] = 0
    result[:78] = result[560:] = 0
    result[:, :84] = result[:, 1172:] = 0
    result[475:, :470] = 0
    return result


class Atlas:
    def __init__(self, first: Frame, scale: float):
        self.scale = scale
        self.image = np.zeros((720 + 2 * OY, 1280 + 2 * OX, 3), np.uint8)
        self.frames: list[tuple[Frame, Frame]] = []
        self.points: list[Point] = []
        self.add(first)

    def _fill_nameplate(self, frame: Frame, clean: Frame) -> bool:
        """同一地图视野中角色移动后，用新观测补齐此前被名牌遮挡的地面。"""
        base = self.frames[0][0]
        shared = (base[:, :, 1] > 0) & (clean[:, :, 1] > 0)
        if np.count_nonzero(shared) < 300000:
            return False
        # 只有未平移的同一幅地图才可以逐像素补齐，保留原有观测。
        diff = cv2.absdiff(base, clean).max(axis=2)
        if np.count_nonzero(shared & (diff > 22)) > .06 * np.count_nonzero(shared):
            return False
        canvas = self.image[OY:OY+720, OX:OX+1280]
        fill = (canvas[:, :, 1] == 0) & (clean[:, :, 1] > 0)
        if np.count_nonzero(fill) > 120:
            canvas[fill] = clean[fill]
            for p in candidates(frame):
                if fill[int(p.y), int(p.x)] and all(p.distance(other) >= 15 for other in self.points):
                    self.points.append(p)
        return True

    def add(self, frame: Frame) -> bool:
        clean = sanitized(frame, self.scale)
        mat = np.eye(3, dtype=np.float64)
        if self.frames:
            if self._fill_nameplate(frame, clean):
                return False
            # 优先匹配首帧减少累计漂移，失败才尝试邻接视野。
            for ref, prev in [self.frames[0], *reversed(self.frames[1:])]:
                try:
                    mat = prev @ register(ref, clean)
                    center = project(mat, Point(640, 360))
                    if any(center.distance(project(m, Point(640, 360))) < 45 for _, m in self.frames):
                        return False
                    for corner in (Point(100, 100), Point(1150, 540)):
                        project(mat, corner)
                    break
                except OrchardError:
                    continue
            else:
                return False
        self.frames.append((clean, mat))
        offset = np.array([[1., 0, OX], [0., 1., OY], [0., 0., 1.]])
        warp = cv2.warpPerspective(clean, offset @ mat, (self.image.shape[1], self.image.shape[0]))
        empty = (self.image[:, :, 1] == 0) & (warp[:, :, 1] > 0)
        self.image[empty] = warp[empty]
        for p in candidates(frame):
            if clean[int(p.y), int(p.x), 1] == 0:
                continue
            try:
                point = project(mat, p)
            except OrchardError:
                continue
            if all(point.distance(other) >= 15 for other in self.points):
                self.points.append(point)
        return True


def version(base: bytes, canvas: bytes) -> str:
    return hashlib.sha256(base + canvas).hexdigest()[:12]


def publish(folder: Path, atlas: Atlas, start: Point) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    base = cv2.imencode(".png", atlas.frames[0][0])[1].tobytes()
    canvas = cv2.imencode(".png", atlas.image)[1].tobytes()
    token = version(base, canvas)
    (folder / "base.png").write_bytes(base)
    (folder / "atlas.png").write_bytes(canvas)
    image = base64.b64encode(cv2.imencode(".jpg", atlas.image)[1]).decode("ascii")
    points = [[round(p.x + OX), round(p.y + OY)] for p in atlas.points]
    state = dict(version=token, image=image, points=points, start=[round(start.x + OX), round(start.y + OY)],
                 origin=[OX, OY], views=len(atlas.frames))
    page = Path(__file__).with_name("orchard_picker.html").read_text(encoding="utf8")
    path = folder / "picker.html"
    path.write_text(page.replace("__MAP_DATA__", json.dumps(state, separators=(",", ":"))), encoding="utf8")
    return path


@dataclass(frozen=True)
class Selection:
    version: str
    trees: list[Point]
    blocked: list[Point]

    @classmethod
    def parse(cls, code: str) -> Selection:
        groups = code.strip().split("|")
        if len(groups) != 3 or not groups[0] or len(code) > 3000:
            raise OrchardError("请复制完整的选树代码")
        def unpack(s: str) -> list[Point]:
            result = []
            for pair in s.split(";") if s else []:
                try:
                    x, y = (int(v) for v in pair.split(","))
                except ValueError as error:
                    raise OrchardError("坐标格式错误") from error
                if not (0 <= x + OX < 1280 + 2 * OX and 0 <= y + OY < 720 + 2 * OY):
                    raise OrchardError("目标超出地图范围")
                result.append(Point(x, y))
            return result
        trees, blocked = unpack(groups[1]), unpack(groups[2])
        if not 1 <= len(trees) <= 64 or len(blocked) > 100:
            raise OrchardError("请选择 1 至 64 棵树，禁行标记不超过 100 个")
        if any(a.distance(b) < 16 for i, a in enumerate(trees) for b in trees[i + 1:]):
            raise OrchardError("选中的树位重叠，请复核")
        return cls(groups[0], trees, blocked)

    def load(self, folder: Path) -> tuple[Frame, Frame]:
        base = (folder / "base.png").read_bytes()
        image = (folder / "atlas.png").read_bytes()
        if version(base, image) != self.version:
            raise OrchardError("选树代码与地图版本不一致，请打开最新选树页")
        return (cv2.imdecode(np.frombuffer(base, np.uint8), 1),
                cv2.imdecode(np.frombuffer(image, np.uint8), 1))


type Cell = tuple[int, int]


def cell(p: Point) -> Cell:
    return (round((p.x + OX) / STEP), round((p.y + OY) / STEP))


def walkable(grid: Frame, point: Point) -> bool:
    x, y = cell(point)
    return 0 <= y < grid.shape[0] and 0 <= x < grid.shape[1] and bool(grid[y, x])


def clear_segment(grid: Frame, start: Point, end: Point) -> bool:
    """检查短直线所经过的格子。斜穿格角时两邻格都必须能走。"""
    prev_x, prev_y = cell(start)
    if not walkable(grid, start):
        return False
    steps = max(1, math.ceil(start.distance(end)))
    for i in range(1, steps + 1):
        p = Point(start.x + (end.x - start.x) * i / steps, start.y + (end.y - start.y) * i / steps)
        x, y = cell(p)
        if not walkable(grid, p) or not grid[prev_y, x] or not grid[y, prev_x]:
            return False
        prev_x, prev_y = x, y
    return True


def terrain(image: Frame, selection: Selection) -> tuple[Frame, Frame]:
    """保留禁行地面和树干两层，允许角色从刚砍完的树旁原路离开。"""
    b, g, r = cv2.split(image.astype(np.int16))
    # 水面、黑色未知区和强蓝色边缘不可通行。地图颜色不能证明两个格子等高。
    # 暗像素常来自树影。明暗按邻域多数票判断，弱蓝色边缘去噪，未知区和强蓝色逐像素否决。
    visible = ((g > 0) & (b < g + 26) & (b < r + 80)).astype(np.uint8)
    visible = cv2.bitwise_and(visible, cv2.medianBlur((b < g + 18).astype(np.uint8), 3))
    safe = cv2.erode(visible, np.ones((5, 5), np.uint8))
    safe = cv2.bitwise_and(safe, cv2.medianBlur((g > 18).astype(np.uint8), 5))
    floor = safe[::STEP, ::STEP].copy()
    for p in selection.trees:
        if not walkable(floor, p):
            raise OrchardError("所选树位落在未扫描区域或水面，请重新选择")
    for p in selection.blocked:
        cv2.circle(floor, cell(p), 4, (0,), -1)
    grid = floor.copy()
    for p in selection.trees:
        cv2.circle(grid, cell(p.tree_foot()), 1, (0,), -1)
    return grid, floor


def ground(image: Frame, selection: Selection) -> Frame:
    return terrain(image, selection)[0]


def next_stop(grid: Frame, start: Point, remaining: dict[str, Point], *,
              preferred: Tree | None = None) -> tuple[Tree, list[Point]]:
    """一次多目标 Dijkstra，取最短可达站位。每次仅执行下一小段，再根据实测位置重算。"""
    h, w = grid.shape
    def allowed(c: Cell) -> bool:
        return 0 <= c[0] < w and 0 <= c[1] < h and bool(grid[c[1], c[0]])
    source = cell(start)
    if not allowed(source):
        raise OrchardError("起点不在已知可通行区域")
    goals: dict[Cell, Tree] = {}
    for name, point in remaining.items():
        for side in (1, -1):
            tree = Tree(name, point, side, 40.)
            dest = cell(tree.stand())
            if (allowed(dest) and (dest not in goals or tree == preferred)
                    and all(point == p or tree.stand().distance(p.tree_foot()) > 14
                            for p in remaining.values() if abs(p.x-point.x) < 32)):
                goals[dest] = tree
    queue = [(0., source)]
    costs = {source: 0.}
    parent: dict[Cell, Cell] = {}
    alternate: Cell | None = None
    while queue:
        cost, here = heapq.heappop(queue)
        if cost > costs[here]:
            continue
        if alternate is not None and cost > costs[alternate] + 2.:
            break
        if here in goals:
            # 同一棵树的两侧距离很接近时保留原站位，避免定位抖动造成来回绕树。
            if preferred is None or goals[here] == preferred:
                alternate = here
                break
            if alternate is None:
                alternate = here
        x, y = here
        for dx, dy in ((1,0), (-1,0), (0,1), (0,-1), (1,1), (1,-1), (-1,1), (-1,-1)):
            nxt = x + dx, y + dy
            if not (allowed(nxt) and allowed((x + dx, y)) and allowed((x, y + dy))):
                continue
            value = cost + (1.414 if dx and dy else 1.)
            if value < costs.get(nxt, math.inf):
                parent[nxt], costs[nxt] = here, value
                heapq.heappush(queue, (value, nxt))
    if alternate is None:
        raise OrchardError("剩余目标没有可达的树旁站位，请检查禁行区、地形和扫描范围")
    result = goals[alternate]
    path = []
    here = alternate
    while here != source:
        path.append(Point(here[0] * STEP - OX, here[1] * STEP - OY))
        here = parent[here]
    return result, list(reversed(path))
