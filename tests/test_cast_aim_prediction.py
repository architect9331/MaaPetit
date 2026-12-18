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
    INITIAL_LEAD_S,
    MAX_LEAD_PX,
    MAX_LEAD_S,
    WaterLayerLead,
)


class WaterLayerLeadTests(unittest.TestCase):
    def test_offset_follows_shadow_direction_but_never_uses_screen_speed_as_physical_speed(self) -> None:
        state = WaterLayerLead()
        dx, dy = state.offset(60.0, 80.0)
        self.assertAlmostEqual(dx, 6.0)
        self.assertAlmostEqual(dy, 8.0)
        self.assertAlmostEqual(state.lead_px(60.0, 80.0), 10.0)

        # A faster shadow only scales the candidate screen offset up to a bounded probe.
        self.assertEqual(state.offset(0.0, 1000.0), (0.0, MAX_LEAD_PX))
        self.assertEqual(state.offset(20.0, 0.0), (0.0, 0.0))
        self.assertEqual(state.offset(0.0, 0.0), (0.0, 0.0))
        state.lead_s = 0.0
        self.assertEqual(state.offset(0.0, 100.0), (0.0, 0.0))

    def test_forward_probe_is_bounded_and_incremental(self) -> None:
        state = WaterLayerLead()
        first = state.next_probe(100.0, 0.0)
        self.assertIsNotNone(first)
        assert first is not None
        self.assertAlmostEqual(first.target_lead_s, INITIAL_LEAD_S + 0.08)
        self.assertAlmostEqual(first.current_px, 10.0)
        self.assertAlmostEqual(first.target_px, 18.0)
        self.assertAlmostEqual(first.delta_x, 8.0)
        self.assertEqual(first.delta_y, 0.0)

        state.record_probe_success(first.target_lead_s)
        self.assertEqual(state.probes_ok, 1)
        self.assertIsNone(state.probe_ceiling_s)
        second = state.next_probe(100.0, 0.0)
        self.assertIsNotNone(second)
        assert second is not None
        self.assertAlmostEqual(second.delta_x, 8.0)

        self.assertIsNone(WaterLayerLead(lead_s=MAX_LEAD_S).next_probe(100.0, 0.0))
        low_speed = WaterLayerLead(lead_s=0.05).next_probe(30.0, 0.0)
        self.assertIsNotNone(low_speed)
        assert low_speed is not None
        self.assertAlmostEqual(low_speed.delta_x, 2.4)
        restarted = WaterLayerLead(lead_s=0.0).next_probe(26.0, 0.0)
        self.assertIsNotNone(restarted)
        assert restarted is not None
        self.assertAlmostEqual(restarted.delta_x, 2.08)

    def test_rolled_back_probe_records_a_ceiling_until_prediction_shrinks(self) -> None:
        state = WaterLayerLead()
        probe = state.next_probe(100.0, 0.0)
        self.assertIsNotNone(probe)
        assert probe is not None
        state.record_probe_back(probe.target_lead_s)
        self.assertEqual(state.lead_s, INITIAL_LEAD_S)
        self.assertAlmostEqual(state.probe_ceiling_s or 0.0, 0.18)
        self.assertEqual(state.probes_rolled_back, 1)
        self.assertIsNone(state.next_probe(100.0, 0.0))

        self.assertFalse(state.note_near_miss(1.0))
        self.assertTrue(state.note_near_miss(1.18))
        self.assertAlmostEqual(state.lead_s, 0.05)
        smaller = state.next_probe(100.0, 0.0)
        self.assertIsNotNone(smaller)
        assert smaller is not None
        self.assertAlmostEqual(smaller.target_lead_s, 0.13)
        self.assertAlmostEqual(smaller.delta_x, 8.0)

    def test_two_near_misses_shrink_lead_and_a_solid_resets_the_streak(self) -> None:
        state = WaterLayerLead()
        self.assertFalse(state.note_near_miss(2.0))
        self.assertFalse(state.note_near_miss(2.10))
        state.record_solid()
        self.assertFalse(state.note_near_miss(2.20))
        self.assertEqual(state.lead_s, INITIAL_LEAD_S)
        self.assertTrue(state.note_near_miss(2.38))
        self.assertAlmostEqual(state.lead_s, 0.05)
        self.assertFalse(state.note_near_miss(2.40))
        self.assertFalse(state.note_near_miss(2.58))
        self.assertTrue(state.note_near_miss(2.76))
        self.assertAlmostEqual(state.lead_s, 0.025)
        self.assertFalse(state.note_near_miss(2.94))
        self.assertTrue(state.note_near_miss(3.12))
        self.assertEqual(state.lead_s, 0.0)
        self.assertEqual(state.shrinks, 3)

    def test_a_slipped_probe_halves_lead_and_records_its_ceiling(self) -> None:
        state = WaterLayerLead()
        state.record_probe_slip(0.18)
        self.assertEqual(state.probes_slipped, 1)
        self.assertAlmostEqual(state.lead_s, 0.05)
        self.assertAlmostEqual(state.probe_ceiling_s or 0.0, 0.18)
        self.assertEqual(state.shrinks, 1)

        zero = WaterLayerLead(lead_s=0.025)
        zero.record_probe_slip(0.105)
        self.assertEqual(zero.lead_s, 0.0)
        self.assertEqual(zero.shrinks, 1)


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


class AdaptiveProbeCoreTests(unittest.TestCase):
    def _run(
        self,
        outcome: cv_mod._NudgeHit | cv_mod._NudgeSlipped,
        *,
        adaptive_predict: bool = True,
        lead_s: float = INITIAL_LEAD_S,
    ) -> tuple[object, cv_mod.CoastalAdaptiveTracker, Mock, list[str]]:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        fish = cv_mod.FishShadow(
            500.0, 300.0, 300, 80.0, (460, 260, 80, 80), 400.0, False, "ai_fish"
        )
        moving = replace(
            cv_mod._TrackedFish.from_live(fish, 0.0),
            vx=100.0,
            vy=0.0,
            vel_samples=2,
        )
        solid = cv_mod.CastReticle("hit", 510, 300, 0.96, 0.96, 0, 180)
        probed = cv_mod.CastReticle("hit", 518, 300, 0.96, 0.96, 0, 180)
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
        coastal = SimpleNamespace(detect_cast_reticle=lambda _frame, **_kw: solid)
        fishing = SimpleNamespace(tool_tab_ready=False, rod_action_ready=False)
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.water_layer_lead.lead_s = lead_s

        def exit_locked(*, ret: cv_mod.CastReticle, phase: cv_mod._ApproachTarget, **_kw: object) -> object:
            return cv_mod._ExitHitLocked(ret=ret, aim_frame=frame, target=phase.target)

        with (
            patch.object(entry_mod._TrackedFish, "from_initial", return_value=moving),
            patch.object(entry_mod, "_confirm_verified_hit", side_effect=exit_locked),
            patch.object(
                entry_mod._CastAimReticleServo,
                "try_nudge_with_rollback",
                return_value=outcome,
            ) as nudge,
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
                tracker=tracker,
                adaptive_predict=adaptive_predict,
            )
        return result, tracker, nudge, logs

    def test_successful_forward_probe_moves_forward_and_uses_probed_solid_for_release(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        probed = cv_mod.CastReticle("hit", 518, 300, 0.96, 0.96, 0, 180)
        result, tracker, nudge, logs = self._run(
            cv_mod._NudgeHit(ret=probed, frame=frame, rolled_back=False)
        )
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertEqual(getattr(result, "drop_xy", None), (518, 300))
        nudge.assert_called_once()
        self.assertGreater(nudge.call_args.args[2], 0)
        self.assertEqual(nudge.call_args.args[3], 0)
        self.assertEqual(tracker.water_layer_lead.probes_ok, 1)
        self.assertEqual(tracker.water_layer_lead.solids, 1)
        self.assertAlmostEqual(tracker.water_layer_lead.lead_s, 0.18)
        self.assertTrue(any("前移到" in message and "仍为实线" in message for message in logs))

    def test_rolled_back_probe_releases_at_the_original_solid_and_sets_a_ceiling(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        solid = cv_mod.CastReticle("hit", 510, 300, 0.96, 0.96, 0, 180)
        result, tracker, nudge, logs = self._run(
            cv_mod._NudgeHit(ret=solid, frame=frame, rolled_back=True)
        )
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertEqual(getattr(result, "drop_xy", None), (510, 300))
        nudge.assert_called_once()
        self.assertEqual(tracker.water_layer_lead.probes_rolled_back, 1)
        self.assertEqual(tracker.water_layer_lead.probes_ok, 0)
        self.assertAlmostEqual(tracker.water_layer_lead.lead_s, 0.1)
        self.assertAlmostEqual(tracker.water_layer_lead.probe_ceiling_s or 0.0, 0.18)
        self.assertTrue(any("已回拉恢复实线" in message for message in logs))

    def test_slipped_probe_halves_lead_and_keeps_aiming_instead_of_releasing(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        result, tracker, nudge, logs = self._run(cv_mod._NudgeSlipped(last_frame=frame))
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        nudge.assert_called_once()
        self.assertEqual(tracker.water_layer_lead.probes_slipped, 1)
        self.assertEqual(tracker.water_layer_lead.solids, 1)
        self.assertAlmostEqual(tracker.water_layer_lead.lead_s, 0.05)
        self.assertAlmostEqual(tracker.water_layer_lead.probe_ceiling_s or 0.0, 0.18)
        self.assertTrue(any("继续瞄准" in message for message in logs))

    def test_adaptive_predict_off_never_probes_moving_target(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        solid = cv_mod.CastReticle("hit", 510, 300, 0.96, 0.96, 0, 180)
        result, tracker, nudge, _logs = self._run(
            cv_mod._NudgeHit(ret=solid, frame=frame, rolled_back=False),
            adaptive_predict=False,
        )
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        nudge.assert_not_called()
        self.assertEqual(tracker.water_layer_lead.solids, 0)
        self.assertAlmostEqual(tracker.water_layer_lead.lead_s, 0.1)

    def test_zero_lead_still_records_a_solid_and_restarts_forward_probing(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        probed = cv_mod.CastReticle("hit", 508, 300, 0.96, 0.96, 0, 180)
        result, tracker, nudge, logs = self._run(
            cv_mod._NudgeHit(ret=probed, frame=frame, rolled_back=False),
            lead_s=0.0,
        )
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertEqual(getattr(result, "drop_xy", None), (508, 300))
        nudge.assert_called_once()
        self.assertGreater(nudge.call_args.args[2], 0)
        self.assertEqual(nudge.call_args.args[3], 0)
        self.assertEqual(tracker.water_layer_lead.solids, 1)
        self.assertEqual(tracker.water_layer_lead.probes_ok, 1)
        self.assertAlmostEqual(tracker.water_layer_lead.lead_s, 0.08)
        self.assertTrue(any("前移到" in message and "仍为实线" in message for message in logs))


if __name__ == "__main__":
    unittest.main()
