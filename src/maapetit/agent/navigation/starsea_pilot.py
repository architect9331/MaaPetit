"""Closed-loop North-up M-map Star-Sea boat navigator (never presses F to land)."""
from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
import json
import math
from pathlib import Path
from typing import Protocol

import cv2
import numpy as np

from maapetit.agent.img_types import F32Array, Frame
from maapetit.agent.navigation.starsea_map import (
    detect_unknown_islands,
    detect_unlocked_islands,
    extract_region_mask,
    plan_sea_path,
)
from maapetit.agent.navigation.starsea_vision import (
    LANDING_PROMPT_WORDS,
    OcrHitLike,
    StarseaObservation,
    StarseaScene,
    normalize_island_name,
    observe_starsea,
    resolve_roi,
)
from maapetit.agent.task_control import task_time as time

DEFAULT_SPEED_PX_PER_S = 10.0
DEFAULT_TURN_DEG_PER_S = 71.0

MAP_REGION_TABS: dict[str, tuple[int, int]] = {
    "H83": (140, 630),
    "H84": (320, 630),
    "T31": (500, 630),
}
MAP_TELEPORT_BTN: tuple[int, int] = (1080, 537)

_REGION_ID_BY_CODE: dict[str, str] = {
    "H83": "hexia-h83",
    "H84": "hexia-h84",
    "T31": "taffeh-t31",
}
_CALIBRATED_MAP_SCALE: dict[str, float] = {
    "H83": 1.090,
    "H84": 1.024,
    "T31": 1.156,
}
_DEFAULT_MOON_XY: dict[str, tuple[float, float]] = {
    "H83": (591.0, 424.0),
    "H84": (639.0, 349.0),
    "T31": (592.0, 283.0),
}
_REPO_ROOT = Path(__file__).resolve().parents[4]
_DEFAULT_STARSEA_JSON = _REPO_ROOT / "client" / "src" / "data" / "handbook" / "starsea.json"


class StarseaPilotRuntime(Protocol):
    """Narrow runtime subset required by :class:`StarseaPilot`."""

    @property
    def stopped(self) -> bool: ...

    @property
    def capture_vertical_scale(self) -> float: ...

    def sleep(self, seconds: float) -> None: ...

    def log(self, text: str, *, detail: bool = False) -> None: ...

    def capture(self) -> Frame: ...

    def click(self, x: int, y: int, *, post_delay: float = 0.45) -> bool: ...

    def hold_key(self, target: str, seconds: float) -> bool: ...

    def ocr(
        self,
        *,
        roi: Sequence[int] = (0, 0, 0, 0),
        frame: Frame | None = None,
    ) -> Sequence[OcrHitLike]: ...


@dataclass(frozen=True)
class BoatPose:
    """Boat centroid and bow bearing estimated from the North-up M-map teardrop."""

    x: float
    y: float
    heading_deg: float
    area: int


@dataclass(frozen=True)
class PilotStepLog:
    """Telemetry recorded for one closed-loop navigation iteration."""

    iteration: int
    boat_xy: tuple[float, float]
    target_xy: tuple[int, int]
    waypoint_xy: tuple[int, int]
    dist_px: float
    target_bearing_deg: float
    boat_heading_deg: float
    cruise_s: float
    landing_prompt: bool
    note: str


@dataclass(frozen=True)
class PilotResult:
    """Final outcome of a :meth:`StarseaPilot.navigate_to_point` run."""

    success: bool
    reason: str
    region_code: str
    target_label: str
    iterations: int
    final_dist_px: float | None
    landing_prompt: bool
    steps: tuple[PilotStepLog, ...]


def wrap_angle_deg(delta: float) -> float:
    """Wrap an angle difference into ``[-180, +180)`` degrees."""
    return ((delta + 180.0) % 360.0) - 180.0


def bearing_between(p0: tuple[float, float], p1: tuple[float, float]) -> float:
    """Compass bearing in degrees (0=North, 90=East, 180=South, 270=West)."""
    dx = p1[0] - p0[0]
    dy = p1[1] - p0[1]
    return (math.degrees(math.atan2(dx, -dy)) + 360.0) % 360.0


def _teardrop_heading(pts: F32Array) -> float:
    if len(pts) < 12:
        return 0.0
    mean = pts.mean(axis=0)
    centered = pts - mean
    cov = np.cov(centered.T)
    vals, vecs = np.linalg.eigh(cov)
    major = vecs[:, int(np.argmax(vals))]
    minor = vecs[:, int(np.argmin(vals))]
    proj = centered @ major
    perp = np.abs(centered @ minor)
    pos_mask = proj > 0
    neg_mask = proj < 0
    pos_spread = float(perp[pos_mask].mean()) if np.any(pos_mask) else 0.0
    neg_spread = float(perp[neg_mask].mean()) if np.any(neg_mask) else 0.0
    tip_vec = major if pos_spread < neg_spread else -major
    return (math.degrees(math.atan2(float(tip_vec[0]), -float(tip_vec[1]))) + 360.0) % 360.0


def _orange_mask(bgr: Frame) -> Frame:
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    # Fog-safe thresholds: unexplored map fog dims V down to ~95 while H stays [2..20] & S >= 115.
    m1 = cv2.inRange(hsv, np.array([2, 115, 85]), np.array([20, 255, 255]))
    m2 = cv2.inRange(hsv, np.array([172, 115, 85]), np.array([180, 255, 255]))
    mask = cv2.bitwise_or(m1, m2)
    return cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))


def locate_boat_on_map(frame_1280: Frame) -> BoatPose | None:
    """Locate the bright or fog-dimmed orange boat teardrop inside the 1280x720 M-map."""
    h, w = frame_1280.shape[:2]
    x0, y0 = 280, 80
    x1, y1 = min(w, 920), min(h, 620)
    if x1 <= x0 or y1 <= y0:
        return None
    roi = frame_1280[y0:y1, x0:x1]
    mask = _orange_mask(roi)
    num, labels, stats, centroids = cv2.connectedComponentsWithStats(mask)
    best_idx = -1
    best_area = 0
    for i in range(1, num):
        area = int(stats[i, cv2.CC_STAT_AREA])
        if 80 <= area <= 2500 and area > best_area:
            best_area = area
            best_idx = i
    if best_idx < 0:
        return None
    ys, xs = np.nonzero(labels == best_idx)
    pts = np.column_stack([xs, ys]).astype(np.float32)
    cx = float(centroids[best_idx][0]) + x0
    cy = float(centroids[best_idx][1]) + y0
    return BoatPose(x=cx, y=cy, heading_deg=_teardrop_heading(pts), area=best_area)


def locate_moon_station_on_map(frame_1280: Frame) -> tuple[float, float] | None:
    """Locate the yellow central moon station icon on the 1280x720 M-map."""
    h, w = frame_1280.shape[:2]
    x0, y0 = 440, 200
    x1, y1 = min(w, 800), min(h, 500)
    if x1 <= x0 or y1 <= y0:
        return None
    sub = frame_1280[y0:y1, x0:x1]
    hsv = cv2.cvtColor(sub, cv2.COLOR_BGR2HSV)
    ymask = cv2.inRange(hsv, np.array([15, 110, 170]), np.array([34, 255, 255]))
    num, _labels, stats, centroids = cv2.connectedComponentsWithStats(ymask)
    best: tuple[float, float] | None = None
    best_area = 0
    for i in range(1, num):
        area = int(stats[i, cv2.CC_STAT_AREA])
        if area >= 250 and area > best_area:
            best_area = area
            best = (float(centroids[i][0]) + x0, float(centroids[i][1]) + y0)
    return best


def load_starsea_map_point(
    region_code: str,
    island_name: str,
    *,
    starsea_json_path: Path = _DEFAULT_STARSEA_JSON,
) -> tuple[tuple[int, int], tuple[int, int], float]:
    """Return ``(station_raw, island_raw, scale)`` from handbook ``starsea.json``."""
    data = json.loads(starsea_json_path.read_text(encoding="utf-8"))
    code = region_code.strip().upper()
    region_id = _REGION_ID_BY_CODE.get(code)
    if region_id is None:
        raise ValueError(f"不支持的星海区域: {region_code!r}")

    norm_target = normalize_island_name(island_name)
    islet_id: str | None = None
    for islet in data["islets"]:
        zh = normalize_island_name(str(islet["names"].get("zh-CN", "")))
        if zh == norm_target and islet.get("region") == region_id:
            islet_id = str(islet["id"])
            break
    if islet_id is None:
        raise ValueError(f"在区域 {code} 未找到常规岛屿: {island_name!r}")

    region_map = data["maps"]["regions"][region_id]
    pt = region_map["points"].get(islet_id)
    if pt is None:
        raise ValueError(f"图鉴地图缺少岛屿坐标: {islet_id}")
    station = region_map["station"]
    return (
        (int(station[0]), int(station[1])),
        (int(pt[0]), int(pt[1])),
        _CALIBRATED_MAP_SCALE[code],
    )


def predict_island_map_xy(
    region_code: str,
    island_name: str,
    moon_xy: tuple[float, float],
    *,
    starsea_json_path: Path = _DEFAULT_STARSEA_JSON,
) -> tuple[int, int]:
    """Predict the 1280x720 M-map pixel coordinate of an island pin."""
    station_raw, island_raw, scale = load_starsea_map_point(
        region_code,
        island_name,
        starsea_json_path=starsea_json_path,
    )
    tx = int(round(moon_xy[0] + (island_raw[0] - station_raw[0]) * scale))
    ty = int(round(moon_xy[1] + (island_raw[1] - station_raw[1]) * scale))
    return (max(250, min(950, tx)), max(80, min(610, ty)))


class StarseaPilot:
    """Closed-loop North-up M-map navigator with Long-Cruise optimization.

    Never sends the ``interact`` (``F``) action; stops as soon as the target
    coordinate or landing prompt is reached so callers retain full control.
    """

    def __init__(
        self,
        runtime: StarseaPilotRuntime,
        *,
        starsea_json_path: Path = _DEFAULT_STARSEA_JSON,
        speed_px_per_s: float = DEFAULT_SPEED_PX_PER_S,
        turn_deg_per_s: float = DEFAULT_TURN_DEG_PER_S,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.runtime = runtime
        self.starsea_json_path = starsea_json_path
        self.speed_px_per_s = speed_px_per_s
        self.turn_deg_per_s = turn_deg_per_s
        self._clock = clock
        self._region_mask_cache: dict[str, Frame] = {}

    def _observe(self, frame: Frame | None = None) -> tuple[Frame, StarseaObservation]:
        cap = self.runtime.capture() if frame is None else frame
        obs = observe_starsea(
            cap,
            lambda img, roi: self.runtime.ocr(roi=roi, frame=img),
            vertical_scale=self.runtime.capture_vertical_scale,
        )
        return cap, obs

    def _has_landing_prompt(self, frame: Frame) -> bool:
        h, w = frame.shape[:2]
        roi = resolve_roi("prompt", w, h, vertical_scale=self.runtime.capture_vertical_scale)
        hits = self.runtime.ocr(roi=roi, frame=frame)
        text = "".join(hit.text for hit in hits)
        return any(word in text for word in LANDING_PROMPT_WORDS)

    def _ensure_map_open(self) -> Frame:
        cap = self.runtime.capture()
        for _ in range(2):
            _, obs = self._observe(cap)
            if obs.scene is StarseaScene.STARSEA_MAP:
                return cap
            self.runtime.hold_key("map", 0.14)
            self.runtime.sleep(1.35)
            cap = self.runtime.capture()
        _, obs = self._observe(cap)
        if obs.scene is not StarseaScene.STARSEA_MAP:
            raise RuntimeError(f"打开星海地图失败 (当前场景: {obs.scene.value})")
        return cap

    def _ensure_map_closed(self) -> Frame:
        cap = self.runtime.capture()
        for _ in range(2):
            _, obs = self._observe(cap)
            if obs.scene is not StarseaScene.STARSEA_MAP:
                return cap
            self.runtime.hold_key("menu", 0.10)
            self.runtime.sleep(1.0)
            cap = self.runtime.capture()
        return cap

    def _switch_and_teleport(self, target_code: str, *, force_click_teleport: bool = False) -> Frame:
        tab_xy = MAP_REGION_TABS.get(target_code)
        if tab_xy is None:
            raise ValueError(f"未知区域卡片坐标: {target_code}")
        cap_map = self._ensure_map_open()
        _, obs_map = self._observe(cap_map)
        if obs_map.region_code != target_code or not obs_map.travel_prompt:
            self.runtime.click(tab_xy[0], tab_xy[1], post_delay=0.8)
            cap_map, obs_map = self._observe()
        if obs_map.region_code != target_code:
            raise RuntimeError(f"切换到目标区域 {target_code} 失败 (当前识别: {obs_map.region_code})")
        if obs_map.travel_prompt or force_click_teleport:
            self.runtime.log(f"[星海导航] 传送到区域 {target_code} 中央月亮", detail=True)
            self.runtime.click(MAP_TELEPORT_BTN[0], MAP_TELEPORT_BTN[1], post_delay=3.5)
        _, obs_after = self._observe()
        if obs_after.region_code != target_code and obs_after.scene is not StarseaScene.STARSEA_MAP:
            self.runtime.sleep(1.0)
        return self._ensure_map_open()

    def _confirm_target_pin(self, cap_map: Frame, region_code: str, island_name: str) -> tuple[int, int]:
        moon_xy = locate_moon_station_on_map(cap_map) or _DEFAULT_MOON_XY.get(region_code, (600.0, 360.0))
        guess = predict_island_map_xy(
            region_code,
            island_name,
            moon_xy,
            starsea_json_path=self.starsea_json_path,
        )
        norm_target = normalize_island_name(island_name)
        offsets = ((0, 0), (0, -14), (0, 14), (-14, 0), (14, 0), (-12, -12), (12, 12))
        for dx, dy in offsets:
            if self.runtime.stopped:
                break
            cx = max(250, min(950, guess[0] + dx))
            cy = max(80, min(610, guess[1] + dy))
            self.runtime.click(cx, cy, post_delay=0.65)
            _, obs = self._observe()
            if obs.island_name and normalize_island_name(obs.island_name) == norm_target:
                self.runtime.log(f"[星海导航] 已确认岛屿 {norm_target} @ ({cx}, {cy})", detail=True)
                return (cx, cy)
        return guess

    def _steer_to_heading(self, desired_deg: float, current_world_heading_deg: float) -> tuple[float, float]:
        turn_deg = wrap_angle_deg(desired_deg - current_world_heading_deg)
        if abs(turn_deg) >= 6.0:
            key = "right" if turn_deg > 0 else "left"
            dur = min(2.4, abs(turn_deg) / self.turn_deg_per_s)
            self.runtime.hold_key(key, dur)
            self.runtime.sleep(0.15)
            return (turn_deg, dur)
        return (0.0, 0.0)

    def _pick_escape_bearing(
        self,
        boat_xy: tuple[float, float],
        region_mask: Frame | None,
        obstacles: Sequence[tuple[float, float]],
        fallback_bearing: float,
    ) -> float:
        if region_mask is None:
            return (fallback_bearing + 95.0) % 360.0
        h, w = region_mask.shape[:2]
        best_deg = (fallback_bearing + 95.0) % 360.0
        best_score = -1e9
        for angle in range(0, 360, 45):
            rad = math.radians(angle)
            sx = int(round(boat_xy[0] + math.sin(rad) * 36.0))
            sy = int(round(boat_xy[1] - math.cos(rad) * 36.0))
            if not (0 <= sx < w and 0 <= sy < h) or region_mask[sy, sx] == 0:
                continue
            min_obs = min((math.hypot(sx - ox, sy - oy) for ox, oy in obstacles), default=80.0)
            align_bonus = math.cos(math.radians(wrap_angle_deg(angle - fallback_bearing))) * 12.0
            score = min(min_obs, 60.0) + align_bonus
            if score > best_score:
                best_score = score
                best_deg = float(angle)
        return best_deg

    def navigate_to_point(
        self,
        region_code: str,
        target_xy: tuple[int, int],
        *,
        target_label: str = "point",
        allow_teleport: bool = True,
        force_teleport: bool = False,
        arrival_mode: str = "island",
        max_iters: int = 12,
        timeout_s: float = 95.0,
        arrival_radius_px: float = 24.0,
        close_stop_px: float | None = None,
        pre_opened_map: Frame | None = None,
    ) -> PilotResult:
        """Navigate closed-loop to a 1280x720 M-map pixel without pressing F to land."""
        code = region_code.strip().upper()
        if arrival_mode not in ("island", "point"):
            raise ValueError(f"未知 arrival_mode: {arrival_mode!r}")
        stop_px = close_stop_px if close_stop_px is not None else (14.0 if arrival_mode == "point" else 12.0)
        started = self._clock()
        steps: list[PilotStepLog] = []

        try:
            cap_map = pre_opened_map if pre_opened_map is not None else self._ensure_map_open()
            _, obs_map = self._observe(cap_map)
            if (obs_map.region_code != code) or force_teleport:
                if obs_map.region_code != code and not allow_teleport:
                    return PilotResult(
                        False,
                        f"当前不在区域 {code} (识别为 {obs_map.region_code}) 且禁止传送",
                        code,
                        target_label,
                        0,
                        None,
                        False,
                        (),
                    )
                cap_map = self._switch_and_teleport(code, force_click_teleport=force_teleport)

            prev_boat_xy: tuple[float, float] | None = None
            prev_cruise_s = 0.0
            prev_turn_deg = 0.0
            prev_turn_dur = 0.0
            prev_est_heading: float | None = None
            prev_dist_goal: float | None = None
            prev_escaped = False
            stall_count = 0
            last_dist: float | None = None

            for it in range(1, max_iters + 1):
                if self.runtime.stopped:
                    return PilotResult(False, "任务已停止", code, target_label, it - 1, last_dist, False, tuple(steps))
                if self._clock() - started >= timeout_s:
                    return PilotResult(
                        False,
                        f"导航超时 ({timeout_s:.0f}s)",
                        code,
                        target_label,
                        it - 1,
                        last_dist,
                        False,
                        tuple(steps),
                    )

                if it > 1:
                    cap_map = self._ensure_map_open()

                boat = locate_boat_on_map(cap_map)
                if boat is None:
                    return PilotResult(
                        False,
                        "未在星海地图上定位到船只橙色标记",
                        code,
                        target_label,
                        it,
                        last_dist,
                        False,
                        tuple(steps),
                    )

                region_mask = extract_region_mask(cap_map)
                if region_mask is not None:
                    self._region_mask_cache[code] = region_mask
                else:
                    region_mask = self._region_mask_cache.get(code)

                moon_xy = locate_moon_station_on_map(cap_map)
                unknowns = detect_unknown_islands(cap_map, region_mask=region_mask)
                unlocked = detect_unlocked_islands(
                    cap_map,
                    region_mask=region_mask,
                    moon_xy=moon_xy,
                    boat_xy=(boat.x, boat.y),
                )
                obstacles: list[tuple[float, float]] = [(float(u.x), float(u.y)) for u in unlocked]
                for u in unknowns:
                    if math.hypot(u.x - target_xy[0], u.y - target_xy[1]) > 28.0:
                        obstacles.append((float(u.x), float(u.y)))
                if moon_xy is not None:
                    if (
                        math.hypot(moon_xy[0] - boat.x, moon_xy[1] - boat.y) > 30.0
                        and math.hypot(moon_xy[0] - target_xy[0], moon_xy[1] - target_xy[1]) > 30.0
                    ):
                        obstacles.append(moon_xy)

                waypoints = plan_sea_path((boat.x, boat.y), target_xy, region_mask, obstacles=obstacles)
                active_wp = waypoints[-1]
                for cand_wp in waypoints:
                    if math.hypot(cand_wp[0] - boat.x, cand_wp[1] - boat.y) > 18.0:
                        active_wp = cand_wp
                        break

                dist_goal = math.hypot(target_xy[0] - boat.x, target_xy[1] - boat.y)
                dist_wp = math.hypot(active_wp[0] - boat.x, active_wp[1] - boat.y)
                last_dist = dist_goal
                target_bearing = bearing_between((boat.x, boat.y), active_wp)

                moved_dist = math.hypot(boat.x - prev_boat_xy[0], boat.y - prev_boat_xy[1]) if prev_boat_xy else 0.0
                if prev_boat_xy is not None and moved_dist >= 6.0 and not prev_escaped:
                    est_heading = bearing_between(prev_boat_xy, (boat.x, boat.y))
                else:
                    est_heading = boat.heading_deg

                if (
                    prev_turn_dur >= 0.35
                    and abs(prev_turn_deg) >= 25.0
                    and prev_est_heading is not None
                    and moved_dist >= 6.0
                    and not prev_escaped
                ):
                    actual_delta = wrap_angle_deg(est_heading - prev_est_heading)
                    if actual_delta * prev_turn_deg > 0 and abs(actual_delta) >= 15.0:
                        measured_rate = abs(actual_delta) / prev_turn_dur
                        if 40.0 <= measured_rate <= 110.0:
                            self.turn_deg_per_s = max(
                                50.0,
                                min(95.0, 0.75 * self.turn_deg_per_s + 0.25 * measured_rate),
                            )

                diverged = prev_dist_goal is not None and dist_goal > prev_dist_goal + 10.0 and moved_dist >= 6.0
                prev_dist_goal = dist_goal

                if prev_boat_xy is not None and prev_cruise_s >= 0.7 and not prev_escaped:
                    if moved_dist >= 5.0:
                        measured_speed = moved_dist / prev_cruise_s
                        if 5.0 <= measured_speed <= 16.0:
                            self.speed_px_per_s = max(
                                6.5,
                                min(14.5, 0.75 * self.speed_px_per_s + 0.25 * measured_speed),
                            )
                        stall_count = 0
                    elif dist_goal > arrival_radius_px:
                        stall_count += 1
                    else:
                        stall_count = 0
                prev_boat_xy = (boat.x, boat.y)

                if stall_count >= 2:
                    note = "obstacle_escape"
                elif diverged:
                    note = "realign"
                elif dist_goal <= arrival_radius_px and len(waypoints) == 1:
                    note = "terminal_approach"
                elif len(waypoints) > 1:
                    note = "astar_leg"
                else:
                    note = "cruise"

                self._ensure_map_closed()

                cap_sail = self.runtime.capture()
                if arrival_mode == "point" and dist_goal <= stop_px:
                    steps.append(PilotStepLog(it, (boat.x, boat.y), target_xy, active_wp, dist_goal, target_bearing, est_heading, 0.0, False, "arrived_point"))
                    return PilotResult(True, f"已到达任意目标坐标 {target_xy} (dist={dist_goal:.1f}px)", code, target_label, it, dist_goal, False, tuple(steps))

                if arrival_mode == "island" and dist_goal <= arrival_radius_px + 12.0 and self._has_landing_prompt(cap_sail):
                    steps.append(PilotStepLog(it, (boat.x, boat.y), target_xy, active_wp, dist_goal, target_bearing, est_heading, 0.0, True, "arrived"))
                    return PilotResult(True, f"已到达 {target_label} 并检测到「停船登陆」(未登岛)", code, target_label, it, dist_goal, True, tuple(steps))

                if arrival_mode == "island" and dist_goal <= stop_px:
                    self._steer_to_heading(target_bearing, est_heading)
                    self.runtime.hold_key("forward", 0.40)
                    self.runtime.sleep(0.20)
                    cap_chk = self.runtime.capture()
                    prompt_ok = self._has_landing_prompt(cap_chk)
                    steps.append(PilotStepLog(it, (boat.x, boat.y), target_xy, active_wp, dist_goal, target_bearing, est_heading, 0.40, prompt_ok, "close_stop"))
                    reason = (
                        f"已到达 {target_label} 并检测到「停船登陆」(未登岛)"
                        if prompt_ok
                        else f"已抵近 {target_label} (dist={dist_goal:.1f}px，未触发停船登陆/未登岛)"
                    )
                    return PilotResult(True, reason, code, target_label, it, dist_goal, prompt_ok, tuple(steps))

                if stall_count >= 2:
                    escape_deg = self._pick_escape_bearing((boat.x, boat.y), region_mask, obstacles, target_bearing)
                    self.runtime.log(f"[星海导航 #{it}] 检测到停滞，转向 {escape_deg:.0f}° 脱困", detail=True)
                    self.runtime.hold_key("backward", 0.70)
                    self.runtime.sleep(0.15)
                    self._steer_to_heading(escape_deg, est_heading)
                    self.runtime.hold_key("forward", 1.10)
                    self.runtime.sleep(0.20)
                    prev_cruise_s = 0.0
                    prev_turn_deg = 0.0
                    prev_turn_dur = 0.0
                    prev_est_heading = est_heading
                    prev_escaped = True
                    stall_count = 0
                    steps.append(PilotStepLog(it, (boat.x, boat.y), target_xy, active_wp, dist_goal, escape_deg, est_heading, 1.10, False, "obstacle_escape"))
                    continue

                prev_escaped = False
                turn_deg, turn_dur = self._steer_to_heading(target_bearing, est_heading)
                if dist_goal <= arrival_radius_px and len(waypoints) == 1:
                    if arrival_mode == "point":
                        cruise_s = min(2.2, max(0.35, dist_goal / self.speed_px_per_s * 0.85))
                    else:
                        cruise_s = 0.50
                elif abs(turn_deg) > 65.0:
                    cruise_s = min(1.80, max(0.45, (dist_wp - 10.0) / self.speed_px_per_s * 0.78))
                elif abs(turn_deg) > 22.0:
                    cruise_s = min(3.20, max(0.45, (dist_wp - 12.0) / self.speed_px_per_s * 0.80))
                elif len(waypoints) == 1:
                    margin = 14.0 if arrival_mode == "island" else 6.0
                    cruise_s = min(8.50, max(0.45, (dist_wp - margin) / self.speed_px_per_s * 0.86))
                else:
                    cruise_s = min(6.00, max(0.45, (dist_wp - 6.0) / self.speed_px_per_s * 0.85))

                self.runtime.log(
                    f"[星海导航 #{it}] dist={dist_goal:.1f}px hdg={est_heading:.0f}°->tgt={target_bearing:.0f}° "
                    f"turn={turn_deg:+.0f}° W={cruise_s:.2f}s ({note})",
                    detail=True,
                )

                if arrival_mode == "point":
                    self.runtime.hold_key("forward", cruise_s)
                    self.runtime.sleep(0.15)
                else:
                    far_s = min(cruise_s, max(0.0, (dist_goal - 48.0) / self.speed_px_per_s))
                    if far_s >= 0.35:
                        self.runtime.hold_key("forward", far_s)
                        self.runtime.sleep(0.10)
                    remaining = cruise_s - far_s
                    while remaining > 0.01 and not self.runtime.stopped:
                        dt = min(0.50, remaining)
                        self.runtime.hold_key("forward", dt)
                        self.runtime.sleep(0.12)
                        remaining -= dt
                        if dist_goal - far_s * self.speed_px_per_s <= 52.0:
                            cap_chk = self.runtime.capture()
                            if self._has_landing_prompt(cap_chk):
                                steps.append(PilotStepLog(it, (boat.x, boat.y), target_xy, active_wp, dist_goal, target_bearing, est_heading, cruise_s - remaining, True, "arrived"))
                                return PilotResult(True, f"已到达 {target_label} 并检测到「停船登陆」(未登岛)", code, target_label, it, dist_goal, True, tuple(steps))

                prev_cruise_s = cruise_s
                prev_turn_deg = turn_deg
                prev_turn_dur = turn_dur
                prev_est_heading = est_heading
                steps.append(PilotStepLog(it, (boat.x, boat.y), target_xy, active_wp, dist_goal, target_bearing, est_heading, cruise_s, False, note))

            return PilotResult(False, f"达到最大迭代次数 ({max_iters}) 仍未到达 {target_label}", code, target_label, max_iters, last_dist, False, tuple(steps))
        finally:
            try:
                self._ensure_map_closed()
            except Exception:
                pass

    def navigate_to_island(
        self,
        region_code: str,
        island_name: str,
        *,
        allow_teleport: bool = True,
        max_iters: int = 12,
        timeout_s: float = 95.0,
        arrival_radius_px: float = 24.0,
    ) -> PilotResult:
        """Navigate to a named handbook island in ``region_code`` without pressing F."""
        code = region_code.strip().upper()
        cap_map = self._ensure_map_open()
        _, obs_map = self._observe(cap_map)
        if obs_map.region_code != code:
            if not allow_teleport:
                self._ensure_map_closed()
                return PilotResult(
                    False,
                    f"当前不在区域 {code} ({obs_map.region_code}) 且禁止传送",
                    code,
                    island_name,
                    0,
                    None,
                    False,
                    (),
                )
            cap_map = self._switch_and_teleport(code)

        target_xy = self._confirm_target_pin(cap_map, code, island_name)
        return self.navigate_to_point(
            code,
            target_xy,
            target_label=island_name,
            allow_teleport=False,
            arrival_mode="island",
            max_iters=max_iters,
            timeout_s=timeout_s,
            arrival_radius_px=arrival_radius_px,
            pre_opened_map=cap_map,
        )

    def explore_unknowns(
        self,
        region_code: str,
        *,
        max_targets: int = 2,
        max_iters_per_target: int = 12,
        timeout_s: float = 180.0,
    ) -> list[PilotResult]:
        """Visit up to ``max_targets`` visible `?` islands sequentially without teleporting or landing."""
        code = region_code.strip().upper()
        started = self._clock()
        visited: list[tuple[int, int]] = []
        results: list[PilotResult] = []

        cap_map = self._ensure_map_open()
        _, obs_map = self._observe(cap_map)
        if obs_map.region_code != code:
            cap_map = self._switch_and_teleport(code)

        for leg_idx in range(1, max_targets + 1):
            remaining_s = timeout_s - (self._clock() - started)
            if self.runtime.stopped or remaining_s < 15.0:
                break
            if leg_idx > 1:
                cap_map = self._ensure_map_open()

            boat = locate_boat_on_map(cap_map)
            if boat is None:
                break

            _m = extract_region_mask(cap_map)
            mask = _m if _m is not None else self._region_mask_cache.get(code)
            if mask is not None:
                self._region_mask_cache[code] = mask

            unknowns = detect_unknown_islands(cap_map, region_mask=mask)
            candidates = [
                u
                for u in unknowns
                if all(math.hypot(u.x - vx, u.y - vy) > 38.0 for vx, vy in visited)
                and (leg_idx == 1 or math.hypot(u.x - boat.x, u.y - boat.y) > 26.0)
            ]
            if not candidates:
                break
            candidates.sort(key=lambda u: math.hypot(u.x - boat.x, u.y - boat.y))
            cand = candidates[0]
            res = self.navigate_to_point(
                code,
                (cand.x, cand.y),
                target_label=f"未知问号#{leg_idx}",
                allow_teleport=False,
                arrival_mode="island",
                max_iters=max_iters_per_target,
                timeout_s=remaining_s,
                pre_opened_map=cap_map,
            )
            visited.append((cand.x, cand.y))
            results.append(res)
            if not res.success:
                break

        return results
