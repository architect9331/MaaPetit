from __future__ import annotations

from dataclasses import replace
import math
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

import numpy as np

from maapetit.agent import coastal_vision as cv_mod
from maapetit.agent import cast_aim_entry as entry_mod
from maapetit.agent import fishing_vision as fv_mod
from maapetit.agent.cast_aim_defaults import (
    DEFAULT_SPEED_SNAPSHOT,
    default_speed_ceilings,
    default_speed_floors,
)
from maapetit.agent.cast_aim_prediction import (
    INITIAL_DIRECT_SPEED_MAX_PX_S,
    INITIAL_SPEED_MAX_PX_S,
    MIN_SPEED_RANGE_PX_S,
    MovingSpeedRange,
    MovingSpeedStore,
)


class MovingSpeedRangeTests(unittest.TestCase):
    def test_default_speed_bounds_use_latest_snapshot_without_extra_shrink(self) -> None:
        expected = {
            "right": (38.0, 95.0),
            "down_right": (38.0, 95.0),
            "down": (38.0, 95.0),
            "down_left": (38.0, 95.0),
            "left": (31.1195, 35.8982),
            "up_left": (18.0, 25.5588),
            "up": (40.0, 42.8008),
            "up_right": (32.0449, 95.0),
            "": (38.0, 95.0),
        }
        self.assertEqual(set(DEFAULT_SPEED_SNAPSHOT), {
            ("pond", (1280, 720), name) for name in expected
        })
        for sector, bounds in expected.items():
            with self.subTest(sector=sector):
                self.assertEqual(
                    default_speed_ceilings("pond", (1280, 720), sector), bounds
                )
        self.assertEqual(default_speed_ceilings("coastal", (1280, 720), "left"), (38.0, 95.0))
        self.assertEqual(default_speed_ceilings("pond", (1280, 720), "down"), (38.0, 95.0))
        self.assertEqual(default_speed_ceilings("pond", (1920, 1080), "left"), (38.0, 95.0))

    def test_missing_or_invalid_speed_store_starts_from_view_default_without_saving(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            for sector, bounds in {
                "left": (31.1195, 35.8982),
                "up": (40.0, 42.8008),
                "up_right": (32.0449, 95.0),
                "up_left": (18.0, 25.5588),
            }.items():
                file = path / f"speed-pond-1280x720-{sector}.json"
                store = MovingSpeedStore("pond", (1280, 720), sector=sector, path=file)
                state = store.load_or_default()
                self.assertEqual(
                    (state.direct_max_speed_px_s, state.predict_max_speed_px_s), bounds
                )
                self.assertEqual(state.direct_accepted + state.predict_accepted, 0)
                self.assertEqual(state.direct_escapes + state.predict_escapes, 0)
                self.assertFalse(file.exists())
                file.write_text("{}", encoding="utf-8")
                self.assertEqual(
                    store.load_or_default().direct_max_speed_px_s, bounds[0]
                )

            direct_floor, predict_floor = default_speed_floors(
                "pond", (1280, 720), "left"
            )
            custom = MovingSpeedRange(
                direct_max_speed_px_s=34.0,
                predict_max_speed_px_s=82.0,
                direct_floor_px_s=direct_floor,
                predict_floor_px_s=predict_floor,
            )
            custom.record_solid(33.0, 0.0)
            file = path / "speed-pond-1280x720-left.json"
            store = MovingSpeedStore("pond", (1280, 720), sector="left", path=file)
            self.assertTrue(store.save(custom))
            loaded = store.load_or_default()
            self.assertEqual(
                (loaded.direct_max_speed_px_s, loaded.predict_max_speed_px_s),
                (34.0, 82.0),
            )
            self.assertGreaterEqual(
                loaded.direct_floor_px_s, 31.1195 * 0.90 - 1e-6
            )

    def test_two_bands_are_distinct_and_optional_lead_only_applies_to_the_faster_band(self) -> None:
        state = MovingSpeedRange()
        self.assertEqual(state.direct_max_speed_px_s, INITIAL_DIRECT_SPEED_MAX_PX_S)
        self.assertEqual(state.predict_max_speed_px_s, INITIAL_SPEED_MAX_PX_S)
        self.assertEqual(state.band(30.0, 0.0, lead_enabled=True), "direct")
        self.assertEqual(state.band(30.0, 0.0, lead_enabled=False), "direct")
        self.assertEqual(state.band(80.0, 0.0, lead_enabled=True), "predict")
        self.assertEqual(state.band(80.0, 0.0, lead_enabled=False), "follow")
        self.assertEqual(state.band(95.0, 0.0, lead_enabled=True), "predict")
        self.assertEqual(state.band(96.0, 0.0, lead_enabled=True), "follow")
        self.assertEqual(state.band(float("nan"), 0.0, lead_enabled=True), "unknown")
        self.assertEqual(state.band(float("inf"), 0.0, lead_enabled=True), "unknown")
        self.assertTrue(state.within_range(80.0, 0.0, lead_enabled=True))
        self.assertFalse(state.within_range(80.0, 0.0, lead_enabled=False))

    def test_only_verified_releases_inside_the_used_band_are_counted(self) -> None:
        state = MovingSpeedRange()
        self.assertEqual(state.record_solid(30.0, 0.0, lead_enabled=True), "direct")
        self.assertEqual(state.record_solid(80.0, 0.0, lead_enabled=True), "predict")
        self.assertEqual(state.record_solid(80.0, 0.0, lead_enabled=False), "follow")
        self.assertEqual(state.record_solid(120.0, 0.0, lead_enabled=True), "follow")
        self.assertEqual(state.record_solid(float("nan"), 0.0), "unknown")
        self.assertEqual(state.direct_accepted, 1)
        self.assertEqual(state.predict_accepted, 1)
        self.assertAlmostEqual(state.last_direct_speed_px_s or 0.0, 30.0)
        self.assertAlmostEqual(state.last_predict_speed_px_s or 0.0, 80.0)

    def test_continuous_catches_promote_each_band_with_weighted_steps(self) -> None:
        state = MovingSpeedRange()
        first = state.record_caught(80.0, 0.0)
        self.assertIsNotNone(first)
        assert first is not None
        self.assertGreater(first, INITIAL_SPEED_MAX_PX_S)
        self.assertLess(first, INITIAL_SPEED_MAX_PX_S + 2.0)
        self.assertEqual(state.predict_near_successes, 0)
        self.assertEqual(state.predict_updates, 1)

        previous = state.predict_max_speed_px_s
        for _ in range(3):
            updated = state.record_caught(95.0, 0.0)
            self.assertIsNotNone(updated)
            assert updated is not None
            self.assertGreater(updated, previous)
            previous = updated
        self.assertGreater(state.predict_max_speed_px_s, INITIAL_SPEED_MAX_PX_S)
        self.assertEqual(state.predict_near_successes, 0)

        previous_direct = state.direct_max_speed_px_s
        for _ in range(30):
            state.record_caught(35.0, 0.0)
            self.assertGreaterEqual(state.direct_max_speed_px_s, previous_direct)
            previous_direct = state.direct_max_speed_px_s
        self.assertAlmostEqual(state.direct_max_speed_px_s, 41.8)
        self.assertLessEqual(
            state.direct_max_speed_px_s, state.predict_max_speed_px_s
        )
        self.assertGreaterEqual(
            state.direct_max_speed_px_s, state.direct_floor_px_s
        )

    def test_a_failed_recheck_tightens_each_band_immediately_with_weighted_steps(self) -> None:
        state = MovingSpeedRange()
        previous = state.direct_max_speed_px_s
        self.assertTrue(state.tighten(35.0, 0.0, band="direct"))
        self.assertLess(state.direct_max_speed_px_s, previous)
        self.assertGreater(state.direct_max_speed_px_s, previous - 2.0)
        self.assertEqual(state.direct_escapes, 1)
        self.assertEqual(state.last_rejected_speed_px_s, 35.0)
        self.assertEqual(state.predict_max_speed_px_s, INITIAL_SPEED_MAX_PX_S)
        direct_floor = state.direct_max_speed_px_s
        for _ in range(15):
            state.tighten(35.0, 0.0, band="direct", lead_enabled=True)
        self.assertEqual(state.direct_max_speed_px_s, MIN_SPEED_RANGE_PX_S)
        self.assertLessEqual(state.direct_max_speed_px_s, direct_floor)
        self.assertEqual(state.predict_max_speed_px_s, INITIAL_SPEED_MAX_PX_S)

        predict = MovingSpeedRange()
        before = predict.predict_max_speed_px_s
        self.assertTrue(predict.tighten(80.0, 0.0, band="predict"))
        self.assertLess(predict.predict_max_speed_px_s, before)
        self.assertGreater(predict.predict_max_speed_px_s, before - 2.0)
        self.assertEqual(predict.direct_max_speed_px_s, INITIAL_DIRECT_SPEED_MAX_PX_S)
        self.assertEqual(predict.predict_escapes, 1)
        for _ in range(33):
            predict.tighten(80.0, 0.0, band="predict")
        self.assertAlmostEqual(
            predict.predict_max_speed_px_s,
            predict.direct_max_speed_px_s + 2.5,
        )
        self.assertGreaterEqual(
            predict.predict_max_speed_px_s, predict.direct_max_speed_px_s
        )

    def test_clamped_catch_promotions_stop_at_ceiling_without_counters(self) -> None:
        direct = MovingSpeedRange(
            direct_max_speed_px_s=41.8,
            predict_max_speed_px_s=95.0,
            direct_floor_px_s=18.0,
            reference_direct_px_s=38.0,
        )
        self.assertIsNone(direct.record_caught(41.8, 0.0))
        self.assertEqual(direct.direct_max_speed_px_s, 41.8)
        self.assertEqual(direct.direct_near_successes, 0)

        predict = MovingSpeedRange(
            direct_max_speed_px_s=217.5,
            predict_max_speed_px_s=220.0,
        )
        self.assertIsNone(predict.record_caught(220.0, 0.0))
        self.assertEqual(predict.predict_max_speed_px_s, 220.0)
        self.assertEqual(predict.predict_near_successes, 0)

    def test_clamped_tightening_preserves_failure_lists(self) -> None:
        direct = MovingSpeedRange(
            direct_max_speed_px_s=18.0,
            predict_max_speed_px_s=95.0,
        )
        for _ in range(2):
            self.assertFalse(direct.tighten(18.0, 0.0, band="direct"))
        self.assertEqual(len(direct.direct_failure_speeds), 2)
        self.assertFalse(direct.tighten(18.0, 0.0, band="direct"))
        self.assertEqual(direct.direct_max_speed_px_s, 18.0)
        self.assertEqual(direct.direct_failure_speeds, [18.0, 18.0, 18.0])
        self.assertFalse(direct.tighten(18.0, 0.0, band="direct"))
        self.assertEqual(direct.direct_failure_speeds, [18.0, 18.0, 18.0])

        predict = MovingSpeedRange(
            direct_max_speed_px_s=38.0,
            predict_max_speed_px_s=40.5,
        )
        for _ in range(2):
            self.assertFalse(predict.tighten(40.5, 0.0, band="predict"))
        self.assertEqual(len(predict.predict_failure_speeds), 2)
        self.assertFalse(predict.tighten(40.5, 0.0, band="predict"))
        self.assertEqual(predict.predict_max_speed_px_s, 40.5)
        self.assertEqual(predict.predict_failure_speeds, [40.5, 40.5, 40.5])
        self.assertFalse(predict.tighten(40.5, 0.0, band="predict"))
        self.assertEqual(predict.predict_failure_speeds, [40.5, 40.5, 40.5])

    def test_real_threshold_adjustments_are_continuous_and_keep_failure_lists(self) -> None:
        direct = MovingSpeedRange()
        self.assertTrue(direct.tighten(35.0, 0.0, band="direct"))
        self.assertEqual(direct.direct_failure_speeds, [35.0])
        first_direct = direct.direct_max_speed_px_s
        self.assertLess(first_direct, INITIAL_DIRECT_SPEED_MAX_PX_S)
        self.assertTrue(direct.tighten(35.0, 0.0, band="direct"))
        self.assertLess(direct.direct_max_speed_px_s, first_direct)
        self.assertEqual(len(direct.direct_failure_speeds), 2)

        predict = MovingSpeedRange()
        self.assertTrue(predict.tighten(80.0, 0.0, band="predict"))
        self.assertEqual(predict.predict_failure_speeds, [80.0])
        first_predict = predict.predict_max_speed_px_s
        self.assertLess(first_predict, INITIAL_SPEED_MAX_PX_S)
        self.assertTrue(predict.tighten(80.0, 0.0, band="predict"))
        self.assertLess(predict.predict_max_speed_px_s, first_predict)
        self.assertEqual(len(predict.predict_failure_speeds), 2)

        caught = MovingSpeedRange()
        before = caught.predict_max_speed_px_s
        self.assertGreater(caught.record_caught(95.0, 0.0), before)
        self.assertEqual(caught.predict_near_successes, 0)
        before = caught.direct_max_speed_px_s
        self.assertGreater(caught.record_caught(35.0, 0.0), before)
        self.assertEqual(caught.direct_near_successes, 0)

    def test_invalid_or_follow_samples_do_not_change_the_tiers(self) -> None:
        state = MovingSpeedRange()
        self.assertFalse(state.tighten(float("nan"), 0.0, band="predict"))
        self.assertFalse(state.tighten(100.0, 0.0, band="follow"))
        self.assertEqual(state.direct_escapes, 0)
        self.assertEqual(state.predict_escapes, 0)
        self.assertEqual(state.predict_max_speed_px_s, INITIAL_SPEED_MAX_PX_S)

    def test_state_round_trips_and_invalid_payloads_are_ignored(self) -> None:
        state = MovingSpeedRange(
            direct_max_speed_px_s=34.0, predict_max_speed_px_s=82.0
        )
        state.record_solid(30.0, 0.0)
        state.record_solid(70.0, 0.0)
        state.tighten(70.0, 0.0, band="predict")
        self.assertEqual(MovingSpeedRange.from_dict(state.to_dict()), state)
        self.assertIsNone(MovingSpeedRange.from_dict({"version": 99}))
        self.assertIsNone(
            MovingSpeedRange.from_dict(
                {
                    "version": 1,
                    "direct_max_speed_px_s": 90.0,
                    "predict_max_speed_px_s": 80.0,
                }
            )
        )

    def test_store_saves_and_loads_both_tiers_per_view(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            pond_store = MovingSpeedStore("pond", (1280, 720), sector="left", path=path / "speed-pond-1280x720-left.json")
            pond_store.load()
            state = MovingSpeedRange(direct_max_speed_px_s=34.0, predict_max_speed_px_s=82.0)
            state.record_solid(30.0, 0.0)
            state.record_solid(70.0, 0.0)
            self.assertTrue(pond_store.save(state))
            loaded = MovingSpeedStore("pond", (1280, 720), sector="left", path=path / "speed-pond-1280x720-left.json").load()
            self.assertEqual(loaded, state)
            self.assertNotEqual(pond_store.path.name, "speed-pond-1280x720-right.json")
            other = MovingSpeedStore("coastal", (1280, 720), path=path / "speed-coastal-1280x720.json")
            self.assertIsNone(other.load())
            pond_store.path.write_text("{}", encoding="utf-8")
            self.assertIsNone(pond_store.load())


class MovingSpeedSingleTrackTests(unittest.TestCase):
    """The measured lead and the predictive speed prior must stay one track."""

    def test_predict_floor_uses_the_direct_floor_in_constructor_and_learning(self) -> None:
        def make() -> MovingSpeedRange:
            return MovingSpeedRange(
                direct_max_speed_px_s=60.0,
                predict_max_speed_px_s=100.0,
                direct_floor_px_s=54.0,
                predict_floor_px_s=20.0,
                reference_direct_px_s=60.0,
            )

        state = make()
        learned = make()
        learned.apply_learning_floors(54.0, 20.0)
        self.assertAlmostEqual(state.predict_floor_px_s, 56.5)
        self.assertAlmostEqual(
            state.predict_floor_px_s, learned.predict_floor_px_s
        )
        self.assertAlmostEqual(
            state.predict_floor_px_s, state.direct_floor_px_s + 2.5
        )

    def test_caught_prediction_promotes_the_predict_tier(self) -> None:
        state = MovingSpeedRange()
        initial = state.predict_ceiling_px_s
        for _ in range(3):
            state.record_caught(80.0, 0.0, band="predict")
        self.assertGreater(state.predict_ceiling_px_s, initial)
        self.assertLessEqual(state.predict_ceiling_px_s, 220.0)
        self.assertAlmostEqual(
            state.predict_max_speed_px_s, state.predict_ceiling_px_s, places=4
        )

    def test_failed_prediction_tightens_the_predict_tier(self) -> None:
        state = MovingSpeedRange()
        initial = state.predict_ceiling_px_s
        self.assertTrue(state.tighten(80.0, 0.0, band="predict"))
        self.assertLess(state.predict_ceiling_px_s, initial)
        self.assertTrue(state.tighten(80.0, 0.0, band="predict"))
        for _ in range(40):
            state.tighten(80.0, 0.0, band="predict")
        self.assertAlmostEqual(
            state.predict_ceiling_px_s,
            state.direct_max_speed_px_s + 2.5,
            places=4,
        )
        self.assertEqual(
            state.predict_max_speed_px_s, state.predict_ceiling_px_s
        )
        self.assertEqual(len(state.predict_failure_speeds), 3)
        self.assertEqual(state.predict_failure_speeds[-1], 80.0)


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

    def test_stale_target_allows_bounded_micro_probe_without_releasing_fresh_gate(self) -> None:
        fish = cv_mod.FishShadow(
            500.0, 320.0, 300, 40.0, (480, 300, 40, 40), 80.0, False, "ai_fish"
        )
        ret = cv_mod.CastReticle("miss", 500.0, 320.0, 0.9, 0.4, 8, 50)
        stale = cv_mod._TrackedFish.from_live(fish, 1.0).after_scan(1.0)
        fresh = replace(stale, last_seen_at=3.8)

        class ProbeServo:
            flick = False

            def approach_move(self, *_args: object, **_kwargs: object) -> tuple[int, int]:
                return (0, 0)

            def probe_move(self, *_args: object, **_kwargs: object) -> tuple[int, int]:
                return (0, 0)

        servo = ProbeServo()
        runtime = SimpleNamespace(log=lambda *_a, **_kw: None)
        evidence = cv_mod._AimEvidence(last_frame=np.zeros((720, 1280, 3), dtype=np.uint8))
        for target, expect_blocked, expect_probe in (
            (stale, False, True),
            (fresh, True, False),
        ):
            phase = cv_mod._ApproachTarget(target=target)
            _lead, adaptive_active, blocked = entry_mod._resolve_adaptive_steering_lead(
                phase,
                verify_fish_before_release=True,
                adaptive_enabled=True,
                speed_range=MovingSpeedRange(),
                now_t=4.0,
                runtime=runtime,  # type: ignore[arg-type]
            )
            self.assertEqual((adaptive_active, blocked), (False, expect_blocked))
            step = cv_mod._compute_steering_step(
                phase,
                ret,
                servo,  # type: ignore[arg-type]
                predictive_lead=False,
                evidence=evidence,
                runtime=runtime,  # type: ignore[arg-type]
                suppress_micro_probe=adaptive_active or blocked,
            )
            assert isinstance(step, cv_mod._SteeringMove)
            self.assertEqual(isinstance(step.phase, cv_mod._MicroProbing), expect_probe)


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

        def is_clamped(
            self,
            _ret: cv_mod.CastReticle,
            *,
            bg_shift: tuple[float, float] = (0.0, 0.0),
        ) -> bool:
            return False

    def _confirm(
        self, *, skip_center_nudge: bool, fish_x: float = 130.0, center_nudges_done: int = 0,
        release_on_solid: bool = False
    ) -> tuple[object, _Servo]:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        fish = cv_mod.FishShadow(
            fish_x, 100.0, 300, 40.0, (110, 80, 40, 40), 80.0, False, "ai_fish"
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
            center_nudges_done=center_nudges_done,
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
            release_on_solid=release_on_solid,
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

    def test_large_offset_lock_uses_one_bounded_nudge_before_release(self) -> None:
        # Moving-fish rechecks skip the centroid nudge, but a lock far outside
        # the safe release radius must still take the bounded recenter instead
        # of releasing 80px off-center.
        result, servo = self._confirm(skip_center_nudge=True, fish_x=180.0)
        self.assertIsInstance(result, cv_mod._RecheckContinue)
        assert isinstance(result, cv_mod._RecheckContinue)
        self.assertTrue(result.center_nudge_used)
        self.assertEqual(len(servo.send_calls), 1)
        self.assertIsInstance(result.phase, cv_mod._ApproachTarget)

    def test_large_offset_lock_reaimes_once_nudge_budget_is_spent(self) -> None:
        result, servo = self._confirm(
            skip_center_nudge=True, fish_x=180.0, center_nudges_done=1
        )
        self.assertIsInstance(result, cv_mod._RecheckContinue)
        assert isinstance(result, cv_mod._RecheckContinue)
        self.assertFalse(result.center_nudge_used)
        self.assertEqual(servo.send_calls, [])
        self.assertIsInstance(result.phase, cv_mod._ApproachTarget)
        self.assertEqual(result.phase.target.x, 180.0)

    def test_calibration_only_release_on_solid_releases_without_nudge(self) -> None:
        # Explicit calibration-only escape hatch; the ordinary independent
        # cast path leaves release_on_solid off (R1 A/B, cycle 0456).
        for skip_center_nudge, fish_x, center_nudges_done in (
            (False, 130.0, 0),
            (True, 180.0, 1),
            (False, 180.0, 2),
        ):
            with self.subTest(
                skip_center_nudge=skip_center_nudge,
                fish_x=fish_x,
                center_nudges_done=center_nudges_done,
            ):
                result, servo = self._confirm(
                    skip_center_nudge=skip_center_nudge,
                    fish_x=fish_x,
                    center_nudges_done=center_nudges_done,
                    release_on_solid=True,
                )
                self.assertIsInstance(result, cv_mod._ExitHitLocked)
                assert isinstance(result, cv_mod._ExitHitLocked)
                self.assertEqual(servo.send_calls, [])

    def test_ordinary_off_center_solid_lock_keeps_shared_safety_gate(self) -> None:
        # R1 A/B (cycle 0456): ordinary independent casts leave release_on_solid
        # off, so a solid lock >=40px off-center must enter the shared
        # center-nudge/recheck path instead of releasing immediately.
        for center_nudges_done in (0, 1):
            with self.subTest(center_nudges_done=center_nudges_done):
                result, servo = self._confirm(
                    skip_center_nudge=False,
                    fish_x=155.0,
                    center_nudges_done=center_nudges_done,
                )
                self.assertIsInstance(result, cv_mod._RecheckContinue)
                assert isinstance(result, cv_mod._RecheckContinue)
                self.assertEqual(result.center_nudge_used, center_nudges_done == 0)
                self.assertEqual(len(servo.send_calls), 1 if center_nudges_done == 0 else 0)
                self.assertIsInstance(result.phase, cv_mod._ApproachTarget)
                if center_nudges_done == 0:
                    self.assertEqual(result.expected_landing_xy, (144, 100))


class AdaptiveTrackerGuardTests(unittest.TestCase):
    def _fish(self) -> cv_mod.FishShadow:
        return cv_mod.FishShadow(
            500.0, 300.0, 300, 40.0, (480, 280, 40, 40), 80.0, False, "ai_fish"
        )

    def test_begin_flick_clears_a_dirty_speed_learning_gate(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.mark_cast_dirty("鱼影掉头")
        self.assertFalse(tracker.cast_learning_clean)
        logs: list[str] = []
        runtime = SimpleNamespace(
            stopped=False,
            frame_viewport=None,
            log=lambda message, **kw: logs.append(str(message)),
        )
        tracker.begin_flick(runtime, "coastal")  # type: ignore[arg-type]
        self.assertTrue(tracker.cast_learning_clean)
        self.assertEqual(tracker.cast_learning_reason, "")
        tracker.finish_flick(
            runtime,  # type: ignore[arg-type]
            SimpleNamespace(status="miss", cancel_reason=""),  # type: ignore[arg-type]
        )
        self.assertFalse(any("跳过学习" in message for message in logs))

    def test_unmeasured_velocity_and_time_gaps_do_not_trigger_shock(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.begin_cast_learning()
        tracker.note_adaptive_speed(80.0, 0.0)
        tracker.note_adaptive_speed(0.0, 0.1)
        tracker.note_adaptive_speed(float("nan"), 0.2)
        tracker.note_adaptive_speed(90.0, 0.25)
        self.assertTrue(tracker.cast_learning_clean)
        self.assertEqual(tracker.cast_learning_reason, "")

        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.begin_cast_learning()
        tracker.note_adaptive_speed(60.0, 0.0)
        tracker.note_adaptive_speed(95.0, 0.4)
        self.assertTrue(tracker.cast_learning_clean)

    def test_speeds_outside_the_predict_range_do_not_create_a_shock(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.begin_cast_learning()
        tracker.note_adaptive_speed(150.0, 0.0)
        tracker.note_adaptive_speed(80.0, 0.05)
        self.assertTrue(tracker.cast_learning_clean)

    def test_with_cleared_velocity_drops_stale_turn_flag(self) -> None:
        tracked = replace(
            cv_mod._TrackedFish.from_live(self._fish(), 0.0),
            vx=40.0,
            vy=0.0,
            vel_samples=2,
            turn_detected=True,
            turn_streak=2,
            turn_reference=(1.0, 0.0),
        )
        cleared = tracked.with_cleared_velocity()
        self.assertFalse(cleared.turn_detected)
        self.assertEqual(cleared.turn_streak, 0)
        self.assertIsNone(cleared.turn_reference)
        self.assertEqual(cleared.vel_samples, 0)


class MovingSpeedGateCoreTests(unittest.TestCase):
    def _run(
        self,
        *,
        vx: float = 80.0,
        adaptive_predict: bool = True,
        ret_state: str = "hit",
        tracker: cv_mod.CoastalAdaptiveTracker | None = None,
        speed_range: MovingSpeedRange | None = None,
        confirm_effect=None,
        refresh_speeds: list[float] | None = None,
        steering_effect=None,
        timeout_s: float = 2.0,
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
        active_tracker.moving_speed_range = speed_range or MovingSpeedRange()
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
                target=replace(
                    moving,
                    vx=speed,
                    vy=0.0,
                    vel_samples=2,
                    last_seen_at=float(now_t),
                )
            )

        def steering(phase, ret, _servo, **kwargs):
            steering_calls.append({"phase": phase, "ret": ret, **kwargs})
            if steering_effect is not None:
                return steering_effect(phase, ret, kwargs)
            # A no-move steering frame still consumes real frame time in the
            # production loop; advance the fake clock so timed half-lead
            # settling cannot spin forever.
            clock[0] += 0.05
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
                timeout_s=timeout_s,
                verify_fish_before_release=True,
                predictive_lead=True,
                tracker=active_tracker,
                adaptive_predict=adaptive_predict,
            )
        return result, active_tracker, confirm_calls, refresh_calls, steering_calls, logs, clock[0]

    def test_direct_band_releases_without_lead_and_records_a_direct_attempt(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        result, tracker, confirm, refresh, steering, logs, _elapsed = self._run(
            vx=30.0, tracker=tracker
        )
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertEqual(len(confirm), 1)
        self.assertEqual(refresh, [])
        self.assertEqual(steering, [])
        self.assertEqual(tracker.moving_speed_range.direct_accepted, 1)
        self.assertEqual(tracker.moving_speed_range.predict_accepted, 0)
        self.assertAlmostEqual(tracker.moving_speed_range.last_direct_speed_px_s or 0.0, 30.0)
        self.assertIsNotNone(tracker._last_release_attempt)  # noqa: SLF001
        self.assertTrue(any("直接抛竿档，不使用提前量" in message for message in logs))

    def test_too_fast_shadow_is_followed_while_keeping_solid_then_rechecked_after_it_slows(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        result, tracker, confirm, refresh, steering, logs, _elapsed = self._run(
            vx=150.0,
            tracker=tracker,
            speed_range=MovingSpeedRange(),
            ret_state="hit",
            refresh_speeds=[180.0, 80.0],
        )
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertGreaterEqual(len(refresh), 2)
        self.assertEqual(len(confirm), 1)
        self.assertGreaterEqual(len(steering), 1)
        self.assertEqual(steering[0]["adaptive_lead"], (0.0, 0.0))
        self.assertTrue(steering[0]["suppress_micro_probe"])
        fast_phase = steering[0]["phase"]
        self.assertIsInstance(fast_phase, cv_mod._ApproachTarget)
        assert isinstance(fast_phase, cv_mod._ApproachTarget)
        self.assertAlmostEqual(fast_phase.target.vx, 180.0)
        self.assertEqual(tracker.moving_speed_range.predict_accepted, 1)
        self.assertAlmostEqual(tracker.moving_speed_range.last_predict_speed_px_s or 0.0, 80.0)
        self.assertTrue(any("超过当前可预判上限" in message for message in logs))
        self.assertTrue(any("保持实线锁定并跟随鱼影" in message for message in logs))
        self.assertTrue(any("鱼影已减速到可放行范围" in message for message in logs))

    def test_unmeasurable_fast_frame_stays_in_follow_mode_without_micro_probe(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        result, tracker, confirm, refresh, steering, logs, _elapsed = self._run(
            vx=300.0,
            tracker=tracker,
            speed_range=MovingSpeedRange(),
            refresh_speeds=[float("nan"), 90.0],
        )
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertGreaterEqual(len(refresh), 2)
        self.assertEqual(len(confirm), 1)
        self.assertGreaterEqual(len(steering), 1)
        self.assertEqual(steering[0]["adaptive_lead"], (0.0, 0.0))
        self.assertTrue(steering[0]["suppress_micro_probe"])
        unmeasured_phase = steering[0]["phase"]
        self.assertIsInstance(unmeasured_phase, cv_mod._ApproachTarget)
        assert isinstance(unmeasured_phase, cv_mod._ApproachTarget)
        self.assertFalse(np.isfinite(unmeasured_phase.target.vx))
        self.assertEqual(tracker.moving_speed_range.predict_accepted, 1)
        self.assertTrue(
            any("暂时测不到它的完整速度" in message for message in logs),
            "\n".join(logs),
        )

    def test_failed_prediction_recheck_keeps_threshold_and_waits_for_new_solid_release(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()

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
            return cv_mod._ExitHitLocked(
                ret=ret,
                aim_frame=np.zeros((720, 1280, 3), dtype=np.uint8),
                target=phase.target,
            )

        result, tracker, confirm, refresh, steering, logs, _elapsed = self._run(
            vx=80.0,
            tracker=tracker,
            speed_range=MovingSpeedRange(),
            confirm_effect=confirm_effect,
        )
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertEqual(len(confirm), 2)
        self.assertEqual(refresh, [])
        self.assertGreaterEqual(len(steering), 1)
        # A failed recheck clears the old sample; speed learning continues
        # through the next genuine release without reviving stale motion.
        self.assertEqual(
            tracker.moving_speed_range.direct_max_speed_px_s,
            INITIAL_DIRECT_SPEED_MAX_PX_S,
        )
        self.assertEqual(
            tracker.moving_speed_range.predict_ceiling_px_s,
            INITIAL_SPEED_MAX_PX_S,
        )
        self.assertEqual(
            tracker.moving_speed_range.predict_max_speed_px_s,
            INITIAL_SPEED_MAX_PX_S,
        )
        self.assertEqual(tracker.moving_speed_range.predict_escapes, 0)
        self.assertEqual(tracker.moving_speed_range.predict_accepted, 1)
        self.assertAlmostEqual(
            tracker.moving_speed_range.last_predict_speed_px_s or 0.0, 80.0
        )
        carried = steering[0]["phase"]
        assert isinstance(carried, cv_mod._ApproachTarget)
        self.assertAlmostEqual(carried.target.vx, 80.0)
        self.assertEqual(carried.target.vel_samples, 2)
        self.assertEqual(steering[0]["adaptive_lead"], (0.0, 0.0))
        self.assertFalse(steering[0]["suppress_micro_probe"])
        self.assertFalse(any("对应速度档收紧" in message for message in logs))

    def test_failed_direct_recheck_keeps_threshold_and_releases_on_next_solid(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()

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
            return cv_mod._ExitHitLocked(
                ret=ret,
                aim_frame=np.zeros((720, 1280, 3), dtype=np.uint8),
                target=phase.target,
            )

        result, tracker, confirm, refresh, steering, _logs, _elapsed = self._run(
            vx=35.0,
            tracker=tracker,
            confirm_effect=confirm_effect,
        )
        self.assertEqual(getattr(result, "status", None), "hit_cast")
        self.assertEqual(len(confirm), 2)
        self.assertEqual(refresh, [])
        self.assertEqual(len(steering), 1)
        self.assertEqual(
            tracker.moving_speed_range.direct_max_speed_px_s,
            INITIAL_DIRECT_SPEED_MAX_PX_S,
        )
        self.assertEqual(
            tracker.moving_speed_range.predict_max_speed_px_s,
            INITIAL_SPEED_MAX_PX_S,
        )
        self.assertEqual(tracker.moving_speed_range.direct_escapes, 0)
        self.assertEqual(tracker.moving_speed_range.direct_accepted, 1)
        self.assertEqual(tracker.moving_speed_range.predict_accepted, 0)
        self.assertEqual(steering[0]["adaptive_lead"], (0.0, 0.0))

    def test_tracker_two_tier_learning_survives_reload_and_clean_evidence_only(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "speed-pond-1280x720-left.json"
            store = MovingSpeedStore(
                "pond", (1280, 720), sector="left", path=path
            )
            tracker = cv_mod.CoastalAdaptiveTracker()
            self.assertTrue(tracker.attach_moving_speed_store(store))
            tracker.moving_speed_range = MovingSpeedRange()
            for _ in range(3):
                tracker.note_release_attempt(35.0, 0.0, "direct")
                previous = tracker.moving_speed_range.direct_max_speed_px_s
                updated = tracker.confirm_cast_caught()
                self.assertIsNotNone(updated)
                assert updated is not None
                self.assertGreater(updated, previous)
                self.assertEqual(
                    updated, tracker.moving_speed_range.direct_max_speed_px_s
                )
            learned_direct = tracker.moving_speed_range.direct_max_speed_px_s
            self.assertGreater(learned_direct, INITIAL_DIRECT_SPEED_MAX_PX_S)
            self.assertLessEqual(learned_direct, 41.8)

            for _ in range(3):
                tracker.note_release_attempt(80.0, 0.0, "predict")
                before = tracker.confirm_cast_miss(confirmed_detected=True)
                self.assertIsNotNone(before)
                assert before is not None
                self.assertTrue(before[2])
                self.assertEqual(before[0], learned_direct)
            self.assertIsNone(tracker.confirm_cast_miss(confirmed_detected=True))
            learned_predict = tracker.moving_speed_range.predict_max_speed_px_s
            self.assertLess(learned_predict, INITIAL_SPEED_MAX_PX_S)

            loaded = MovingSpeedStore(
                "pond", (1280, 720), sector="left", path=path
            ).load()
            assert loaded is not None
            self.assertEqual(loaded.direct_max_speed_px_s, learned_direct)
            self.assertEqual(loaded.predict_max_speed_px_s, learned_predict)
            self.assertEqual(loaded.direct_accepted, 0)
            self.assertEqual(loaded.direct_escapes, 0)
            self.assertEqual(loaded.direct_updates, 3)
            self.assertEqual(loaded.predict_escapes, 3)
            self.assertGreater(loaded.predict_updates, 0)

    def test_predict_catch_returns_the_predict_ceiling_that_moved(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.moving_speed_range = MovingSpeedRange()
        before = tracker.moving_speed_range.predict_ceiling_px_s
        tracker.note_release_attempt(90.0, 0.0, "predict")
        updated = tracker.confirm_cast_caught()
        self.assertIsNotNone(updated)
        assert updated is not None
        self.assertGreater(updated, before)
        self.assertEqual(
            updated, tracker.moving_speed_range.predict_ceiling_px_s
        )
        self.assertEqual(
            tracker.moving_speed_range.direct_max_speed_px_s,
            INITIAL_DIRECT_SPEED_MAX_PX_S,
        )

    def test_unconfirmed_escape_tightens_less_than_confirmed_detection(self) -> None:
        confirmed = cv_mod.CoastalAdaptiveTracker()
        confirmed.moving_speed_range = MovingSpeedRange()
        unconfirmed = cv_mod.CoastalAdaptiveTracker()
        unconfirmed.moving_speed_range = MovingSpeedRange()
        confirmed.note_release_attempt(80.0, 0.0, "predict")
        unconfirmed.note_release_attempt(80.0, 0.0, "predict")
        before = confirmed.moving_speed_range.predict_ceiling_px_s
        confirmed.confirm_cast_miss(confirmed_detected=True)
        unconfirmed.confirm_cast_miss(confirmed_detected=False)
        confirmed_drop = before - confirmed.moving_speed_range.predict_ceiling_px_s
        unconfirmed_drop = (
            before - unconfirmed.moving_speed_range.predict_ceiling_px_s
        )
        self.assertGreater(confirmed_drop, 0.0)
        self.assertGreater(unconfirmed_drop, 0.0)
        self.assertGreater(confirmed_drop, unconfirmed_drop)


if __name__ == "__main__":
    unittest.main()
