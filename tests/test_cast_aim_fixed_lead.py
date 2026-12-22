from __future__ import annotations

from dataclasses import replace
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

import numpy as np

from maapetit.agent import cast_aim_entry as entry_mod
from maapetit.agent import coastal_vision as cv_mod
from maapetit.agent import fishing_vision as fv_mod
from maapetit.agent.cast_aim_fixed_lead import (
    FIXED_LEAD_DELAY_SOURCE,
    FixedLeadDelaySampler,
    LeadDelaySample,
    fixed_lead_from_speed,
    fixed_lead_plan,
)
from maapetit.agent.cast_aim_prediction import MovingSpeedRange, MovingSpeedStore


def _measured_delay(seconds: float) -> LeadDelaySample:
    return FixedLeadDelaySampler(window=1).observe(seconds)


def _tracked(
    *,
    vx: float,
    vy: float = 0.0,
    last_seen_at: float = 10.0,
    vel_samples: int = 2,
    turn_detected: bool = False,
) -> cv_mod._TrackedFish:
    return cv_mod._TrackedFish(
        x=500.0,
        y=300.0,
        area=300,
        is_gold=False,
        source="ai_fish",
        box=(460, 260, 80, 80),
        conf=0.9,
        last_seen_at=last_seen_at,
        vx=vx,
        vy=vy,
        vel_samples=vel_samples,
        turn_detected=turn_detected,
    )


class FixedLeadDelaySamplerTests(TestCase):
    def test_empty_and_invalid_samples_are_unavailable_without_fallback(self) -> None:
        sampler = FixedLeadDelaySampler()
        sample = sampler.sample()
        self.assertFalse(sample.valid)
        self.assertIsNone(sample.delay_s)
        self.assertEqual(sample.source, "unavailable")
        self.assertEqual(sample.sample_count, 0)
        for invalid in (0.0, -0.25, float("nan"), float("inf"), "not-a-number"):
            self.assertFalse(sampler.observe(invalid).valid)  # type: ignore[arg-type]
        self.assertEqual(sampler.sample().sample_count, 0)

    def test_rolling_window_tracks_dynamic_measured_delays(self) -> None:
        sampler = FixedLeadDelaySampler(window=3)
        self.assertAlmostEqual(sampler.observe(0.15).delay_s or 0.0, 0.15)
        self.assertAlmostEqual(sampler.observe(0.30).delay_s or 0.0, 0.225)
        third = sampler.observe(0.50)
        self.assertAlmostEqual(third.delay_s or 0.0, (0.15 + 0.30 + 0.50) / 3)
        self.assertEqual(third.sample_count, 3)
        self.assertEqual(third.source, FIXED_LEAD_DELAY_SOURCE)
        self.assertFalse(third.delay_clamped)
        self.assertAlmostEqual(sampler.observe(0.10).delay_s or 0.0, 0.30)
        sampler.observe(0.10)
        latest = sampler.observe(0.10)
        self.assertAlmostEqual(latest.delay_s or 0.0, 0.10)
        self.assertEqual(latest.sample_count, 3)

    def test_samples_are_clamped_and_raw_delay_is_preserved(self) -> None:
        low = FixedLeadDelaySampler(window=1).observe(0.005)
        self.assertAlmostEqual(low.raw_delay_s or 0.0, 0.005)
        self.assertAlmostEqual(low.delay_s or 0.0, 0.02)
        self.assertTrue(low.delay_clamped)
        high = FixedLeadDelaySampler(window=1).observe(1.25)
        self.assertAlmostEqual(high.raw_delay_s or 0.0, 1.25)
        self.assertAlmostEqual(high.delay_s or 0.0, 0.60)
        self.assertTrue(high.delay_clamped)

    def test_invalid_sampler_configuration_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            FixedLeadDelaySampler(window=0)
        with self.assertRaises(ValueError):
            FixedLeadDelaySampler(min_s=0.0)
        with self.assertRaises(ValueError):
            FixedLeadDelaySampler(min_s=0.6, max_s=0.2)


class FixedLeadFormulaTests(TestCase):
    def test_measured_delay_drives_the_feed_forward_formula(self) -> None:
        for delay, raw, applied, clamped in (
            (0.15, 97.0 * 0.15 * 1.5, 97.0 * 0.15 * 1.5, False),
            (0.30, 43.65, 43.65, False),
            (0.50, 72.75, 46.0, True),
        ):
            with self.subTest(delay=delay):
                plan = fixed_lead_from_speed(
                    97.0, 1.0, 0.0, band="predict", delay=_measured_delay(delay)
                )
                self.assertAlmostEqual(plan.raw_px, raw)
                self.assertAlmostEqual(plan.applied_px, applied)
                self.assertEqual(plan.clamped, clamped)
                self.assertAlmostEqual(plan.delay_s or 0.0, delay)
                self.assertAlmostEqual(plan.delay_ms or 0.0, delay * 1000.0)
                self.assertAlmostEqual(plan.dx, applied)
                self.assertEqual(plan.dy, 0.0)

    def test_vector_direction_is_normalized_without_changing_speed(self) -> None:
        plan = fixed_lead_plan(
            30.0, 40.0, band="predict", delay=_measured_delay(0.20)
        )
        self.assertAlmostEqual(plan.speed_px_s, 50.0)
        self.assertAlmostEqual(plan.raw_px, 15.0)
        self.assertAlmostEqual(plan.dx, 9.0)
        self.assertAlmostEqual(plan.dy, 12.0)

    def test_non_predict_bands_and_low_or_invalid_speeds_get_zero_lead(self) -> None:
        delay = _measured_delay(0.30)
        for band in ("direct", "follow", "unknown"):
            plan = fixed_lead_from_speed(97.0, band=band, delay=delay)  # type: ignore[arg-type]
            self.assertEqual(plan.raw_px, 0.0)
            self.assertEqual(plan.applied_px, 0.0)
            self.assertEqual((plan.dx, plan.dy), (0.0, 0.0))
        for speed in (0.0, -5.0, float("nan"), float("inf")):
            plan = fixed_lead_from_speed(speed, band="predict", delay=delay)
            self.assertEqual(plan.applied_px, 0.0)
            self.assertEqual(plan.clamped, False)
        self.assertFalse(
            fixed_lead_from_speed(-5.0, band="predict", delay=delay).speed_valid
        )
        self.assertEqual(
            fixed_lead_from_speed(0.0, band="predict", delay=delay).applied_px, 0.0
        )
        invalid_vector = fixed_lead_plan(
            float("nan"), 10.0, band="predict", delay=delay
        )
        self.assertEqual(invalid_vector.applied_px, 0.0)

    def test_lead_above_46px_is_clamped(self) -> None:
        plan = fixed_lead_from_speed(
            150.0, 1.0, 0.0, band="predict", delay=_measured_delay(0.50)
        )
        self.assertAlmostEqual(plan.raw_px, 112.5)
        self.assertTrue(plan.clamped)
        self.assertAlmostEqual(plan.clamped_px, 46.0)
        self.assertAlmostEqual(plan.applied_px, 46.0)
        self.assertAlmostEqual(plan.dx, 46.0)

    def test_missing_delay_produces_no_lead_instead_of_fixed_030(self) -> None:
        for delay in (None, LeadDelaySample.unavailable()):
            plan = fixed_lead_from_speed(97.0, band="predict", delay=delay)
            self.assertFalse(plan.delay_valid)
            self.assertIsNone(plan.delay_s)
            self.assertEqual(plan.raw_px, 0.0)
            self.assertEqual(plan.applied_px, 0.0)
            self.assertEqual(plan.delay_source, "unavailable")
            text = plan.log_text()
            self.assertIn("delay_valid=false", text)
            self.assertNotIn("delay_s=0.300", text)

    def test_log_and_audit_show_measured_delay_and_source(self) -> None:
        delay = FixedLeadDelaySampler(window=1).observe(0.25)
        plan = fixed_lead_from_speed(97.0, band="predict", delay=delay)
        text = plan.log_text()
        self.assertIn("fixed_lead: speed=97.0px/s, delay_s=0.250, delay_ms=250.0", text)
        self.assertIn(f"source={FIXED_LEAD_DELAY_SOURCE}", text)
        self.assertIn("factor=1.50", text)
        self.assertIn("raw=36.38px", text)
        self.assertIn("clamped=false", text)
        self.assertIn("band=predict", text)
        self.assertIn("applied=36.38px", text)
        fields = plan.audit_fields()
        self.assertAlmostEqual(float(fields["delay_s"]), 0.25)
        self.assertAlmostEqual(float(fields["delay_ms"]), 250.0)
        self.assertEqual(fields["source"], FIXED_LEAD_DELAY_SOURCE)
        self.assertAlmostEqual(float(fields["raw"]), 36.375)
        self.assertAlmostEqual(float(fields["applied"]), 36.375)
        self.assertTrue(fields["delay_valid"])
        clamped_plan = fixed_lead_from_speed(
            97.0, band="predict", delay=FixedLeadDelaySampler(window=1).observe(0.001)
        )
        self.assertTrue(clamped_plan.delay_clamped)
        self.assertIn("delay_clamped=true", clamped_plan.log_text())


class FixedLeadCacheCompatibilityTests(TestCase):
    def test_old_cache_lead_fields_load_as_ignored_and_are_not_rewritten(self) -> None:
        with TemporaryDirectory() as directory:
            path = Path(directory) / "speed-pond-1280x720-left.json"
            payload = {
                "version": 1,
                "direct_max_speed_px_s": 44.0,
                "predict_max_speed_px_s": 120.0,
                "direct_accepted": 3,
                "predict_accepted": 2,
                "direct_floor_px_s": 30.0,
                "predict_floor_px_s": 40.0,
                "reference_direct_px_s": 44.0,
                "lead_max_px": 25.5,
                "lead_boundary_px": 18.0,
                "lead_boundary_samples": 4,
                "lead_continuous_updates": 7,
                "lead_last_source": "probe",
                "lead_last_speed_px_s": 90.0,
            }
            path.write_text(json.dumps(payload), encoding="utf-8")
            store = MovingSpeedStore("pond", (1280, 720), sector="left", path=path)
            loaded = store.load()
            self.assertIsNotNone(loaded)
            assert loaded is not None
            self.assertAlmostEqual(loaded.direct_max_speed_px_s, 44.0)
            self.assertAlmostEqual(loaded.predict_max_speed_px_s, 120.0)
            self.assertEqual(loaded.direct_accepted, 3)
            self.assertEqual(loaded.predict_accepted, 2)
            self.assertFalse(any(key.startswith("lead_") for key in loaded.to_dict()))
            loaded.direct_max_speed_px_s = 45.0
            self.assertTrue(store.save(loaded))
            saved = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(saved["direct_max_speed_px_s"], 45.0)
            self.assertFalse(any(key.startswith("lead_") for key in saved))


class FixedLeadEntryIntegrationTests(TestCase):
    def test_steering_lead_uses_fresh_measured_delay_only_for_predict_band(self) -> None:
        speed_range = MovingSpeedRange(
            direct_max_speed_px_s=40.0, predict_max_speed_px_s=120.0
        )
        target = _tracked(vx=97.0, last_seen_at=10.0)
        phase = cv_mod._ApproachTarget(target=target)
        lead, active, blocked = entry_mod._resolve_adaptive_steering_lead(
            phase,
            verify_fish_before_release=True,
            adaptive_enabled=True,
            speed_range=speed_range,
            now_t=10.1,
            lead_delay=_measured_delay(0.30),
        )
        self.assertAlmostEqual(lead[0], 43.65)
        self.assertAlmostEqual(lead[1], 0.0)
        self.assertTrue(active)
        self.assertFalse(blocked)

        stale_lead, stale_active, stale_blocked = entry_mod._resolve_adaptive_steering_lead(
            phase,
            verify_fish_before_release=True,
            adaptive_enabled=True,
            speed_range=speed_range,
            now_t=11.0,
            lead_delay=_measured_delay(0.30),
        )
        self.assertEqual(stale_lead, (0.0, 0.0))
        self.assertFalse(stale_active)
        self.assertTrue(stale_blocked)

        sustained_lead, sustained_active, sustained_blocked = (
            entry_mod._resolve_adaptive_steering_lead(
                phase,
                verify_fish_before_release=True,
                adaptive_enabled=True,
                speed_range=speed_range,
                now_t=12.6,
                lead_delay=_measured_delay(0.30),
            )
        )
        self.assertEqual(sustained_lead, (0.0, 0.0))
        self.assertFalse(sustained_active)
        self.assertFalse(sustained_blocked)

        turned = replace(target, turn_detected=True)
        turned_lead, turned_active, _ = entry_mod._resolve_adaptive_steering_lead(
            cv_mod._ApproachTarget(target=turned),
            verify_fish_before_release=True,
            adaptive_enabled=True,
            speed_range=speed_range,
            now_t=10.1,
            lead_delay=_measured_delay(0.30),
        )
        self.assertEqual(turned_lead, (0.0, 0.0))
        self.assertFalse(turned_active)

        direct_lead, direct_active, direct_blocked = entry_mod._resolve_adaptive_steering_lead(
            cv_mod._ApproachTarget(target=_tracked(vx=30.0)),
            verify_fish_before_release=True,
            adaptive_enabled=True,
            speed_range=speed_range,
            now_t=10.1,
            lead_delay=_measured_delay(0.30),
        )
        self.assertEqual(direct_lead, (0.0, 0.0))
        self.assertFalse(direct_active)
        self.assertFalse(direct_blocked)

        follow_lead, follow_active, follow_blocked = entry_mod._resolve_adaptive_steering_lead(
            cv_mod._ApproachTarget(target=_tracked(vx=150.0)),
            verify_fish_before_release=True,
            adaptive_enabled=True,
            speed_range=speed_range,
            now_t=10.1,
            lead_delay=_measured_delay(0.30),
        )
        self.assertEqual(follow_lead, (0.0, 0.0))
        self.assertFalse(follow_active)
        self.assertTrue(follow_blocked)

        unmeasured_lead, unmeasured_active, unmeasured_blocked = (
            entry_mod._resolve_adaptive_steering_lead(
                phase,
                verify_fish_before_release=True,
                adaptive_enabled=True,
                speed_range=speed_range,
                now_t=10.1,
                lead_delay=LeadDelaySample.unavailable(),
            )
        )
        self.assertEqual(unmeasured_lead, (0.0, 0.0))
        self.assertFalse(unmeasured_active)
        self.assertFalse(unmeasured_blocked)

    def _run_loop_with_capture_delays(
        self, capture_delays: list[float]
    ) -> tuple[object, list[dict[str, object]], list[str]]:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        fish = cv_mod.FishShadow(
            500.0, 300.0, 300, 80.0, (460, 260, 80, 80), 400.0, False, "ai_fish"
        )
        moving = replace(
            cv_mod._TrackedFish.from_live(fish, 0.0),
            vx=80.0,
            vy=0.0,
            vel_samples=2,
        )
        ret = cv_mod.CastReticle("hit", 510, 300, 0.96, 0.96, 0, 180)
        clock = [0.0]
        logs: list[str] = []
        steering_calls: list[dict[str, object]] = []
        captures = [0]

        def sleep(seconds: float) -> None:
            clock[0] += max(0.0, float(seconds))

        def capture():
            index = min(captures[0], len(capture_delays) - 1)
            captures[0] += 1
            clock[0] += capture_delays[index]
            return frame

        runtime = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture_vertical_scale=1.0,
            capture=capture,
            sleep=sleep,
            find_text=lambda *args, **kwargs: None,
            log=lambda message, **kwargs: logs.append(str(message)),
        )
        adapter = SimpleNamespace(release=lambda: None, check=lambda: None)
        coastal = SimpleNamespace(
            detect_cast_reticle=lambda _frame, **_kwargs: ret
        )
        fishing = SimpleNamespace(tool_tab_ready=False, rod_action_ready=False)
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.moving_speed_range = MovingSpeedRange()
        confirm_calls = [0]

        def confirm(*, ret, phase, **kwargs):
            confirm_calls[0] += 1
            if confirm_calls[0] <= 2:
                return cv_mod._RecheckContinue(
                    phase=phase,
                    ret=ret,
                    now_t=float(kwargs["now_t"]),
                    sleep_s=None,
                    center_nudge_used=False,
                    reason="edge_not_solid",
                    edge_px=12.5,
                )
            return cv_mod._ExitHitLocked(
                ret=ret,
                aim_frame=frame,
                target=phase.target,
            )

        def refresh(phase, _ret, _fishes, now_t, **_kwargs):
            return cv_mod._ApproachTarget(
                target=replace(
                    moving,
                    vx=80.0,
                    vy=0.0,
                    vel_samples=2,
                    last_seen_at=float(now_t),
                )
            )

        def steering(phase, ret, _servo, **kwargs):
            steering_calls.append({"phase": phase, "ret": ret, **kwargs})
            return cv_mod._SteeringMove(phase=phase, move=None, direct=False)

        with (
            patch.object(entry_mod._TrackedFish, "from_initial", return_value=moving),
            patch.object(entry_mod, "_confirm_verified_hit", side_effect=confirm),
            patch.object(
                entry_mod, "_refresh_phase_from_scan", side_effect=refresh
            ),
            patch.object(entry_mod, "_compute_steering_step", side_effect=steering),
            patch.object(entry_mod._CastAimReticleServo, "calibrate"),
            patch(
                "maapetit.agent.navigation.controller.relative_camera",
                return_value=True,
            ),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch(
                "maapetit.agent.task_control.task_time.monotonic",
                side_effect=lambda: clock[0],
            ),
        ):
            result = entry_mod._aim_and_cast_reticle_v2_core(
                runtime,  # type: ignore[arg-type]
                adapter,  # type: ignore[arg-type]
                coastal,  # type: ignore[arg-type]
                fishing,  # type: ignore[arg-type]
                mode="strict",
                initial_target=fish,
                ocean_side="left",
                timeout_s=10.0,
                verify_fish_before_release=True,
                predictive_lead=True,
                tracker=tracker,
                adaptive_predict=True,
            )
        return result, steering_calls, logs

    def test_main_loop_samples_real_frame_delay_for_fixed_lead(self) -> None:
        result, steering, logs = self._run_loop_with_capture_delays([0.0, 0.15, 0.30])
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertGreaterEqual(len(steering), 2)
        first_lead = steering[0]["adaptive_lead"]
        second_lead = steering[1]["adaptive_lead"]
        assert isinstance(first_lead, tuple) and isinstance(second_lead, tuple)
        self.assertAlmostEqual(first_lead[0], 18.0)
        self.assertAlmostEqual(first_lead[1], 0.0)
        self.assertAlmostEqual(second_lead[0], 27.0)
        self.assertAlmostEqual(second_lead[1], 0.0)
        text = "\n".join(logs)
        self.assertIn("fixed_lead: speed=80.0px/s, delay_s=0.225, delay_ms=225.0", text)
        self.assertIn(f"source={FIXED_LEAD_DELAY_SOURCE}", text)
        self.assertIn("raw=27.00px", text)

    def test_main_loop_without_measured_delay_applies_no_lead(self) -> None:
        result, steering, logs = self._run_loop_with_capture_delays([0.0])
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertGreaterEqual(len(steering), 1)
        for call in steering:
            self.assertEqual(call["adaptive_lead"], (0.0, 0.0))
        self.assertNotIn("raw=27.00px", "\n".join(logs))
