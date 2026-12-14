"""双排林区的地图规划、走位和画面反馈。所有坐标使用 1280×720 参考画面。"""
from __future__ import annotations

from collections import Counter, deque
from collections.abc import Callable, Iterable
from dataclasses import dataclass
import math
import re
from statistics import median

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

    def tree_foot(self) -> Point:
        # M 地图上树冠中心和地面投影有约 15 像素的纵向差。
        return Point(self.x, self.y + 15.)


@dataclass(frozen=True)
class Tree:
    name: str
    center: Point
    # 目标相对通道所在的方向，地图右侧为正。
    side: int
    spacing: float

    def foot(self) -> Point:
        return self.center.tree_foot()

    def stand(self) -> Point:
        return Point(self.center.x - self.side * self.spacing * .30, self.foot().y)


def bottom_nameplate_hint(frame: Frame, expected: Point) -> bool:
    """头像栏附近的白色字带只用于决定是否试拖，不能用作角色坐标。"""
    mask = (frame[552:620].min(axis=2) > 166).astype(np.uint8)
    grouped = cv2.dilate(mask, np.ones((4, 8), np.uint8))
    boxes = cv2.connectedComponentsWithStats(grouped, connectivity=8)[2][1:]
    return any(45 <= w <= 120 and 9 <= h <= 30 and abs(x + w / 2 - expected.x) < 85
               for x, _, w, h, _ in boxes)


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
            for dy in range(-20, 3, 2):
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


def locate(base: Frame, current: Frame, goal: Point | None, scale: float,
           refine: Callable[[Frame, Frame, Point, Frame], Point] | None = None) -> Point:
    """地图平移后用分散的地标配准，排除固定按钮与重复树冠造成的伪匹配。"""
    center = base[200:360, 531:794]
    _, score, _, (x, y) = cv2.minMaxLoc(cv2.matchTemplate(current, center, cv2.TM_CCOEFF_NORMED))
    if score >= .88 and center.std() > 10 and abs(x - 531) <= 8 and abs(y - 200) <= 8:
        mark = player(current, near=goal, scale=scale)
        return Point(mark.x - x + 531, mark.y - y + 200)
    mat = register(base, current)
    mark = player(current, scale=scale)
    result = project(mat, mark)
    if refine is not None and result.distance(mark) > 45:
        result = refine(base, current, mark, mat)
    if goal is not None and result.distance(goal) > 85:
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
    cross = abs(tree.foot().y - at.y)
    return (2 <= along <= min(17., tree.spacing * .46) and cross <= min(7., 3. + .32 * along)
            and all(other.center == tree.center or at.distance(other.foot()) > at.distance(tree.foot()) + 2
                    for other in route))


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


@dataclass(frozen=True)
class MotionSample:
    tree: str
    start: Point
    end: Point
    commands: tuple[Pulse, ...]
    angle: float
    gain: float


class MotionHistory:
    """由最近实际执行的短步和地图位移估计偏航与步速，碰撞或转镜时不学习。"""
    def __init__(self, *, separate_axes: bool = False) -> None:
        self.history: deque[MotionSample] = deque(maxlen=6)
        self.separate_axes = separate_axes

    def _axis_gain(self, horizontal: bool) -> float:
        # 只从主方向明确的行程学习该轴。两个独立落点不一致时先保留标称速度。
        samples = []
        for step in reversed(self.history):
            dx, dy = abs(step.end.x - step.start.x), abs(step.end.y - step.start.y)
            main, cross = (dx, dy) if horizontal else (dy, dx)
            if main >= 15 and main >= 2 * cross:
                samples.append(step.gain)
                if len(samples) == 2:
                    break
        if len(samples) < 2 or max(samples) > 1.18 * min(samples):
            return 1.
        return min(1.2, max(.86, median(samples)))

    def record(self, tree: Tree, start: Point, end: Point,
               commands: tuple[Pulse, ...], heading: int) -> None:
        if not commands or any(p.dx or p.dy for p in commands):
            return
        x = y = 0.
        for p in commands:
            diagonal = min(abs(p.right_ms), abs(p.forward_ms)) * (1 - math.sqrt(.5))
            x += p.right_ms - math.copysign(diagonal, p.right_ms)
            y -= p.forward_ms - math.copysign(diagonal, p.forward_ms)
        nominal = complex(x, y) * heading / 25.
        measured = complex(end.x - start.x, end.y - start.y)
        if abs(nominal) < 15 or abs(measured) < 12:
            return
        ratio = measured / nominal
        yaw = math.atan2(ratio.imag, ratio.real)
        if .65 <= abs(ratio) <= 1.45 and abs(yaw) <= math.radians(24):
            self.history.append(MotionSample(tree.name, start, end, commands, yaw, abs(ratio)))

    def correct(self, at: Point, destination: Point) -> Point:
        if not self.history or at.distance(destination) < 8:
            return destination
        # 切勿用一次起步迟滞来放大后续操作。前两次只做部分角度修正。
        blend = min(1., len(self.history) / 3.)
        yaw = median(s.angle for s in self.history) * blend
        gain = median(s.gain for s in self.history) if len(self.history) >= 3 else 1.
        delta = complex(destination.x - at.x, destination.y - at.y)
        rotated = delta * complex(math.cos(yaw), -math.sin(yaw))
        if self.separate_axes:
            corrected = complex(rotated.real / self._axis_gain(True), rotated.imag / self._axis_gain(False))
        else:
            corrected = rotated / min(1.2, max(.86, gain))
        if abs(corrected.real) > 40 or abs(corrected.imag) > 54:
            return destination
        return Point(at.x + corrected.real, at.y + corrected.imag)


def wood_rows(texts: Iterable[str]) -> Counter[str]:
    counts: Counter[str] = Counter()
    for text in texts:
        match = re.fullmatch(r"([一-鿿]+)(?:[×xX*]([1-9][0-9]?))?", "".join(text.split()))
        if match and match[1] in WOOD:
            counts[match[1]] += int(match[2] or 1)
    return counts


def feed_text(frame: Frame, scale: float) -> Frame:
    """只保留通知栏两行文字。排除左侧物品图标和移动的场景。"""
    top, bottom = (round(360 + offset * scale) for offset in (26, 135))
    strip = cv2.cvtColor(frame[top:bottom, 38:178], cv2.COLOR_BGR2GRAY)
    return cv2.resize(strip, (140, 109), interpolation=cv2.INTER_AREA)


def receipt_row(box: tuple[int, int, int, int], scale: float) -> bool:
    x, y, _, h = box
    cy = (y + h / 2 - 360) / scale + 360
    return 48 <= x <= 88 and 10 <= h / scale <= 39 and min(abs(cy - 413), abs(cy - 464)) < 10


def read_receipt(frame: Frame, scale: float,
                 hits: Iterable[tuple[str, float, tuple[int, int, int, int]]]) -> tuple[Counter[str], Frame]:
    """仅跟踪确实出现木材的文字行，另一行即使有静止高光也不影响换页。"""
    counts: Counter[str] = Counter()
    active: set[int] = set()
    for text, score, box in hits:
        if score < .85 or not receipt_row(box, scale):
            continue
        items = wood_rows([text])
        if items:
            active.add(int(box[1] + box[3]/2 > 360 + 78*scale))
            counts.update(items)
    strip = feed_text(frame, scale)
    if active:
        if 0 not in active:
            strip[:51, :] = 0
        if 1 not in active:
            strip[51:, :] = 0
    return counts, strip


def _page_left(previous: Frame, current: Frame) -> bool:
    """文字已滑出左侧才允许同名物品再次计数。单次 OCR 漏读不代表换页。"""
    found = False
    for y in (27, 78):
        reference = previous[y-10:y+11, 33:75]
        if np.count_nonzero(reference > 170) < 50:
            continue
        found = True
        search = current[y-14:y+15, 29:79]
        score = cv2.minMaxLoc(cv2.matchTemplate(search, reference, cv2.TM_CCOEFF_NORMED))[1]
        if score >= .52:
            return False
    return found


class Receipts:
    """先记录拾取前基线，只接受连续两帧稳定出现的新增木材。"""
    def __init__(self, baseline: Counter[str], strip: Frame | None = None) -> None:
        self.previous = baseline
        self.credited = baseline.copy()
        self.total: Counter[str] = Counter()
        self.anchor = strip if baseline else None
        self.blank = 0

    def observe(self, rows: Counter[str], strip: Frame | None = None) -> None:
        self.blank = 0 if rows else self.blank + 1
        if rows:
            self.anchor = strip
        elif self.anchor is not None and strip is not None:
            if _page_left(self.anchor, strip):
                self.credited.clear()
                self.anchor = None
        elif self.blank >= 4:
            self.credited.clear()
        stable = rows & self.previous
        self.total.update(stable - self.credited)
        self.credited |= stable
        self.previous = rows

    def settled(self, elapsed: float) -> bool:
        """混合掉落的第三页可能在按 F 后约 3.9 秒才稳定，短暂失读时仍保留锚点。"""
        return elapsed >= 4.25 and self.blank >= 3 and self.anchor is None
