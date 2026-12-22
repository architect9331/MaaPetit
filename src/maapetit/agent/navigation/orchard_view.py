"""把当前游戏画面定位到离线林区底图。视口和人物标志只在这里解析。"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

import cv2
import numpy as np

from maapetit.agent.game_view import REFERENCE_SIZE, GameViewport, scale_vertical_roi
from maapetit.agent.img_types import Frame
from maapetit.agent.orchard import (
    Nameplate, OrchardError, Point, letter_mask, nameplates, outlined_nameplates, project, register,
)
from maapetit.agent.orchard_map import OX, OY, local_canopy_fit

from .map_player_locator import (
    MapPlayerLocateState, downward_pointer, has_multiple_player_arrows, has_orange_center, locate_map_player,
)


def map_point(view: GameViewport, x: int, y: int) -> tuple[int, int]:
    """地图拖动的起止点和地标均相对画面中心映射，Runtime 负责换算到设备像素。"""
    return view.panel_x(x), round(360 + (y - 360) * view.vertical_scale)


def reference_view(frame: Frame, view: GameViewport) -> Frame:
    """裁出以中心为锚点的 16:9 参考带。此后的名牌、树冠、遮罩和配准都在该带内计算。"""
    if frame.shape != (REFERENCE_SIZE[1], REFERENCE_SIZE[0], 3):
        raise OrchardError("请先将地图画面归一化为 1280×720 三通道截图")
    x, y = map_point(view, 0, 0)
    right, bottom = map_point(view, *REFERENCE_SIZE)
    if not x and not y and (right, bottom) == REFERENCE_SIZE:
        return frame
    return cv2.resize(frame[y:bottom, x:right], REFERENCE_SIZE)


_AMBIGUOUS = "地图上的角色标记不唯一，请移开遮挡或调整地图范围"


class PlayerNotFound(OrchardError):
    """只有单个边缘名牌时可以引导拖图，不能用它直接走位。"""

    def __init__(self, edge_hint: Point | None):
        super().__init__("未能确认地图上的角色位置，请将名牌和橙色箭头移到地图中央")
        self.edge_hint = edge_hint


def _nameplate_position(box: Nameplate) -> Point:
    x, y, w, h = box
    return Point(x + w / 2, y + h / 2 + 37)


def _clear_label(frame: Frame, box: Nameplate) -> bool:
    """无橙标时，字带至少一半的列要能分出亮字和暗边，排除浅色路面。"""
    x, y, w, h = box
    if not (45 <= w <= 120 and 9 <= h <= 30 and w >= 2.2 * h):
        return False
    gray = cv2.cvtColor(frame[y:y+h, x:x+w], cv2.COLOR_BGR2GRAY)
    return bool((np.ptp(gray, axis=0) >= 90).mean() >= .5)


def _attached_pointer(frame: Frame, box: Nameplate) -> bool:
    """白箭头紧贴字带时，会被横向膨胀并入名牌框。检查合并前的两端。"""
    x, y, w, h = box
    white = letter_mask(frame[y:y+h, x:x+w])
    contours, _ = cv2.findContours(white, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    for contour in contours:
        left, _, width, height = cv2.boundingRect(contour)
        if (left > 5 and left + width < w - 5) or min(width, height) < 8:
            continue
        if len(cv2.approxPolyDP(contour, .05 * cv2.arcLength(contour, True), True)) == 3:
            return True
    return False


def _check_arrows(frame: Frame, plates: list[Nameplate], label: Point | None) -> Point | None:
    """所有描边候选都参加歧义检查。白箭头及其棕色描边不能当作橙标。"""
    found = locate_map_player(frame, enable_global_fallback=False, nameplate_candidates=plates, annotate=False)
    verified = None
    offscreen = False
    pointers: list[Nameplate] = []
    for hit in sorted(found.all_detections, key=lambda h: h.nameplate_bbox[2] if h.nameplate_bbox else 0, reverse=True):
        if hit.nameplate_bbox is None:
            continue
        anchor = _nameplate_position(hit.nameplate_bbox)
        arrow = hit.orange_arrow
        if hit.state == MapPlayerLocateState.OFF_SCREEN and hit.white_arrow is not None:
            # 两三个字的名牌不够宽，不能单独定位，但配对白箭头后仍能证明有另一位玩家。
            x, y, w, h = hit.nameplate_bbox
            ax, ay = hit.white_arrow.centroid
            # 先处理完整字带。水平箭头的上下两半也可能和字带反向配对。
            if (w < 1.4 * h or (x <= ax < x + w and y <= ay < y + h)
                    or any(px <= x + w / 2 < px + pw and py <= y + h / 2 < py + ph
                           for px, py, pw, ph in pointers)):
                continue
            if offscreen or (label is not None and anchor.distance(label) >= 5):
                raise OrchardError(_AMBIGUOUS)
            offscreen = True
            pointers.append(hit.white_arrow.bbox)
            continue
        if hit.state != MapPlayerLocateState.IN_VIEW or arrow is None or not has_orange_center(frame, arrow):
            if label is not None and anchor.distance(label) < 5:
                offscreen = True
            continue
        if hit.confidence < .55 or anchor.distance(Point(*hit.player_pos)) > 15:
            continue
        if verified is not None:
            raise OrchardError(_AMBIGUOUS)
        verified = anchor
    if offscreen:
        if verified is not None:
            raise OrchardError(_AMBIGUOUS)
        raise PlayerNotFound(None)
    return verified


def _unique_label(frame: Frame, bands: list[Nameplate]) -> Nameplate | None:
    labels = [box for box in bands if _clear_label(frame, box)]
    if len(labels) > 1:
        raise OrchardError(_AMBIGUOUS)
    return labels[0] if labels else None


def _check_labels(plain: Nameplate | None, detail: Nameplate | None) -> bool:
    """两种检测框应重合。只有底栏同一字带向下延长时，返回 True 表示仅可引导拖图。"""
    if plain is None or detail is None or _nameplate_position(plain).distance(_nameplate_position(detail)) <= 5:
        return False
    x, y, w, h = plain
    left, top, width, height = detail
    overlap = min(x + w, left + width) - max(x, left)
    if (485 <= y <= 515 and overlap >= .88 * max(w, width)
            and abs(y - top) <= 2 and 0 < height - h <= 12):
        return True
    raise OrchardError(_AMBIGUOUS)


def player(frame: Frame, *, near: Point | None = None) -> Point:
    plain = _unique_label(frame, nameplates(frame, include_edges=True))
    outlined = outlined_nameplates(frame)
    detail = _unique_label(frame, outlined)
    candidate = plain or detail
    label = _nameplate_position(candidate) if candidate else None
    pan_only = _check_labels(plain, detail)
    strokes = [b for b in outlined if 21 <= b[2] <= 190 and 9 <= b[3] <= 30]
    mark = _check_arrows(frame, strokes, label) if strokes else None
    # 两支箭头共用字带时，即使单点核验失败也不能按角色缺失去拖图。
    # 两条较长的名牌相连时可能超出单人字带上限，仍要排除双箭头。
    centers = [_nameplate_position(box) for box in strokes if box[2] > 120]
    if (center := label or mark) is not None:
        centers.append(center)
    if any(has_multiple_player_arrows(frame, (round(p.x), round(p.y))) for p in centers):
        raise OrchardError(_AMBIGUOUS)
    if label is not None:
        if mark is not None and mark.distance(label) > 5:
            raise OrchardError(_AMBIGUOUS)
        # 离屏名牌的中心固定在底栏上沿 y≈507.5。稍上方仍可能是真实的橙标，不能整段屏蔽。
        if pan_only or abs(label.y - 544.5) <= 1 or (mark is None and plain and _attached_pointer(frame, plain)):
            raise PlayerNotFound(None)
        if plain and 175 < label.x < 1080 and 150 < label.y < 530:
            mark = label
        elif plain and mark is None and any(_nameplate_position(b).distance(label) < 5 for b in strokes):
            raise PlayerNotFound(label)
    if mark is None:
        raise PlayerNotFound(None)
    if near is not None and near.distance(mark) >= 85:
        raise OrchardError("地图位置变化过大")
    return mark


def south_pointer(frame: Frame) -> float | None:
    """只返回白箭头对应的横坐标，底栏名牌高度与角色所在位置无关。"""
    box = _unique_label(frame, nameplates(frame, include_edges=True)) or _unique_label(frame, outlined_nameplates(frame))
    if box is None or not 460 <= box[1] <= 520 or not downward_pointer(frame, box):
        return None
    return box[0] + box[2] / 2


def confirm_south_pan(before: Frame, after: Frame, x: float) -> bool:
    """名牌可能暂时被头像栏挡住，核对地标位移后才允许再拖一段。"""
    try:
        mark = player(after)
    except PlayerNotFound:
        mark = None
    mat = register(before, after, south_pan=True)
    center = project(mat, Point(640, 300))
    if abs(center.x - 640) > 23 or not -5 <= center.y - 300 <= 245:
        raise OrchardError("南侧拖图与地图位移不一致")
    if mark is None:
        following = south_pointer(after)
        if following is not None and abs(following - x) > 35:
            raise OrchardError("拖图前后的离屏名牌不一致")
        return False
    origin = project(mat, mark)
    if origin.y < 525 or origin.y - mark.y < 60 or abs(origin.x - x) > 35:
        raise OrchardError("南侧拖图后角色位置与离屏方向不一致")
    return True


def confirm_pan(before: Frame, after: Frame, hint: Point) -> None:
    """边缘名牌可能被裁短，回投到原视野时只容许小于半棵树宽的偏差。"""
    mark = player(after)
    if project(register(before, after), mark).distance(hint) > 10:
        raise OrchardError("拖图前后角色位置与地标不一致，请重新定位")


def map_open(frame: Frame, view: GameViewport) -> bool:
    """底栏和关闭图标使用两个独立的边缘锚点，在裁取地图参考带前检查。"""
    def crop(roi: tuple[int, int, int, int], anchor: int) -> Frame:
        x, y, w, h = view.hud_roi(scale_vertical_roi(roi, view.vertical_scale, anchor_y=anchor))
        return frame[y:y+h, x:x+w]

    badge = crop((50, 609, 330, 45), 720)
    close = crop((1180, 10, 70, 62), 0)
    orange = (badge[:, :, 2] > 180) & (badge[:, :, 1] > 110) & (badge[:, :, 0] < 150)
    if orange.mean() <= .04:
        return False
    # 海滩也可能呈橙色。背包快捷键的零碎白字不能充当地图关闭图标。
    white = (close.min(axis=2) > 200).astype(np.uint8)
    components = cv2.connectedComponentsWithStats(white)[2][1:]
    return any(w >= .18 * white.shape[1] and h >= .2 * white.shape[0] and area > .016 * white.size
               for _, _, w, h, area in components)


def locate(base: Frame, current: Frame, goal: Point | None,
           refine: Callable[[Frame, Frame, Point, Frame], Point] | None = None) -> Point:
    """地图平移后用分散的地标配准，排除固定按钮与重复树冠造成的伪匹配。"""
    center = base[200:360, 531:794]
    _, score, _, (x, y) = cv2.minMaxLoc(cv2.matchTemplate(current, center, cv2.TM_CCOEFF_NORMED))
    if score >= .88 and center.std() > 10 and abs(x - 531) <= 8 and abs(y - 200) <= 8:
        mark = player(current, near=goal)
        return Point(mark.x - x + 531, mark.y - y + 200)
    mat = register(base, current)
    mark = player(current)
    result = project(mat, mark)
    if refine is not None and result.distance(mark) > 45:
        result = refine(base, current, mark, mat)
    if goal is not None and result.distance(goal) > 85:
        raise OrchardError("地图位置变化过大")
    return result


@dataclass(frozen=True)
class OrchardLocator:
    base: Frame
    canvas: Frame
    edge_hints: list[Point]

    def position(self, frame: Frame, goal: Point | None = None) -> Point:
        try:
            return locate(self.base, frame, goal, local_canopy_fit)
        except OrchardError:
            hints = [goal] if goal is not None else self.edge_hints
            if not hints:
                raise

        # 同一区域的目标共用一次配准。不同视野都能匹配却给出不同落点时拒绝起步。
        windows: list[tuple[int, int]] = []
        matched: Point | None = None
        for hint in hints:
            x = max(0, min(self.canvas.shape[1] - 1280, round(hint.x + OX) - 640))
            y = max(0, min(self.canvas.shape[0] - 720, round(hint.y + OY) - 360))
            if any(abs(x - u) <= 280 and abs(y - v) <= 110 for u, v in windows):
                continue
            windows.append((x, y))
            patch = self.canvas[y:y+720, x:x+1280]
            try:
                local = locate(patch, frame, None, local_canopy_fit)
            except OrchardError:
                continue
            at = Point(local.x + x - OX, local.y + y - OY)
            if not any(at.distance(p) <= 85 for p in hints):
                continue
            if matched is not None and matched.distance(at) > 5:
                raise OrchardError("地图边缘定位不唯一")
            matched = at
        if matched is None:
            raise OrchardError("人物偏离规划路径或地图边缘无法定位")
        return matched
