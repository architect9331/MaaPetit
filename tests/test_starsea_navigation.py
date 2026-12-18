from __future__ import annotations

from dataclasses import dataclass
import math
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from maapetit.agent.navigation import starsea_vision
from maapetit.agent.navigation.starsea_map import (
    extract_region_mask,
    load_qmark_template,
    plan_sea_path,
)
from maapetit.agent.navigation.starsea_nav import (
    StarseaAction,
    StarseaNavigator,
    StarseaPhase,
    StarseaTarget,
)
from maapetit.agent.navigation.starsea_pilot import (
    StarseaPilot,
    bearing_between,
    locate_boat_on_map,
    predict_island_map_xy,
    wrap_angle_deg,
)
from maapetit.agent.navigation.starsea_vision import (
    STARSEA_ROIS,
    StarseaObservation,
    StarseaScene,
    _parse_progress,
    empty_frame,
    normalize_island_name,
    observe_runtime,
    observe_starsea,
    resolve_roi,
)

# Synthetic, non-private region labels. The recognizer must extract the code
# with its regex rather than depending on any literal island/player token.
REGION_H84 = "示例H84区"
REGION_H83 = "示例H83区"


@dataclass
class Hit:
    text: str
    box: tuple[int, int, int, int] = (0, 0, 1, 1)
    score: float = 1.0


class FakeOcr:
    """ROI-aware OCR double that also works after ROI scaling."""

    def __init__(
        self,
        *,
        region: str = "",
        collect: str = "",
        prompt: str = "",
        header: str = "",
        island: str = "",
        action: str = "",
        error: bool = False,
        vertical_scale: float = 1.0,
    ) -> None:
        self.values = {
            "region": region,
            "collect": collect,
            "prompt": prompt,
            "map_header": header,
            "island_name": island,
            "map_action": action,
        }
        self.error = error
        self.vertical_scale = vertical_scale
        self.calls: list[tuple[int, int, int, int]] = []

    def __call__(self, frame, roi):
        self.calls.append(roi)
        x, y, w, h = roi
        assert 0 <= x < frame.shape[1] and 0 <= y < frame.shape[0]
        assert x + w <= frame.shape[1] and y + h <= frame.shape[0]
        if self.error:
            raise RuntimeError("ocr backend down")
        height, width = frame.shape[:2]
        cx, cy = x + w / 2, y + h / 2
        best_name = ""
        best_dist = float("inf")
        for name in STARSEA_ROIS:
            ex, ey, ew, eh = resolve_roi(
                name, width, height, vertical_scale=self.vertical_scale
            )
            dist = ((cx - (ex + ew / 2)) ** 2 + (cy - (ey + eh / 2)) ** 2) ** 0.5
            if dist < best_dist:
                best_name, best_dist = name, dist
        assert best_dist <= 1.0, f"unexpected ROI {roi} nearest {best_name} d={best_dist}"
        value = self.values[best_name]
        return [Hit(value)] if value else []


def _observe(**kwargs):
    return observe_starsea(empty_frame(), FakeOcr(**kwargs))


class TestStarseaVision:
    @pytest.mark.parametrize("island", ["雪泉屿", "海滩屿"])
    def test_video_map_header_button_and_selected_island(self, island: str) -> None:
        obs = _observe(header="星海地图", island=island, action="传送到这里")
        assert obs.scene is StarseaScene.STARSEA_MAP
        assert obs.island_name == island
        assert obs.travel_prompt is True
        assert obs.prompt_text == "传送到这里"

    @pytest.mark.parametrize(("region", "code"), [(REGION_H84, "H84"), (REGION_H83, "H83")])
    def test_region_hud_and_collect_progress_identify_sailing(
        self, region: str, code: str
    ) -> None:
        obs = _observe(region=region, collect="旅行漂流星收集4/14")
        assert obs.scene is StarseaScene.STARSEA_SAILING
        assert obs.region_code == code
        assert obs.collect_progress == (4, 14)

    def test_region_code_alone_is_not_a_scene_or_arrival_evidence(self) -> None:
        obs = _observe(region=REGION_H84)
        assert obs.scene is StarseaScene.UNKNOWN
        assert obs.region_code == "H84"

    def test_landing_prompt_is_distinct_state(self) -> None:
        obs = _observe(prompt="F 停船登陆")
        assert obs.scene is StarseaScene.STARSEA_LANDING
        assert obs.landing_prompt is True
        assert obs.travel_prompt is False

    def test_no_old_guessed_map_or_travel_words(self) -> None:
        assert _observe(header="星海星 区域负荷").scene is StarseaScene.UNKNOWN
        assert _observe(prompt="出行准备 准备前往其他区域").scene is StarseaScene.UNKNOWN

    def test_map_header_alone_identifies_map_without_inventing_island(self) -> None:
        obs = _observe(header="星海地图")
        assert obs.scene is StarseaScene.STARSEA_MAP
        assert obs.island_name is None
        assert obs.travel_prompt is False

    def test_ocr_error_and_invalid_frame_are_safe(self) -> None:
        failed = _observe(error=True)
        assert failed.scene is StarseaScene.UNKNOWN
        assert failed.ocr_available is False
        invalid_ocr = FakeOcr()
        invalid = observe_starsea(np.zeros((720, 1280), dtype=np.uint8), invalid_ocr)
        assert invalid.scene is StarseaScene.UNKNOWN
        assert invalid_ocr.calls == []

    def test_scaled_rois_and_runtime_adapter(self) -> None:
        ocr = FakeOcr(region=REGION_H84, collect="4/14")
        obs = observe_starsea(empty_frame(width=1152), ocr)
        assert obs.scene is StarseaScene.STARSEA_SAILING
        assert len(ocr.calls) == 4
        frame = empty_frame()
        runtime = SimpleNamespace(
            capture=lambda: frame,
            ocr=lambda *, roi, frame=None: ocr(frame, roi),
            capture_vertical_scale=1.0,
        )
        assert observe_runtime(runtime).scene is StarseaScene.STARSEA_SAILING
        assert len(ocr.calls) == 8

        map_ocr = FakeOcr(header="星海地图", island="雪泉屿", action="传送到这里")
        map_obs = observe_starsea(empty_frame(), map_ocr)
        assert map_obs.scene is StarseaScene.STARSEA_MAP
        assert len(map_ocr.calls) == 6

        ocr_16_10 = FakeOcr(region=REGION_H84, collect="4/14", vertical_scale=0.9)
        runtime_16_10 = SimpleNamespace(
            capture=lambda: frame,
            ocr=lambda *, roi, frame=None: ocr_16_10(frame, roi),
            capture_vertical_scale=0.9,
        )
        obs_16_10 = observe_runtime(runtime_16_10)
        assert obs_16_10.scene is StarseaScene.STARSEA_SAILING
        assert len(ocr_16_10.calls) == 4
        assert ocr_16_10.calls[0] == resolve_roi("region", 1280, 720, vertical_scale=0.9)
        assert ocr_16_10.calls[0] != resolve_roi("region", 1280, 720, vertical_scale=1.0)
        assert ocr_16_10.calls[2] == resolve_roi("prompt", 1280, 720, vertical_scale=0.9)
        assert ocr_16_10.calls[2] != resolve_roi("prompt", 1280, 720, vertical_scale=1.0)

    @pytest.mark.parametrize(
        ("raw_island", "expected_island"),
        [
            ("邂逅·虫鸣野趣之屿", "邂逅·虫鸣野趣之屿"),
            ("邂逅.虫鸣野趣之屿", "邂逅·虫鸣野趣之屿"),
        ],
    )
    def test_encounter_island_and_seasonal_region_parsing(
        self, raw_island: str, expected_island: str
    ) -> None:
        map_obs = _observe(header="星海地图", island=raw_island, action="传送到这里")
        assert map_obs.scene is StarseaScene.STARSEA_MAP
        assert map_obs.island_name == expected_island
        assert normalize_island_name(" 邂逅•虫鸣野趣之屿 ") == "邂逅·虫鸣野趣之屿"

        sailing_obs = _observe(region="沐雪季·禾夏H84区", collect="旅行漂流星收集4/14")
        assert sailing_obs.scene is StarseaScene.STARSEA_SAILING
        assert sailing_obs.region_code == "H84"
        assert sailing_obs.region_name == "沐雪季·禾夏"

    def test_parse_progress_rejects_invalid_and_repairs_leading_icon(self) -> None:
        assert _parse_progress("0/0") is None
        assert _parse_progress("14/12") is None
        assert _parse_progress("812/14") == (12, 14)

    def test_landing_confidence_exceeds_single_cue_unknown_and_exports_constant(self) -> None:
        landing_obs = _observe(prompt="F 停船登陆")
        single_cue_unknown = _observe(region=REGION_H84)
        assert landing_obs.scene is StarseaScene.STARSEA_LANDING
        assert landing_obs.confidence >= 0.55
        assert single_cue_unknown.scene is StarseaScene.UNKNOWN
        assert single_cue_unknown.confidence == pytest.approx(0.45)
        assert landing_obs.confidence > single_cue_unknown.confidence
        assert "LANDING_PROMPT_WORDS" in starsea_vision.__all__

    def test_map_region_card_parses_region_from_panel_heading(self) -> None:
        obs = _observe(header="星海地图", island="沐雪季·禾夏H84区", action="传送到这里")
        assert obs.scene is StarseaScene.STARSEA_MAP
        assert obs.region_code == "H84"
        assert obs.region_name == "沐雪季·禾夏"
        assert obs.island_name is None
        assert obs.travel_prompt is True


def _observation(
    scene,
    *,
    region_code=None,
    collect_progress=(1, 14),
    travel_prompt=False,
    landing_prompt=False,
    island_name=None,
):
    return StarseaObservation(
        scene=scene,
        region_code=region_code,
        collect_progress=collect_progress,
        travel_prompt=travel_prompt,
        landing_prompt=landing_prompt,
        island_name=island_name,
        confidence=1.0,
    )


class TestStarseaNavigator:
    def test_target_normalization(self):
        target = StarseaTarget(" h 8 4 ", island_name=" 雪泉屿 ")
        assert target.region_code == "H84"
        assert target.display_name == "雪泉屿 H84"
        with pytest.raises(ValueError):
            StarseaTarget("雪泉屿")

    def test_target_region_is_center_phase_not_island_arrival(self):
        nav = StarseaNavigator(StarseaTarget("H84", "雪泉屿"), confirm_frames=1)
        result = nav.step(_observation(StarseaScene.STARSEA_SAILING, region_code="H84"))
        assert result.action is StarseaAction.SAIL_TO_ISLAND
        assert result.phase is StarseaPhase.REGION_CENTER
        assert "继续航行" in result.reason

    def test_other_region_hud_never_reports_arrival(self):
        nav = StarseaNavigator(StarseaTarget("H84"), confirm_frames=1)
        result = nav.step(_observation(StarseaScene.STARSEA_SAILING, region_code="H83"))
        assert result.action is StarseaAction.OPEN_MAP
        assert result.phase is StarseaPhase.SAILING
        assert nav.phase is result.phase

    def test_landing_prompt_is_separate_and_not_claimed_as_landed(self):
        nav = StarseaNavigator(StarseaTarget("H84", "雪泉屿"), confirm_frames=1)
        result = nav.step(
            _observation(
                StarseaScene.STARSEA_LANDING, region_code="H84", landing_prompt=True
            )
        )
        assert result.action is StarseaAction.LANDING_READY
        assert result.phase is StarseaPhase.LANDING_READY
        assert "不宣称已经登陆" in result.reason

    def test_stall_timeout_uses_elapsed_seconds_not_step_count(self):
        now = [100.0]
        nav = StarseaNavigator(
            StarseaTarget("H84"),
            confirm_frames=1,
            stall_timeout_seconds=5.0,
            clock=lambda: now[0],
        )
        sailing = _observation(StarseaScene.STARSEA_SAILING, region_code="H83")
        for _ in range(100):
            assert nav.step(sailing).action is StarseaAction.OPEN_MAP
        assert nav.step(sailing).stalled_seconds == 0
        now[0] += 4.9
        assert nav.step(sailing).action is StarseaAction.OPEN_MAP
        now[0] += 0.1
        blocked = nav.step(sailing)
        assert blocked.action is StarseaAction.BLOCKED
        assert blocked.stalled_seconds == pytest.approx(5.0)

    def test_unknown_resets_elapsed_stall(self):
        now = [0.0]
        nav = StarseaNavigator(
            StarseaTarget("H84"),
            confirm_frames=1,
            unknown_reset_frames=2,
            stall_timeout_seconds=2.0,
            clock=lambda: now[0],
        )
        sailing = _observation(StarseaScene.STARSEA_SAILING, region_code="H83")
        assert nav.step(sailing).action is StarseaAction.OPEN_MAP
        now[0] += 1.5
        noisy = nav.step(_observation(StarseaScene.UNKNOWN))
        assert noisy.action is StarseaAction.OBSERVE
        assert noisy.phase is StarseaPhase.SAILING
        assert noisy.stalled_seconds == pytest.approx(1.5)
        now[0] += 0.5
        blocked = nav.step(sailing)
        assert blocked.action is StarseaAction.BLOCKED
        assert blocked.stalled_seconds == pytest.approx(2.0)

        now[0] = 0.0
        nav_reset = StarseaNavigator(
            StarseaTarget("H84"),
            confirm_frames=1,
            unknown_reset_frames=2,
            stall_timeout_seconds=2.0,
            clock=lambda: now[0],
        )
        assert nav_reset.step(sailing).action is StarseaAction.OPEN_MAP
        now[0] += 1.5
        assert nav_reset.step(_observation(StarseaScene.UNKNOWN)).phase is StarseaPhase.SAILING
        reset_decision = nav_reset.step(_observation(StarseaScene.UNKNOWN))
        assert reset_decision.action is StarseaAction.OBSERVE
        assert reset_decision.phase is StarseaPhase.UNKNOWN
        assert reset_decision.stalled_seconds == 0.0
        assert nav_reset.phase is StarseaPhase.UNKNOWN
        assert nav_reset.step(sailing).action is StarseaAction.OPEN_MAP
        now[0] += 1.5
        assert nav_reset.step(sailing).action is StarseaAction.OPEN_MAP

    def test_map_recommends_two_stage_trip(self):
        nav = StarseaNavigator(StarseaTarget("H84", "雪泉屿"), confirm_frames=1)
        decision = nav.step(_observation(StarseaScene.STARSEA_MAP))
        assert decision.action is StarseaAction.SELECT_TARGET
        assert "月亮中央" in decision.reason and "航行到岛屿" in decision.reason

    def test_unknown_is_safe_observation(self):
        nav = StarseaNavigator(StarseaTarget("H84", "雪泉屿"), confirm_frames=1)
        decision = nav.step(_observation(StarseaScene.UNKNOWN))
        assert decision.action is StarseaAction.OBSERVE
        assert decision.phase is StarseaPhase.UNKNOWN
        assert "证据不足" in decision.reason

    def test_scene_confirmation_debounces_single_frame(self):
        nav = StarseaNavigator(StarseaTarget("H84", "雪泉屿"), confirm_frames=2)
        first = nav.step(_observation(StarseaScene.STARSEA_MAP))
        second = nav.step(_observation(StarseaScene.STARSEA_MAP))
        assert first.action is StarseaAction.OBSERVE
        assert first.phase is StarseaPhase.UNKNOWN
        assert second.action is StarseaAction.SELECT_TARGET
        assert second.phase is StarseaPhase.MAP_OPEN

    def test_map_region_selection_and_island_preview_behavior(self):
        nav = StarseaNavigator(StarseaTarget("H84", "雪泉屿"), confirm_frames=1)
        wrong_region = nav.step(
            _observation(
                StarseaScene.STARSEA_MAP,
                region_code="H83",
                travel_prompt=True,
            )
        )
        assert wrong_region.action is StarseaAction.SELECT_TARGET
        assert wrong_region.phase is StarseaPhase.MAP_OPEN

        unconfirmed_region = nav.step(
            _observation(
                StarseaScene.STARSEA_MAP,
                region_code=None,
                travel_prompt=True,
            )
        )
        assert unconfirmed_region.action is StarseaAction.SELECT_TARGET
        assert unconfirmed_region.phase is StarseaPhase.MAP_OPEN

        preview_island = nav.step(
            _observation(
                StarseaScene.STARSEA_MAP,
                island_name="雪泉屿",
                travel_prompt=False,
            )
        )
        assert preview_island.action is StarseaAction.SELECT_TARGET
        assert preview_island.phase is StarseaPhase.MAP_OPEN
        assert "预览岛屿" in preview_island.reason

        right_region = nav.step(
            _observation(
                StarseaScene.STARSEA_MAP,
                region_code="H84",
                travel_prompt=True,
            )
        )
        assert right_region.action is StarseaAction.TELEPORT_TO_REGION_CENTER
        assert right_region.phase is StarseaPhase.MAP_OPEN

    def test_sailing_to_landing_respects_confirm_frames_debounce(self):
        nav = StarseaNavigator(StarseaTarget("H84", "雪泉屿"), confirm_frames=2)
        sailing = _observation(StarseaScene.STARSEA_SAILING, region_code="H84")
        assert nav.step(sailing).action is StarseaAction.OBSERVE
        assert nav.step(sailing).action is StarseaAction.SAIL_TO_ISLAND

        landing = _observation(
            StarseaScene.STARSEA_LANDING, region_code="H84", landing_prompt=True
        )
        frame1 = nav.step(landing)
        assert frame1.action is StarseaAction.OBSERVE
        assert frame1.phase is StarseaPhase.REGION_CENTER
        frame2 = nav.step(landing)
        assert frame2.action is StarseaAction.LANDING_READY
        assert frame2.phase is StarseaPhase.LANDING_READY

    def test_landing_in_wrong_region_returns_observe(self):
        nav = StarseaNavigator(StarseaTarget("H84", "雪泉屿"), confirm_frames=1)
        decision = nav.step(
            _observation(
                StarseaScene.STARSEA_LANDING, region_code="H83", landing_prompt=True
            )
        )
        assert decision.action is StarseaAction.OBSERVE
        assert decision.phase is StarseaPhase.SAILING
        assert nav.phase is decision.phase

    def test_mid_transition_frame_does_not_advance_stall_timer(self):
        now = [10.0]
        nav = StarseaNavigator(
            StarseaTarget("H84"),
            confirm_frames=2,
            stall_timeout_seconds=5.0,
            clock=lambda: now[0],
        )
        sailing = _observation(StarseaScene.STARSEA_SAILING, region_code="H83")
        assert nav.step(sailing).action is StarseaAction.OBSERVE
        assert nav.step(sailing).action is StarseaAction.OPEN_MAP

        now[0] = 14.0
        transition = nav.step(_observation(StarseaScene.STARSEA_MAP))
        assert transition.action is StarseaAction.OBSERVE
        assert transition.phase is StarseaPhase.SAILING

        now[0] = 14.5
        resumed = nav.step(sailing)
        assert resumed.action is StarseaAction.OPEN_MAP
        assert resumed.stalled_seconds == pytest.approx(4.5)

        now[0] = 16.0
        transition_past_timeout = nav.step(_observation(StarseaScene.STARSEA_MAP))
        assert transition_past_timeout.action is StarseaAction.OBSERVE
        assert transition_past_timeout.phase is StarseaPhase.SAILING

        blocked = nav.step(sailing)
        assert blocked.action is StarseaAction.BLOCKED
        assert blocked.stalled_seconds == pytest.approx(6.0)


def _draw_teardrop(canvas: np.ndarray, cx: float, cy: float, heading_deg: float, bgr: tuple[int, int, int]) -> None:
    rad = math.radians(heading_deg)
    fwd = np.array([math.sin(rad), -math.cos(rad)], dtype=np.float32)
    right = np.array([math.cos(rad), math.sin(rad)], dtype=np.float32)
    center = np.array([cx, cy], dtype=np.float32)
    tail = center - fwd * 5.0
    cv2.circle(canvas, (int(round(tail[0])), int(round(tail[1]))), 10, bgr, thickness=-1)
    tip = center + fwd * 20.0
    left_pt = tail - right * 9.0
    right_pt = tail + right * 9.0
    poly = np.array([tip, left_pt, right_pt], dtype=np.int32)
    cv2.fillConvexPoly(canvas, poly, bgr)


class _FakePilotRuntime:
    """Deterministic 2D Star-Sea simulator for closed-loop StarseaPilot tests."""

    def __init__(
        self,
        *,
        start_xy: tuple[float, float] = (595.0, 283.0),
        heading_deg: float = 90.0,
        island_xy: tuple[float, float] | None = None,
        region_label: str = "塔法T31区",
    ) -> None:
        self.boat_xy = [float(start_xy[0]), float(start_xy[1])]
        self.heading_deg = float(heading_deg)
        self.island_xy = island_xy
        self.region_label = region_label
        self.map_open = False
        self.stopped = False
        self.capture_vertical_scale = 1.0
        self.now = 0.0
        self.held_keys: list[tuple[str, float]] = []

    def sleep(self, seconds: float) -> None:
        self.now += max(0.0, seconds)

    def log(self, _text: str, *, detail: bool = False) -> None:
        pass

    def click(self, _x: int, _y: int, *, post_delay: float = 0.45) -> bool:
        self.now += post_delay
        return True

    def hold_key(self, target: str, seconds: float) -> bool:
        self.held_keys.append((target, seconds))
        if target == "map":
            self.map_open = True
        elif target == "menu":
            self.map_open = False
        elif target == "right":
            self.heading_deg = (self.heading_deg + seconds * 71.0) % 360.0
        elif target == "left":
            self.heading_deg = (self.heading_deg - seconds * 71.0) % 360.0
        elif target == "forward":
            rad = math.radians(self.heading_deg)
            self.boat_xy[0] += math.sin(rad) * seconds * 10.0
            self.boat_xy[1] -= math.cos(rad) * seconds * 10.0
        elif target == "backward":
            rad = math.radians(self.heading_deg)
            self.boat_xy[0] -= math.sin(rad) * seconds * 6.0
            self.boat_xy[1] += math.cos(rad) * seconds * 6.0
        return True

    def capture(self) -> np.ndarray:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        if self.map_open:
            # Draw glowing cyan-blue region coastline around playable sea
            cv2.rectangle(frame, (380, 140), (820, 500), (235, 165, 45), thickness=6)
            _draw_teardrop(frame, self.boat_xy[0], self.boat_xy[1], self.heading_deg, (15, 58, 120))
        return frame

    def ocr(self, *, roi=(0, 0, 0, 0), frame=None):
        rx, ry, _, _ = roi
        if rx == 55 and ry == 16 and self.map_open:
            return [Hit("星海地图")]
        if rx == 55 and ry == 10:
            return [Hit("星海地图" if self.map_open else self.region_label)]
        if rx == 950 and ry == 122 and self.map_open:
            return [Hit(self.region_label)]
        if rx == 965 and ry == 505 and self.map_open:
            return [Hit("传送到这里")]
        if rx == 840 and ry == 400 and (not self.map_open) and self.island_xy is not None:
            dist = math.hypot(self.boat_xy[0] - self.island_xy[0], self.boat_xy[1] - self.island_xy[1])
            if dist <= 20.0:
                return [Hit("停船登陆")]
        return []


class TestStarseaMapAndPilot:
    def test_map_geometry_astar_and_fog_boat_detection(self):
        assert wrap_angle_deg(190.0) == pytest.approx(-170.0)
        assert wrap_angle_deg(-190.0) == pytest.approx(170.0)
        assert bearing_between((100.0, 100.0), (100.0, 50.0)) == pytest.approx(0.0)
        assert bearing_between((100.0, 100.0), (150.0, 100.0)) == pytest.approx(90.0)

        tmpl = load_qmark_template()
        assert tmpl.shape == (28, 28)

        # Synthetic glowing blue border + fog-dimmed orange teardrop
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        cv2.rectangle(frame, (380, 140), (820, 500), (235, 165, 45), thickness=6)
        _draw_teardrop(frame, 640.0, 320.0, 0.0, (15, 58, 120))

        mask = extract_region_mask(frame)
        assert mask is not None
        assert mask[320, 640] > 0

        pose = locate_boat_on_map(frame)
        assert pose is not None
        assert pose.x == pytest.approx(640.0, abs=4.0)
        assert pose.y == pytest.approx(320.0, abs=6.0)
        assert min(pose.heading_deg, 360.0 - pose.heading_deg) < 12.0

        # Concave U-shaped mask forces A* detour around peninsula + obstacle
        concave = np.zeros((720, 1280), dtype=np.uint8)
        cv2.rectangle(concave, (400, 200), (800, 500), 255, thickness=-1)
        cv2.rectangle(concave, (560, 190), (640, 360), 0, thickness=-1)
        obs = (600.0, 420.0)
        wps = plan_sea_path((460.0, 260.0), (740.0, 260.0), concave, obstacles=[obs])
        assert wps[-1] == (740, 260)
        assert len(wps) >= 2
        for wx, wy in wps:
            assert concave[wy, wx] > 0
            assert math.hypot(wx - obs[0], wy - obs[1]) > 10.0

        tx, ty = predict_island_map_xy("H83", "灰矿屿", (591.4, 423.9))
        assert 640 <= tx <= 685
        assert 385 <= ty <= 425

    def test_pilot_point_and_island_modes_and_no_interact_key(self):
        # 1. Pure coordinate navigation (moon -> arbitrary point)
        rt_pt = _FakePilotRuntime(start_xy=(595.0, 283.0), heading_deg=140.0)
        pilot_pt = StarseaPilot(rt_pt, clock=lambda: rt_pt.now)
        res_pt = pilot_pt.navigate_to_point(
            "T31",
            (695, 210),
            arrival_mode="point",
            allow_teleport=False,
            close_stop_px=15.0,
            max_iters=8,
        )
        assert res_pt.success is True
        assert res_pt.final_dist_px is not None and res_pt.final_dist_px <= 15.0
        assert res_pt.landing_prompt is False

        # 2. Island arrival mode (stops upon 停船登陆 without ever pressing interact)
        rt_isl = _FakePilotRuntime(start_xy=(695.0, 210.0), heading_deg=40.0, island_xy=(615.0, 187.0))
        pilot_isl = StarseaPilot(rt_isl, clock=lambda: rt_isl.now)
        res_isl = pilot_isl.navigate_to_point(
            "T31",
            (615, 187),
            arrival_mode="island",
            allow_teleport=False,
            max_iters=8,
        )
        assert res_isl.success is True
        assert res_isl.landing_prompt is True
        assert not any(k in ("interact", "F", "f") for k, _ in rt_pt.held_keys + rt_isl.held_keys)

        # 3. Stopped runtime aborts immediately
        rt_stop = _FakePilotRuntime()
        rt_stop.stopped = True
        pilot_stop = StarseaPilot(rt_stop, clock=lambda: rt_stop.now)
        res_stop = pilot_stop.navigate_to_point("T31", (695, 210), allow_teleport=False)
        assert res_stop.success is False
        assert "停止" in res_stop.reason

        # 4. Static check: starsea_pilot.py must NEVER send interact / F
        pilot_src = (
            Path(__file__).resolve().parents[1]
            / "src"
            / "maapetit"
            / "agent"
            / "navigation"
            / "starsea_pilot.py"
        ).read_text(encoding="utf-8")
        assert '"interact"' not in pilot_src
        assert "'interact'" not in pilot_src
        assert 'press_key("F"' not in pilot_src
        assert 'hold_key("F"' not in pilot_src
