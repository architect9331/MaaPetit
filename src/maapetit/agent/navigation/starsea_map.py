"""2D Star-Sea M-map coastline masking, `?` landmark detection, and A* sea routing."""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from functools import lru_cache
import heapq
import math
from pathlib import Path

import cv2
import numpy as np

from maapetit.agent.img_types import Frame, Frame

_DEFAULT_QMARK_TEMPLATE_PATH = (
    Path(__file__).resolve().parents[4] / "resource" / "data" / "starsea_qmark_28x28.png"
)


@dataclass(frozen=True)
class MapPoint:
    """Detected landmark or obstacle center on a normalized 1280x720 M-map."""

    x: int
    y: int
    score: float
    kind: str = "unknown"


def extract_region_mask(frame_1280: Frame) -> Frame | None:
    """Extract the navigable sea interior inside the glowing blue coastline."""
    h, w = frame_1280.shape[:2]
    x0, y0 = 260, 40
    x1, y1 = min(w, 960), min(h, 590)
    if x1 <= x0 or y1 <= y0:
        return None
    roi = frame_1280[y0:y1, x0:x1]
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    b, _g, r = cv2.split(roi)
    outline = np.where(
        (hsv[:, :, 0] >= 95)
        & (hsv[:, :, 0] <= 122)
        & (hsv[:, :, 1] >= 75)
        & (hsv[:, :, 2] >= 100)
        & (b.astype(np.int16) - r.astype(np.int16) >= 42),
        255,
        0,
    ).astype(np.uint8)
    k_dil = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    k_cls = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19))
    outline = cv2.dilate(outline, k_dil, iterations=1)
    outline = cv2.morphologyEx(outline, cv2.MORPH_CLOSE, k_cls)
    cnts, _ = cv2.findContours(outline, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return None
    biggest = max(cnts, key=cv2.contourArea)
    if cv2.contourArea(biggest) < 40000:
        return None
    full = np.zeros((h, w), dtype=np.uint8)
    shifted = biggest + np.array([[[x0, y0]]])
    cv2.drawContours(full, [shifted], -1, (255,), thickness=-1)
    return cv2.erode(full, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))


@lru_cache(maxsize=4)
def load_qmark_template(template_path: Path = _DEFAULT_QMARK_TEMPLATE_PATH) -> Frame:
    """Load the canonical 28x28 grayscale template for unknown `?` islands."""
    tmpl = cv2.imread(str(template_path), cv2.IMREAD_GRAYSCALE)
    if tmpl is None:
        raise FileNotFoundError(f"未找到星海未知岛屿模板: {template_path}")
    return tmpl


def detect_unknown_islands(
    frame_1280: Frame,
    *,
    region_mask: Frame | None = None,
    template_path: Path = _DEFAULT_QMARK_TEMPLATE_PATH,
    threshold: float = 0.78,
    max_v: int = 165,
) -> list[MapPoint]:
    """Detect dim gray `?` island circles inside the navigable Star-Sea region."""
    mask = region_mask if region_mask is not None else extract_region_mask(frame_1280)
    if mask is None:
        return []
    inner = cv2.erode(mask, np.ones((15, 15), np.uint8))
    gray = cv2.cvtColor(frame_1280, cv2.COLOR_BGR2GRAY)
    tmpl = load_qmark_template(template_path)
    th, tw = tmpl.shape
    if gray.shape[0] < th or gray.shape[1] < tw:
        return []
    res = cv2.matchTemplate(gray, tmpl, cv2.TM_CCOEFF_NORMED).copy()

    hits: list[MapPoint] = []
    h, w = frame_1280.shape[:2]
    while True:
        _, max_val, _, max_loc = cv2.minMaxLoc(res)
        if float(max_val) < threshold:
            break
        cx = int(max_loc[0] + tw // 2)
        cy = int(max_loc[1] + th // 2)
        y1 = max(0, max_loc[1] - 20)
        y2 = min(res.shape[0], max_loc[1] + 21)
        x1 = max(0, max_loc[0] - 20)
        x2 = min(res.shape[1], max_loc[0] + 21)
        res[y1:y2, x1:x2] = -1.0
        if not (0 <= cx < w and 0 <= cy < h) or inner[cy, cx] == 0:
            continue
        py1, py2 = max(0, cy - 10), min(h, cy + 10)
        px1, px2 = max(0, cx - 10), min(w, cx + 10)
        patch_v = cv2.cvtColor(frame_1280[py1:py2, px1:px2], cv2.COLOR_BGR2HSV)[:, :, 2]
        if int(patch_v.max()) <= max_v:
            hits.append(MapPoint(x=cx, y=cy, score=float(max_val), kind="unknown"))
    hits.sort(key=lambda pt: pt.score, reverse=True)
    return hits


def detect_unlocked_islands(
    frame_1280: Frame,
    *,
    region_mask: Frame | None = None,
    moon_xy: tuple[float, float] | None = None,
    boat_xy: tuple[float, float] | None = None,
) -> list[MapPoint]:
    """Detect bright unlocked island icons inside the region mask as obstacles."""
    mask = region_mask if region_mask is not None else extract_region_mask(frame_1280)
    if mask is None:
        return []
    inner = cv2.erode(mask, np.ones((15, 15), np.uint8))
    hsv = cv2.cvtColor(frame_1280, cv2.COLOR_BGR2HSV)
    bright = np.where(
        (inner > 0) & (hsv[:, :, 2] >= 150) & (hsv[:, :, 1] <= 165) & (hsv[:, :, 0] <= 45),
        255,
        0,
    ).astype(np.uint8)
    bright = cv2.morphologyEx(bright, cv2.MORPH_CLOSE, np.ones((11, 11), np.uint8))
    num, _labels, stats, centroids = cv2.connectedComponentsWithStats(bright)
    islands: list[MapPoint] = []
    for i in range(1, num):
        area = int(stats[i, cv2.CC_STAT_AREA])
        bw = int(stats[i, cv2.CC_STAT_WIDTH])
        bh = int(stats[i, cv2.CC_STAT_HEIGHT])
        if not (70 <= area <= 2200 and bw <= 52 and bh <= 52):
            continue
        cx = int(round(float(centroids[i][0])))
        cy = int(round(float(centroids[i][1])))
        if moon_xy is not None and math.hypot(cx - moon_xy[0], cy - moon_xy[1]) < 42.0:
            continue
        if boat_xy is not None and math.hypot(cx - boat_xy[0], cy - boat_xy[1]) < 24.0:
            continue
        islands.append(MapPoint(x=cx, y=cy, score=float(area), kind="unlocked"))
    return islands


def _line_clear(
    p0: tuple[int, int],
    p1: tuple[int, int],
    passable_mask: Frame,
    hard_obstacles: Sequence[tuple[float, float]],
    hard_r: float,
    start_xy: tuple[float, float],
    goal_xy: tuple[float, float],
) -> bool:
    h, w = passable_mask.shape[:2]
    dist = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
    steps = max(2, int(math.ceil(dist / 2.0)))
    hard_r2 = hard_r * hard_r
    for s in range(steps + 1):
        t = s / steps
        x = int(round(p0[0] + (p1[0] - p0[0]) * t))
        y = int(round(p0[1] + (p1[1] - p0[1]) * t))
        if not (0 <= x < w and 0 <= y < h):
            return False
        near_endpoint = (
            math.hypot(x - start_xy[0], y - start_xy[1]) <= 22.0
            or math.hypot(x - goal_xy[0], y - goal_xy[1]) <= 22.0
        )
        if not near_endpoint and passable_mask[y, x] == 0:
            return False
        if not near_endpoint:
            for ox, oy in hard_obstacles:
                if (x - ox) ** 2 + (y - oy) ** 2 <= hard_r2:
                    return False
    return True


def _simplify_los(
    pts: list[tuple[int, int]],
    passable_mask: Frame,
    hard_obstacles: Sequence[tuple[float, float]],
    hard_r: float,
    start_xy: tuple[float, float],
    goal_xy: tuple[float, float],
) -> list[tuple[int, int]]:
    if len(pts) <= 2:
        return pts
    out = [pts[0]]
    idx = 0
    while idx < len(pts) - 1:
        chosen = idx + 1
        for j in range(len(pts) - 1, idx + 1, -1):
            if _line_clear(pts[idx], pts[j], passable_mask, hard_obstacles, hard_r, start_xy, goal_xy):
                chosen = j
                break
        out.append(pts[chosen])
        idx = chosen
    return out


def plan_sea_path(
    start_xy: tuple[float, float],
    goal_xy: tuple[float, float],
    region_mask: Frame | None,
    *,
    obstacles: Sequence[tuple[float, float]] = (),
    cell_px: int = 6,
    boundary_margin_px: int = 12,
    obstacle_hard_r: int = 14,
    obstacle_soft_r: int = 28,
) -> list[tuple[int, int]]:
    """Plan an obstacle-free waypoint path inside the region mask via 8-neighbor A*."""
    goal_int = (int(round(goal_xy[0])), int(round(goal_xy[1])))
    if region_mask is None:
        return [goal_int]

    h, w = region_mask.shape[:2]
    if boundary_margin_px > 1:
        eroded = cv2.erode(
            region_mask,
            cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (boundary_margin_px, boundary_margin_px)),
        )
    else:
        eroded = region_mask.copy()

    cv2.circle(eroded, (int(round(start_xy[0])), int(round(start_xy[1]))), 24, (255,), -1)
    cv2.circle(eroded, goal_int, 24, (255,), -1)

    active_obs = [
        (float(ox), float(oy))
        for ox, oy in obstacles
        if math.hypot(ox - start_xy[0], oy - start_xy[1]) > 26.0
        and math.hypot(ox - goal_xy[0], oy - goal_xy[1]) > 26.0
    ]

    gw = max(1, (w + cell_px - 1) // cell_px)
    gh = max(1, (h + cell_px - 1) // cell_px)

    def _to_cell(pt: tuple[float, float]) -> tuple[int, int]:
        cx = max(0, min(int(gw) - 1, int(round(pt[0])) // cell_px))
        cy = max(0, min(int(gh) - 1, int(round(pt[1])) // cell_px))
        return (int(cx), int(cy))

    def _to_px(cell: tuple[int, int]) -> tuple[int, int]:
        return (min(w - 1, cell[0] * cell_px + cell_px // 2), min(h - 1, cell[1] * cell_px + cell_px // 2))

    passable = np.zeros((gh, gw), dtype=bool)
    soft_penalty = np.zeros((gh, gw), dtype=np.float32)
    hard_r2 = obstacle_hard_r * obstacle_hard_r
    soft_r2 = obstacle_soft_r * obstacle_soft_r

    for gy in range(gh):
        py = min(h - 1, gy * cell_px + cell_px // 2)
        for gx in range(gw):
            px = min(w - 1, gx * cell_px + cell_px // 2)
            if eroded[py, px] == 0:
                continue
            blocked = False
            pen = 0.0
            for ox, oy in active_obs:
                d2 = (px - ox) ** 2 + (py - oy) ** 2
                if d2 <= hard_r2:
                    blocked = True
                    break
                if d2 <= soft_r2:
                    pen = max(pen, 18.0)
            if not blocked:
                passable[gy, gx] = True
                soft_penalty[gy, gx] = pen

    start_c = _to_cell(start_xy)
    goal_c = _to_cell(goal_xy)
    passable[start_c[1], start_c[0]] = True
    passable[goal_c[1], goal_c[0]] = True

    if start_c == goal_c:
        return [goal_int]

    neighbors = (
        (-1, 0, 1.0),
        (1, 0, 1.0),
        (0, -1, 1.0),
        (0, 1, 1.0),
        (-1, -1, math.sqrt(2.0)),
        (1, -1, math.sqrt(2.0)),
        (-1, 1, math.sqrt(2.0)),
        (1, 1, math.sqrt(2.0)),
    )
    g_score: dict[tuple[int, int], float] = {start_c: 0.0}
    came_from: dict[tuple[int, int], tuple[int, int]] = {}
    heap: list[tuple[float, tuple[int, int]]] = [
        (math.hypot(goal_c[0] - start_c[0], goal_c[1] - start_c[1]), start_c)
    ]
    closed: set[tuple[int, int]] = set()

    found = False
    while heap:
        _, cur = heapq.heappop(heap)
        if cur in closed:
            continue
        if cur == goal_c:
            found = True
            break
        closed.add(cur)
        cx, cy = cur
        cur_g = g_score[cur]
        for dx, dy, step_cost in neighbors:
            nx, ny = cx + dx, cy + dy
            if not (0 <= nx < gw and 0 <= ny < gh) or not passable[ny, nx]:
                continue
            if dx != 0 and dy != 0 and (not passable[cy, nx] or not passable[ny, cx]):
                continue
            nxt = (nx, ny)
            tentative = cur_g + step_cost + float(soft_penalty[ny, nx])
            if tentative < g_score.get(nxt, float("inf")):
                came_from[nxt] = cur
                g_score[nxt] = tentative
                f = tentative + math.hypot(goal_c[0] - nx, goal_c[1] - ny)
                heapq.heappush(heap, (f, nxt))

    if not found:
        return [goal_int]

    cell_path: list[tuple[int, int]] = []
    cur = goal_c
    while cur != start_c:
        cell_path.append(cur)
        cur = came_from[cur]
    cell_path.append(start_c)
    cell_path.reverse()

    px_path = [(int(round(start_xy[0])), int(round(start_xy[1])))]
    px_path.extend(_to_px(c) for c in cell_path[1:-1])
    px_path.append(goal_int)

    simplified = _simplify_los(
        px_path,
        eroded,
        active_obs,
        float(obstacle_hard_r),
        start_xy,
        goal_xy,
    )
    waypoints = simplified[1:] if len(simplified) > 1 else [goal_int]
    waypoints[-1] = goal_int
    return waypoints
