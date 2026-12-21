"""Round-3 regression: measured reach is the single castability authority.

Zero-cast sessions happened because a fish beyond the measured forward reach
was still accepted after the turn, then rejected by the legacy envelope during
confirmation (or aimed until the reticle clamped), and the loop kept trying the
same fish.  These tests pin the unified strict measured band, the reach
override threaded into filtering/confirmation, and the stall-escape guard.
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
from maapetit.agent.action.inland.stall_guard import PatrolStallGuard
from maapetit.agent.cast_aim_forward_reach import ForwardReachStore
from maapetit.agent.coastal_vision import FishShadow
from maapetit.agent.inland_ai import InlandSegResult
from maapetit.agent.inland_fishing_vision import filter_castable_inland_fishes
from maapetit.agent.inland_turn_reach import InlandTurnReachGate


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


class StrictMeasuredReachGateTests(unittest.TestCase):
    def test_judge_uses_exact_band_without_exploration_margin(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = up_store(tmp)
            gate = InlandTurnReachGate(
                SimpleNamespace(stopped=False, log=lambda *a, **k: None), None, store
            )
            # up band is 130..250 px; (640, 162) is radius 258.
            too_far = make_fish(640.0, 162.0)
            self.assertIs(gate.judge("up", too_far), False)
            self.assertIs(gate.judge("up", too_far, motion_lead=True), False)
            self.assertIs(gate.judge("up", make_fish(640.0, 180.0)), True)
            self.assertIs(gate.judge("up", make_fish(640.0, 320.0)), False)

    def test_switched_target_strict_outer_edge(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = up_store(tmp)
            gate = InlandTurnReachGate(
                SimpleNamespace(stopped=False, log=lambda *a, **k: None), None, store
            )
            self.assertFalse(gate.accepts_switched_target(make_fish(640.0, 162.0)))
            self.assertFalse(
                gate.accepts_switched_target(make_fish(640.0, 162.0), motion_lead=True)
            )
            self.assertTrue(gate.accepts_switched_target(make_fish(640.0, 180.0)))
            # Unmeasured direction passes.
            self.assertTrue(gate.accepts_switched_target(make_fish(100.0, 420.0)))


class ReachOverrideFilterTests(unittest.TestCase):
    def _water(self) -> np.ndarray:
        return np.full((720, 1280), 255, dtype=np.uint8)

    def test_override_true_replaces_legacy_envelope(self) -> None:
        top_fish = make_fish(640.0, 162.0)  # legacy envelope rejects y < 175
        water = self._water()
        with mock.patch(
            "maapetit.agent.inland_fishing_vision.is_fish_separated_by_land_barrier",
            return_value=False,
        ):
            legacy = filter_castable_inland_fishes([top_fish], water_mask=water)
            override_true = filter_castable_inland_fishes(
                [top_fish], water_mask=water, reach_override=lambda _fish: True
            )
            override_false = filter_castable_inland_fishes(
                [top_fish], water_mask=water, reach_override=lambda _fish: False
            )
            counts: dict[str, int] = {}
            details: list[tuple[FishShadow, str]] = []
            rejected = filter_castable_inland_fishes(
                [top_fish],
                water_mask=water,
                reach_override=lambda _fish: False,
                discard_counts=counts,
                discard_details=details,
            )
        self.assertEqual(legacy, [])
        self.assertEqual(override_true, [top_fish])
        self.assertEqual(override_false, [])
        self.assertEqual(rejected, [])
        self.assertEqual(counts.get("reach"), 1)
        self.assertEqual(details[0][1], "reach")

    def test_override_false_rejects_otherwise_reachable_fish(self) -> None:
        near = make_fish(640.0, 220.0)
        water = self._water()
        with mock.patch(
            "maapetit.agent.inland_fishing_vision.is_fish_separated_by_land_barrier",
            return_value=False,
        ):
            self.assertEqual(
                filter_castable_inland_fishes([near], water_mask=water), [near]
            )
            self.assertEqual(
                filter_castable_inland_fishes(
                    [near], water_mask=water, reach_override=lambda _fish: False
                ),
                [],
            )
            self.assertEqual(
                filter_castable_inland_fishes(
                    [near], water_mask=water, reach_override=lambda _fish: None
                ),
                [near],
            )


class ConfirmReachOverrideTests(unittest.TestCase):
    def _run_confirm(self, fish: FishShadow, reach_override):
        from ._fishing_fakes import FakeRuntime

        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        water = np.full((720, 1280), 255, dtype=np.uint8)

        def segment(_frame):
            return InlandSegResult(
                white_line_mask=water * 0,
                water_mask=water,
                white_line_px=0,
                water_px=int(water.size),
            )

        with mock.patch(
            "maapetit.agent.inland_fishing_vision.is_fish_separated_by_land_barrier",
            return_value=False,
        ):
            return ilf._confirm_inland_fish(
                FakeRuntime(frames=[frame]),
                fish,
                lambda _frame: [fish],
                target_quality="all",
                skip_zones=[],
                segment_frame=segment,
                reach_override=reach_override,
            )

    def test_confirm_accepts_band_verified_top_fish(self) -> None:
        top_fish = make_fish(640.0, 162.0)
        legacy = self._run_confirm(top_fish, None)
        accepted = self._run_confirm(top_fish, lambda _fish: True)
        self.assertIsNone(legacy)
        self.assertIsNotNone(accepted)
        self.assertIs(accepted[0], top_fish)

    def test_confirm_rejects_fish_failed_by_measured_band(self) -> None:
        near = make_fish(640.0, 220.0)
        rejected = self._run_confirm(near, lambda _fish: False)
        self.assertIsNone(rejected)


class PatrolStallGuardTests(unittest.TestCase):
    def test_triggers_after_repeated_failures_and_expires(self) -> None:
        guard = PatrolStallGuard()
        self.assertFalse(guard.exploring(100.0))
        self.assertFalse(guard.note_failure(100.0))
        self.assertTrue(guard.note_failure(105.0))
        self.assertTrue(guard.exploring(110.0))
        self.assertEqual(guard.skip_until(110.0), 113.0)
        self.assertFalse(guard.exploring(113.5))
        self.assertEqual(guard.skip_until(113.5), 0.0)

    def test_progress_and_stale_failures_reset(self) -> None:
        guard = PatrolStallGuard()
        self.assertFalse(guard.note_failure(100.0))
        self.assertFalse(guard.note_failure(200.0))  # outside fail window
        guard.note_progress(201.0)
        self.assertFalse(guard.note_failure(202.0))
        self.assertFalse(guard.exploring(202.0))

    def test_custom_thresholds(self) -> None:
        guard = PatrolStallGuard(trigger_failures=3, fail_window_s=5.0, explore_s=3.0)
        self.assertFalse(guard.note_failure(10.0))
        self.assertFalse(guard.note_failure(12.0))
        self.assertTrue(guard.note_failure(14.0))
        self.assertTrue(guard.exploring(16.9))
        self.assertFalse(guard.exploring(17.1))


if __name__ == "__main__":
    unittest.main()
