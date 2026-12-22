"""Direct-cast escape after repeated approach stalls (round 4).

The 2026-12-22 04:57-05:04 log showed a five-minute no-catch stop with zero
casts: a fish was confirmed, the water-bank approach then reported
``no_target`` (the fish was gone from the next detection), and that cycle
repeated until the stop policy fired.  Round 3's guard only suppressed fish
scanning for a few seconds, so it never produced a cast.  These tests cover the
new escape: repeated failures (or a long spell without any cast attempt) arm a
direct cast that skips the approach for the next confirmed target.
"""

from __future__ import annotations

from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np

from maapetit.agent.action import inland_lake_fishing as ilf
from maapetit.agent.action import cast_aim_mapping
from maapetit.agent.action.inland.stall_guard import PatrolStallGuard
from maapetit.agent.coastal_vision import FishShadow
from maapetit.agent.inland_ai import InlandSegResult


class DirectEscapeGuardTests(unittest.TestCase):
    def test_repeated_failures_arm_direct_cast_until_progress(self) -> None:
        guard = PatrolStallGuard()
        guard.note_progress(100.0)
        self.assertFalse(guard.force_direct_cast(100.0))
        self.assertFalse(guard.note_failure(101.0))
        self.assertFalse(guard.force_direct_cast(101.0))
        self.assertTrue(guard.note_failure(105.0))
        self.assertTrue(guard.exploring(110.0))
        # The escape survives the end of the exploration window.
        self.assertTrue(guard.force_direct_cast(113.5))
        guard.note_progress(114.0)
        self.assertFalse(guard.force_direct_cast(114.0))
        self.assertFalse(guard.exploring(114.0))

    def test_no_cast_idle_arms_direct_cast(self) -> None:
        guard = PatrolStallGuard()
        guard.note_progress(100.0)
        self.assertFalse(guard.force_direct_cast(159.9))
        self.assertTrue(guard.force_direct_cast(160.0))
        guard.note_progress(161.0)
        self.assertFalse(guard.force_direct_cast(220.9))
        self.assertTrue(guard.force_direct_cast(221.0))

    def test_idle_escape_can_be_disabled_and_force_direct_needs_failures(self) -> None:
        guard = PatrolStallGuard(no_cast_escape_s=0.0)
        guard.note_progress(100.0)
        self.assertFalse(guard.force_direct_cast(1000.0))
        self.assertFalse(guard.force_direct_cast())
        guard.note_failure(1001.0)
        guard.note_failure(1002.0)
        self.assertTrue(guard.force_direct_cast())


class DirectEscapeMainLoopTests(unittest.TestCase):
    def test_school_gets_approach_disabled_after_repeated_no_progress(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        water = np.full(frame.shape[:2], 255, dtype=np.uint8)
        wl = np.zeros(frame.shape[:2], dtype=np.uint8)
        wl[100:520, 628:652] = 255
        seg_res = InlandSegResult(
            white_line_mask=wl,
            water_mask=water,
            white_line_px=int(np.count_nonzero(wl)),
            water_px=water.size,
        )
        fake_seg = SimpleNamespace(backend="onnxruntime", segment=lambda *_a, **_kw: seg_res)
        fish = FishShadow(820, 340, 900, 75, (780, 315, 80, 50), 260)

        class _MinimalRuntime:
            display_profile = ilf.DisplayProfile.WINDOWED
            capture_horizontal_scale = 1.0
            capture_vertical_scale = 1.0
            stopped = False
            controller = object()

            def capture(self) -> np.ndarray:
                return frame

            def sleep(self, _s: float) -> None:
                return None

            def log(self, _msg: str, **_kw: object) -> None:
                return None

            def find_text(self, *_a: object, **_kw: object) -> None:
                return None

        class _MinimalAdapter:
            bindings = SimpleNamespace(get=lambda _k: SimpleNamespace(kind="key", code=87))

            def check(self) -> None:
                return None

            def foreground(self) -> bool:
                return False

            def _down(self, _b: object) -> None:
                return None

            def release_key(self, _code: int) -> None:
                return None

            def wait(self, _s: float, **_kw: object) -> None:
                return None

            def release(self) -> None:
                return None

        fake_tracker = SimpleNamespace(
            try_detect_account=lambda *_a, **_kw: None,
            finish=lambda **_kw: True,
            fish_rarity={},
            account_key="default",
        )
        calls: list[tuple[object, object]] = []

        def _fake_school(*_a: object, **kw: object) -> tuple[str, float]:
            calls.append((kw.get("approach_shore"), kw.get("water_bank_side")))
            if len(calls) < 3:
                return ("continue", 0.0)
            return ("stop", 0.0)

        def _guard() -> PatrolStallGuard:
            # explore_s=0 keeps this loop test instant; the exploration pause
            # itself is covered by the round-3 guard tests.
            return PatrolStallGuard(explore_s=0.0, no_cast_escape_s=1e9)

        with (
            patch.object(ilf, "get_inland_segmenter", return_value=fake_seg),
            patch.object(ilf, "get_fish_detector", return_value=object()),
            patch.object(ilf, "detect_inland_fish_shadows", return_value=[fish]),
            patch.object(ilf, "is_ready_to_cast_inland", return_value=True),
            patch.object(ilf, "_confirm_inland_fish", return_value=(fish, frame)),
            patch.object(ilf, "_run_confirmed_school_session", side_effect=_fake_school),
            patch.object(ilf, "ensure_fishing_rod_equipped", return_value=True),
            patch.object(ilf, "_clear_startup_blocking_popup", return_value=False),
            patch.object(ilf, "ensure_walk_mode", return_value=None),
            patch.object(ilf, "pitch_to_top_down", return_value=None),
            patch.object(ilf, "relative_camera", return_value=None),
            patch.object(ilf, "FishingSessionTracker", return_value=fake_tracker),
            patch.object(
                ilf,
                "CoastalSampleCollector",
                return_value=SimpleNamespace(submit=lambda *_a, **_kw: False),
            ),
            patch.object(ilf, "PatrolStallGuard", side_effect=_guard),
            patch("maapetit.agent.telemetry.record_task_metrics"),
            patch.object(cast_aim_mapping, "ensure_cast_aim_ready", return_value=None),
        ):
            ilf.run_inland_lake_fishing(
                _MinimalRuntime(),  # type: ignore[arg-type]
                _MinimalAdapter(),  # type: ignore[arg-type]
                {"cast_strategy": "independent_reticle", "auto_eat": False},
                plan_line_fn=ilf.plan_white_line_contour_2d,
                fishing_vision=SimpleNamespace(
                    bite_ready=True, tool_tab_ready=False, rod_action_ready=False
                ),  # type: ignore[arg-type]
                coastal_vision=SimpleNamespace(reticle_ready=True),  # type: ignore[arg-type]
                food_vision=SimpleNamespace(ready=False),  # type: ignore[arg-type]
                dialogue_detector=SimpleNamespace(detect=lambda _f: None),  # type: ignore[arg-type]
                network_guard=SimpleNamespace(
                    check_and_recover=lambda _rt, f, **_kw: ilf.NetworkOk(frame=f)
                ),  # type: ignore[arg-type]
            )
        self.assertEqual(len(calls), 3)
        # The first two attempts still use the normal approach path; the third
        # one, after two no-progress attempts, must skip the approach.
        self.assertEqual(calls[0], (True, 0))
        self.assertEqual(calls[2], (False, 0))


if __name__ == "__main__":
    unittest.main()
