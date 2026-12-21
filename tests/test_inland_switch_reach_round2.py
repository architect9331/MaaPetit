"""Round-2 regression guards: switched targets that *do* match the old fish.

Live 2026-12-22: the water-edge approach can re-match the original fish after
the strafe shifts it on screen while the player is now closer/farther than the
measured reach; the nearby chain pick also ignored the reach filter.  Both then
ended in ``out_of_range`` cancels.  These tests pin the reach filter to the
matched fish and to the chain re-acquisition candidates.
"""
from __future__ import annotations

import math
from types import SimpleNamespace
import unittest
from unittest import mock

import numpy as np

from maapetit.agent.action import inland_lake_fishing as ilf
from maapetit.agent.action.inland import school as inland_school
from maapetit.agent.coastal_vision import FishShadow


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


class MatchedSwitchFilterTests(unittest.TestCase):
    """The 185 px re-match may find the original fish, but it can still be out of range."""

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

    def test_water_bank_rejects_rematched_fish_that_is_out_of_reach(self) -> None:
        rematched = make_fish(920.0, 300.0)  # 20 px from the expected position (940, 300)
        rejected = self._run_bank([rematched], lambda _fish: False)
        self.assertIsNone(rejected.target)
        accepted = self._run_bank([rematched], lambda fish: fish is rematched)
        self.assertIs(accepted.target, rematched)

    def test_water_bank_falls_back_to_an_acceptable_fish_after_rejecting_rematch(self) -> None:
        rematched = make_fish(920.0, 300.0)
        fallback = make_fish(350.0, 340.0)
        result = self._run_bank([rematched, fallback], lambda fish: fish is fallback)
        self.assertIs(result.target, fallback)

    def test_airwall_rejects_rematched_fish_that_is_out_of_reach(self) -> None:
        rematched = make_fish(410.0, 340.0)  # expected (350 + 60, 340)
        rejected = self._run_airwall([rematched], lambda _fish: False)
        self.assertIsNone(rejected.target)
        accepted = self._run_airwall([rematched], lambda fish: fish is rematched)
        self.assertIs(accepted.target, rematched)


class ChainReachFilterTests(unittest.TestCase):
    def _school_kwargs(self, **overrides):
        fish = make_fish(350.0, 340.0)
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        kwargs = dict(
            initial_target=fish,
            initial_frame=frame,
            water_mask=None,
            approach_shore=False,
            water_bank_side=0,
            segment_frame=lambda _frame: None,
            plan_frame=lambda _frame: None,
            detect_fish=lambda _frame: [],
            detect_fish_with_water=lambda *_args: [],
            detect_patrol_fish_with_water=lambda *_args: [fish],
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

    def _run_chain(self, cast_strategy_key: str, target_reach_filter):
        far = make_fish(150.0, 200.0)
        fish = make_fish(350.0, 340.0)
        kwargs = self._school_kwargs(
            cast_strategy_key=cast_strategy_key,
            target_reach_filter=target_reach_filter,
        )
        patrol = SimpleNamespace(restore_pitch_quick=lambda *a, **k: None)
        outcomes = [
            ilf._FishAttemptOutcome("caught"),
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
            mock.patch.object(inland_school, "timed"),
            mock.patch.object(ilf, "_confirm_inland_fish", return_value=None) as confirm,
        ):
            status, _ = ilf._run_confirmed_school_session(
                FakeRuntime(), mock.Mock(), patrol, **kwargs
            )
        return status, confirm, far, fish

    def test_chain_pick_is_filtered_by_reach(self) -> None:
        for strategy in ("adaptive_flick", "predictive_flick"):
            with self.subTest(strategy=strategy):
                status, confirm, _far, _fish = self._run_chain(
                    strategy, lambda fish: fish.cx > 200.0
                )
                self.assertEqual(status, "continue")
                confirm.assert_not_called()

    def test_chain_pick_is_confirmed_when_filter_absent(self) -> None:
        for strategy in ("adaptive_flick", "predictive_flick"):
            with self.subTest(strategy=strategy):
                status, confirm, far, _fish = self._run_chain(strategy, None)
                self.assertEqual(status, "continue")
                self.assertEqual(confirm.call_count, 1)
                self.assertIs(confirm.call_args.args[1], far)


if __name__ == "__main__":
    unittest.main()
