from __future__ import annotations

from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np

from maapetit.agent import coastal_vision as cv
from maapetit.agent.action import inland_lake_fishing as ilf
from maapetit.agent.coastal_vision import (
    CastAimTuning,
    CastReticle,
    CoastalAdaptiveTracker,
    FishShadow,
)
from maapetit.agent.fishing_shared import CastReelTiming
from maapetit.agent.navigation.line_contour import LineContour2DPlan
from maapetit.agent.task_control import TaskStopped


def _frame() -> np.ndarray:
    return np.zeros((720, 1280, 3), dtype=np.uint8)


def _fish(cx: float, cy: float) -> FishShadow:
    return FishShadow(
        cx=cx,
        cy=cy,
        area_px=900,
        peak_contrast=75.0,
        box=(int(cx) - 20, int(cy) - 15, 40, 30),
        dist_to_player=abs(cx - 640.0),
        is_gold=False,
        source="ai_fish",
    )


class _LogRuntime:
    def __init__(self) -> None:
        self.controller = object()
        self.stopped = False
        self.logs: list[str] = []

    def capture(self) -> np.ndarray:
        return _frame()

    def sleep(self, _seconds: float) -> None:
        return None

    def log(self, message: str, **_kwargs: object) -> None:
        self.logs.append(message)


class CastAimPolicyIsolationTests(unittest.TestCase):
    def test_shared_defaults_stay_conservative_and_inland_opt_in_is_explicit(self) -> None:
        default = CastAimTuning()
        self.assertEqual(default.aim_step_settle_s, 0.065)
        self.assertEqual(default.direct_settle_s, 0.120)
        self.assertEqual(default.direct_sample_gap_s, 0.030)
        self.assertEqual(default.response_timeout_s, 0.45)
        self.assertEqual(default.chunk_gap_s, 0.012)
        self.assertEqual(default.approach_far_max_dx, 320)
        self.assertEqual(default.approach_near_scale, 0.55)
        self.assertEqual(default.max_center_nudges, 1)
        self.assertFalse(default.enhanced_local_fish_detection)
        self.assertFalse(default.center_lead_after_first)
        self.assertFalse(default.blind_accept_after_reanchor_misses)
        self.assertFalse(default.track_seen_reticle)
        self.assertEqual(default.cancel_pull_attempts, 7)
        self.assertEqual(default.cancel_retract_timeout_s, 2.6)
        self.assertEqual(default.cancel_retract_retries, 2)

        self.assertEqual(CastReelTiming().confirm_timeout_s, 2.2)
        self.assertEqual(CastReelTiming().confirm_poll_s, 0.12)
        self.assertEqual(CastReelTiming().bite_poll_s, 0.06)
        self.assertEqual(CastReelTiming().settle_no_toast_wait_s, 0.25)
        self.assertNotEqual(ilf.INLAND_CAST_AIM_TUNING, default)
        self.assertEqual(ilf.INLAND_CAST_AIM_TUNING.aim_step_settle_s, 0.016)
        self.assertEqual(ilf.INLAND_CAST_REEL_TIMING.bite_poll_s, 0.04)

    def test_servo_approach_envelope_changes_only_with_explicit_tuning(self) -> None:
        ret = CastReticle("miss", 500, 500, 0.9, 0.4, 8, 50)
        default = cv._ReticleServo(CoastalAdaptiveTracker(), vertical_scale=1.0)
        inland = cv._ReticleServo(
            CoastalAdaptiveTracker(), vertical_scale=1.0, tuning=ilf.INLAND_CAST_AIM_TUNING,
        )
        self.assertEqual(default.approach_move(ret, 900, 500, 400), (320, 0))
        self.assertEqual(inland.approach_move(ret, 900, 500, 400), (420, 0))
        self.assertEqual(default.approach_move(ret, 560, 500, 60), (106, 0))
        self.assertEqual(inland.approach_move(ret, 560, 500, 60), (161, 0))


class VerifiedHitPolicyTests(unittest.TestCase):
    def _verify(
        self,
        *,
        tuning: CastAimTuning,
        center_nudges_done: int,
        scanned: list[FishShadow],
        allow_blind_accept: bool = False,
        target: cv._TrackedFish | None = None,
        ret: CastReticle | None = None,
    ) -> tuple[object, list[tuple[int, int]], list[str]]:
        ret = ret or CastReticle("hit", 700, 350, 0.95, 0.9, 3, 200)
        target = target or cv._TrackedFish.from_live(_fish(700.0, 350.0), 9.9)
        runtime = _LogRuntime()
        moves: list[tuple[int, int]] = []

        def _move(_controller: object, dx: int, dy: int, **_kwargs: object) -> None:
            moves.append((dx, dy))

        result = cv._confirm_verified_hit(
            ret=ret,
            phase=cv._ApproachTarget(target=target),
            now_t=10.0,
            aim_deadline=20.0,
            center_nudges_done=center_nudges_done,
            quality_policy="all",
            runtime=runtime,
            servo=cv._ReticleServo(CoastalAdaptiveTracker(), vertical_scale=1.0),
            evidence=cv._AimEvidence(last_frame=_frame()),
            detect_reticle=lambda _frame, _hint=None: ret,
            scan_fish=lambda _frame, _exclude, _first: list(scanned),
            abort_check=None,
            move_fn=_move,
            monotonic_fn=lambda: 10.0,
            tuning=tuning,
            allow_blind_accept=allow_blind_accept,
        )
        return result, moves, runtime.logs

    def test_second_recenter_leads_a_moving_fish_only_in_opt_in_policy(self) -> None:
        scanned = [_fish(730.0, 350.0)]
        moving = cv._TrackedFish(
            x=725.0,
            y=350.0,
            area=900,
            is_gold=False,
            source="ai_fish",
            box=(705, 335, 40, 30),
            conf=None,
            last_seen_at=9.95,
            vx=50.0,
            vy=0.0,
            vel_samples=2,
            first_live_snap=False,
            live_synced=True,
        )

        default_res, default_moves, _ = self._verify(
            tuning=CastAimTuning(), center_nudges_done=1, scanned=scanned, target=moving,
        )
        self.assertIsInstance(default_res, cv._ExitHitLocked)
        self.assertEqual(default_moves, [])

        inland_res, inland_moves, _ = self._verify(
            tuning=ilf.INLAND_CAST_AIM_TUNING,
            center_nudges_done=1,
            scanned=scanned,
            target=moving,
        )
        self.assertIsInstance(inland_res, cv._RecheckContinue)
        assert isinstance(inland_res, cv._RecheckContinue)
        self.assertTrue(inland_res.center_nudge_used)
        self.assertEqual(len(inland_moves), 1)
        dx, dy = inland_moves[0]
        self.assertGreater(dx, round((730.0 - 700.0) * 3.2), "moving target must get forward lead")
        self.assertEqual(dy, 0)
        self.assertGreater(inland_res.phase.target.vx, 0.0)  # type: ignore[union-attr]
        self.assertEqual(inland_res.phase.target.vel_samples, 3)  # type: ignore[union-attr]

    def test_local_enhanced_detection_and_blind_accept_are_opt_in(self) -> None:
        far_only = [_fish(820.0, 350.0)]  # outside the 100 px verify radius, inside snap radius
        inner = _fish(700.0, 350.0)

        with patch.object(cv, "_enhanced_local_fish_detection", return_value=inner) as enhanced:
            default_res, default_moves, _ = self._verify(
                tuning=CastAimTuning(), center_nudges_done=0, scanned=far_only,
            )
        self.assertIsInstance(default_res, cv._RecheckContinue)
        assert isinstance(default_res, cv._RecheckContinue)
        self.assertTrue(default_res.relocated)
        self.assertEqual(default_moves, [])
        enhanced.assert_not_called()

        with patch.object(cv, "_enhanced_local_fish_detection", return_value=inner) as enhanced:
            inland_res, _, _ = self._verify(
                tuning=ilf.INLAND_CAST_AIM_TUNING, center_nudges_done=0, scanned=far_only,
            )
        self.assertIsInstance(inland_res, cv._ExitHitLocked)
        enhanced.assert_called_once()

        with patch.object(cv, "_enhanced_local_fish_detection", return_value=None):
            denied, _, _ = self._verify(
                tuning=CastAimTuning(), center_nudges_done=0, scanned=far_only,
            )
            allowed, _, logs = self._verify(
                tuning=CastAimTuning(),
                center_nudges_done=0,
                scanned=far_only,
                allow_blind_accept=True,
            )
        self.assertIsInstance(denied, cv._RecheckContinue)
        self.assertIsInstance(allowed, cv._ExitHitLocked)
        self.assertTrue(any("白实线稳定锁定" in line for line in logs))


class InlandHelperRegressionTests(unittest.TestCase):
    def test_cast_reach_gate_scales_the_1280x720_envelope_to_1610(self) -> None:
        self.assertTrue(ilf._inland_cast_reachable(_fish(640.0 + 515.0, 450.0)))
        self.assertFalse(ilf._inland_cast_reachable(_fish(640.0 + 516.0, 450.0)))

        sx, sy = 1600 / 1280.0, 1200 / 720.0
        anchor_x, anchor_y = 640.0 * sx, 450.0 * sy
        self.assertTrue(
            ilf._inland_cast_reachable(
                _fish(anchor_x + 515.0 * sx, anchor_y), frame_size=(1600, 1200),
            )
        )
        self.assertFalse(
            ilf._inland_cast_reachable(
                _fish(anchor_x + 516.0 * sx, anchor_y), frame_size=(1600, 1200),
            )
        )

    def test_watchdog_never_treats_normal_movement_or_gold_only_patrol_as_a_stall(self) -> None:
        kwargs = dict(
            last_progress_at=0.0,
            rescues=0,
            last_rescue_at=-999.0,
            last_action_at=0.0,
        )
        self.assertIsNone(ilf._inland_stuck_watchdog_decision(84.9, **kwargs))
        self.assertEqual(ilf._inland_stuck_watchdog_decision(85.0, **kwargs), "rescue")
        self.assertIsNone(ilf._inland_stuck_watchdog_decision(300.0, **kwargs, moving=True))
        self.assertIsNone(
            ilf._inland_stuck_watchdog_decision(300.0, **kwargs, target_quality="gold_only")
        )
        self.assertIsNone(
            ilf._inland_stuck_watchdog_decision(
                300.0, **{**kwargs, "rescues": 1}, target_quality="all",
            ),
            "watchdog may rescue once but must never end the task itself",
        )

    def test_prepare_stamina_frame_does_not_swallow_task_stopped(self) -> None:
        class _StoppingAdapter:
            def release(self) -> None:
                raise TaskStopped("user stopped")

        with self.assertRaises(TaskStopped):
            ilf._prepare_stamina_eat_frame(
                SimpleNamespace(stopped=False), _StoppingAdapter(), SimpleNamespace(), _frame(),
            )

        class _Adapter:
            def release(self) -> None:
                return None

        vision = SimpleNamespace(
            rod_action_ready=True,
            is_fishing_rod_active=lambda _frame: True,
        )
        runtime = SimpleNamespace(stopped=False, capture=_frame, sleep=lambda _s: None)
        with (
            patch.object(ilf, "is_idle_hud", return_value=False),
            patch.object(ilf.task_time, "monotonic", side_effect=[0.0, 2.0]),
            patch.object(ilf, "retract_cast_and_wait", side_effect=TaskStopped("user stopped")),
            self.assertRaises(TaskStopped),
        ):
            ilf._prepare_stamina_eat_frame(runtime, _Adapter(), vision, _frame())

    def test_retry_out_of_range_ahead_walks_slowly_then_reconfirms_same_target(self) -> None:
        frame = _frame()
        target = _fish(760.0, 350.0)
        patrol = SimpleNamespace(calls=[])

        def _step(_runtime: object, _adapter: object, _frame: np.ndarray, _plan: object, **kwargs: object):
            patrol.calls.append(kwargs)
            return ("moved", 14.0)

        patrol.step = _step  # type: ignore[attr-defined]
        runtime = SimpleNamespace(stopped=False, capture=lambda: frame, sleep=lambda _s: None)
        with (
            patch.object(ilf, "reacquire_nearby_fish", return_value=(target, frame)) as reacquire,
            patch.object(ilf, "_confirm_inland_fish", return_value=(target, frame)) as confirm,
        ):
            moved, confirmed = ilf._retry_out_of_range_ahead(
                runtime,
                object(),
                patrol,
                target,
                plan_frame=lambda _f: LineContour2DPlan(found=True, at_dead_end=False),
                segment_frame=lambda _f: None,
                detect_fish=lambda _f: [target],
                detect_fish_with_water=lambda _f, _wm: [target],
                target_quality="all",
                skip_zones=[],
            )

        self.assertEqual(moved, 28.0)
        self.assertEqual(confirmed, (target, frame))
        self.assertEqual(len(patrol.calls), 2)
        for call in patrol.calls:
            self.assertFalse(call["enable_sprint"])
            self.assertTrue(call["has_fish_candidate"])
            self.assertFalse(call["loop_at_end"])
            self.assertTrue(call["align_camera"])
        reacquire.assert_called_once()
        confirm.assert_called_once()

        with patch.object(ilf, "reacquire_nearby_fish") as never:
            moved_none, confirmed_none = ilf._retry_out_of_range_ahead(
                SimpleNamespace(stopped=True, capture=lambda: frame, sleep=lambda _s: None),
                object(),
                patrol,
                target,
                plan_frame=lambda _f: LineContour2DPlan(found=True, at_dead_end=False),
                segment_frame=lambda _f: None,
                detect_fish=lambda _f: [target],
                detect_fish_with_water=lambda _f, _wm: [target],
                target_quality="all",
                skip_zones=[],
            )
        self.assertEqual((moved_none, confirmed_none), (0.0, None))
        never.assert_not_called()


if __name__ == "__main__":
    unittest.main()
