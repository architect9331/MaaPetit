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
from maapetit.agent.inland_turn_reach import (
    InlandTurnReachGate,
    PendingTurnTarget,
    TurnScan,
    bearing_from_up_deg,
    match_pending_target,
    safe_idle_for_turn,
    turn_to_forward_view,
)
from maapetit.agent.task_control import TaskStopped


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


if __name__ == "__main__":
    unittest.main()
