from __future__ import annotations

from dataclasses import replace
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np

from maapetit.agent import coastal_vision as cv_mod
from maapetit.agent import cast_aim_entry as entry_mod
from maapetit.agent import fishing_vision as fv_mod
from maapetit.agent.cast_aim_prediction import (
    INITIAL_SPEED_MAX_PX_S,
    MAX_LEAD_S,
    MAX_LEAD_PX,
    MIN_LEAD_SPEED_PX_S,
    MIN_SPEED_RANGE_PX_S,
    SPEED_TIGHTEN_STEP_PX_S,
    MovingSpeedRange,
)


class MovingSpeedRangeTests(unittest.TestCase):
    def test_range_starts_at_the_measured_tracker_ceiling_and_excludes_faster_shadows(self) -> None:
        state = MovingSpeedRange()
        self.assertTrue(state.within_range(INITIAL_SPEED_MAX_PX_S, 0.0))
        self.assertTrue(state.within_range(0.0, INITIAL_SPEED_MAX_PX_S))
        self.assertFalse(state.within_range(INITIAL_SPEED_MAX_PX_S + 0.01, 0.0))
        self.assertFalse(state.within_range(float("nan"), 0.0))
        self.assertFalse(state.within_range(float("inf"), 0.0))
        self.assertEqual(state.max_speed_px_s, INITIAL_SPEED_MAX_PX_S)
        self.assertEqual(state.accepted, 0)

    def test_lead_duration_comes_from_the_learned_range_and_is_off_when_the_range_is_off(self) -> None:
        state = MovingSpeedRange()
        self.assertAlmostEqual(state.lead_s, MAX_LEAD_S)
        self.assertAlmostEqual(state.offset(80.0, 60.0)[0], 28.8)
        self.assertAlmostEqual(state.offset(80.0, 60.0)[1], 21.6)
        self.assertAlmostEqual(state.lead_px(80.0, 60.0), 36.0)
        self.assertEqual(state.offset(0.0, INITIAL_SPEED_MAX_PX_S), (0.0, MAX_LEAD_PX))

        state.max_speed_px_s = 60.0
        expected_lead = MAX_LEAD_S * (60.0 - MIN_SPEED_RANGE_PX_S) / (
            INITIAL_SPEED_MAX_PX_S - MIN_SPEED_RANGE_PX_S
        )
        self.assertAlmostEqual(state.lead_s, expected_lead)
        dx, dy = state.offset(50.0, 0.0)
        self.assertAlmostEqual(dx, 50.0 * expected_lead)
        self.assertEqual(dy, 0.0)
        # A shadow above the learned range gets no prediction; it waits for the gate.
        self.assertEqual(state.offset(60.0 / 0.9, 0.0), (0.0, 0.0))
        self.assertEqual(state.offset(MIN_LEAD_SPEED_PX_S - 1.0, 0.0), (0.0, 0.0))

        state.max_speed_px_s = MIN_SPEED_RANGE_PX_S
        self.assertEqual(state.lead_s, 0.0)
        self.assertEqual(state.offset(40.0, 0.0), (0.0, 0.0))

    def test_only_accepted_in_range_moving_solids_are_counted(self) -> None:
        state = MovingSpeedRange()
        state.record_solid(50.0, 120.0)
        self.assertEqual(state.accepted, 1)
        self.assertAlmostEqual(state.last_accepted_speed_px_s or 0.0, 130.0)
        state.record_solid(250.0, 0.0)
        state.record_solid(float("nan"), 0.0)
        self.assertEqual(state.accepted, 1)
        self.assertEqual(state.escapes, 0)

    def test_a_failed_solid_recheck_tightens_by_a_step_until_the_floor(self) -> None:
        state = MovingSpeedRange()
        self.assertTrue(state.tighten(100.0, 0.0))
        self.assertEqual(state.escapes, 1)
        self.assertEqual(state.max_speed_px_s, 100.0 - SPEED_TIGHTEN_STEP_PX_S)
        self.assertEqual(state.last_rejected_speed_px_s, 100.0)
        self.assertFalse(state.within_range(100.0, 0.0))

        self.assertTrue(state.tighten(94.0, 0.0))
        self.assertEqual(state.max_speed_px_s, 94.0 - SPEED_TIGHTEN_STEP_PX_S)
        self.assertTrue(state.tighten(88.0, 0.0))
        self.assertEqual(state.max_speed_px_s, 88.0 - SPEED_TIGHTEN_STEP_PX_S)
        self.assertTrue(state.tighten(19.0, 0.0))
        self.assertEqual(state.max_speed_px_s, MIN_SPEED_RANGE_PX_S)
        self.assertFalse(state.tighten(100.0, 0.0))
        self.assertEqual(state.max_speed_px_s, MIN_SPEED_RANGE_PX_S)
        self.assertEqual(state.escapes, 5)
        self.assertEqual(state.lead_s, 0.0)

    def test_invalid_failed_samples_do_not_tighten(self) -> None:
        state = MovingSpeedRange()
        self.assertFalse(state.tighten(float("nan"), 0.0))
        self.assertEqual(state.max_speed_px_s, INITIAL_SPEED_MAX_PX_S)
        self.assertEqual(state.escapes, 0)


class AdaptiveSteeringTests(unittest.TestCase):
    class _Servo:
        _last_route_detoured = False

        def __init__(self) -> None:
            self.calls: list[tuple[float, float, float, bool]] = []

        def approach_move(
            self,
            _ret: cv_mod.CastReticle,
            x: float,
            y: float,
            dist: float,
            *,
            direct: bool = False,
            center: bool = False,
        ) -> tuple[int, int]:
            self.calls.append((x, y, dist, direct))
            return (3, -1)

        def probe_move(
            self, _ret: cv_mod.CastReticle, _phase: cv_mod._MicroProbing
        ) -> tuple[int, int]:
            raise AssertionError("adaptive lead must not start the legacy six-way micro-probe")

    def _target(self) -> cv_mod._TrackedFish:
        fish = cv_mod.FishShadow(
            500.0, 320.0, 300, 40.0, (480, 300, 40, 40), 80.0, False, "ai_fish"
        )
        return cv_mod._TrackedFish.from_live(fish, 0.0)

    def _runtime(self) -> SimpleNamespace:
        return SimpleNamespace(log=lambda *a, **kw: None)

    def test_adaptive_lead_replaces_legacy_velocity_lead_and_suppresses_micro_probe(self) -> None:
        servo = self._Servo()
        target = self._target()
        ret = cv_mod.CastReticle("miss", 500, 320, 0.9, 0.4, 8, 50)
        evidence = cv_mod._AimEvidence(last_frame=np.zeros((720, 1280, 3), dtype=np.uint8))

        result = cv_mod._compute_steering_step(
            cv_mod._ApproachTarget(target=target),
            ret,
            servo,  # type: ignore[arg-type]
            predictive_lead=True,
            evidence=evidence,
            runtime=self._runtime(),  # type: ignore[arg-type]
            adaptive_lead=(10.0, 0.0),
            suppress_micro_probe=True,
        )
        self.assertIsInstance(result, cv_mod._SteeringMove)
        assert isinstance(result, cv_mod._SteeringMove)
        self.assertEqual(result.move, (3, -1))
        self.assertIsInstance(result.phase, cv_mod._ApproachTarget)
        self.assertEqual(servo.calls, [(510.0, 320.0, 10.0, False)])

    def test_adaptive_lead_exits_an_existing_micro_probe(self) -> None:
        servo = self._Servo()
        target = self._target()
        ret = cv_mod.CastReticle("miss", 505, 320, 0.9, 0.4, 8, 50)
        evidence = cv_mod._AimEvidence(last_frame=np.zeros((720, 1280, 3), dtype=np.uint8))
        probing = cv_mod._MicroProbing(target=target, anchor=(500.0, 320.0), scale=1.0, step=3)

        result = cv_mod._compute_steering_step(
            probing,
            ret,
            servo,  # type: ignore[arg-type]
            predictive_lead=False,
            evidence=evidence,
            runtime=self._runtime(),  # type: ignore[arg-type]
            adaptive_lead=(10.0, 0.0),
            suppress_micro_probe=True,
        )
        self.assertIsInstance(result, cv_mod._SteeringMove)
        assert isinstance(result, cv_mod._SteeringMove)
        self.assertIsInstance(result.phase, cv_mod._ApproachTarget)
        self.assertEqual(servo.calls, [(510.0, 320.0, 5.0, False)])


class AdaptiveVerifiedHitTests(unittest.TestCase):
    class _Servo:
        gain_x = 4.0
        gain_y = 4.0

        def __init__(self) -> None:
            self.send_calls: list[tuple[int, int]] = []

        def send_single(
            self,
            _controller: object,
            _ret: cv_mod.CastReticle,
            dx: int,
            dy: int,
            **_kwargs: object,
        ) -> None:
            self.send_calls.append((dx, dy))

    def _confirm(self, *, skip_center_nudge: bool) -> tuple[object, _Servo]:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        fish = cv_mod.FishShadow(
            130.0, 100.0, 300, 40.0, (110, 80, 40, 40), 80.0, False, "ai_fish"
        )
        ret = cv_mod.CastReticle("hit", 100, 100, 0.95, 0.99, 0, 200)
        current = cv_mod._TrackedFish.from_live(fish, 0.0)
        runtime = SimpleNamespace(
            controller=object(),
            capture=lambda: frame,
            stopped=False,
            log=lambda *a, **kw: None,
        )
        servo = self._Servo()
        evidence = cv_mod._AimEvidence(last_frame=frame)
        result = cv_mod._confirm_verified_hit(
            ret=ret,
            phase=cv_mod._ApproachTarget(target=current),
            now_t=10.0,
            aim_deadline=20.0,
            center_nudges_done=0,
            quality_policy="all",
            runtime=runtime,  # type: ignore[arg-type]
            servo=servo,  # type: ignore[arg-type]
            evidence=evidence,
            detect_reticle=lambda _frame, _hint: ret,
            scan_fish=lambda _frame, _hint, _first: [fish],
            abort_check=None,
            move_fn=lambda *a, **kw: None,
            monotonic_fn=lambda: 10.0,
            skip_center_nudge=skip_center_nudge,
        )
        return result, servo

    def test_moving_prediction_skips_the_centroid_nudge_and_releases_on_solid(self) -> None:
        result, servo = self._confirm(skip_center_nudge=True)
        self.assertIsInstance(result, cv_mod._ExitHitLocked)
        self.assertEqual(servo.send_calls, [])

    def test_legacy_off_center_lock_can_still_use_one_center_nudge(self) -> None:
        result, servo = self._confirm(skip_center_nudge=False)
        self.assertIsInstance(result, cv_mod._RecheckContinue)
        assert isinstance(result, cv_mod._RecheckContinue)
        self.assertTrue(result.center_nudge_used)
        self.assertEqual(len(servo.send_calls), 1)


class MovingSpeedGateCoreTests(unittest.TestCase):
    def _run(
        self,
        *,
        vx: float = 100.0,
        adaptive_predict: bool = True,
        ret_state: str = "hit",
        tracker: cv_mod.CoastalAdaptiveTracker | None = None,
        confirm_effect=None,
        refresh_speeds: list[float] | None = None,
        steering_effect=None,
    ):
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        fish = cv_mod.FishShadow(
            500.0, 300.0, 300, 80.0, (460, 260, 80, 80), 400.0, False, "ai_fish"
        )
        moving = replace(
            cv_mod._TrackedFish.from_live(fish, 0.0),
            vx=vx,
            vy=0.0,
            vel_samples=2,
        )
        ret = cv_mod.CastReticle(ret_state, 510, 300, 0.96, 0.96, 0, 180)
        clock = [0.0]
        logs: list[str] = []

        def sleep(seconds: float) -> None:
            clock[0] += max(0.0, float(seconds))

        runtime = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture_vertical_scale=1.0,
            capture=lambda: frame,
            sleep=sleep,
            find_text=lambda *a, **kw: None,
            log=lambda message, **kw: logs.append(str(message)),
        )
        adapter = SimpleNamespace(release=lambda: None, check=lambda: None)
        coastal = SimpleNamespace(detect_cast_reticle=lambda _frame, **_kw: ret)
        fishing = SimpleNamespace(tool_tab_ready=False, rod_action_ready=False)
        active_tracker = tracker or cv_mod.CoastalAdaptiveTracker()
        confirm_calls: list[tuple[object, cv_mod.CastReticle]] = []
        refresh_calls: list[float] = []
        steering_calls: list[dict[str, object]] = []
        speeds = list(refresh_speeds or [])

        def confirm(*, ret: cv_mod.CastReticle, phase: cv_mod._ApproachTarget, **kwargs: object):
            confirm_calls.append((phase, ret))
            if confirm_effect is not None:
                return confirm_effect(len(confirm_calls), phase, ret, kwargs)
            return cv_mod._ExitHitLocked(ret=ret, aim_frame=frame, target=phase.target)

        def refresh(phase, _ret, _fishes, now_t, **_kwargs):
            refresh_calls.append(now_t)
            speed = speeds[min(len(refresh_calls) - 1, len(speeds) - 1)] if speeds else vx
            return cv_mod._ApproachTarget(
                target=replace(moving, vx=speed, vy=0.0, vel_samples=2)
            )

        def steering(phase, ret, _servo, **kwargs):
            steering_calls.append({"phase": phase, "ret": ret, **kwargs})
            if steering_effect is not None:
                return steering_effect(phase, ret, kwargs)
            return cv_mod._SteeringMove(phase=phase, move=None, direct=False)

        with (
            patch.object(entry_mod._TrackedFish, "from_initial", return_value=moving),
            patch.object(entry_mod, "_confirm_verified_hit", side_effect=confirm),
            patch.object(entry_mod, "_refresh_phase_from_scan", side_effect=refresh),
            patch.object(entry_mod, "_compute_steering_step", side_effect=steering),
            patch.object(entry_mod._CastAimReticleServo, "calibrate"),
            patch("maapetit.agent.navigation.controller.relative_camera", return_value=True),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch("maapetit.agent.task_control.task_time.monotonic", side_effect=lambda: clock[0]),
        ):
            result = entry_mod._aim_and_cast_reticle_v2_core(
                runtime,  # type: ignore[arg-type]
                adapter,  # type: ignore[arg-type]
                coastal,  # type: ignore[arg-type]
                fishing,  # type: ignore[arg-type]
                mode="strict",
                initial_target=fish,
                ocean_side="left",
                timeout_s=2.0,
                verify_fish_before_release=True,
                predictive_lead=True,
                tracker=active_tracker,
                adaptive_predict=adaptive_predict,
            )
        return result, active_tracker, confirm_calls, refresh_calls, steering_calls, logs, clock[0]

    def test_a_moving_shadow_inside_the_range_passes_the_recheck_and_counts_as_accepted(self) -> None:
        speed_range = MovingSpeedRange(max_speed_px_s=120.0)
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.moving_speed_range = speed_range
        result, tracker, confirm, refresh, steering, logs, _elapsed = self._run(tracker=tracker)
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertEqual(len(confirm), 1)
        self.assertEqual(refresh, [])
        self.assertEqual(steering, [])
        self.assertEqual(speed_range.max_speed_px_s, 120.0)
        self.assertEqual(speed_range.accepted, 1)
        self.assertAlmostEqual(speed_range.last_accepted_speed_px_s or 0.0, 100.0)
        self.assertTrue(any("在已测可放行范围" in message for message in logs))

    def test_a_fast_shadow_waits_locked_without_a_release_check_until_a_fresh_slow_sample(self) -> None:
        speed_range = MovingSpeedRange(max_speed_px_s=100.0)
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.moving_speed_range = speed_range
        result, tracker, confirm, refresh, steering, logs, elapsed = self._run(
            vx=300.0,
            tracker=tracker,
            refresh_speeds=[280.0, 80.0],
        )
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertEqual(len(refresh), 2)
        self.assertEqual(len(confirm), 1)
        self.assertEqual(steering, [])
        self.assertGreaterEqual(elapsed, 0.09)
        self.assertEqual(speed_range.accepted, 1)
        self.assertAlmostEqual(speed_range.last_accepted_speed_px_s or 0.0, 80.0)
        self.assertTrue(any("保持实线锁定" in message and "加速" not in message for message in logs))
        self.assertTrue(any("鱼影已减速到可放行范围" in message for message in logs))

    def test_an_unmeasurable_fast_frame_also_keeps_waiting_instead_of_releasing(self) -> None:
        speed_range = MovingSpeedRange(max_speed_px_s=100.0)
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.moving_speed_range = speed_range
        result, tracker, confirm, refresh, steering, logs, elapsed = self._run(
            vx=300.0,
            tracker=tracker,
            refresh_speeds=[float("nan"), 90.0],
        )
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertEqual(len(refresh), 2)
        self.assertEqual(len(confirm), 1)
        self.assertGreaterEqual(elapsed, 0.09)
        self.assertEqual(speed_range.accepted, 1)
        self.assertTrue(any("暂时测不到它的完整速度" in message for message in logs))

    def test_failed_solid_recheck_tightens_the_range_and_carries_the_rejected_sample(self) -> None:
        speed_range = MovingSpeedRange(max_speed_px_s=120.0)
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.moving_speed_range = speed_range

        def confirm_effect(call: int, phase, ret, kwargs):
            if call == 1:
                cleared = replace(phase.target, vx=0.0, vy=0.0, vel_samples=0)
                return cv_mod._RecheckContinue(
                    phase=cv_mod._ApproachTarget(target=cleared),
                    ret=ret,
                    now_t=float(kwargs["now_t"]),
                    sleep_s=None,
                    center_nudge_used=False,
                )
            return cv_mod._ExitHitLocked(ret=ret, aim_frame=np.zeros((720, 1280, 3), dtype=np.uint8), target=phase.target)

        result, tracker, confirm, refresh, steering, logs, _elapsed = self._run(
            tracker=tracker,
            confirm_effect=confirm_effect,
            refresh_speeds=[80.0],
        )
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertEqual(len(confirm), 2)
        self.assertEqual(len(refresh), 1)
        self.assertEqual(len(steering), 1)
        self.assertEqual(speed_range.max_speed_px_s, 94.0)
        self.assertEqual(speed_range.escapes, 1)
        self.assertEqual(speed_range.accepted, 1)
        self.assertAlmostEqual(speed_range.last_accepted_speed_px_s or 0.0, 80.0)
        # After the failed recheck the cleared target still carries the rejected
        # sample for the next steering tick, so it cannot bypass the new limit.
        carried = steering[0]["phase"]
        assert isinstance(carried, cv_mod._ApproachTarget)
        self.assertAlmostEqual(carried.target.vx, 100.0)
        self.assertEqual(carried.target.vel_samples, 2)
        self.assertTrue(steering[0]["suppress_micro_probe"])
        self.assertEqual(steering[0]["adaptive_lead"], (0.0, 0.0))
        self.assertTrue(any("可放行速度上限收紧" in message for message in logs))

    def test_optional_lead_is_nonzero_only_when_the_switch_is_on(self) -> None:
        def steering_effect(phase, ret, _kwargs):
            return cv_mod._ExitHitLocked(ret=ret, aim_frame=np.zeros((720, 1280, 3), dtype=np.uint8), target=phase.target)

        _result, tracker, confirm, refresh, steering, _logs, _elapsed = self._run(
            vx=100.0,
            adaptive_predict=True,
            ret_state="miss",
            refresh_speeds=[100.0],
            steering_effect=steering_effect,
        )
        self.assertEqual(confirm, [])
        self.assertEqual(len(refresh), 1)
        self.assertEqual(len(steering), 1)
        self.assertEqual(tracker.moving_speed_range.accepted, 0)
        lead = steering[0]["adaptive_lead"]
        self.assertIsInstance(lead, tuple)
        self.assertGreater(lead[0], 0.0)
        self.assertEqual(lead[1], 0.0)
        self.assertTrue(steering[0]["suppress_micro_probe"])

        _result, tracker_off, confirm_off, _refresh_off, steering_off, _logs_off, _elapsed_off = self._run(
            vx=100.0,
            adaptive_predict=False,
            ret_state="miss",
            refresh_speeds=[100.0],
            steering_effect=steering_effect,
        )
        self.assertEqual(confirm_off, [])
        self.assertEqual(len(steering_off), 1)
        self.assertEqual(steering_off[0]["adaptive_lead"], (0.0, 0.0))
        self.assertFalse(steering_off[0]["suppress_micro_probe"])
        self.assertEqual(tracker_off.moving_speed_range.accepted, 0)

    def test_optional_lead_remains_off_for_a_faster_shadow_even_when_the_switch_is_on(self) -> None:
        def steering_effect(phase, ret, _kwargs):
            return cv_mod._ExitHitLocked(ret=ret, aim_frame=np.zeros((720, 1280, 3), dtype=np.uint8), target=phase.target)

        _result, tracker, _confirm, _refresh, steering, _logs, _elapsed = self._run(
            vx=250.0,
            adaptive_predict=True,
            ret_state="miss",
            refresh_speeds=[250.0],
            steering_effect=steering_effect,
        )
        self.assertEqual(len(steering), 1)
        self.assertEqual(tracker.moving_speed_range.max_speed_px_s, INITIAL_SPEED_MAX_PX_S)
        self.assertEqual(steering[0]["adaptive_lead"], (0.0, 0.0))
        self.assertTrue(steering[0]["suppress_micro_probe"])


if __name__ == "__main__":
    unittest.main()
