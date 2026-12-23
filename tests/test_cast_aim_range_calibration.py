from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from maapetit.agent import cast_aim_mapping_diagnostic as diagnostic_mod
from maapetit.agent import coastal_vision as cv_mod
from maapetit.agent.cast_aim_mapping_diagnostic import MappingDiagnosticResult


def _new_diagnostic_session(move, detect, *, logs: list[str] | None = None):
    frame = np.zeros((720, 1280, 3), dtype=np.uint8)

    def log(message: str, *_args, **_kwargs) -> None:
        if logs is not None:
            logs.append(str(message))

    session = object.__new__(diagnostic_mod._MappingDiagnosticSession)
    session.audit = None
    session.runtime = SimpleNamespace(
        stopped=False,
        controller=object(),
        capture=lambda: frame,
        sleep=lambda _seconds: None,
        log=log,
    )
    session.adapter = SimpleNamespace(check=lambda: None)
    session.sleep_s = 0.0
    session.vertical_scale = 1.0
    session.servo = SimpleNamespace(gain_x=3.2, gain_y=3.2)
    session.evidence = SimpleNamespace(last_frame=None, last_ret=None)
    session.cancelled = False
    session.reason = ""
    session.ocean_side = "right"
    session.interference_check = None
    session.move = move
    session.detect = lambda frame, hint=None: detect(frame, hint)
    return session


class CastAimRangeCalibrationTests(unittest.TestCase):
    def _run_auto_range(self, move, detect) -> tuple[MappingDiagnosticResult, list[tuple[int, int] | None]]:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        observer_calls: list[tuple[int, int] | None] = []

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
            log=lambda *a, **kw: None,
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



    def test_navigate_to_learns_from_overshoot_at_equal_or_larger_error(self) -> None:
        # With an overestimated return gain the anchor is crossed on every
        # step.  A symmetric overshoot keeps the error size unchanged and a
        # larger overshoot grows it, so the old "only learn when the error
        # shrinks" guard never corrected the gain and the return stalled in
        # a limit cycle.  Both cases must now learn from the crossing.
        cases = [
            (610.0, 5.0),  # error 30 -> 30: equal-size overshoot
            (600.0, 2.0),  # error 40 -> 110: overshoot grows the error
        ]
        for start_x, real_gain in cases:
            with self.subTest(start_x=start_x, real_gain=real_gain):
                state = {"x": start_x, "moves": []}
                logs: list[str] = []

                def move(_controller, dx, dy, humanize=False, *, _state=state, _gain=real_gain):
                    _state["moves"].append((dx, dy))
                    _state["x"] = max(400.0, min(1000.0, _state["x"] + dx / _gain))
                    return True

                def detect(_frame, _hint=None, *, _state=state):
                    return cv_mod.CastReticle(
                        "miss", _state["x"], 300.0, 0.9, 0.4, 8, 50
                    )

                session = _new_diagnostic_session(move, detect, logs=logs)
                session.servo = SimpleNamespace(gain_x=20.0, gain_y=3.2)
                result = session.navigate_to(
                    640.0,
                    300.0,
                    cv_mod.CastReticle("miss", start_x, 300.0, 0.9, 0.4, 8, 50),
                    tolerance_px=3.0,
                )
                self.assertFalse(
                    session.cancelled,
                    (session.reason, state["moves"], logs),
                )
                self.assertIsNotNone(result, (session.reason, state["moves"], logs))
                assert result is not None
                self.assertLessEqual(abs(result.cx - 640.0), 3.0)
                self.assertTrue(
                    any("校正本轮回锚倍率" in line and "X 20.00→" in line for line in logs),
                    logs,
                )

    def test_navigate_to_resets_stall_when_return_gain_is_corrected(self) -> None:
        positions = [
            (500.0, 99.0),
            (540.0, 99.0),
            (565.0, 99.0),
            (580.0, 99.0),
            (590.0, 99.0),
            (597.0, 99.0),
            (640.0, 300.0),
        ]
        state = {"x": 440.0, "y": 99.0, "moves": 0}
        logs: list[str] = []

        def move(_controller, dx, dy, humanize=False):
            state["x"], state["y"] = positions[state["moves"]]
            state["moves"] += 1
            return True

        def detect(_frame, _hint=None):
            return cv_mod.CastReticle(
                "miss", state["x"], state["y"], 0.9, 0.4, 8, 50
            )

        session = _new_diagnostic_session(move, detect, logs=logs)
        result = session.navigate_to(
            640.0,
            300.0,
            cv_mod.CastReticle("miss", 440.0, 99.0, 0.9, 0.4, 8, 50),
            tolerance_px=1.0,
        )
        self.assertIsNotNone(result, (session.reason, state, logs))
        assert result is not None
        self.assertFalse(session.cancelled, (session.reason, state, logs))
        self.assertEqual((round(result.cx), round(result.cy)), (640, 300))
        self.assertEqual(state["moves"], 7)
        self.assertTrue(any("校正本轮回锚倍率" in line for line in logs), logs)

    def test_navigate_to_recovers_from_one_missing_reticle_frame(self) -> None:
        state = {"x": 700.0, "moves": [], "hidden": False}
        logs: list[str] = []

        def move(_controller, dx, dy, humanize=False):
            state["moves"].append((dx, dy))
            state["x"] = max(400.0, min(880.0, state["x"] + dx / 3.2))
            state["hidden"] = len(state["moves"]) == 1
            return True

        def detect(_frame, _hint=None):
            if state["hidden"]:
                return None
            return cv_mod.CastReticle("miss", state["x"], 300.0, 0.9, 0.4, 8, 50)

        session = _new_diagnostic_session(move, detect, logs=logs)
        result = session.navigate_to(
            640.0,
            300.0,
            cv_mod.CastReticle("miss", 700.0, 300.0, 0.9, 0.4, 8, 50),
            tolerance_px=3.0,
        )
        self.assertIsNotNone(result)
        assert result is not None
        self.assertFalse(session.cancelled, (session.reason, logs))
        self.assertEqual((round(result.cx), round(result.cy)), (640, 300))
        self.assertEqual(state["moves"], [(-192, 0), (192, 0), (-192, 0)])
        self.assertTrue(
            any("回锚途中准星短暂不可见" in line and "(700,300)" in line for line in logs),
            logs,
        )

    def test_navigate_to_accepts_four_pixel_residual_at_range_tolerance(self) -> None:
        state = {"x": 636.0, "y": 300.0, "moves": 0}

        def move(_controller, dx, dy, humanize=False):
            state["moves"] += 1
            return True

        def detect(_frame, _hint=None):
            return cv_mod.CastReticle(
                "miss", state["x"], state["y"], 0.9, 0.4, 8, 50
            )

        session = _new_diagnostic_session(move, detect)
        result = session.navigate_to(
            640.0,
            300.0,
            cv_mod.CastReticle("miss", 636.0, 300.0, 0.9, 0.4, 8, 50),
            tolerance_px=diagnostic_mod._RANGE_RETURN_TOLERANCE_PX,
        )
        self.assertIsNotNone(result)
        self.assertFalse(session.cancelled, session.reason)
        self.assertEqual(state["moves"], 0)

    def test_navigate_to_persistent_reticle_loss_still_cancels(self) -> None:
        state = {"x": 700.0, "moves": 0}

        def move(_controller, dx, dy, humanize=False):
            state["moves"] += 1
            state["x"] = max(400.0, min(880.0, state["x"] + dx / 3.2))
            return True

        def detect(_frame, _hint=None):
            if state["moves"] > 0:
                return None
            return cv_mod.CastReticle("miss", state["x"], 300.0, 0.9, 0.4, 8, 50)

        session = _new_diagnostic_session(move, detect)
        result = session.navigate_to(
            640.0,
            300.0,
            cv_mod.CastReticle("miss", 700.0, 300.0, 0.9, 0.4, 8, 50),
            tolerance_px=3.0,
        )
        self.assertIsNone(result)
        self.assertTrue(session.cancelled)
        self.assertEqual(session.reason, "reticle_lost")
        self.assertLessEqual(
            state["moves"], 2 + len(diagnostic_mod._RETICLE_SEARCH_MOVES)
        )

    def test_sweep_retries_one_momentary_loss_instead_of_treating_it_as_edge(self) -> None:
        state = {"x": 640.0, "y": 300.0, "moves": 0}
        logs: list[str] = []

        def move(_controller, dx, dy, humanize=False):
            state["moves"] += 1
            state["x"] = max(400.0, min(880.0, state["x"] + dx / 3.2))
            state["y"] = max(180.0, min(380.0, state["y"] + dy / 3.2))
            return True

        def detect(_frame, _hint=None):
            if state["moves"] == 1:
                return None
            return cv_mod.CastReticle("miss", state["x"], state["y"], 0.9, 0.4, 8, 50)

        session = _new_diagnostic_session(move, detect, logs=logs)
        _current, boundary_found, endpoint = session.sweep_to_boundary(
            1.0,
            0.0,
            cv_mod.CastReticle("miss", 640.0, 300.0, 0.9, 0.4, 8, 50),
            direction="right",
        )
        self.assertFalse(session.cancelled, session.reason)
        self.assertTrue(boundary_found)
        self.assertIsNotNone(endpoint)
        assert endpoint is not None
        self.assertEqual((round(endpoint.cx), round(endpoint.cy)), (880, 300))
        self.assertTrue(any("扫描中准星短暂不可见" in line for line in logs), logs)
        self.assertFalse(any("按可达边界处理" in line for line in logs), logs)

    def test_confirm_anchor_tolerates_a_transient_missing_frame(self) -> None:
        ret = cv_mod.CastReticle("miss", 600.0, 300.0, 0.9, 0.4, 8, 50)
        responses: list[object] = [None, ret]

        def detect(_frame, _hint=None):
            return responses.pop(0) if responses else ret

        session = _new_diagnostic_session(lambda *_a, **_kw: True, detect)
        confirmed = session._confirm_anchor(ret)
        self.assertIsNotNone(confirmed)
        assert confirmed is not None
        self.assertEqual((confirmed.cx, confirmed.cy), (600.0, 300.0))
        self.assertFalse(session.cancelled)

    def test_confirm_anchor_rejects_inconsistent_detections_without_moving(self) -> None:
        points = [(610.0, 300.0), (620.0, 300.0), (610.0, 300.0), (620.0, 300.0)]
        detections: list[float] = []

        def detect(_frame, _hint=None):
            cx, cy = points[len(detections)]
            detections.append(cx)
            return cv_mod.CastReticle("miss", cx, cy, 0.9, 0.4, 8, 50)

        def move(*_args, **_kwargs):
            self.fail("confirming the anchor must not move the camera")

        session = _new_diagnostic_session(move, detect)
        confirmed = session._confirm_anchor(
            cv_mod.CastReticle("miss", 600.0, 300.0, 0.9, 0.4, 8, 50)
        )
        self.assertIsNone(confirmed)
        self.assertEqual(len(detections), 4)
        self.assertFalse(session.cancelled)

    def test_initial_anchor_search_skips_red_for_a_valid_reticle(self) -> None:
        state = {"x": 600.0, "moves": 0}
        logs: list[str] = []

        def move(_controller, dx, dy, humanize=False):
            state["moves"] += 1
            state["x"] += dx / 3.2
            return True

        def detect(_frame, _hint=None):
            if state["moves"] == 1:
                return cv_mod.CastReticle("red", state["x"], 300.0, 0.9, 0.4, 8, 50)
            return cv_mod.CastReticle("miss", state["x"], 300.0, 0.9, 0.4, 8, 50)

        session = _new_diagnostic_session(move, detect, logs=logs)
        candidate, status = session._search_missing_anchor()
        self.assertEqual(status, "found")
        self.assertIsNotNone(candidate)
        assert candidate is not None
        self.assertEqual(candidate.state, "miss")
        self.assertEqual(round(candidate.cx), 412)
        self.assertEqual(state["moves"], 2)
        self.assertTrue(any("横向搜索到有效初始落点" in line for line in logs), logs)

    def test_initial_anchor_search_falls_back_for_red_only_reticle(self) -> None:
        state = {"x": 600.0, "moves": 0}
        logs: list[str] = []

        def move(_controller, dx, dy, humanize=False):
            state["moves"] += 1
            state["x"] += dx / 3.2
            return True

        def detect(_frame, _hint=None):
            if state["moves"] <= 8:
                return cv_mod.CastReticle("red", state["x"], 300.0, 0.9, 0.4, 8, 50)
            return cv_mod.CastReticle("miss", state["x"], 300.0, 0.9, 0.4, 8, 50)

        session = _new_diagnostic_session(move, detect, logs=logs)
        candidate, status = session._search_missing_anchor()
        self.assertEqual(status, "found")
        self.assertIsNotNone(candidate)
        assert candidate is not None
        self.assertEqual(candidate.state, "miss")
        self.assertEqual(state["moves"], 9)
        self.assertTrue(any("移动准星后找到初始落点" in line for line in logs), logs)

    def test_initial_anchor_search_accepts_red_when_nothing_else_is_visible(self) -> None:
        state = {"x": 600.0, "moves": 0}

        def move(_controller, dx, dy, humanize=False):
            state["moves"] += 1
            state["x"] += dx / 3.2
            return True

        def detect(_frame, _hint=None):
            return cv_mod.CastReticle("red", state["x"], 300.0, 0.9, 0.4, 8, 50)

        session = _new_diagnostic_session(move, detect)
        candidate, status = session._search_missing_anchor()
        self.assertEqual(status, "found")
        self.assertIsNotNone(candidate)
        assert candidate is not None
        self.assertEqual(candidate.state, "red")
        self.assertEqual(state["moves"], 9)
        self.assertFalse(session.cancelled)

if __name__ == "__main__":
    unittest.main()
