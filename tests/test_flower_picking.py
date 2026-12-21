from __future__ import annotations

import contextlib
import json
import math
from pathlib import Path
import unittest
from unittest.mock import patch

from maapetit.agent.action.flower_picking import run_flower_picking_route
from maapetit.agent.daily.exploration_detectors import PICKUP_LABEL_PICK, PickupHit

from .test_tree_chopping import _VirtualTileWorld

ROOT = Path(__file__).resolve().parents[1]


def _straight(n: int = 8) -> dict[tuple[int, int], str]:
    return {(0, y): "path" for y in range(0, -n, -1)}


def _line_world(cells: dict[tuple[int, int], str], **kwargs) -> _VirtualTileWorld:
    kwargs.setdefault("enable_camera_yaw", True)
    return _VirtualTileWorld(cells, route_style="line", **kwargs)


@contextlib.contextmanager
def _patched_camera(world: _VirtualTileWorld):
    def _rot_cam(ctrl, dx: int, dy: int) -> bool:
        del ctrl, dy
        if dx != 0:
            world.camera_yaw_deg += float(dx) / 17.2
        return True

    hour = 23.0 if getattr(world, "lighting", "day") == "night" else 12.0
    with (
        patch("maapetit.agent.navigation.controller.relative_camera", side_effect=_rot_cam),
        patch("maapetit.agent.action.flower_picking.relative_camera", side_effect=_rot_cam),
        patch("maapetit.agent.action.flower_picking.game_hour_now", return_value=hour),
    ):
        yield


class _FlowerDetector:
    """Deterministic pickup prompt at chosen grid cells; clears after the first interact hold."""

    ready = True

    def __init__(self, world: _VirtualTileWorld, flowers: set[tuple[int, int]]):
        self.world = world
        self.flowers = set(flowers)
        self.done: set[tuple[int, int]] = set()
        self.pending: tuple[int, int] | None = None
        self.holds_seen = 0

    def _mark_if_held(self) -> None:
        if len(self.world.interact_holds) > self.holds_seen:
            self.holds_seen = len(self.world.interact_holds)
            if self.pending is not None:
                self.done.add(self.pending)
                self.pending = None

    def probe(self, frame, runtime=None, *, allow_key_fallback: bool = False):
        del frame, runtime, allow_key_fallback
        self._mark_if_held()
        here = (round(self.world.wx), round(self.world.wy))
        for flower in self.flowers - self.done:
            if math.hypot(self.world.wx - flower[0], self.world.wy - flower[1]) <= 0.40:
                self.pending = flower
                return PickupHit("template", PICKUP_LABEL_PICK)
        return None


class FlowerPickingLoopTests(unittest.TestCase):
    def _run(self, world: _VirtualTileWorld, detector: _FlowerDetector, **kwargs):
        with _patched_camera(world):
            return run_flower_picking_route(
                world,
                world,
                line_detector="cv",
                pickup_hold_s=1.0,
                pickup_detector=detector,  # type: ignore[arg-type]
                **kwargs,
            )

    def test_straight_route_picks_prompted_flowers_and_continues_to_end(self) -> None:
        for lighting, yaw in (("day", 0.0), ("night", 86.0)):
            with self.subTest(lighting=lighting):
                world = _line_world(_straight(8), lighting=lighting, camera_yaw_deg=yaw)
                detector = _FlowerDetector(world, {(0, -2), (0, -5)})
                res = self._run(world, detector)
                self.assertTrue(res.succeeded, world.logs[-8:])
                self.assertEqual(res.stop_reason, "route_end")
                self.assertEqual(res.flowers_picked, 2)
                self.assertEqual(world.interact_holds, [1.0, 1.0])
                self.assertLessEqual(math.hypot(world.wx, world.wy + 7.0), 0.35, (world.wx, world.wy))
                self.assertTrue(any("自动摘花已启动" in m for m in world.logs))
                self.assertTrue(any("累计 2 次" in m for m in world.logs), world.logs[-10:])

    def test_route_without_pickup_prompts_just_walks_to_end(self) -> None:
        world = _line_world(_straight(6))
        detector = _FlowerDetector(world, set())
        res = self._run(world, detector)
        self.assertTrue(res.succeeded, world.logs[-8:])
        self.assertEqual(res.stop_reason, "route_end")
        self.assertEqual(res.flowers_picked, 0)
        self.assertEqual(world.interact_holds, [])
        self.assertLessEqual(math.hypot(world.wx, world.wy + 5.0), 0.35, (world.wx, world.wy))

    def test_turns_corner_and_picks_flowers_on_both_legs(self) -> None:
        cells = {**{(0, y): "path" for y in range(0, -5, -1)}, **{(x, -4): "path" for x in range(1, 5)}}
        world = _line_world(cells, camera_yaw_deg=-7.0)
        detector = _FlowerDetector(world, {(0, -2), (2, -4)})
        res = self._run(world, detector)
        self.assertTrue(res.succeeded, world.logs[-10:])
        self.assertEqual(res.stop_reason, "route_end")
        self.assertEqual(res.flowers_picked, 2)
        self.assertEqual(world.interact_holds, [1.0, 1.0])
        self.assertLessEqual(math.hypot(world.wx - 4.0, world.wy + 4.0), 0.35, (world.wx, world.wy))

    def test_missing_line_at_start_reports_route_requirements(self) -> None:
        world = _line_world({(0, 0): "chop"})
        detector = _FlowerDetector(world, set())
        res = self._run(world, detector)
        self.assertFalse(res.succeeded)
        self.assertEqual(res.stop_reason, "no_start_line")
        self.assertTrue(any("耕种土路" in m and "绿茵场" in m for m in world.logs), world.logs)

    def test_empty_frame_stops_safely(self) -> None:
        world = _line_world(_straight(5))
        world.capture = lambda: None  # type: ignore[method-assign]
        detector = _FlowerDetector(world, set())
        res = self._run(world, detector)
        self.assertFalse(res.succeeded)
        self.assertEqual(res.stop_reason, "empty_frame")
        self.assertTrue(any("未获取到游戏画面" in m for m in world.logs), world.logs)

    def test_unavailable_pickup_detector_stops_before_walking(self) -> None:
        class _Unavailable(_FlowerDetector):
            ready = False

        world = _line_world(_straight(5))
        detector = _Unavailable(world, set())
        res = self._run(world, detector)
        self.assertFalse(res.succeeded)
        self.assertEqual(res.stop_reason, "pickup_detector_unavailable")
        self.assertEqual(world.key_holds, [])


class FlowerPickingWiringTests(unittest.TestCase):
    def test_task_manifest_pipeline_and_i18n_are_wired(self) -> None:
        task = json.loads((ROOT / "tasks" / "FlowerPicking.json").read_text(encoding="utf-8"))
        self.assertEqual(task["task"][0]["name"], "flower_picking")
        self.assertEqual(task["task"][0]["entry"], "MaaPetit_FlowerPicking")
        self.assertIn("FlowerPicking_SunHours", task["task"][0]["option"])

        interface = json.loads((ROOT / "interface.json").read_text(encoding="utf-8"))
        self.assertIn("tasks/FlowerPicking.json", interface["import"])

        pipeline = json.loads((ROOT / "resource" / "pipeline" / "common.json").read_text(encoding="utf-8"))
        action = pipeline["MaaPetit_FlowerPicking"]
        self.assertEqual(action["custom_action"], "maapetit.flower_picking")
        self.assertEqual(action["custom_action_param"]["pickup_hold_s"], 1.0)

        for locale in ("zh_cn", "en_us"):
            text = json.loads((ROOT / "resource" / "i18n" / f"{locale}.json").read_text(encoding="utf-8"))
            for key in (
                "task.flower_picking.label",
                "task.flower_picking.description",
                "option.FlowerPicking_SunHours.label",
                "option.FlowerPicking_SunHours.description",
                "option.FlowerPicking_SunHours.input.sunrise.label",
                "option.FlowerPicking_SunHours.input.sunset.label",
                "option.FlowerPicking_SunHours.pattern_msg",
            ):
                self.assertTrue(text.get(key), f"Missing {locale} i18n key: {key}")

    def test_docs_exist_in_both_languages_and_nav(self) -> None:
        for locale in ("zh-cn", "en-us"):
            self.assertTrue((ROOT / "docs" / locale / "manual" / "features" / "flower-picking.md").is_file())
        nav = json.loads((ROOT / "docs" / "nav.json").read_text(encoding="utf-8"))
        slugs: list[str] = []

        def _walk(items):
            for item in items:
                slugs.append(item.get("slug", ""))
                _walk(item.get("children", []))

        for section in nav["sections"]:
            _walk(section.get("items", []))
        self.assertIn("manual/features/flower-picking", slugs)


if __name__ == "__main__":
    unittest.main()
