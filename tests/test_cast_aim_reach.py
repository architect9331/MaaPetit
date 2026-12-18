from __future__ import annotations

import math
import os
from pathlib import Path
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from maapetit.agent.cast_aim_defaults import default_gain
from maapetit.agent.cast_aim_reach import CastAimPathPlanner, CastAimReachStore, default_reach


class CastAimReachPlannerTests(unittest.TestCase):
    def test_default_pond_fan_keeps_the_center_hole_unreachable(self) -> None:
        reach = default_reach("pond", (1280, 720))
        assert reach is not None
        self.assertTrue(reach.valid)
        self.assertTrue(reach.is_reachable(*reach.anchor))
        self.assertTrue(reach.is_reachable(317.0, 417.0))
        self.assertTrue(reach.is_reachable(961.0, 416.0))
        self.assertFalse(reach.is_reachable(640.0, 417.0))
        self.assertFalse(reach.is_reachable(640.0, 450.0))

    def test_route_goes_around_the_inner_hole_instead_of_crossing_it(self) -> None:
        reach = default_reach("pond", (1280, 720))
        assert reach is not None
        planner = CastAimPathPlanner(reach)
        current = (317.0, 417.0)
        goal = (961.0, 416.0)
        route, detoured = planner.route(current, goal)
        self.assertTrue(detoured)
        self.assertTrue(reach.is_reachable(*route, inner_margin=0.0))
        self.assertLess(math.hypot(route[0] - 640.0, route[1] - 417.0), 200.0)
        # Every leg of the planned route must stay reachable; following the
        # waypoints reaches the goal without crossing the hole.
        for _ in range(8):
            route, detoured = planner.route(current, goal)
            self.assertTrue(planner._segment_safe(current, route))
            current = route
            if not detoured:
                break
        else:
            self.fail("planner did not converge on the goal")
        self.assertEqual(current, goal)

    def test_direct_route_inside_one_side_has_no_detour(self) -> None:
        reach = default_reach("pond", (1280, 720))
        assert reach is not None
        planner = CastAimPathPlanner(reach)
        route, detoured = planner.route((500.0, 300.0), (620.0, 280.0))
        self.assertFalse(detoured)
        self.assertEqual(route, (620.0, 280.0))

    def test_reach_store_round_trips_measurement(self) -> None:
        reach = default_reach("coastal", (1280, 720))
        assert reach is not None
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "reach-coastal-1280x720.json"
            store = CastAimReachStore("coastal", (1280, 720), path=path)
            self.assertTrue(store.save(reach))
            loaded = CastAimReachStore("coastal", (1280, 720), path=path).load()
            assert loaded is not None
            self.assertEqual(loaded.anchor, reach.anchor)
            self.assertEqual(loaded.endpoints, reach.endpoints)
            self.assertEqual(loaded.source, reach.source)


class CastAimDefaultFallbackTests(unittest.TestCase):
    def test_successful_auto_calibration_is_written_to_normal_log(self) -> None:
        from maapetit.agent.action import cast_aim_mapping as mapping
        from maapetit.agent.coastal_vision import CoastalAdaptiveTracker

        messages: list[str] = []

        def log(message: str, *_args, **kwargs) -> None:
            if not kwargs.get("detail", False):
                messages.append(message)

        runtime = SimpleNamespace(
            stopped=False,
            frame_viewport=SimpleNamespace(content_size=(1280, 720)),
            log=log,
        )
        tracker = CoastalAdaptiveTracker()
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"MAAPETIT_DATA_DIR": tmp}):
            with patch.object(
                mapping,
                "run_cast_aim_calibration",
                return_value=SimpleNamespace(succeeded=True, result=None),
            ):
                self.assertTrue(
                    mapping.ensure_cast_aim_ready(
                        runtime, None, None, None, mode="pond", tracker=tracker
                    )
                )
        self.assertTrue(
            any("自动抛竿标定成功" in message for message in messages),
            messages,
        )

    def test_ensure_uses_builtin_default_when_measurement_fails(self) -> None:
        from maapetit.agent.action import cast_aim_mapping as mapping
        from maapetit.agent.coastal_vision import CoastalAdaptiveTracker

        runtime = SimpleNamespace(
            stopped=False,
            frame_viewport=SimpleNamespace(content_size=(1280, 720)),
            log=lambda *_a, **_kw: None,
        )
        tracker = CoastalAdaptiveTracker()
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"MAAPETIT_DATA_DIR": tmp}):
            with patch.object(
                mapping, "run_cast_aim_calibration", return_value=SimpleNamespace(succeeded=False, result=None)
            ):
                self.assertTrue(
                    mapping.ensure_cast_aim_ready(
                        runtime, None, None, None, mode="pond", tracker=tracker
                    )
                )
            self.assertEqual(default_gain("pond", (1280, 720)), (5.6249, 7.0055))
            self.assertIsNotNone(tracker.reticle_gain)
            # A failed measurement is a memory-only fallback, never an observed
            # calibration that a later launch could mistake for real data.
            root = os.path.join(tmp, "config", "cast_aim_v2")
            self.assertFalse(os.path.exists(root))

    def test_coastal_default_is_memory_only_after_failed_measurement(self) -> None:
        from maapetit.agent.action import cast_aim_mapping as mapping
        from maapetit.agent.coastal_vision import CoastalAdaptiveTracker

        runtime = SimpleNamespace(
            stopped=False,
            frame_viewport=SimpleNamespace(content_size=(1280, 720)),
            log=lambda *_a, **_kw: None,
        )
        tracker = CoastalAdaptiveTracker()
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"MAAPETIT_DATA_DIR": tmp}):
            with patch.object(
                mapping, "run_cast_aim_calibration", return_value=SimpleNamespace(succeeded=False, result=None)
            ):
                self.assertTrue(
                    mapping.ensure_cast_aim_ready(
                        runtime, None, None, None, mode="coastal", tracker=tracker
                    )
                )
            self.assertIsNotNone(tracker.reticle_gain)
            root = os.path.join(tmp, "config", "cast_aim_v2")
            self.assertFalse(os.path.exists(root))

    def test_disabled_auto_calibration_does_not_hide_later_enabled_measurement(self) -> None:
        from maapetit.agent.action import cast_aim_mapping as mapping
        from maapetit.agent.coastal_vision import CoastalAdaptiveTracker

        runtime = SimpleNamespace(
            stopped=False,
            frame_viewport=SimpleNamespace(content_size=(1280, 720)),
            log=lambda *_a, **_kw: None,
        )
        tracker = CoastalAdaptiveTracker()
        failed = SimpleNamespace(succeeded=False, result=None)
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"MAAPETIT_DATA_DIR": tmp}):
            with patch.object(mapping, "run_cast_aim_calibration", return_value=failed) as run:
                self.assertTrue(
                    mapping.ensure_cast_aim_ready(
                        runtime, None, None, None, mode="pond", tracker=tracker, auto_calibrate=False
                    )
                )
                run.assert_not_called()
                self.assertIsNotNone(tracker.reticle_gain)
                root = os.path.join(tmp, "config", "cast_aim_v2")
                self.assertFalse(os.path.exists(root))

                # Switching the option back On must actually try to measure;
                # the earlier built-in value is not an observed cache.
                self.assertTrue(
                    mapping.ensure_cast_aim_ready(
                        runtime, None, None, None, mode="pond", tracker=tracker, auto_calibrate=True
                    )
                )
                run.assert_called_once()
                self.assertFalse(os.path.exists(root))


if __name__ == "__main__":
    unittest.main()
