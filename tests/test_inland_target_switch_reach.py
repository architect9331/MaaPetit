"""Forward-reach guards for inland target switches made after the initial turn.

Round-1 regression: after choosing a reachable fish, the water-edge approach
(and the side-posture rematch) could silently replace it with the first nearby
fish in the frame, including one 280-550 px away, and the cast then ended in an
``out_of_range`` aim cancel.  These tests pin the switch filter to the measured
outer reach while keeping closer/inner-hole fish castable.
"""
from __future__ import annotations

import math
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

import numpy as np

from maapetit.agent.action import inland_lake_fishing as ilf
from maapetit.agent.action.inland import school as inland_school
from maapetit.agent.cast_aim_forward_reach import ForwardReachMeasurement, ForwardReachStore
from maapetit.agent.coastal_vision import FishShadow
from maapetit.agent.inland_turn_reach import (
    InlandTurnReachGate,
    SidePostureResult,
    TurnScan,
    apply_side_posture,
)


def make_fish(cx: float, cy: float) -> FishShadow:
    return FishShadow(
        cx=float(cx),
        cy=float(cy),
        area_px=900,
        peak_contrast=62.0,
        box=(int(cx) - 20, int(cy) - 10, 40, 20),
        dist_to_player=float(math.hypot(cx - 640.0, cy - 420.0)),
        is_gold=False,
        source="ai_fish",
    )


def up_store(tmp: str) -> ForwardReachStore:
    store = ForwardReachStore("pond", (1280, 720), path=Path(tmp) / "forward-reach.json")
    store.mark_measured("up", anchor=(640.0, 290.0), endpoint=(640.0, 170.0))
    return store


class FakeVision:
    tool_tab_ready = True
    rod_action_ready = False
    is_fishing_rod_active = False

    def is_tool_visible(self, frame: object) -> bool:
        return True

    def is_fishing_rod_equipped(self, frame: object) -> bool:
        return True

    def is_fishing_rod_active(self, frame: object) -> bool:
        return bool(self.is_fishing_rod_active)


class FakeRuntime:
    def __init__(self) -> None:
        self.stopped = False
        self.controller = object()
        self.logs: list[str] = []
        self.frame = np.zeros((720, 1280, 3), dtype=np.uint8)

    def sleep(self, seconds: float) -> None:
        return None

    def log(self, message: str, **kwargs: object) -> None:
        self.logs.append(str(message))

    def capture(self) -> np.ndarray:
        return self.frame


class FakeGuard:
    def __init__(self) -> None:
        self.interfered = False
        self.closed = False

    def begin_own_input(self, *, duration_s: float = 0.05) -> None:
        return None

    def end_own_input(self) -> None:
        return None

    def close(self) -> None:
        self.closed = True


class ForwardReachOuterEdgeTests(unittest.TestCase):
    def test_is_beyond_reach_only_guards_the_outer_edge(self) -> None:
        measurement = ForwardReachMeasurement(
            "up", anchor=(640.0, 290.0), endpoint=(640.0, 170.0)
        )
        self.assertAlmostEqual(measurement.inner_radius, 130.0)
        self.assertAlmostEqual(measurement.outer_radius, 250.0)
        self.assertFalse(measurement.is_beyond_reach(640.0, 200.0))
        # Closer than the measured anchor is inside the inner hole, not beyond.
        self.assertFalse(measurement.is_beyond_reach(640.0, 380.0))
        self.assertFalse(measurement.is_reachable(640.0, 380.0))
        self.assertTrue(measurement.is_beyond_reach(640.0, 160.0))
        self.assertFalse(measurement.is_beyond_reach(640.0, 160.0, margin_px=16.0))
        self.assertTrue(measurement.is_beyond_reach(640.0, 100.0))
        self.assertTrue(measurement.is_beyond_reach(float("nan"), 100.0))

    def test_store_returns_none_without_measurements(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = ForwardReachStore(
                "pond", (1280, 720), path=Path(tmp) / "forward-reach.json"
            )
            self.assertIsNone(store.is_beyond_reach("up", 640.0, 100.0))
            store.mark_measured("up", anchor=(640.0, 290.0), endpoint=(640.0, 170.0))
            self.assertTrue(store.is_beyond_reach("up", 640.0, 100.0))
            self.assertFalse(store.is_beyond_reach("up", 640.0, 200.0))
            self.assertIsNone(store.is_beyond_reach("left", 100.0, 420.0))


class SwitchedTargetGateTests(unittest.TestCase):
    def test_gate_accepts_far_guard_but_not_inner_hole(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = up_store(tmp)
            runtime = SimpleNamespace(stopped=False, log=lambda *a, **k: None)
            gate = InlandTurnReachGate(runtime, None, store)
            self.assertFalse(gate.accepts_switched_target(make_fish(640.0, 100.0)))
            self.assertTrue(gate.accepts_switched_target(make_fish(640.0, 230.0)))
            near = make_fish(640.0, 390.0)
            self.assertIs(gate.judge("up", near), False)
            self.assertTrue(gate.accepts_switched_target(near))
            edge = make_fish(640.0, 150.0)
            self.assertFalse(gate.accepts_switched_target(edge))
            # Measured reach is enforced exactly; motion lead no longer widens it.
            self.assertFalse(gate.accepts_switched_target(edge, motion_lead=True))
            self.assertTrue(gate.accepts_switched_target(make_fish(100.0, 420.0)))


class ApproachSwitchFilterTests(unittest.TestCase):
    def _run_bank(self, fishes, accept_target):
        runtime = mock.Mock()
        runtime.stopped = False
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        runtime.capture.return_value = frame
        runtime.log.side_effect = lambda msg, **kw: None
        with (
            mock.patch.object(ilf, "_hold_keys_pulse"),
            mock.patch.object(
                ilf,
                "_measure_ground_shift_px",
                side_effect=[(40.0, 0.0), (0.0, 0.0), (0.0, 0.0)],
            ),
        ):
            return ilf._approach_water_bank_side(
                runtime,
                mock.Mock(),
                make_fish(900.0, 300.0),
                frame,
                water_side=1,
                detect_fish=lambda _img: list(fishes),
                target_quality="all",
                skip_zones=[],
                accept_target=accept_target,
            )

    def test_water_bank_fallback_skips_unreachable_fish(self) -> None:
        far = make_fish(350.0, 340.0)
        near = make_fish(560.0, 340.0)
        rejected = self._run_bank([far], lambda _fish: False)
        self.assertIsNone(rejected.target)
        accepted = self._run_bank([far, near], lambda fish: fish is near)
        self.assertIs(accepted.target, near)
        legacy = self._run_bank([far], None)
        self.assertIs(legacy.target, far)

    def _run_airwall(self, fishes, accept_target):
        runtime = mock.Mock()
        runtime.stopped = False
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        runtime.capture.return_value = frame
        runtime.log.side_effect = lambda msg, **kw: None
        plan = mock.Mock(found=False, dist_to_line_px=999.0)
        with (
            mock.patch.object(ilf, "_hold_keys_pulse"),
            mock.patch.object(ilf, "_measure_ground_shift_px", return_value=(60.0, 0.0)),
        ):
            return ilf._approach_shore_airwall(
                runtime,
                mock.Mock(),
                make_fish(350.0, 340.0),
                frame,
                detect_fish=lambda _img: list(fishes),
                plan_line_fn=lambda _frame: plan,
                target_quality="all",
                skip_zones=[],
                accept_target=accept_target,
            )

    def test_shore_airwall_fallback_skips_unreachable_fish(self) -> None:
        far = make_fish(700.0, 340.0)
        rejected = self._run_airwall([far], lambda _fish: False)
        self.assertIsNone(rejected.target)
        accepted = self._run_airwall([far], lambda fish: fish is far)
        self.assertIs(accepted.target, far)
        legacy = self._run_airwall([far], None)
        self.assertIs(legacy.target, far)


class PostureAcceptTests(unittest.TestCase):
    def _posture(self, accept_target):
        runtime = FakeRuntime()
        original = make_fish(840.0, 420.0)
        fresh = make_fish(760.0, 430.0)
        guard = FakeGuard()
        result = apply_side_posture(
            runtime,
            FakeVision(),
            original,
            object(),
            side="right",
            guard_status="ok",
            pulse_fn=lambda _keys, _duration: None,
            scan_view=lambda: TurnScan(
                frame=object(), seg_res=None, water_mask=None, fishes=(fresh,)
            ),
            guard_factory=lambda: guard,
            accept_target=accept_target,
        )
        return result, runtime, guard, fresh

    def test_posture_rematch_that_switches_to_far_fish_is_rejected(self) -> None:
        result, runtime, guard, fresh = self._posture(lambda fish: fish.cx != 760.0)
        self.assertEqual((result.status, result.reason), ("abandoned", "target_out_of_reach"))
        self.assertIs(result.target, fresh)
        self.assertTrue(any("前向可达范围" in line for line in runtime.logs))
        self.assertTrue(guard.closed)

    def test_posture_rematch_still_applies_when_accepted(self) -> None:
        result, _runtime, guard, fresh = self._posture(lambda fish: fish.cx == 760.0)
        self.assertEqual(result.status, "applied")
        self.assertIs(result.target, fresh)
        self.assertTrue(guard.closed)


class SchoolSwitchWiringTests(unittest.TestCase):
    def _school_kwargs(self, **overrides):
        fish = make_fish(350.0, 340.0)
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        kwargs = dict(
            initial_target=fish,
            initial_frame=frame,
            water_mask=None,
            approach_shore=True,
            water_bank_side=0,
            segment_frame=lambda _frame: None,
            plan_frame=lambda _frame: None,
            detect_fish=lambda _frame: [],
            detect_fish_with_water=lambda *_args: [],
            detect_patrol_fish_with_water=lambda *_args: [],
            c_vision=None,
            f_vision=None,
            detector=None,
            fd_vision=None,
            adaptive_tracker=None,
            net_guard=None,
            tracker=None,
            stop_ctrl=SimpleNamespace(check=lambda _catches: None, timed_stop=lambda: None),
            harvest_counts=None,
            counters=ilf._SessionCounters(),
            skip_zones=[],
            target_quality="all",
            verify_fish_before_release=True,
            predictive_lead=False,
            direct_first_move=False,
            bite_timeout=20,
            reel_timeout=12,
            auto_eat=False,
            record_harvest=False,
            footprints_vision=None,
            footprints_state=None,
            cast_strategy_key="adaptive_flick",
        )
        kwargs.update(overrides)
        return kwargs

    def test_school_passes_reach_filter_to_both_approach_flows(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        fish = make_fish(350.0, 340.0)
        verdicts: list[bool] = []

        def reach_filter(candidate: FishShadow) -> bool:
            return candidate is fish

        for bank_side, approach_name in (
            (0, "_approach_shore_airwall"),
            (1, "_approach_water_bank_side"),
        ):
            with self.subTest(bank_side=bank_side):
                approach = ilf._ShoreApproachResult(fish, frame, ("right",), 1, 40.0, 0.0, True)
                kwargs = self._school_kwargs(
                    approach_shore=bank_side == 0,
                    water_bank_side=bank_side,
                    target_reach_filter=reach_filter,
                )
                patrol = SimpleNamespace(restore_pitch_quick=lambda *a, **k: None)
                with (
                    mock.patch.object(ilf, approach_name, return_value=approach) as approach_fn,
                    mock.patch.object(ilf, "is_fish_separated_by_land_barrier", return_value=False),
                    mock.patch.object(
                        ilf,
                        "_fish_confirmed_target",
                        return_value=ilf._FishAttemptOutcome("stop"),
                    ),
                    mock.patch.object(ilf, "_return_to_white_line"),
                ):
                    status, _ = ilf._run_confirmed_school_session(
                        FakeRuntime(), mock.Mock(), patrol, **kwargs
                    )
                self.assertEqual(status, "stop")
                self.assertIs(approach_fn.call_args.kwargs["accept_target"], reach_filter)
                verdicts.append(True)
        self.assertEqual(len(verdicts), 2)

    def test_school_passes_reach_filter_to_posture_rematch(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        fish = make_fish(350.0, 340.0)
        approach = ilf._ShoreApproachResult(fish, frame, ("right",), 1, 40.0, 0.0, True)
        accepted = SidePostureResult("applied", "applied", "right", fish, frame)
        kwargs = self._school_kwargs(
            approach_shore=True,
            water_bank_side=0,
            side_posture="right",
            posture_scan_view=lambda: None,
            target_reach_filter=lambda _candidate: True,
        )
        patrol = SimpleNamespace(restore_pitch_quick=lambda *a, **k: None)
        with (
            mock.patch.object(ilf, "_approach_shore_airwall", return_value=approach),
            mock.patch.object(ilf, "is_fish_separated_by_land_barrier", return_value=False),
            mock.patch.object(
                inland_school, "apply_side_posture", return_value=accepted
            ) as posture_fn,
            mock.patch.object(
                ilf,
                "_fish_confirmed_target",
                return_value=ilf._FishAttemptOutcome("stop"),
            ),
            mock.patch.object(ilf, "_return_to_white_line"),
        ):
            status, _ = ilf._run_confirmed_school_session(
                FakeRuntime(), mock.Mock(), patrol, **kwargs
            )
        self.assertEqual(status, "stop")
        self.assertTrue(callable(posture_fn.call_args.kwargs["accept_target"]))

    def test_cancel_switch_candidates_are_filtered_by_reach(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        far = make_fish(150.0, 200.0)
        fish = make_fish(350.0, 340.0)
        kwargs = self._school_kwargs(
            approach_shore=False,
            water_bank_side=0,
            target_reach_filter=lambda candidate: candidate is not far,
        )
        patrol = SimpleNamespace(restore_pitch_quick=lambda *a, **k: None)
        with (
            mock.patch.object(
                ilf,
                "_fish_confirmed_target",
                return_value=ilf._FishAttemptOutcome("cancelled", cancel_reason="out_of_range"),
            ),
            mock.patch.object(
                inland_school, "filter_castable_inland_fishes", return_value=[far]
            ),
            mock.patch.object(ilf, "is_ready_to_cast_inland", return_value=True),
            mock.patch.object(inland_school, "capture_view_scale", return_value=1.0),
            mock.patch.object(inland_school, "video_annotations"),
            mock.patch.object(ilf, "_confirm_inland_fish", return_value=(fish, frame)) as confirm,
        ):
            status, _ = ilf._run_confirmed_school_session(
                FakeRuntime(), mock.Mock(), patrol, **kwargs
            )
        self.assertEqual(status, "continue")
        confirm.assert_not_called()

        # Without the filter the same cancel-switch candidate is confirmed.
        kwargs = self._school_kwargs(approach_shore=False, water_bank_side=0)
        patrol = SimpleNamespace(restore_pitch_quick=lambda *a, **k: None)
        outcomes = [
            ilf._FishAttemptOutcome("cancelled", cancel_reason="out_of_range"),
            ilf._FishAttemptOutcome("stop"),
        ]
        with (
            mock.patch.object(ilf, "_fish_confirmed_target", side_effect=outcomes),
            mock.patch.object(
                inland_school, "filter_castable_inland_fishes", return_value=[far]
            ),
            mock.patch.object(ilf, "is_ready_to_cast_inland", return_value=True),
            mock.patch.object(inland_school, "capture_view_scale", return_value=1.0),
            mock.patch.object(inland_school, "video_annotations"),
            mock.patch.object(ilf, "_confirm_inland_fish", return_value=(fish, frame)) as confirm,
        ):
            status, _ = ilf._run_confirmed_school_session(
                FakeRuntime(), mock.Mock(), patrol, **kwargs
            )
        self.assertEqual(status, "stop")
        self.assertEqual(confirm.call_count, 1)


if __name__ == "__main__":
    unittest.main()
