from __future__ import annotations

import math
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

from maapetit.agent.cast_aim_forward_reach import (
    DEFAULT_PLAYER_CENTER,
    ForwardReachMeasurement,
    ForwardReachStore,
    direction_for_point,
)
from maapetit.agent.coastal_vision import FishShadow
from maapetit.agent.inland_fishing_vision import filter_castable_inland_fishes
from maapetit.agent.inland_turn_reach import (
    InlandTurnReachGate,
    PendingTurnTarget,
    TurnScan,
    apply_side_posture,
    bearing_from_up_deg,
    idle_hud_checkable,
    match_pending_target,
    reacquire_pending_target,
    safe_idle_for_turn,
    side_posture_key,
    turn_to_forward_view,
)
from maapetit.agent.task_control import TaskStopped
from maapetit.agent.action.inland.school import _fresh_frame_or


def make_fish(cx: float, cy: float, *, gold: bool = False) -> FishShadow:
    return FishShadow(
        cx=float(cx),
        cy=float(cy),
        area_px=400,
        peak_contrast=0.4,
        box=(int(cx) - 8, int(cy) - 8, int(cx) + 8, int(cy) + 8),
        dist_to_player=float(math.hypot(cx - 640.0, cy - 420.0)),
        is_gold=gold,
    )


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
        self.sleeps: list[float] = []
        self.logs: list[str] = []

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(float(seconds))

    def log(self, message: str, **kwargs: object) -> None:
        self.logs.append(str(message))


class ToggleVision(FakeVision):
    visible = True

    def is_tool_visible(self, frame: object) -> bool:
        return bool(self.visible)


class FakeGuard:
    def __init__(self) -> None:
        self.interfered = False
        self.begin_durations: list[float] = []
        self.ended = 0
        self.closed = False

    def begin_own_input(self, *, duration_s: float = 0.05) -> None:
        self.begin_durations.append(float(duration_s))

    def end_own_input(self) -> None:
        self.ended += 1

    def close(self) -> None:
        self.closed = True


class FakeAudit:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict[str, object]]] = []

    def emit(self, event: str, **fields: object) -> None:
        self.events.append((event, dict(fields)))


class ForwardReachStoreTests(unittest.TestCase):
    def _store(self, directory: str, audit: FakeAudit | None = None) -> ForwardReachStore:
        return ForwardReachStore(
            "pond", (1280, 720), path=Path(directory) / "forward-reach.json", audit=audit
        )

    def test_measured_direction_persists_and_is_never_overwritten(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = self._store(tmp)
            self.assertIsNone(store.judge("right", 640, 580))
            self.assertTrue(store.can_attempt("right"))
            measurement = store.mark_measured(
                "right",
                anchor=(640.0, 220.0),
                endpoint=(640.0, 120.0),
            )
            self.assertEqual(measurement.source, "measured")
            self.assertEqual(store.measured_directions(), ("right",))
            self.assertTrue(store.judge("right", 640.0, 160.0))
            self.assertFalse(store.judge("right", 640.0, 300.0))
            self.assertFalse(store.judge("right", 640.0, 610.0))
            self.assertFalse(store.can_attempt("right"))

            again = store.mark_measured(
                "right",
                anchor=(600.0, 400.0),
                endpoint=(650.0, 400.0),
            )
            self.assertEqual(again.anchor, (640.0, 220.0))
            reloaded = self._store(tmp)
            self.assertTrue(reloaded.load())
            self.assertEqual(
                reloaded.measurement("right").to_dict(),
                store.measurement("right").to_dict(),
            )

    def test_failure_attempts_are_persisted_capped_at_two_then_unfiltered(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            audit = FakeAudit()
            store = self._store(tmp, audit=audit)
            self.assertEqual(store.mark_failure("left", reason="no_boundary"), 1)
            reloaded = self._store(tmp)
            self.assertTrue(reloaded.load())
            self.assertEqual(reloaded.failure_count("left"), 1)
            self.assertTrue(reloaded.can_attempt("left"))
            self.assertEqual(reloaded.mark_failure("left", reason="no_boundary"), 2)
            self.assertEqual(store.mark_failure("left", reason="again"), 2)
            self.assertFalse(store.can_attempt("left"))
            self.assertIsNone(store.judge("left", 500.0, 420.0))
            final = self._store(tmp)
            final.load()
            self.assertEqual(final.failure_count("left"), 2)
            self.assertFalse(final.can_attempt("left"))
            # A real measurement still resolves a direction that failed twice.
            final.mark_failure("left", reason="ignored_after_measurement")
            final.mark_measured("left", anchor=(540.0, 420.0), endpoint=(500.0, 420.0))
            self.assertTrue(final.judge("left", 520.0, 420.0))

    def test_persist_failure_rolls_back_measurement_and_caps_failures_in_memory(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            audit = FakeAudit()
            target = Path(tmp) / "reach.json"
            target.mkdir()
            store = ForwardReachStore("pond", (1280, 720), path=target, audit=audit)
            with self.assertRaises(OSError):
                store.mark_measured("up", anchor=(640.0, 220.0), endpoint=(640.0, 120.0))
            self.assertEqual(store.measured_directions(), ())
            self.assertIsNone(store.judge("up", 640.0, 160.0))
            self.assertEqual(store.mark_failure("up", reason="no_boundary"), 1)
            self.assertEqual(store.mark_failure("up", reason="no_boundary"), 2)
            self.assertFalse(store.can_attempt("up"))
            failure_events = [fields for event, fields in audit.events if event == "forward_reach_failure"]
            self.assertEqual([event["persisted"] for event in failure_events], [False, False])

    def test_margin_accepts_slightly_farther_point_only(self) -> None:
        measurement = ForwardReachMeasurement(
            direction="up",
            anchor=(640.0, 220.0),
            endpoint=(640.0, 120.0),
            player_center=DEFAULT_PLAYER_CENTER,
        )
        self.assertTrue(measurement.is_reachable(640.0, 160.0))
        self.assertFalse(measurement.is_reachable(640.0, 110.0))
        self.assertTrue(measurement.is_reachable(640.0, 110.0, margin_px=16.0))
        self.assertFalse(measurement.is_reachable(640.0, 600.0, margin_px=16.0))

    def test_invalid_or_synthetic_measurements_are_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = self._store(tmp)
            with self.assertRaises(ValueError):
                store.mark_measured("up", anchor=(640.0, 420.0), endpoint=(640.0, 415.0))
            with self.assertRaises(ValueError):
                store.mark_measured("up", anchor=(640.0, 420.0), endpoint=(640.0, 420.0), player_center=(0.0, 0.0))
            self.assertEqual(store.measured_directions(), ())

    def test_direction_bucket_is_screen_relative(self) -> None:
        self.assertEqual(direction_for_point(900.0, 420.0), "right")
        self.assertEqual(direction_for_point(400.0, 420.0), "left")
        self.assertEqual(direction_for_point(640.0, 200.0), "up")
        self.assertEqual(direction_for_point(640.0, 650.0), "down")


class TurnReachGateTests(unittest.TestCase):
    def test_gate_success_persists_and_unreachable_skips(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            audit = FakeAudit()
            runtime = FakeRuntime()
            store = ForwardReachStore("pond", (1280, 720), path=Path(tmp) / "reach.json", audit=audit)
            calls: list[int] = []

            def calibrate() -> SimpleNamespace:
                calls.append(1)
                return SimpleNamespace(
                    succeeded=True,
                    anchor=(640.0, 220.0),
                    endpoint=(640.0, 120.0),
                    reason="ok",
                    cancelled=False,
                )

            gate = InlandTurnReachGate(runtime, FakeVision(), store, audit=audit, calibrate_fn=calibrate)
            pending = PendingTurnTarget("up", make_fish(640.0, 160.0), 0.0)
            self.assertEqual(gate.assess(pending, make_fish(640.0, 160.0)), ("needs_calibration", None))
            self.assertEqual(gate.attempt_calibration("up"), "measured")
            self.assertEqual(len(calls), 1)
            self.assertEqual(store.measured_directions(), ("up",))
            self.assertEqual(gate.assess(pending, make_fish(640.0, 160.0)), ("reachable", True))
            self.assertEqual(gate.assess(pending, make_fish(640.0, 580.0)), ("unreachable", False))
            reloaded = ForwardReachStore("pond", (1280, 720), path=Path(tmp) / "reach.json")
            self.assertTrue(reloaded.load())
            self.assertTrue(reloaded.judge("up", 640.0, 160.0))

    def test_gate_after_two_failed_calibrations_passes_unfiltered(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            runtime = FakeRuntime()
            store = ForwardReachStore("pond", (1280, 720), path=Path(tmp) / "reach.json")
            gate = InlandTurnReachGate(
                runtime,
                FakeVision(),
                store,
                calibrate_fn=lambda: SimpleNamespace(
                    succeeded=False, anchor=None, endpoint=None, reason="range_boundary_not_found", cancelled=False
                ),
            )
            pending = PendingTurnTarget("down", make_fish(640.0, 500.0), 0.0)
            self.assertEqual(gate.attempt_calibration("down"), "failed")
            self.assertEqual(gate.attempt_calibration("down"), "failed")
            self.assertEqual(gate.attempt_calibration("down"), "disabled")
            self.assertEqual(store.failure_count("down"), 2)
            self.assertEqual(gate.assess(pending, make_fish(640.0, 500.0)), ("unfiltered_no_data", None))

    def test_task_stopped_propagates_through_calibration(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            runtime = FakeRuntime()
            store = ForwardReachStore("pond", (1280, 720), path=Path(tmp) / "reach.json")

            def stop() -> SimpleNamespace:
                raise TaskStopped()

            gate = InlandTurnReachGate(runtime, FakeVision(), store, calibrate_fn=stop)
            with self.assertRaises(TaskStopped):
                gate.attempt_calibration("up")
            self.assertEqual(store.failure_count("up"), 0)


class TurnToForwardViewTests(unittest.TestCase):
    def test_positive_bearing_uses_right_camera_moves_and_fresh_scans(self) -> None:
        runtime = FakeRuntime()
        vision = FakeVision()
        radius = 200.0
        center_x, center_y = DEFAULT_PLAYER_CENTER
        state = {"bearing": 90.0, "scans": 0}
        ppd = 8.2

        def fish_at_current_bearing(gold: bool = False) -> FishShadow:
            rad = math.radians(state["bearing"])
            return make_fish(
                center_x + radius * math.sin(rad),
                center_y - radius * math.cos(rad),
                gold=gold,
            )

        def scan_view() -> TurnScan:
            state["scans"] += 1
            fish = fish_at_current_bearing()
            return TurnScan(frame=object(), seg_res=None, water_mask=None, fishes=(fish,))

        moves: list[int] = []

        def move_fn(dx: int) -> bool:
            moves.append(int(dx))
            state["bearing"] -= float(dx) / ppd
            return True

        original = fish_at_current_bearing()
        result = turn_to_forward_view(
            runtime,
            vision,
            original,
            object(),
            guard_status="ok",
            scan_view=scan_view,
            px_per_deg=ppd,
            move_fn=move_fn,
        )
        self.assertEqual(result.status, "aligned")
        self.assertEqual(result.direction, "right")
        self.assertTrue(all(dx > 0 for dx in moves))
        self.assertGreaterEqual(len(moves), 2)
        self.assertEqual(state["scans"], len(moves) + 1)
        self.assertIsNotNone(result.target)
        self.assertLessEqual(abs(bearing_from_up_deg(result.target.cx, result.target.cy)), 10.0)
        self.assertTrue(all(0.0 < s <= 0.1 for s in runtime.sleeps))

    def test_lost_target_abandons_after_one_bounded_move(self) -> None:
        runtime = FakeRuntime()
        vision = FakeVision()
        original = make_fish(840.0, 420.0)
        state = {"moved": 0, "scans": 0}

        def move_fn(dx: int) -> bool:
            state["moved"] += 1
            return True

        def scan_view() -> TurnScan:
            state["scans"] += 1
            if state["moved"] == 0:
                return TurnScan(frame=object(), seg_res=None, water_mask=None, fishes=(original,))
            return TurnScan(frame=object(), seg_res=None, water_mask=None, fishes=())

        result = turn_to_forward_view(
            runtime,
            vision,
            original,
            object(),
            guard_status="ok",
            scan_view=scan_view,
            move_fn=move_fn,
        )
        self.assertEqual(result.status, "abandoned")
        self.assertEqual(result.reason, "target_lost_or_moved")
        self.assertEqual(state["moved"], 1)
        self.assertEqual(state["scans"], 2)

    def test_non_idle_or_bad_guard_never_moves_camera(self) -> None:
        runtime = FakeRuntime()
        vision = FakeVision()
        moves: list[int] = []
        result = turn_to_forward_view(
            runtime,
            vision,
            make_fish(840.0, 420.0),
            object(),
            guard_status="blocked",
            scan_view=lambda: None,
            move_fn=lambda dx: moves.append(dx) or True,
        )
        self.assertEqual(result.status, "deferred")
        self.assertEqual(result.reason, "not_safe_idle")
        self.assertEqual(moves, [])

        vision.tool_tab_ready = False
        vision.rod_action_ready = True
        vision.is_fishing_rod_active = True
        self.assertFalse(safe_idle_for_turn(runtime, vision, object(), "ok"))

    def test_task_stopped_propagates_from_turn_move(self) -> None:
        runtime = FakeRuntime()
        vision = FakeVision()
        original = make_fish(840.0, 420.0)

        def scan_view() -> TurnScan:
            return TurnScan(frame=object(), seg_res=None, water_mask=None, fishes=(original,))

        def move_fn(dx: int) -> bool:
            raise TaskStopped()

        with self.assertRaises(TaskStopped):
            turn_to_forward_view(
                runtime,
                vision,
                original,
                object(),
                guard_status="ok",
                scan_view=scan_view,
                move_fn=move_fn,
            )

    def test_pending_target_expires_and_matches_fresh_detection(self) -> None:
        pending = PendingTurnTarget("right", make_fish(500.0, 300.0), 100.0)
        self.assertEqual(match_pending_target(pending, [], now=101.0)[1], "target_lost_after_turn")
        self.assertEqual(match_pending_target(pending, [make_fish(500.0, 300.0)], now=200.0)[1], "pending_expired")
        matched, reason = match_pending_target(pending, [make_fish(500.0, 300.0)], now=101.0)
        self.assertIsNotNone(matched)
        self.assertEqual(reason, "")

    def test_reacquire_pending_target_uses_raw_detection_not_cast_filtered(self) -> None:
        target = make_fish(668.0, 204.0)
        pending = PendingTurnTarget("right", target, 100.0)
        self.assertEqual(
            filter_castable_inland_fishes([target], skip_zones=[], now=50.0),
            [target],
        )
        self.assertEqual(
            filter_castable_inland_fishes(
                [target], skip_zones=[(668.0, 204.0, 100.0)], now=50.0,
            ),
            [],
        )
        matched, reason = reacquire_pending_target(pending, [target], now=101.0)
        self.assertIs(matched, target)
        self.assertEqual(reason, "")

    def test_reacquire_pending_target_does_not_fail_on_a_gated_scan(self) -> None:
        target = make_fish(668.0, 204.0)
        pending = PendingTurnTarget("right", target, 100.0)
        matched, reason = reacquire_pending_target(pending, [], now=101.0, scanned=False)
        self.assertIsNone(matched)
        self.assertEqual(reason, "scan_skipped")
        # With a real scan, the same empty list still reports the target lost.
        matched, reason = reacquire_pending_target(pending, [], now=101.0)
        self.assertIsNone(matched)
        self.assertEqual(reason, "target_lost_after_turn")


class SidePostureTests(unittest.TestCase):
    def test_hud_capability_matches_guard_idiom_and_side_keys(self) -> None:
        vision = FakeVision()
        self.assertTrue(idle_hud_checkable(vision))
        vision.tool_tab_ready = False
        vision.rod_action_ready = False
        self.assertFalse(idle_hud_checkable(vision))
        vision.rod_action_ready = True
        self.assertTrue(idle_hud_checkable(vision))
        self.assertEqual(side_posture_key("left"), "left")
        self.assertEqual(side_posture_key("right"), "right")
        self.assertEqual(side_posture_key("up"), "")

    def test_side_posture_pulses_then_uses_fresh_target(self) -> None:
        runtime = FakeRuntime()
        vision = FakeVision()
        original = make_fish(840.0, 420.0)
        fresh = make_fish(760.0, 430.0)
        guard = FakeGuard()
        pulses: list[tuple[tuple[str, ...], float]] = []
        scans: list[int] = []

        def scan_view() -> TurnScan:
            scans.append(1)
            return TurnScan(frame=object(), seg_res=None, water_mask=None, fishes=(fresh,))

        result = apply_side_posture(
            runtime,
            vision,
            original,
            object(),
            side="right",
            guard_status="ok",
            pulse_fn=lambda keys, duration: pulses.append((tuple(keys), float(duration))),
            scan_view=scan_view,
            guard_factory=lambda: guard,
        )
        self.assertEqual(result.status, "applied")
        self.assertEqual(result.side, "right")
        self.assertIs(result.target, fresh)
        self.assertEqual(pulses, [(("right",), 0.10)])
        self.assertEqual(scans, [1])
        self.assertEqual(len(guard.begin_durations), 1)
        self.assertGreaterEqual(guard.begin_durations[0], 0.25)
        self.assertEqual(guard.ended, 1)
        self.assertTrue(guard.closed)
        self.assertIn(0.12, runtime.sleeps)

    def test_side_posture_frame_selection_never_truth_tests_arrays(self) -> None:
        class _ArrayFrame:
            def __bool__(self) -> bool:
                raise ValueError("truth value is ambiguous")

        fresh = _ArrayFrame()
        fallback = _ArrayFrame()
        self.assertIs(_fresh_frame_or(fallback, fresh), fresh)
        self.assertIs(_fresh_frame_or(fallback, None), fallback)

    def test_side_posture_lost_or_interfered_abandons_without_scanning(self) -> None:
        runtime = FakeRuntime()
        vision = FakeVision()
        original = make_fish(840.0, 420.0)
        scans: list[int] = []
        guard = FakeGuard()
        lost = apply_side_posture(
            runtime,
            vision,
            original,
            object(),
            side="right",
            guard_status="ok",
            pulse_fn=lambda _keys, _duration: None,
            scan_view=lambda: TurnScan(object(), None, None, ()) or scans.append(1),
            guard_factory=lambda: guard,
        )
        self.assertEqual((lost.status, lost.reason), ("abandoned", "target_lost"))
        self.assertTrue(guard.closed)

        guard = FakeGuard()
        guard.interfered = True
        scans = []
        interfered = apply_side_posture(
            runtime,
            vision,
            original,
            object(),
            side="right",
            guard_status="ok",
            pulse_fn=lambda _keys, _duration: None,
            scan_view=lambda: scans.append(1) or TurnScan(object(), None, None, (original,)),
            guard_factory=lambda: guard,
        )
        self.assertEqual((interfered.status, interfered.reason), ("abandoned", "user_input"))
        self.assertEqual(scans, [])
        self.assertTrue(guard.closed)

    def test_side_posture_rechecks_safe_idle_after_pulse(self) -> None:
        runtime = FakeRuntime()
        vision = ToggleVision()

        def pulse(_keys: tuple[str, ...], _duration: float) -> None:
            vision.visible = False

        result = apply_side_posture(
            runtime,
            vision,
            make_fish(840.0, 420.0),
            object(),
            side="right",
            guard_status="ok",
            pulse_fn=pulse,
            scan_view=lambda: TurnScan(object(), None, None, (make_fish(760.0, 430.0),)),
            guard_factory=FakeGuard,
        )
        self.assertEqual(
            (result.status, result.reason),
            ("abandoned", "not_safe_idle_after_posture"),
        )

    def test_side_posture_task_stopped_propagates_and_closes_guard(self) -> None:
        runtime = FakeRuntime()
        vision = FakeVision()
        guard = FakeGuard()

        def pulse(_keys: tuple[str, ...], _duration: float) -> None:
            raise TaskStopped()

        with self.assertRaises(TaskStopped):
            apply_side_posture(
                runtime,
                vision,
                make_fish(840.0, 420.0),
                object(),
                side="right",
                guard_status="ok",
                pulse_fn=pulse,
                scan_view=lambda: None,
                guard_factory=lambda: guard,
            )
        self.assertTrue(guard.closed)
        self.assertEqual(guard.ended, 1)


if __name__ == "__main__":
    unittest.main()
