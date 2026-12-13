"""双排林区的地图规划、走位和画面反馈。所有坐标使用 1280×720 参考画面。"""
from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
import math
import re

import cv2
import numpy as np

from .img_types import Frame


class OrchardError(Exception):
    """定位或拾取证据不足。与任务停止异常分开处理。"""


@dataclass(frozen=True)
class Point:
    x: float
    y: float

    def distance(self, other: Point) -> float:
        return math.hypot(self.x - other.x, self.y - other.y)


@dataclass(frozen=True)
class Tree:
    name: str
    center: Point
    # 目标相对通道所在的方向，地图右侧为正。
    side: int
    spacing: float

    def stand(self) -> Point:
        return Point(self.center.x - self.side * self.spacing * .30, self.center.y + 2)


def player(frame: Frame, *, near: Point | None = None, scale: float = 1.) -> Point:
    mask = (frame.min(axis=2) > 166).astype(np.uint8)
    mask[:72] = mask[560:] = 0
    mask[:, :85] = mask[:, 1180:] = 0
    mask[480:, :450] = 0
    grouped = cv2.dilate(mask, np.ones((4, 8), np.uint8))
    boxes = cv2.connectedComponentsWithStats(grouped, connectivity=8)[2][1:]
    choices = []
    for x, y, w, h, _ in boxes:
        if 45 <= w <= 120 and 9 <= h <= 30:
            p = Point(float(x + w / 2), float(y + h / 2 + 37 * scale))
            if near is None or near.distance(p) < 85:
                choices.append(p)
    if len(choices) != 1:
        raise OrchardError("地图上的角色标记不唯一，请移开遮挡或调整地图范围")
    return choices[0]


def map_open(frame: Frame, scale: float) -> bool:
    y = round(720 - 111 * scale)
    badge = frame[y:y + round(45 * scale), 50:380]
    orange = (badge[:, :, 2] > 180) & (badge[:, :, 1] > 110) & (badge[:, :, 0] < 150)
    return bool(orange.mean() > .04 and np.count_nonzero(frame[10:72, 1180:1250].min(axis=2) > 200) > 70)


def _row(gray: Frame, x: int, y: int, scale: float) -> tuple[list[Point], float]:
    # 每一行都必须匹配同一个树冠，避免逐棵更新模板时跳到邻排。
    sample = gray[y-12:y+16, x-12:x+12]
    if sample.shape != (28, 24) or sample.std() < 10:
        return [], 0.
    contrast = float(sample[4:12, 6:18].mean() - sample[21:, 6:18].mean())
    if contrast < 16:
        return [], 0.
    points = [Point(x, y)]
    scores: list[float] = []
    for i in range(1, 16):
        prev = points[-1]
        # 透视投影使靠近画面底部的树距稍大。
        drift = (prev.x - 640) * .0075
        px = round(prev.x + drift)
        py = round(prev.y + (32 + .67 * (i - 1)) * scale)
        if not (25 <= px <= 1160 and py <= 561):
            break
        size = 1. + .009 * i
        template = cv2.resize(sample, None, fx=size, fy=size)
        search = gray[py-20:py+26, px-20:px+22]
        _, score, _, (tx, ty) = cv2.minMaxLoc(cv2.matchTemplate(search, template, cv2.TM_CCOEFF_NORMED))
        if score < .52:
            break
        point = Point(px - 20 + tx + round(12 * size), py - 20 + ty + round(12 * size))
        if abs(point.x - prev.x - drift) > 6 or abs(point.y - py) > 7:
            break
        points.append(point)
        scores.append(score)
    quality = sum(scores) / max(1, len(scores)) + min(contrast, 60) / 400
    return points, quality


def plan(frame: Frame, at: Point, scale: float = 1.) -> list[Tree]:
    """从通道首端向地图下方识别两排，验证行距，再从近侧折返。"""
    if not (130 <= at.x <= 1135 and 108 <= at.y <= 450):
        raise OrchardError("请站在两排首棵树之间，地图下方需留出至少三棵树的空间")
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    rows: dict[int, list[Point]] = {}
    for side in (-1, 1):
        best = -1.
        for dx in range(12, 26, 2):
            for dy in range(-10, 3, 2):
                x, y = round(at.x + side * dx), round(at.y + dy)
                row, quality = _row(gray, x, y, scale)
                if len(row) < 3 or quality < .8:
                    continue
                score = min(11, len(row)) * .08 + quality - .004 * abs(dx - 18)
                if score > best:
                    rows[side], best = row, score
    if len(rows) != 2:
        raise OrchardError("没有找到成对的连续树冠，请检查地图缩放和角色起点")
    widths: list[float] = []
    for left, right in zip(rows[-1], rows[1]):
        width = right.x - left.x
        if not 28 <= width <= 50 or abs(left.y - right.y) > 14 or (widths and abs(widths[-1] - width) > 6):
            break
        widths.append(width)
    if len(widths) < 3:
        raise OrchardError("两排间距变化过大，无法确认通道")
    n = len(widths)
    first = min(rows, key=lambda s: at.distance(rows[s][0]))
    return [
        Tree(f"{'R' if side > 0 else 'L'}{i + 1:02}", rows[side][i], side, widths[i])
        for side in (first, -first)
        for i in (range(n) if side == first else reversed(range(n)))
    ]


def locate(base: Frame, current: Frame, goal: Point, scale: float) -> Point:
    """地图平移后用分散的地标配准，排除固定按钮与重复树冠造成的伪匹配。"""
    center = base[200:360, 531:794]
    _, score, _, (x, y) = cv2.minMaxLoc(cv2.matchTemplate(current, center, cv2.TM_CCOEFF_NORMED))
    if score >= .88 and center.std() > 10 and abs(x - 531) <= 8 and abs(y - 200) <= 8:
        mark = player(current, near=goal, scale=scale)
        return Point(mark.x - x + 531, mark.y - y + 200)
    mat = register(base, current)
    mark = player(current, scale=scale)
    result = project(mat, mark)
    if result.distance(goal) > 85:
        raise OrchardError("地图位置变化过大")
    return result


def register(base: Frame, current: Frame) -> Frame:
    mask = np.zeros(base.shape[:2], np.uint8)
    mask[80:558, 100:1180] = 255
    mask[485:, :450] = 0
    sift = cv2.SIFT.create(nfeatures=3500)
    src, u = sift.detectAndCompute(cv2.cvtColor(current, cv2.COLOR_BGR2GRAY), mask)
    dst, v = sift.detectAndCompute(cv2.cvtColor(base, cv2.COLOR_BGR2GRAY), mask)
    if u is None or v is None or min(len(u), len(v)) < 24:
        raise OrchardError("地图参照物不足")
    pairs = [a for a, b in cv2.BFMatcher().knnMatch(u, v, k=2) if a.distance < .75 * b.distance]
    if len(pairs) < 24:
        raise OrchardError("地图匹配不稳定")
    a = np.array([src[m.queryIdx].pt for m in pairs], np.float32)
    b = np.array([dst[m.trainIdx].pt for m in pairs], np.float32)
    mat, ok = cv2.findHomography(a, b, cv2.RANSAC, 3.)
    if mat is None or ok is None or ok.sum() < 24 or ok.mean() < .21:
        raise OrchardError("地图拖动后无法对齐")
    landmarks = b[ok.ravel() > 0]
    if np.any(np.ptp(landmarks, axis=0) < (235, 150)) or cv2.contourArea(cv2.convexHull(landmarks)) < 18000:
        raise OrchardError("地图特征过于集中")
    return mat


def project(mat: Frame, mark: Point) -> Point:
    coords = np.array([[[mark.x, mark.y], [mark.x + 15, mark.y], [mark.x, mark.y + 15]]], np.float64)
    projected = cv2.perspectiveTransform(coords, mat)[0]
    result = Point(float(projected[0, 0]), float(projected[0, 1]))
    if np.any(np.abs(projected[1:] - projected[0] - 15 * np.eye(2)) > 5):
        raise OrchardError("地图比例或位置变化过大")
    return result


def visible_score(frame: Frame) -> float:
    """视角评分只衡量角色附近的遮挡，不能用来断定树龄或是否命中。"""
    h, s, _ = cv2.split(cv2.cvtColor(frame[322:470, 585:695], cv2.COLOR_BGR2HSV))
    return 1. - float(((h > 24) & (h < 100) & (s > 38)).mean())


def aligned(at: Point, tree: Tree, route: list[Tree]) -> bool:
    along = tree.side * (tree.center.x - at.x)
    cross = abs(tree.center.y - at.y + 2.)
    return (2 <= along <= min(17., tree.spacing * .46) and cross <= min(7., 3. + .32 * along)
            and all(other == tree or at.distance(other.center) > at.distance(tree.center) + 2 for other in route))


@dataclass(frozen=True)
class Pulse:
    right_ms: int = 0
    forward_ms: int = 0
    dx: int = 0
    dy: int = 0
    duration_ms: int = 0

    def __post_init__(self) -> None:
        if (not 1 <= self.duration_ms <= 200 or abs(self.dx) > 260 or abs(self.dy) > 180
                or max(abs(self.right_ms), abs(self.forward_ms)) > self.duration_ms):
            raise OrchardError("动作超出微调范围")


def movement(at: Point, target: Point, heading: int, interval: int) -> list[Pulse]:
    """两个有符号按键时长。对角移动按单位速度归一，余量由主轴完成。"""
    dx = (target.x - at.x) * heading
    dy = (at.y - target.y) * heading
    if abs(dx) > 40 or abs(dy) > 54 or heading not in (-1, 1) or not 40 <= interval <= 200:
        raise OrchardError("偏离相邻树位，暂停重新定位")
    common = min(abs(dx), abs(dy))
    def duration(v: float) -> int:
        if abs(v) < 1.5:
            return 0
        return round(math.copysign((abs(v) + (math.sqrt(2.) - 1.) * common) * 25, v))
    x, y = duration(dx), duration(dy)
    total = max(abs(x), abs(y))
    n = max(1, math.ceil(total / interval))
    if not total:
        return []
    edges = [round(i * total / n) for i in range(n + 1)]
    def part(ms: int, start: int, end: int) -> int:
        return round(end * ms / total) - round(start * ms / total)
    return [Pulse(part(x, a, b), part(y, a, b), duration_ms=b - a) for a, b in zip(edges, edges[1:])]


WOOD = frozenset(("碎木", "热木", "木材", "木料", "木头", "原木", "软木", "硬木", "龙血树木", "杉木", "猴面包木"))


def wood_rows(texts: Iterable[str]) -> Counter[str]:
    counts: Counter[str] = Counter()
    for text in texts:
        match = re.fullmatch(r"([一-鿿]+)(?:[×xX*]([1-9][0-9]?))?", "".join(text.split()))
        if match and match[1] in WOOD:
            counts[match[1]] += int(match[2] or 1)
    return counts


class Receipts:
    """先记录拾取前基线，只接受连续两帧稳定出现的新增木材。"""
    def __init__(self, baseline: Counter[str]) -> None:
        self.previous = baseline
        self.credited = baseline.copy()
        self.total: Counter[str] = Counter()
        self.blank = 0

    def observe(self, rows: Counter[str]) -> None:
        self.blank = 0 if rows else self.blank + 1
        if self.blank >= 4:
            self.credited.clear()
        stable = rows & self.previous
        self.total.update(stable - self.credited)
        self.credited |= stable
        self.previous = rows
