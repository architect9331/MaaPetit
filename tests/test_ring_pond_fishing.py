"""Offline checks for the asphalt ring-pond patrol mode."""
from __future__ import annotations

import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

import cv2
import numpy as np

from maapetit.agent.action import inland_lake_fishing as ilf
from maapetit.agent.action.inland_lake_fishing import run_inland_lake_fishing
from maapetit.agent.coastal_vision import AimResult
from maapetit.agent.fishing_stats import FishingSessionTracker

from .test_inland_lake_fishing import (
    _DummyCoastalVision,
    _DummyDialogueDetector,
    _DummyFishingVision,
    _DummyFoodVision,
    _DummyNetworkGuard,
)
from .test_tree_chopping import _VirtualTileWorld

ROOT = Path(__file__).resolve().parents[1]


def _grass_frame() -> np.ndarray:
    return np.full((720, 1280, 3), (26, 74, 46), dtype=np.uint8)


def _asphalt_rect(img: np.ndarray, x0: int, y0: int, x1: int, y1: int) -> None:
    """Draw a dusk 「城市柏油路」 strip matching the path-vision colour bands."""
    curb = (68, 56, 69)
    core = (67, 48, 62)
    cv2.rectangle(img, (x0, y0), (x1, y1), curb, thickness=-1)
    cv2.rectangle(img, (x0 + 16, y0 + 16), (x1 - 16, y1 - 16), core, thickness=-1)


def _ring_road_frame() -> np.ndarray:
    """Closed 100 px-wide rectangular asphalt ring with the player standing on its left leg."""
    frame = _grass_frame()
    _asphalt_rect(frame, 590, 40, 1220, 650)
    cv2.rectangle(frame, (690, 140), (1120, 550), (26, 74, 46), thickness=-1)
    # Small grass decoration on the central island confirms only the road is used for steering.
    cv2.circle(frame, (1000, 300), 20, (50, 120, 70), -1)
    return frame


def _corner_road_frame() -> np.ndarray:
    """Asphalt stem ahead of the player that turns 90 degrees to the right."""
    frame = _grass_frame()
    _asphalt_rect(frame, 590, 300, 690, 650)
    _asphalt_rect(frame, 590, 300, 1220, 400)
    return frame


class RingPondWiringTests(unittest.TestCase):
    def test_task_preset_options_and_i18n_wiring(self) -> None:
        fishing_cfg = json.loads((ROOT / "tasks" / "Fishing.json").read_text(encoding="utf-8"))
        presets = json.loads((ROOT / "tasks" / "Presets.json").read_text(encoding="utf-8"))
        zh_i18n = json.loads((ROOT / "resource" / "i18n" / "zh_cn.json").read_text(encoding="utf-8"))
        en_i18n = json.loads((ROOT / "resource" / "i18n" / "en_us.json").read_text(encoding="utf-8"))

        tasks_by_name = {t["name"]: t for t in fishing_cfg["task"]}
        self.assertIn("fishing_ring_pond", tasks_by_name)
        task = tasks_by_name["fishing_ring_pond"]
        self.assertEqual(task["entry"], "MaaPetit_InlandLakeFishing")
        override = task["pipeline_override"]["MaaPetit_InlandLakeFishing"]["custom_action_param"]
        self.assertEqual(override, {"route_surface": "asphalt", "path_tile": "urban_asphalt"})
        # The original white-line preset must keep its default renderer.
        old = tasks_by_name["fishing_inland_lake"]
        self.assertNotIn("pipeline_override", old)
        self.assertEqual(old["entry"], "MaaPetit_InlandLakeFishing")
        self.assertIn("InlandLakeFishing_PathTile", task["option"])
        self.assertIn("InlandLakeFishing_TargetQuality", task["option"])
        # Interval notification progress scopes are keyed by task name in the client; the
        # ring task records into the Pond statistics mode, so it intentionally omits that option.
        self.assertNotIn("InlandLakeFishing_IntervalNotify", task["option"])
        self.assertNotIn("InlandLakeFishing_PathTile", old["option"])

        presets_by_name = {p["name"]: p for p in presets["preset"]}
        self.assertIn("RingPondFishing", presets_by_name)
        ring_preset = presets_by_name["RingPondFishing"]
        enabled_tasks = [t["name"] for t in ring_preset["task"] if t.get("enabled")]
        self.assertEqual(enabled_tasks, ["fishing_ring_pond"])

        select_opt = fishing_cfg["option"]["InlandLakeFishing_PathTile"]
        self.assertEqual(select_opt["default_case"], "urban_asphalt")
        cases = {c["name"]: c for c in select_opt["cases"]}
        self.assertEqual(
            list(cases),
            ["urban_asphalt", "retro_street", "multi_road", "square_stone", "fan_stone", "custom"],
        )
        for name in ("urban_asphalt", "retro_street", "multi_road", "square_stone", "fan_stone"):
            override_name = cases[name]["pipeline_override"]["MaaPetit_InlandLakeFishing"]["custom_action_param"]
            self.assertEqual(override_name, {"path_tile": name})
        self.assertEqual(cases["custom"]["option"], ["InlandLakeFishing_PathTileCustomHsv"])
        hsv_opt = fishing_cfg["option"]["InlandLakeFishing_PathTileCustomHsv"]
        self.assertEqual(hsv_opt["type"], "input")
        self.assertEqual(
            hsv_opt["pipeline_override"]["MaaPetit_InlandLakeFishing"]["custom_action_param"]["custom_path_hsv"],
            "{hsv}",
        )
        self.assertTrue(hsv_opt["inputs"][0]["verify"])

        refs = [
            task["label"],
            task["description"],
            ring_preset["label"],
            ring_preset["description"],
            select_opt["label"],
            select_opt["description"],
            hsv_opt["label"],
            hsv_opt["description"],
            hsv_opt["inputs"][0]["label"],
            hsv_opt["inputs"][0]["pattern_msg"],
        ]
        refs.extend(case["label"] for case in select_opt["cases"])
        for ref in refs:
            self.assertTrue(ref.startswith("$"), ref)
            key = ref[1:]
            self.assertIn(key, zh_i18n)
            self.assertIn(key, en_i18n)

    def test_route_surface_normalization_and_preset_builder(self) -> None:
        self.assertEqual(ilf._normalize_route_surface("asphalt"), "asphalt")
        self.assertEqual(ilf._normalize_route_surface("ring_asphalt"), "asphalt")
        self.assertEqual(ilf._normalize_route_surface("white_line"), "white_line")
        self.assertEqual(ilf._normalize_route_surface(None), "white_line")
        self.assertEqual(ilf._normalize_route_surface("something_else"), "white_line")

        asphalt = ilf._build_asphalt_route_preset({"path_tile": "urban_asphalt"})
        self.assertEqual([s.name for s in asphalt.path_styles], ["urban_asphalt"])
        stone = ilf._build_asphalt_route_preset({"path_tile": "square_stone"})
        self.assertEqual([s.name for s in stone.path_styles], ["square_stone"])
        mixed = ilf._build_asphalt_route_preset({"path_tile": "multi_road"})
        self.assertEqual([s.name for s in mixed.path_styles], ["urban_asphalt", "retro_street"])
        custom = ilf._build_asphalt_route_preset({"path_tile": "custom", "custom_path_hsv": "0-179, 0-80, 30-180"})
        self.assertEqual([s.name for s in custom.path_styles], ["custom"])


class AsphaltRingPlannerTests(unittest.TestCase):
    def test_planner_follows_closed_asphalt_ring_without_white_line(self) -> None:
        frame = _ring_road_frame()
        preset = ilf._build_asphalt_route_preset({"path_tile": "urban_asphalt"})
        planner = ilf._AsphaltRoutePlanner(preset)

        plan = planner.plan(frame)

        self.assertTrue(plan.found)
        self.assertFalse(plan.at_dead_end)
        self.assertLess(abs(plan.bearing_deg), 12.0)
        self.assertGreater(plan.reach_px, 500.0)
        self.assertAlmostEqual(plan.target_xy[0], 640.0, delta=60.0)
        self.assertLess(plan.target_xy[1], 450.0)
        self.assertIsNotNone(planner.calibration)
        self.assertEqual(planner.calibration.style_name, "urban_asphalt")

        # Walking around the ring keeps finding the continuing asphalt ribbon, never a dead end.
        for _ in range(4):
            next_plan = planner.plan(frame)
            self.assertTrue(next_plan.found)
            self.assertFalse(next_plan.at_dead_end)

    def test_planner_steers_right_at_asphalt_corner(self) -> None:
        frame = _corner_road_frame()
        planner = ilf._AsphaltRoutePlanner(ilf._build_asphalt_route_preset({"path_tile": "urban_asphalt"}))

        plan = planner.plan(frame)

        self.assertTrue(plan.found)
        self.assertFalse(plan.at_dead_end)
        self.assertGreater(plan.bearing_deg, 25.0)
        self.assertGreater(plan.target_xy[0], 700.0)

    def test_asphalt_run_surface_reports_dedicated_no_start_message(self) -> None:
        cells = {(0, y): "path" for y in range(0, -4, -1)}
        world = _VirtualTileWorld(
            cells,
            start_xy=(0.0, 0.0),
            axe_equipped=True,
            enable_camera_yaw=True,
            camera_yaw_deg=0.0,
            route_style="line",
        )

        def _rot_cam(_ctrl, dx: int, dy: int = 0, **_kw):
            del dy
            if dx != 0:
                world.camera_yaw_deg += float(dx) / 17.2
            return True

        tmpdir = tempfile.mkdtemp(prefix="ring-pond-")
        self.addCleanup(shutil.rmtree, tmpdir, True)
        tracker = FishingSessionTracker(
            "inland_lake", record_harvest=True, root=Path(tmpdir), min_flush_interval_s=999.0
        )
        with (
            patch("maapetit.agent.navigation.controller.relative_camera", side_effect=_rot_cam),
            patch("maapetit.agent.action.inland_lake_fishing.relative_camera", side_effect=_rot_cam),
            patch("maapetit.agent.action.inland_lake_fishing.ensure_fishing_rod_equipped", return_value=True),
            patch("maapetit.agent.action.inland_lake_fishing.aim_and_cast_reticle", side_effect=lambda *a, **k: AimResult("cancelled", None)),
        ):
            result = run_inland_lake_fishing(
                world,
                world,
                {"route_surface": "asphalt", "route_end_mode": "stop", "align_camera": False},
                fishing_vision=_DummyFishingVision(),
                coastal_vision=_DummyCoastalVision(),
                food_vision=_DummyFoodVision(),
                dialogue_detector=_DummyDialogueDetector(),
                network_guard=_DummyNetworkGuard(),
                fish_detector_fn=lambda _frame: [],
                stats_tracker=tracker,
            )

        self.assertFalse(result.succeeded)
        self.assertEqual(result.stop_reason, "no_start_line")
        self.assertTrue(any("柏油环路" in line for line in world.logs), world.logs)


if __name__ == "__main__":
    unittest.main()
