"""Pre-aim recenter after a water-edge approach (round 5).

The 2026-12-22 one-hour run showed 8 ``out_of_range`` cancellations, all with
the cast target left of the player center after the water-bank approach.  The
measured forward-reach band is radial and was calibrated with the fish
straight ahead; an off-axis fish still passes it, but the reticle clamps at
the middle of the screen.  These tests cover the pre-aim camera recenter and
its school wiring.
"""

from __future__ import annotations

import math
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np

from maapetit.agent.action import inland_lake_fishing as ilf
from maapetit.agent.action import cast_aim_mapping
from maapetit.agent.action.inland.stall_guard import PatrolStallGuard
from maapetit.agent.cast_aim_forward_reach import DEFAULT_PLAYER_CENTER
from maapetit.agent.coastal_vision import FishShadow
from maapetit.agent.inland_ai import InlandSegResult
from maapetit.agent.inland_turn_reach import (
    TurnResult,
    TurnScan,
    bearing_from_up_deg,
    recenter_for_aim,
)


def make_fish(cx: float, cy: float) -> FishShadow:
    return FishShadow(
        cx=float(cx),
        cy=float(cy),
        area_px=400,
        peak_contrast=0.4,
        box=(int(cx) - 8, int(cy) - 8, int(cx) + 8, int(cy) + 8),
        dist_to_player=float(math.hypot(cx - 640.0, cy - 420.0)),
    )


class FakeVision:
    tool_tab_ready = True
    rod_action_ready = False
    is_fishing_rod_active = False

    def is_tool_visible(self, frame: object) -> bool:
        return True

    def is_fishing_rod_equipped(self, frame: object) -> bool:
        return True


class FakeRuntime:
    def __init__(self) -> None:
        self.stopped = False
        self.controller = object()
        self.sleeps: list[float] = []
        self.logs: list[str] = []

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(float(seconds))

    def log(self, message: str, **kwargs: object) -> None:
        self.logs.append(str(message))


class RecenterForAimTests(unittest.TestCase):
    def test_aligned_target_never_captures_or_moves(self) -> None:
        def scan_view() -> TurnScan:
            raise AssertionError("aligned target must not trigger a capture")

        def move_fn(_dx: int) -> bool:
            raise AssertionError("aligned target must not move the camera")

        fish = make_fish(610.0, 200.0)  # -7.8 degrees, inside the tolerance
        self.assertLessEqual(abs(bearing_from_up_deg(fish.cx, fish.cy)), 10.0)
        result = recenter_for_aim(
            FakeRuntime(),
            FakeVision(),
            fish,
            object(),
            guard_status="ok",
            scan_view=scan_view,
            move_fn=move_fn,
        )
        self.assertIsNone(result)

    def test_off_axis_target_turns_camera_until_forward(self) -> None:
        runtime = FakeRuntime()
        vision = FakeVision()
        radius = 200.0
        center_x, center_y = DEFAULT_PLAYER_CENTER
        state = {"bearing": -60.0, "scans": 0}
        ppd = 8.2

        def fish_at_current_bearing() -> FishShadow:
            rad = math.radians(state["bearing"])
            return make_fish(
                center_x + radius * math.sin(rad),
                center_y - radius * math.cos(rad),
            )

        def scan_view() -> TurnScan:
            state["scans"] += 1
            return TurnScan(
                frame=object(), seg_res=None, water_mask=None, fishes=(fish_at_current_bearing(),)
            )

        moves: list[int] = []

        def move_fn(dx: int) -> bool:
            moves.append(int(dx))
            state["bearing"] -= float(dx) / ppd
            return True

        original = fish_at_current_bearing()
        result = recenter_for_aim(
            runtime,
            vision,
            original,
            object(),
            guard_status="ok",
            scan_view=scan_view,
            px_per_deg=ppd,
            move_fn=move_fn,
        )
        assert result is not None
        self.assertEqual(result.status, "aligned")
        self.assertEqual(result.direction, "left")
        self.assertTrue(moves)
        self.assertTrue(all(dx < 0 for dx in moves))
        self.assertIsNotNone(result.target)
        self.assertLessEqual(abs(bearing_from_up_deg(result.target.cx, result.target.cy)), 10.0)
        self.assertEqual(state["scans"], len(moves) + 1)
        self.assertTrue(all(0.0 < sleep <= 0.1 for sleep in runtime.sleeps))

    def test_lost_target_during_recenter_abandons(self) -> None:
        runtime = FakeRuntime()
        vision = FakeVision()
        original = make_fish(500.0, 200.0)
        state = {"moved": 0, "scans": 0}

        def move_fn(_dx: int) -> bool:
            state["moved"] += 1
            return True

        def scan_view() -> TurnScan:
            state["scans"] += 1
            if state["moved"] == 0:
                return TurnScan(frame=object(), seg_res=None, water_mask=None, fishes=(original,))
            return TurnScan(frame=object(), seg_res=None, water_mask=None, fishes=())

        result = recenter_for_aim(
            runtime,
            vision,
            original,
            object(),
            guard_status="ok",
            scan_view=scan_view,
            move_fn=move_fn,
        )
        assert result is not None
        self.assertEqual(result.status, "abandoned")
        self.assertEqual(result.reason, "target_lost_or_moved")
        self.assertEqual(state["moved"], 1)
        self.assertEqual(state["scans"], 2)

    def test_unsafe_or_blocked_state_skips_recenter(self) -> None:
        moves: list[int] = []
        result = recenter_for_aim(
            FakeRuntime(),
            FakeVision(),
            make_fish(500.0, 200.0),
            object(),
            guard_status="blocked",
            scan_view=lambda: None,
            move_fn=lambda dx: moves.append(dx) or True,
        )
        self.assertIsNone(result)
        self.assertEqual(moves, [])

    def test_unverifiable_idle_hud_keeps_original_aim_path(self) -> None:
        class UncheckableVision:
            tool_tab_ready = False
            rod_action_ready = False

        moves: list[int] = []
        result = recenter_for_aim(
            FakeRuntime(),
            UncheckableVision(),
            make_fish(500.0, 200.0),
            object(),
            guard_status="ok",
            scan_view=lambda: None,
            move_fn=lambda dx: moves.append(dx) or True,
        )
        self.assertIsNone(result)
        self.assertEqual(moves, [])

    def test_recenter_uses_injected_turn_function(self) -> None:
        target = make_fish(500.0, 200.0)
        sentinel = TurnResult(
            "aligned",
            "aligned",
            "left",
            target,
            object(),
            None,
            None,
            0.2,
            10.0,
        )
        calls: list[tuple[tuple[object, ...], dict[str, object]]] = []

        def fake_turn(*args: object, **kwargs: object) -> TurnResult:
            calls.append((args, kwargs))
            return sentinel

        result = recenter_for_aim(
            FakeRuntime(),
            FakeVision(),
            target,
            object(),
            guard_status="ok",
            scan_view=lambda: None,
            turn_fn=fake_turn,
        )
        self.assertIs(result, sentinel)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][1]["guard_status"], "ok")


class PreaimRecenterSchoolTests(unittest.TestCase):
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

    def _run(self, **overrides):
        patrol = SimpleNamespace(restore_pitch_quick=lambda *a, **k: None)
        with patch.object(
            ilf,
            "_fish_confirmed_target",
            return_value=ilf._FishAttemptOutcome("stop"),
        ) as confirm:
            status, skip_until = ilf._run_confirmed_school_session(
                FakeRuntime(), Mock(), patrol, **self._school_kwargs(**overrides)
            )
        return status, skip_until, confirm

    def test_recenter_updates_target_and_frame_before_aim(self) -> None:
        fish = make_fish(480.0, 210.0)
        fresh = make_fish(622.0, 204.0)
        fresh_frame = np.full((720, 1280, 3), 7, dtype=np.uint8)
        calls: list[tuple[FishShadow, object]] = []

        def recenter(target: FishShadow, frame: object) -> TurnResult:
            calls.append((target, frame))
            return TurnResult(
                "aligned",
                "aligned",
                "left",
                fresh,
                fresh_frame,
                None,
                None,
                0.8,
                8.2,
            )

        status, _, confirm = self._run(
            initial_target=fish,
            initial_frame=np.zeros((720, 1280, 3), dtype=np.uint8),
            preaim_recenter=recenter,
        )
        self.assertEqual(status, "stop")
        self.assertEqual(len(calls), 1)
        self.assertIs(calls[0][0], fish)
        self.assertIs(confirm.call_args.kwargs["target"], fresh)
        self.assertIs(confirm.call_args.kwargs["target_frame"], fresh_frame)

    def test_recenter_none_keeps_confirmed_target(self) -> None:
        fish = make_fish(480.0, 210.0)
        status, _, confirm = self._run(
            initial_target=fish,
            preaim_recenter=lambda _target, _frame: None,
        )
        self.assertEqual(status, "stop")
        self.assertIs(confirm.call_args.kwargs["target"], fish)

    def test_abandoned_recenter_skips_aim_and_adds_skip_zone(self) -> None:
        fish = make_fish(480.0, 210.0)
        lost = make_fish(463.0, 205.0)
        skip_zones: list[tuple[float, float, float]] = []
        status, skip_until, confirm = self._run(
            initial_target=fish,
            skip_zones=skip_zones,
            preaim_recenter=lambda _target, _frame: TurnResult(
                "abandoned", "target_lost_or_moved", "left", lost, None, None, None, 0.4, 8.2
            ),
        )
        self.assertEqual(status, "continue")
        self.assertGreater(skip_until, 0.0)
        confirm.assert_not_called()
        self.assertEqual(len(skip_zones), 1)
        self.assertEqual(skip_zones[0][:2], (lost.cx, lost.cy))

    def test_deferred_recenter_retries_without_aim_or_skip_zone(self) -> None:
        fish = make_fish(480.0, 210.0)
        skip_zones: list[tuple[float, float, float]] = []
        status, skip_until, confirm = self._run(
            initial_target=fish,
            skip_zones=skip_zones,
            preaim_recenter=lambda _target, _frame: TurnResult(
                "deferred", "not_safe_idle", "left", fish, None, None, None, 0.0, 8.2
            ),
        )
        self.assertEqual(status, "continue")
        self.assertGreater(skip_until, 0.0)
        confirm.assert_not_called()
        self.assertEqual(skip_zones, [])


class PreaimMainLoopWiringTests(unittest.TestCase):
    def test_main_loop_passes_preaim_recenter_to_school(self) -> None:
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
        calls: list[dict[str, object]] = []

        def _fake_school(*_a: object, **kw: object) -> tuple[str, float]:
            calls.append(kw)
            return ("stop", 0.0)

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
            patch.object(ilf, "PatrolStallGuard", side_effect=lambda: PatrolStallGuard()),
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
        self.assertGreaterEqual(len(calls), 1)
        self.assertTrue(callable(calls[0].get("preaim_recenter")))


if __name__ == "__main__":
    unittest.main()
