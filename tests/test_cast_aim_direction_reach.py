from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import Mock, patch

import numpy as np

from maapetit.agent import cast_aim_mapping_diagnostic as diagnostic_mod
from maapetit.agent.action import cast_aim_mapping as mapping_mod
from maapetit.agent.action import inland_lake_fishing as ilf
from maapetit.agent.cast_aim_direction_reach import (
    DirectionReachStore,
    direction_for_point,
    parse_direction_names,
    station_signature,
    stations_match,
)
from maapetit.agent.cast_aim_mapping_diagnostic import MappingDiagnosticResult
from maapetit.agent.cast_aim_reach import CastAimReachStore, default_reach
from maapetit.agent.inland_direction_reach_gate import InlandDirectionReachGate
from maapetit.agent.task_control import TaskStopped


def _station(value: int = 10) -> tuple[int, ...]:
    return tuple([value] * 48)


def _complete_store(store: DirectionReachStore, station: tuple[int, ...]) -> dict[str, tuple[float, float]]:
    store.observe_station(station)
    anchor = (640.0, 360.0)
    endpoints = {
        "up": (640.0, 120.0),
        "down": (640.0, 600.0),
        "left": (300.0, 360.0),
        "right": (980.0, 360.0),
    }
    for name, endpoint in endpoints.items():
        assert store.mark_measured(name, endpoint=endpoint, anchor=anchor, station=station)
    return endpoints


class DirectionReachStoreTests(unittest.TestCase):
    def test_round_trip_requires_station_verification_and_only_enables_on_complete_group(self) -> None:
        station = _station(10)
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "direction-reach-pond-1280x720.json"
            store = DirectionReachStore("pond", (1280, 720), path=path)
            self.assertEqual(store.observe_station(station), "created")
            anchor = (640.0, 360.0)
            endpoints = {
                "up": (640.0, 120.0),
                "down": (640.0, 600.0),
                "left": (300.0, 360.0),
                "right": (980.0, 360.0),
            }
            for name, endpoint in endpoints.items():
                self.assertTrue(
                    store.mark_measured(name, endpoint=endpoint, anchor=anchor, station=station)
                )
                if name != "right":
                    self.assertIsNone(store.filter_map(), name)
            reach = store.filter_map()
            self.assertIsNotNone(reach)
            assert reach is not None
            self.assertTrue(reach.valid)
            self.assertEqual(reach.source, "measured")
            self.assertEqual(reach.anchor, anchor)
            self.assertEqual({name for name, _x, _y in reach.endpoints}, set(endpoints))

            reloaded = DirectionReachStore("pond", (1280, 720), path=path)
            self.assertTrue(reloaded.load())
            # A loaded group is not trusted until the live station matches it.
            self.assertIsNone(reloaded.filter_map())
            self.assertEqual(reloaded.observe_station(station), "unchanged")
            loaded_reach = reloaded.filter_map()
            self.assertIsNotNone(loaded_reach)
            assert loaded_reach is not None
            self.assertEqual(loaded_reach.source, "measured")

    def test_no_water_resolves_without_fabricating_an_endpoint(self) -> None:
        station = _station(10)
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "direction-reach-pond-1280x720.json"
            store = DirectionReachStore("pond", (1280, 720), path=path)
            store.observe_station(station)
            anchor = (640.0, 360.0)
            store.mark_measured("up", endpoint=(640.0, 120.0), anchor=anchor, station=station)
            store.mark_measured("left", endpoint=(300.0, 360.0), anchor=anchor, station=station)
            store.mark_measured("right", endpoint=(980.0, 360.0), anchor=anchor, station=station)
            self.assertIsNone(store.filter_map())
            self.assertTrue(store.configure_no_water(("down",), station=station))
            self.assertTrue(store.is_complete)
            self.assertEqual(store.state("down"), "no_water")
            reach = store.filter_map()
            self.assertIsNotNone(reach)
            assert reach is not None
            self.assertEqual({name for name, _x, _y in reach.endpoints}, {"up", "left", "right"})

            # One real endpoint and three no-water directions are resolved but
            # cannot form a safe polygon; the filter stays off.
            other = DirectionReachStore(
                "pond", (1280, 720), path=Path(temp_dir) / "only-one.json"
            )
            other.observe_station(station)
            other.mark_measured("right", endpoint=(980.0, 360.0), anchor=anchor, station=station)
            other.mark_no_water("up", station=station)
            other.mark_no_water("down", station=station)
            other.mark_no_water("left", station=station)
            self.assertTrue(other.is_complete)
            self.assertIsNone(other.filter_map())

    def test_configure_no_water_does_not_overwrite_a_measured_direction(self) -> None:
        station = _station(10)
        with tempfile.TemporaryDirectory() as temp_dir:
            store = DirectionReachStore(
                "pond", (1280, 720), path=Path(temp_dir) / "direction-reach-pond-1280x720.json"
            )
            store.observe_station(station)
            store.mark_measured(
                "up", endpoint=(640.0, 120.0), anchor=(640.0, 360.0), station=station
            )
            store.configure_no_water(("up", "down"), station=station)
            self.assertEqual(store.state("up"), "measured")
            self.assertEqual(store.state("down"), "no_water")

    def test_legacy_total_reach_cache_is_never_promoted_to_four_wins(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "direction-reach-pond-1280x720.json"
            legacy = default_reach("pond", (1280, 720))
            self.assertIsNotNone(legacy)
            assert legacy is not None
            self.assertTrue(CastAimReachStore("pond", (1280, 720), path=path).save(legacy))
            store = DirectionReachStore("pond", (1280, 720), path=path)
            self.assertFalse(store.load())
            self.assertEqual(store.last_load_error, "bad_header")
            self.assertIsNone(store.filter_map())
            self.assertEqual(store.unresolved_directions, ("up", "down", "left", "right"))

    def test_failure_backoff_persists_and_does_not_rewrite_resolved_directions(self) -> None:
        station = _station(10)
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "direction-reach-pond-1280x720.json"
            store = DirectionReachStore("pond", (1280, 720), path=path)
            store.observe_station(station)
            self.assertTrue(store.mark_failure("up", station=station, now=1000.0))
            self.assertEqual(store.failure_count("up"), 1)
            self.assertEqual(store.retry_after("up"), 1015.0)
            self.assertFalse(store.can_attempt("up", now=1014.0))
            self.assertTrue(store.can_attempt("up", now=1015.0))
            self.assertTrue(store.mark_failure("up", station=station, now=1015.0))
            self.assertEqual(store.failure_count("up"), 2)
            self.assertEqual(store.retry_after("up"), 1045.0)

            reloaded = DirectionReachStore("pond", (1280, 720), path=path)
            self.assertTrue(reloaded.load())
            reloaded.observe_station(station)
            self.assertEqual(reloaded.failure_count("up"), 2)
            self.assertEqual(reloaded.retry_after("up"), 1045.0)
            self.assertFalse(reloaded.can_attempt("up", now=1044.0))

            store.mark_measured(
                "up", endpoint=(640.0, 120.0), anchor=(640.0, 360.0), station=station
            )
            self.assertEqual(store.failure_count("up"), 0)
            self.assertFalse(store.can_attempt("up", now=99999.0))
            self.assertTrue(store.mark_failure("up", station=station, now=1045.0))
            self.assertEqual(store.failure_count("up"), 0)

    def test_complete_but_unsaved_group_stays_off_until_save_succeeds(self) -> None:
        station = _station(10)
        with tempfile.TemporaryDirectory() as temp_dir:
            blocked = Path(temp_dir) / "blocked"
            blocked.mkdir()
            store = DirectionReachStore("pond", (1280, 720), path=blocked)
            store.observe_station(station)
            anchor = (640.0, 360.0)
            endpoints = {
                "up": (640.0, 120.0),
                "down": (640.0, 600.0),
                "left": (300.0, 360.0),
                "right": (980.0, 360.0),
            }
            for name, endpoint in endpoints.items():
                self.assertFalse(
                    store.mark_measured(name, endpoint=endpoint, anchor=anchor, station=station)
                )
            self.assertTrue(store.is_complete)
            self.assertFalse(store.persisted)
            self.assertIsNone(store.filter_map())

            store.path = Path(temp_dir) / "direction-reach-pond-1280x720.json"
            self.assertEqual(store.observe_station(station), "unchanged")
            self.assertTrue(store.persisted)
            reach = store.filter_map()
            self.assertIsNotNone(reach)
            assert reach is not None
            self.assertEqual(reach.source, "measured")

    def test_station_change_and_resolution_change_reset_the_gate(self) -> None:
        station = _station(10)
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "direction-reach-pond-1280x720.json"
            store = DirectionReachStore("pond", (1280, 720), path=path)
            _complete_store(store, station)
            self.assertIsNotNone(store.filter_map())
            self.assertEqual(store.observe_station(_station(90)), "reset")
            self.assertIsNone(store.filter_map())
            self.assertEqual(
                store.unresolved_directions, ("up", "down", "left", "right")
            )
            reloaded = DirectionReachStore("pond", (1280, 720), path=path)
            self.assertTrue(reloaded.load())
            reloaded.observe_station(_station(90))
            self.assertIsNone(reloaded.filter_map())

            other_resolution = DirectionReachStore(
                "pond", (854, 480), path=Path(temp_dir) / "direction-reach-pond-854x480.json"
            )
            self.assertFalse(other_resolution.load())
            self.assertIsNone(other_resolution.filter_map())
            self.assertEqual(
                other_resolution.unresolved_directions, ("up", "down", "left", "right")
            )

    def test_station_signature_matches_the_same_layout_at_another_resolution(self) -> None:
        large = np.zeros((720, 1280), dtype=np.uint8)
        large[:, :640] = 1
        small = np.zeros((480, 854), dtype=np.uint8)
        small[:, :427] = 1
        large_signature = station_signature(large)
        small_signature = station_signature(small)
        self.assertIsNotNone(large_signature)
        self.assertTrue(stations_match(large_signature, small_signature))
        flipped = np.zeros((720, 1280), dtype=np.uint8)
        flipped[:, 640:] = 1
        self.assertFalse(stations_match(large_signature, station_signature(flipped)))

    def test_direction_classification_and_config_parsing(self) -> None:
        self.assertEqual(direction_for_point(640.0, 200.0), "up")
        self.assertEqual(direction_for_point(640.0, 600.0), "down")
        self.assertEqual(direction_for_point(300.0, 420.0), "left")
        self.assertEqual(direction_for_point(900.0, 420.0), "right")
        # Ties use the horizontal axis; the exact centre is always valid.
        self.assertEqual(direction_for_point(800.0, 580.0), "right")
        self.assertEqual(direction_for_point(640.0, 420.0), "left")
        self.assertEqual(parse_direction_names("up，left; up"), ("up", "left"))
        with self.assertRaises(ValueError):
            parse_direction_names("north")


class DirectionCalibrationTriggerTests(unittest.TestCase):
    def test_target_skips_resolved_fish_and_respects_failure_cooldown(self) -> None:
        station = _station(10)
        with tempfile.TemporaryDirectory() as temp_dir:
            store = DirectionReachStore(
                "pond", (1280, 720), path=Path(temp_dir) / "direction-reach-pond-1280x720.json"
            )
            store.observe_station(station)
            store.mark_measured(
                "left", endpoint=(300.0, 360.0), anchor=(640.0, 360.0), station=station
            )
            fish_right = SimpleNamespace(cx=900.0, cy=360.0)
            fish_left = SimpleNamespace(cx=300.0, cy=360.0)
            self.assertEqual(
                ilf._direction_calibration_target([fish_left, fish_right], store, now=1000.0),
                "right",
            )
            self.assertIsNone(
                ilf._direction_calibration_target([fish_left], store, now=1000.0)
            )
            self.assertIsNone(
                ilf._direction_calibration_target(
                    [fish_right], store, now=1000.0, enabled=False
                )
            )
            store.mark_failure("right", station=station, now=1000.0)
            self.assertIsNone(
                ilf._direction_calibration_target([fish_right], store, now=1001.0)
            )
            self.assertEqual(
                ilf._direction_calibration_target([fish_right], store, now=1016.0),
                "right",
            )

    def test_target_ignores_a_direction_marked_no_water(self) -> None:
        station = _station(10)
        with tempfile.TemporaryDirectory() as temp_dir:
            store = DirectionReachStore(
                "pond", (1280, 720), path=Path(temp_dir) / "direction-reach-pond-1280x720.json"
            )
            store.observe_station(station)
            store.mark_no_water("down", station=station)
            fish_down = SimpleNamespace(cx=640.0, cy=650.0)
            self.assertIsNone(ilf._direction_calibration_target([fish_down], store, now=1000.0))
            self.assertNotIn("down", store.unresolved_directions)

    def test_safe_idle_requires_guard_healthy_stopped_false_and_active_rod_icon_off(self) -> None:
        class FakeVision:
            tool_tab_ready = False
            rod_action_ready = True

            def __init__(self) -> None:
                self.equipped = True
                self.active = False

            def is_tool_visible(self, _frame: object) -> bool:
                return False

            def is_fishing_rod_equipped(self, _frame: object) -> bool:
                return self.equipped

            def is_fishing_rod_active(self, _frame: object) -> bool:
                return self.active

        runtime = SimpleNamespace(stopped=False)
        vision = FakeVision()
        self.assertTrue(
            ilf._direction_calibration_safe_idle(runtime, vision, object(), "ok")
        )
        self.assertFalse(
            ilf._direction_calibration_safe_idle(runtime, vision, object(), "continue")
        )
        runtime.stopped = True
        self.assertFalse(
            ilf._direction_calibration_safe_idle(runtime, vision, object(), "ok")
        )
        runtime.stopped = False
        vision.active = True
        self.assertFalse(
            ilf._direction_calibration_safe_idle(runtime, vision, object(), "ok")
        )
        vision.active = False
        vision.equipped = False
        self.assertFalse(
            ilf._direction_calibration_safe_idle(runtime, vision, object(), "ok")
        )


class InlandDirectionReachGateTests(unittest.TestCase):
    def _make_gate(
        self,
        store: DirectionReachStore,
        logs: list[str],
        *,
        station: tuple[int, ...],
    ) -> tuple[InlandDirectionReachGate, np.ndarray]:
        runtime = SimpleNamespace(
            stopped=False,
            capture=lambda: object(),
            log=lambda message, **_kwargs: logs.append(str(message)),
        )
        audit = SimpleNamespace(
            emit=lambda *_args, **_kwargs: None,
            note_reach_map=lambda *_args, **_kwargs: None,
        )
        frame = np.zeros((720, 1280), dtype=np.uint8)
        segment = SimpleNamespace(water_px=5000, water_mask=frame)
        gate = InlandDirectionReachGate(
            runtime,
            SimpleNamespace(),
            SimpleNamespace(),
            SimpleNamespace(),
            store=store,
            no_water_directions=(),
            reach_filter_disabled=False,
            audit=audit,
            station_resolver=lambda _mask: station,
            segment_water_only=lambda _frame: segment,
            safe_idle_check=lambda _runtime, _vision, _frame, _status: True,
        )
        return gate, frame

    def test_gate_records_measured_direction_after_lazy_run(self) -> None:
        station = _station(10)
        with tempfile.TemporaryDirectory() as temp_dir:
            store = DirectionReachStore(
                "pond", (1280, 720), path=Path(temp_dir) / "direction-reach-pond-1280x720.json"
            )
            logs: list[str] = []
            gate, frame = self._make_gate(store, logs, station=station)
            gate.observe_water_mask(frame)
            result = SimpleNamespace(
                range_anchor=(640.0, 360.0),
                range_endpoints=(("right", 980.0, 360.0),),
                reason="",
            )
            run = SimpleNamespace(succeeded=True, result=result)
            with patch(
                "maapetit.agent.action.cast_aim_mapping.run_cast_aim_direction_calibration",
                return_value=run,
            ) as runner:
                gate.run_lazy_calibration("right")
        self.assertEqual(runner.call_args.kwargs["direction"], "right")
        self.assertEqual(store.state("right"), "measured")
        self.assertIsNone(gate.filter_map)
        self.assertIsNone(store.filter_map())
        self.assertFalse(store.is_complete)
        self.assertTrue(any("方向可达标定完成（右）" in msg for msg in logs), logs)

    def test_gate_records_failed_lazy_calibration_with_cooldown(self) -> None:
        station = _station(10)
        with tempfile.TemporaryDirectory() as temp_dir:
            store = DirectionReachStore(
                "pond", (1280, 720), path=Path(temp_dir) / "direction-reach-pond-1280x720.json"
            )
            logs: list[str] = []
            gate, frame = self._make_gate(store, logs, station=station)
            gate.observe_water_mask(frame)
            run = SimpleNamespace(
                succeeded=False,
                result=SimpleNamespace(reason="range_boundary_not_found"),
            )
            with patch(
                "maapetit.agent.action.cast_aim_mapping.run_cast_aim_direction_calibration",
                return_value=run,
            ):
                gate.run_lazy_calibration("down")
        self.assertEqual(store.failure_count("down"), 1)
        self.assertGreater(store.retry_after("down"), 0.0)
        self.assertTrue(any("冷却" in msg for msg in logs), logs)


class LazyDirectionRunnerTests(unittest.TestCase):
    def _run(
        self,
        diagnostic,
        *,
        runtime_stopped: bool = False,
        closed: list[bool] | None = None,
    ):
        class FakeGainStore:
            def __init__(self, *_args, **_kwargs) -> None:
                pass

            def load_seed(self):
                return None

        class FakeGuard:
            interfered = False

            def close(self) -> None:
                if closed is not None:
                    closed.append(True)

        logs: list[str] = []
        runtime = SimpleNamespace(
            capture=lambda: None,
            frame_viewport=SimpleNamespace(content_size=(1280, 720)),
            stopped=runtime_stopped,
            log=lambda message, **_kwargs: logs.append(str(message)),
        )
        audit = SimpleNamespace(emit=lambda *_args, **_kwargs: None)
        with (
            patch.object(mapping_mod, "CastAimGainStore", FakeGainStore),
            patch.object(mapping_mod, "CastAimUserInputGuard", FakeGuard),
            patch.object(mapping_mod, "pitch_to_top_down", lambda *_a, **_k: None),
            patch.object(mapping_mod, "ensure_fishing_rod_equipped", lambda *_a, **_k: True),
            patch.object(mapping_mod, "run_input_mapping_diagnostic", diagnostic),
        ):
            result = mapping_mod.run_cast_aim_direction_calibration(
                runtime,
                SimpleNamespace(),
                SimpleNamespace(),
                SimpleNamespace(),
                mode="pond",
                direction="right",
                audit=audit,
            )
        return result, logs

    def _result(self, name: str = "right") -> MappingDiagnosticResult:
        return MappingDiagnosticResult(
            samples=(),
            points=(),
            global_gain_x=None,
            global_gain_y=None,
            needs_local=False,
            cancelled=False,
            reason="",
            range_anchor=(640.0, 300.0),
            range_endpoints=((name, 880.0, 300.0),),
        )

    def test_runner_measures_only_requested_direction_and_writes_no_cache(self) -> None:
        diagnostic = Mock(return_value=self._result())
        result, _logs = self._run(diagnostic)
        self.assertTrue(result.succeeded)
        self.assertEqual(result.direction, "right")
        self.assertEqual(diagnostic.call_count, 1)
        kwargs = diagnostic.call_args.kwargs
        self.assertEqual(kwargs["range_directions"], ("right",))
        self.assertTrue(kwargs["range_only"])
        self.assertTrue(kwargs["auto_range"])
        self.assertIsNone(kwargs["target_points"])
        self.assertIsNone(kwargs["local_table_path"])
        self.assertEqual(kwargs["calibration_mode"], "pond")

    def test_runner_reattaches_task_stopped_and_always_closes_guard(self) -> None:
        closed: list[bool] = []
        diagnostic = Mock(side_effect=TaskStopped("stop"))
        with self.assertRaises(TaskStopped):
            self._run(diagnostic, closed=closed)
        self.assertEqual(closed, [True])

    def test_runner_stopped_runtime_does_not_call_diagnostic(self) -> None:
        diagnostic = Mock(return_value=self._result())
        result, _logs = self._run(diagnostic, runtime_stopped=True)
        self.assertFalse(result.succeeded)
        self.assertEqual(diagnostic.call_count, 0)


class DiagnosticSubsetTests(unittest.TestCase):
    def test_range_only_measures_one_requested_direction_without_samples(self) -> None:
        x, y = 640.0, 300.0

        def move(_controller, dx, dy, humanize=False):
            nonlocal x, y
            if abs(dx) > 8192 or abs(dy) > 300:
                return False
            x = max(400.0, min(880.0, x + dx / 3.2))
            y = max(180.0, min(380.0, y + dy / 3.2))
            return True

        def detect(*_args, **_kwargs):
            from maapetit.agent import coastal_vision as cv_mod

            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        frame = np.zeros((720, 1280, 3), dtype=np.uint8)

        class FakeObserverTracker:
            def __init__(self, detector, **kwargs) -> None:
                self.samples = ()

            def observe(self, frame, *, hint_xy=None):
                return None

        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture_vertical_scale=1.0,
            capture=lambda: frame,
            sleep=lambda _seconds: None,
            log=lambda *_a, **_k: None,
        )
        with (
            patch.object(diagnostic_mod, "set_left_hold"),
            patch.object(diagnostic_mod, "BobberReticleMotionTracker", FakeObserverTracker),
            patch.object(diagnostic_mod, "relative_camera", side_effect=move),
            patch.object(diagnostic_mod, "detect_runtime_reticle", side_effect=detect),
            patch.object(diagnostic_mod, "_execute_cancel_pull"),
        ):
            result = diagnostic_mod.run_input_mapping_diagnostic(
                rt,
                SimpleNamespace(release=lambda: None, check=lambda: None),
                SimpleNamespace(detect_cast_reticle=lambda *a, **kw: detect()),
                auto_range=True,
                range_directions=("right",),
                range_only=True,
                step_px=80,
            )
        self.assertFalse(result.cancelled)
        self.assertEqual(result.range_anchor, (640.0, 300.0))
        self.assertEqual(
            [name for name, _px, _py in result.range_endpoints], ["right"]
        )
        self.assertEqual(result.samples, ())
        self.assertIsNotNone(result.range_endpoints[0])

    def test_range_only_handles_a_direction_that_never_leaves_the_anchor(self) -> None:
        x, y = 640.0, 300.0

        def move(_controller, dx, dy, humanize=False):
            nonlocal x, y
            if abs(dx) > 8192 or abs(dy) > 300:
                return False
            if dy < 0:
                y = max(180.0, min(380.0, y + dy / 3.2))
            elif dx:
                x = max(400.0, min(880.0, x + dx / 3.2))
            # Downward input is accepted but produces no forward progress.
            return True

        def detect(*_args, **_kwargs):
            from maapetit.agent import coastal_vision as cv_mod

            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        frame = np.zeros((720, 1280, 3), dtype=np.uint8)

        class FakeObserverTracker:
            def __init__(self, detector, **kwargs) -> None:
                self.samples = ()

            def observe(self, frame, *, hint_xy=None):
                return None

        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture_vertical_scale=1.0,
            capture=lambda: frame,
            sleep=lambda _seconds: None,
            log=lambda *_a, **_k: None,
        )
        with (
            patch.object(diagnostic_mod, "set_left_hold"),
            patch.object(diagnostic_mod, "BobberReticleMotionTracker", FakeObserverTracker),
            patch.object(diagnostic_mod, "relative_camera", side_effect=move),
            patch.object(diagnostic_mod, "detect_runtime_reticle", side_effect=detect),
            patch.object(diagnostic_mod, "_execute_cancel_pull"),
        ):
            result = diagnostic_mod.run_input_mapping_diagnostic(
                rt,
                SimpleNamespace(release=lambda: None, check=lambda: None),
                SimpleNamespace(detect_cast_reticle=lambda *a, **kw: detect()),
                auto_range=True,
                range_directions=("down",),
                range_only=True,
                step_px=80,
            )
        self.assertFalse(result.cancelled)
        self.assertEqual(result.range_anchor, (640.0, 300.0))
        self.assertEqual(result.range_endpoints, ())
        self.assertEqual(result.samples, ())

    def test_unknown_subset_direction_is_rejected_before_moving(self) -> None:
        with self.assertRaises(ValueError):
            diagnostic_mod.run_input_mapping_diagnostic(
                SimpleNamespace(stopped=False, controller=object()),
                SimpleNamespace(),
                SimpleNamespace(),
                auto_range=True,
                range_directions=("north",),
                range_only=True,
            )


if __name__ == "__main__":
    unittest.main()
