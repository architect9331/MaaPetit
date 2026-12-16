from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

import numpy as np

from maapetit.agent import bobber_reticle_motion as bobber_mod
from maapetit.agent import cast_aim_mapping_diagnostic as diagnostic_mod
from maapetit.agent import cast_aim_entry as entry_mod
from maapetit.agent import coastal_vision as cv_mod
from maapetit.agent import fishing_vision as fv_mod
from maapetit.agent.cast_aim_calibration import CastAimGainStore
from maapetit.agent.cast_aim_local_gain import CastAimLocalGainTable, LocalGainPoint
from maapetit.paths import app_root


class CastAimGainStoreTests(TestCase):
    def test_new_cache_roundtrip_and_validation(self) -> None:
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "coastal.json"
            store = CastAimGainStore("coastal", (1280, 720), path=path)
            self.assertIsNone(store.load())
            self.assertTrue(store.save((4.2, 4.4)))
            self.assertEqual(store.load(), (4.2, 4.4))
            self.assertEqual(store.load_seed().source, "cast_aim_v2")  # type: ignore[union-attr]
            path.write_text("{broken", encoding="utf-8")
            self.assertIsNone(store.load())

    def test_legacy_cache_is_read_only_seed(self) -> None:
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "coastal.json"
            store = CastAimGainStore("coastal", (1280, 720), path=path)
            legacy = SimpleNamespace(
                load=lambda: (4.0, 4.5),
            )
            with patch(
                "maapetit.agent.cast_aim_calibration.FlickCalibration",
                return_value=legacy,
            ):
                seed = store.load_seed()
            self.assertIsNotNone(seed)
            self.assertEqual((seed.x, seed.y, seed.source), (4.0, 4.5, "legacy_flick_readonly"))  # type: ignore[union-attr]
            self.assertFalse(path.exists())


class CastAimLocalGainTests(TestCase):
    def test_local_table_roundtrip_and_query(self) -> None:
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "local-coastal.json"
            table = CastAimLocalGainTable("coastal", (1280, 720), path=path)
            points = (
                LocalGainPoint(400, 320, 4.0, 4.5, 0.9, 8),
                LocalGainPoint(620, 320, 4.2, 4.6, 0.8, 7),
            )
            self.assertTrue(table.save(points))
            self.assertTrue(table.load())
            loaded = table.query(620, 320)
            self.assertIsNotNone(loaded)
            self.assertAlmostEqual(loaded[0], 4.2, delta=0.02)  # type: ignore[index]
            self.assertAlmostEqual(loaded[1], 4.6, delta=0.02)  # type: ignore[index]
            self.assertIsNone(table.query(1200, 700))

    def test_new_servo_uses_local_only_for_small_corrections(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        servo = entry_mod._CastAimReticleServo(
            tracker,
            1.0,
            local_gain=lambda _x, _y: (5.0, 5.0),
        )
        ret = cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50)
        local_delta = servo.approach_move(ret, 600, 340, 100)
        local_used = servo._used_local
        direct_delta = servo.approach_move(ret, 600, 340, 100, direct=True)
        self.assertTrue(local_used)
        self.assertGreater(abs(local_delta[0]), abs(direct_delta[0]))
        self.assertFalse(servo._used_local)


class MappingDiagnosticTests(TestCase):
    def test_model_analysis_and_local_points(self) -> None:
        samples = [
            diagnostic_mod.MappingSample(500, 300, 80, 0, 20, 0, 4.0, None),
            diagnostic_mod.MappingSample(500, 300, 0, 80, 0, 20, None, 4.0),
            diagnostic_mod.MappingSample(800, 300, 80, 0, 13.333, 0, 6.0, None),
            diagnostic_mod.MappingSample(800, 300, 0, 80, 0, 13.333, None, 6.0),
        ]
        gx, gy, needs_local = diagnostic_mod.analyze_samples(samples)
        self.assertIsNotNone(gx)
        self.assertIsNotNone(gy)
        self.assertTrue(needs_local)
        points = diagnostic_mod.build_local_points(samples)
        self.assertEqual(len(points), 2)
        self.assertAlmostEqual(points[0].mouse_per_screen_px_x, 4.0)
        self.assertAlmostEqual(points[1].mouse_per_screen_px_x, 6.0)

    def test_diagnostic_result_saves_local_table(self) -> None:
        samples = [
            diagnostic_mod.MappingSample(500, 300, 80, 0, 20, 0, 4.0, 4.0),
            diagnostic_mod.MappingSample(800, 300, 80, 0, 20, 0, 4.0, 4.0),
            diagnostic_mod.MappingSample(800, 300, 80, 0, 13.333, 0, 6.0, 6.0),
        ]
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "local-coastal.json"
            result = diagnostic_mod._result(samples, "coastal", (1280, 720), path, False, "")
            self.assertTrue(result.needs_local)
            self.assertTrue(path.exists())
            self.assertTrue(CastAimLocalGainTable("coastal", (1280, 720), path=path).load())


    def test_diagnostic_uses_safe_cancel_and_releases_button(self) -> None:
        ret = cv_mod.CastReticle("miss", 640, 420, 0.9, 0.4, 8, 50)
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture_vertical_scale=1.0,
            capture=lambda: frame,
            sleep=lambda _seconds: None,
            log=lambda *a, **kw: None,
        )
        adapter = SimpleNamespace(release=lambda: None, check=lambda: None)
        with (
            patch.object(diagnostic_mod, "set_left_hold") as hold,
            patch.object(diagnostic_mod, "relative_camera", return_value=True),
            patch.object(diagnostic_mod, "detect_runtime_reticle", return_value=ret),
            patch.object(diagnostic_mod, "_execute_cancel_pull") as cancel,
        ):
            result = diagnostic_mod.run_input_mapping_diagnostic(
                rt,
                adapter,
                SimpleNamespace(detect_cast_reticle=lambda *a, **kw: ret),
                target_points=((640, 420),),
                step_px=20,
            )
        self.assertFalse(result.cancelled)
        cancel.assert_called_once()
        self.assertEqual(hold.call_args_list[0].args[1], True)
        self.assertEqual(hold.call_args_list[-1].args[1], False)


class BobberReticleMotionTests(TestCase):
    def test_independent_detector_and_motion_tracker(self) -> None:
        import cv2

        template = cv2.imdecode(
            np.fromfile(str(app_root() / "resource" / "image" / "fishing" / "cast_bobber_miss.png"), dtype=np.uint8),
            cv2.IMREAD_GRAYSCALE,
        )
        self.assertIsNotNone(template)
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        frame[400:436, 600:630] = template[:, :, None]
        detector = bobber_mod.BobberReticleDetector()
        tracker = bobber_mod.BobberReticleMotionTracker(detector, time_fn=lambda: 1.0)
        first = tracker.observe(frame)
        self.assertIsNotNone(first)
        self.assertAlmostEqual(first.x, 615.0, delta=2.0)  # type: ignore[union-attr]
        self.assertAlmostEqual(first.y, 418.0, delta=2.0)  # type: ignore[union-attr]
        frame2 = np.zeros_like(frame)
        frame2[400:436, 625:655] = template[:, :, None]
        second = tracker.observe(frame2)
        self.assertIsNotNone(second)
        self.assertGreater(second.dx, 15.0)  # type: ignore[union-attr]
        self.assertEqual(len(tracker.samples), 2)


class IndependentCastAimEntryTests(TestCase):
    def test_entry_uses_own_tracker_and_reaches_hit(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        target = cv_mod.FishShadow(800, 340, 400, 82, (780, 325, 40, 30), 180, False, "ai_fish")
        rings = iter([
            cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50),
            cv_mod.CastReticle("hit", 900, 340, 0.95, 0.97, 0, 195),
        ])
        logs: list[tuple[object, ...]] = []
        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture_vertical_scale=1.0,
            capture=lambda: frame,
            sleep=lambda _seconds: None,
            log=lambda *args, **kwargs: logs.append(args),
        )
        with (
            patch("maapetit.agent.navigation.controller.relative_camera", return_value=True),
            patch.object(fv_mod, "set_left_hold", return_value=True),
        ):
            result = entry_mod.aim_and_cast_reticle_v2(
                rt,
                SimpleNamespace(release=lambda: None, check=lambda: None),  # type: ignore[arg-type]
                SimpleNamespace(detect_cast_reticle=lambda *a, **kw: next(rings)),  # type: ignore[arg-type]
                SimpleNamespace(tool_tab_ready=False),  # type: ignore[arg-type]
                mode="strict",
                initial_target=target,
                ocean_side="right",
                fish_detector=lambda _: [target],
                direct_first_move=False,
                predictive_lead=False,
                verify_fish_before_release=False,
            )
        self.assertEqual(result.status, "hit_cast")

    def test_entry_matches_legacy_baseline_without_new_cache(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        target = cv_mod.FishShadow(800, 340, 400, 82, (780, 325, 40, 30), 180, False, "ai_fish")

        def run(func):
            rings = iter([
                cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50),
                cv_mod.CastReticle("hit", 900, 340, 0.95, 0.97, 0, 195),
            ])
            rt = SimpleNamespace(
                stopped=False,
                controller=object(),
                capture_vertical_scale=1.0,
                capture=lambda: frame,
                sleep=lambda _seconds: None,
                log=lambda *args, **kwargs: None,
            )
            adapter = SimpleNamespace(release=lambda: None, check=lambda: None)
            coastal = SimpleNamespace(detect_cast_reticle=lambda *a, **kw: next(rings))
            fishing = SimpleNamespace(tool_tab_ready=False)
            with (
                patch("maapetit.agent.navigation.controller.relative_camera", return_value=True) as move,
                patch.object(fv_mod, "set_left_hold", return_value=True),
            ):
                result = func(
                    rt, adapter, coastal, fishing,  # type: ignore[arg-type]
                    mode="strict",
                    initial_target=target,
                    ocean_side="right",
                    fish_detector=lambda _: [target],
                    direct_first_move=False,
                    predictive_lead=False,
                    verify_fish_before_release=False,
                    **({"tracker": cv_mod.CoastalAdaptiveTracker()} if func is cv_mod.aim_and_cast_reticle else {}),
                )
            return result.status, [(call.args[1], call.args[2]) for call in move.call_args_list]

        legacy_status, legacy_moves = run(cv_mod.aim_and_cast_reticle)
        new_status, new_moves = run(entry_mod.aim_and_cast_reticle_v2)
        self.assertEqual((legacy_status, new_status), ("hit_cast", "hit_cast"))
        self.assertEqual(new_moves, legacy_moves)
