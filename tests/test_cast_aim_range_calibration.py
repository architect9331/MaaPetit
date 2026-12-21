from __future__ import annotations

import math
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from maapetit.agent import cast_aim_mapping_diagnostic as diagnostic_mod
from maapetit.agent import coastal_vision as cv_mod
from maapetit.agent.cast_aim_mapping_diagnostic import MappingDiagnosticResult


class CastAimRangeCalibrationTests(unittest.TestCase):
    def _run_auto_range(
        self,
        move,
        detect,
        *,
        logs: list[str] | None = None,
    ) -> tuple[MappingDiagnosticResult, list[tuple[int, int] | None]]:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        observer_calls: list[tuple[int, int] | None] = []

        def log(message: str, *_args, **_kwargs) -> None:
            if logs is not None:
                logs.append(str(message))

        class FakeObserverTracker:
            def __init__(self, detector, **kwargs) -> None:
                self.samples = ()

            def observe(self, frame, *, hint_xy=None):
                observer_calls.append(hint_xy)
                return None

        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture_vertical_scale=1.0,
            capture=lambda: frame,
            sleep=lambda _seconds: None,
            log=log,
        )
        with (
            patch.object(diagnostic_mod, "set_left_hold"),
            patch.object(diagnostic_mod, "BobberReticleMotionTracker", FakeObserverTracker),
            patch.object(diagnostic_mod, "relative_camera", side_effect=move),
            patch.object(diagnostic_mod, "detect_runtime_reticle", side_effect=detect),
            patch.object(diagnostic_mod, "_execute_cancel_pull"),
        ):
            result = diagnostic_mod.run_input_mapping_diagnostic(
                rt,
                SimpleNamespace(release=lambda: None, check=lambda: None),
                SimpleNamespace(detect_cast_reticle=lambda *a, **kw: detect()),
                auto_range=True,
                step_px=80,
            )
        return result, observer_calls

    def test_auto_range_measures_downward_rays_and_samples_them(self) -> None:
        x, y = 640.0, 300.0

        def move(_controller, dx, dy, humanize=False):
            nonlocal x, y
            if abs(dx) > 8192 or abs(dy) > 300:
                return False
            x = max(400.0, min(880.0, x + dx / 3.2))
            y = max(180.0, min(380.0, y + dy / 3.2))
            return True

        def detect(*_args, **_kwargs):
            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        result, observer_calls = self._run_auto_range(move, detect)
        self.assertFalse(result.cancelled)
        self.assertEqual(result.range_anchor, (640.0, 300.0))
        self.assertEqual(
            [name for name, _px, _py in result.range_endpoints],
            ["up", "up_right", "right", "down_right", "down", "down_left", "left", "up_left"],
        )
        endpoints = {name: (round(px), round(py)) for name, px, py in result.range_endpoints}
        self.assertEqual(
            endpoints,
            {
                "up": (640, 180),
                "up_right": (880, 180),
                "right": (880, 300),
                "down_right": (880, 380),
                "down": (640, 380),
                "down_left": (400, 380),
                "left": (400, 300),
                "up_left": (400, 180),
            },
        )
        self.assertEqual(len(observer_calls), 18)
        targets = {(round(s.target_x), round(s.target_y)) for s in result.samples}
        self.assertEqual(len(targets), 9)
        for expected in ((640, 344), (772, 344), (508, 344)):
            self.assertTrue(
                any(
                    abs(sample_x - expected[0]) <= 6 and abs(sample_y - expected[1]) <= 6
                    for sample_x, sample_y in targets
                ),
                (expected, targets),
            )

    def test_auto_range_skips_downward_rays_without_reachable_extent(self) -> None:
        x, y = 640.0, 300.0

        def move(_controller, dx, dy, humanize=False):
            nonlocal x, y
            if abs(dx) > 8192 or abs(dy) > 300:
                return False
            if dy > 0 and y >= 300.0:
                # The fan has no downward extent: input is accepted but the
                # reticle stays on its lower boundary.
                return True
            x = max(400.0, min(880.0, x + dx / 3.2))
            y = max(180.0, min(380.0, y + dy / 3.2))
            return True

        def detect(*_args, **_kwargs):
            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        result, _observer_calls = self._run_auto_range(move, detect)
        self.assertFalse(result.cancelled)
        names = [name for name, _px, _py in result.range_endpoints]
        self.assertEqual(names, ["up", "up_right", "right", "left", "up_left"])
        self.assertNotIn("down", names)
        self.assertTrue(result.range_endpoints)

    def test_auto_range_recovers_a_lost_reticle_on_the_downward_edge(self) -> None:
        x, y = 640.0, 300.0

        def move(_controller, dx, dy, humanize=False):
            nonlocal x, y
            if abs(dx) > 8192 or abs(dy) > 300:
                return False
            x = max(400.0, min(880.0, x + dx / 3.2))
            y = max(180.0, min(380.0, y + dy / 3.2))
            return True

        def detect(*_args, **_kwargs):
            if y > 310.0:
                return None
            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        result, _observer_calls = self._run_auto_range(move, detect)
        self.assertFalse(result.cancelled)
        names = [name for name, _px, _py in result.range_endpoints]
        self.assertEqual(names, ["up", "up_right", "right", "left", "up_left"])
        self.assertNotIn("down", names)
        self.assertTrue(result.range_endpoints)

    def test_auto_range_endpoint_is_last_forward_point_before_slide(self) -> None:
        x, y = 640.0, 300.0

        def move(_controller, dx, dy, humanize=False):
            nonlocal x, y
            if abs(dx) > 8192 or abs(dy) > 300:
                return False
            at_left_edge = x <= 400.0
            x = max(400.0, min(880.0, x + dx / 3.2))
            y = max(180.0, min(380.0, y + dy / 3.2))
            if dx == -300 and dy == 0 and at_left_edge:
                # After clamping at the left edge, further left inputs slide
                # the reticle upward by 4 px per stalled frame.
                y -= 4.0
            return True

        def detect(*_args, **_kwargs):
            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        result, _observer_calls = self._run_auto_range(move, detect)
        self.assertFalse(result.cancelled, f"{result.reason} {result.range_endpoints}")
        left = next(point for point in result.range_endpoints if point[0] == "left")
        self.assertEqual(round(left[1]), 400)
        # The endpoint is the point before the first stalled left move, not the
        # post-slide position after the two no-progress confirmations.
        self.assertEqual(round(left[2]), 300)
        self.assertEqual(result.range_anchor, (640.0, 300.0))

    def test_auto_range_lost_reticle_keeps_last_visible_endpoint(self) -> None:
        x, y = 640.0, 300.0
        logs: list[str] = []

        def move(_controller, dx, dy, humanize=False):
            nonlocal x, y
            if abs(dx) > 8192 or abs(dy) > 300:
                return False
            x = max(400.0, min(880.0, x + dx / 3.2))
            y = max(180.0, min(380.0, y + dy / 3.2))
            return True

        def detect(*_args, **_kwargs):
            if x > 760.0:
                return None
            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        result, _observer_calls = self._run_auto_range(move, detect, logs=logs)
        self.assertFalse(result.cancelled, f"{result.reason} {result.range_endpoints}")
        right = next(point for point in result.range_endpoints if point[0] == "right")
        # The last visible point is one 300-count chunk before the overshoot that
        # hides the reticle, not the invisible overshoot position (about x=828).
        self.assertEqual(round(right[1]), 734)
        self.assertEqual(round(right[2]), 300)
        up_right = next(point for point in result.range_endpoints if point[0] == "up_right")
        self.assertEqual((round(up_right[1]), round(up_right[2])), (734, 206))
        recovered = [line for line in logs if "扫描中准星不可见，已原路返回" in line]
        self.assertTrue(any("(734,300)" in line for line in recovered), recovered)
        # Inverse input from the clamped overshoot to the up-right ray returns
        # to a different position than the last visible point; the endpoint
        # still stays at that last visible point.
        self.assertTrue(any("(734,274)" in line for line in recovered), recovered)

    def test_auto_range_return_error_does_not_drift_fixed_anchor(self) -> None:
        x, y = 640.0, 300.0

        def move(_controller, dx, dy, humanize=False):
            nonlocal x, y
            if abs(dx) > 8192 or abs(dy) > 300:
                return False
            x = max(400.0, min(880.0, x + dx / 3.2))
            # A constant 2 px response error leaves each returned reticle about
            # 2 px below the anchor, inside the tightened 3 px tolerance.  The
            # old anchor=returned behavior would chain that offset every ray.
            y = max(180.0, min(380.0, y + dy / 3.2 + 2.0))
            return True

        def detect(*_args, **_kwargs):
            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        result, _observer_calls = self._run_auto_range(move, detect)
        self.assertFalse(result.cancelled, f"{result.reason} {result.range_endpoints}")
        self.assertEqual(result.range_anchor, (640.0, 300.0))
        expected_targets = [(640.0, 300.0)]
        for _name, ex, ey in result.range_endpoints:
            if math.hypot(ex - 640.0, ey - 300.0) < 18.0:
                continue
            expected_targets.append(
                (640.0 + (ex - 640.0) * 0.55, 300.0 + (ey - 300.0) * 0.55)
            )
        actual_targets = [(sample.target_x, sample.target_y) for sample in result.samples]
        for expected_x, expected_y in expected_targets:
            self.assertTrue(
                any(
                    abs(actual_x - expected_x) <= 8.0 and abs(actual_y - expected_y) <= 8.0
                    for actual_x, actual_y in actual_targets
                ),
                ((expected_x, expected_y), actual_targets),
            )

    def test_auto_range_rejects_return_outside_tight_tolerance(self) -> None:
        x, y = 640.0, 300.0

        def move(_controller, dx, dy, humanize=False):
            nonlocal x, y
            if abs(dx) > 8192 or abs(dy) > 300:
                return False
            x = max(400.0, min(880.0, x + dx / 3.2))
            # A 4 px steady-state return error exceeds the 3 px return tolerance
            # and must cancel explicitly rather than accept a shifted origin.
            y = max(180.0, min(380.0, y + dy / 3.2 + 4.0))
            return True

        def detect(*_args, **_kwargs):
            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        result, _observer_calls = self._run_auto_range(move, detect)
        self.assertTrue(result.cancelled)
        self.assertEqual(result.reason, "range_return_not_converged")
        self.assertIsNone(result.range_anchor)
        self.assertEqual(result.samples, ())

    def test_return_gain_update_only_corrects_clear_response_mismatch(self) -> None:
        update = diagnostic_mod._return_gain_update
        # A few pixels of persistent per-move bias stays inside the adjustment
        # band, so the strict 3 px tolerance remains the judge of drift.
        gain, measured = update(3.2, 300, 95.75, min_gain=0.5, max_gain=40.0)
        self.assertEqual(gain, 3.2)
        self.assertIsNone(measured)
        # A large consistent response difference corrects the local estimate.
        gain, measured = update(3.2, 300, 18.75, min_gain=0.5, max_gain=40.0)
        self.assertEqual(gain, 16.0)
        self.assertEqual(measured, 16.0)
        # Undersized moves and opposite-direction responses are not learned.
        gain, measured = update(3.2, 20, 4.0, min_gain=0.5, max_gain=40.0)
        self.assertEqual(gain, 3.2)
        self.assertIsNone(measured)
        gain, measured = update(3.2, 300, -18.75, min_gain=0.5, max_gain=40.0)
        self.assertEqual(gain, 3.2)
        self.assertIsNone(measured)

    def test_uncalibrated_high_gain_boundary_return_still_converges(self) -> None:
        x, y = 640.0, 300.0
        logs: list[str] = []
        real_gain = 16.0

        def move(_controller, dx, dy, humanize=False):
            nonlocal x, y
            if abs(dx) > 8192 or abs(dy) > 300:
                return False
            x = max(400.0, min(1245.0, x + dx / real_gain))
            y = max(180.0, min(380.0, y + dy / real_gain))
            return True

        def detect(*_args, **_kwargs):
            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        result, _observer_calls = self._run_auto_range(move, detect, logs=logs)
        self.assertFalse(result.cancelled, f"{result.reason} {result.range_endpoints}")
        self.assertEqual(result.range_anchor, (640.0, 300.0))
        self.assertEqual(
            [name for name, _px, _py in result.range_endpoints],
            ["up", "up_right", "right", "down_right", "down", "down_left", "left", "up_left"],
        )
        endpoints = {name: (round(px), round(py)) for name, px, py in result.range_endpoints}
        self.assertEqual(
            endpoints,
            {
                "up": (640, 180),
                "up_right": (1245, 180),
                "right": (1245, 300),
                "down_right": (1245, 380),
                "down": (640, 380),
                "down_left": (400, 380),
                "left": (400, 300),
                "up_left": (400, 180),
            },
        )
        # The return response was corrected for this return only, with a
        # local, auditable detail log.  The geometric anchor stays fixed.
        self.assertTrue(
            any("校正本轮回锚倍率" in line for line in logs),
            [line for line in logs if "回锚" in line],
        )

    def test_uncalibrated_low_gain_return_adapts_instead_of_oscillating(self) -> None:
        x, y = 640.0, 300.0
        logs: list[str] = []
        real_gain = 1.0

        def move(_controller, dx, dy, humanize=False):
            nonlocal x, y
            if abs(dx) > 8192 or abs(dy) > 300:
                return False
            x = max(400.0, min(880.0, x + dx / real_gain))
            y = max(180.0, min(380.0, y + dy / real_gain))
            return True

        def detect(*_args, **_kwargs):
            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        result, _observer_calls = self._run_auto_range(move, detect, logs=logs)
        self.assertFalse(result.cancelled, f"{result.reason} {result.range_endpoints}")
        self.assertEqual(result.range_anchor, (640.0, 300.0))
        endpoints = {name: (round(px), round(py)) for name, px, py in result.range_endpoints}
        self.assertEqual(
            endpoints,
            {
                "up": (640, 180),
                "up_right": (880, 180),
                "right": (880, 300),
                "down_right": (880, 380),
                "down": (640, 380),
                "down_left": (400, 380),
                "left": (400, 300),
                "up_left": (400, 180),
            },
        )
        self.assertTrue(
            any("校正本轮回锚倍率" in line for line in logs),
            [line for line in logs if "回锚" in line],
        )

    def test_persistent_small_drift_still_cancels_without_relaxing_tolerance(self) -> None:
        x, y = 640.0, 300.0
        logs: list[str] = []

        def move(_controller, dx, dy, humanize=False):
            nonlocal x, y
            if abs(dx) > 8192 or abs(dy) > 300:
                return False
            x = max(400.0, min(880.0, x + dx / 3.2))
            # A 3.5 px steady-state return error exceeds the unchanged 3 px
            # return tolerance and must cancel explicitly.  Its response ratio
            # is ordinary bias, so return adaptation must not erase it.
            y = max(180.0, min(380.0, y + dy / 3.2 + 3.5))
            return True

        def detect(*_args, **_kwargs):
            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        result, _observer_calls = self._run_auto_range(move, detect, logs=logs)
        self.assertEqual(diagnostic_mod._RANGE_RETURN_TOLERANCE_PX, 3.0)
        self.assertTrue(result.cancelled)
        self.assertEqual(result.reason, "range_return_not_converged")
        self.assertIsNone(result.range_anchor)
        self.assertEqual(result.samples, ())
        self.assertFalse(
            any("校正本轮回锚倍率" in line for line in logs),
            [line for line in logs if "回锚" in line],
        )


if __name__ == "__main__":
    unittest.main()
