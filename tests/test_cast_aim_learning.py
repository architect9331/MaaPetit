from __future__ import annotations

import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from maapetit.agent import cast_aim_entry as entry_mod
from maapetit.agent import coastal_vision as cv_mod
from maapetit.agent.cast_aim_calibration import (
    CastAimGainStore,
    GainCacheState,
    gain_seed_from_state,
    merge_gain_cache_states,
)
from maapetit.agent.cast_aim_defaults import default_gain
from maapetit.agent.cast_aim_local_gain import CastAimLocalGainTable, LocalGainPoint
from maapetit.agent.cast_aim_learning import (
    VIEW_SECTORS,
    local_gain_filename,
    view_gain_filename,
    view_sector_for_target,
)
from maapetit.agent.fishing_shared import CastMiss


class CastAimViewSectorTests(unittest.TestCase):
    def test_eight_sectors_cover_the_view_around_the_player(self) -> None:
        size = (1280, 720)
        expected = {
            "right": (760, 420),
            "down_right": (760, 560),
            "down": (640, 580),
            "down_left": (520, 560),
            "left": (520, 420),
            "up_left": (520, 280),
            "up": (640, 260),
            "up_right": (760, 280),
        }
        self.assertEqual(tuple(expected), VIEW_SECTORS)
        for sector, (x, y) in expected.items():
            with self.subTest(sector=sector):
                self.assertEqual(view_sector_for_target(x, y, size), sector)

    def test_normalized_coordinates_use_reference_geometry_at_every_resolution(self) -> None:
        # FishShadow coordinates stay in the normalized 1280x720 frame.  The
        # actual content size belongs to the cache key only and must never move
        # the pivot, dead-zone or angular boundaries.
        samples = (
            ("right", (760, 420)),
            ("down_right", (760, 560)),
            ("down", (640, 580)),
            ("down_left", (520, 560)),
            ("left", (520, 420)),
            ("up_left", (520, 280)),
            ("up", (640, 260)),
            ("up_right", (760, 280)),
            ("down_right", (960, 630)),
            ("left", (300, 420)),
        )
        for sector, point in samples:
            for size in ((1280, 720), (1920, 1080), (2560, 1440), (1920, 1200), (800, 600)):
                with self.subTest(sector=sector, size=size):
                    self.assertEqual(view_sector_for_target(*point, size), sector)

    def test_centre_deadzone_is_normalized_for_every_content_size(self) -> None:
        for size in ((1280, 720), (1920, 1080), (2560, 1440), (1920, 1200), (800, 600)):
            with self.subTest(size=size):
                self.assertIsNone(view_sector_for_target(640, 420, size))
                self.assertIsNone(view_sector_for_target(650, 430, size))

    def test_file_name_only_accepts_real_sectors(self) -> None:
        self.assertEqual(
            view_gain_filename("pond", (1280, 720), "up_right"),
            "view-pond-1280x720-up_right.json",
        )
        self.assertEqual(
            view_gain_filename("coastal", (1920, 1080), "down_right"),
            "view-coastal-1920x1080-down_right.json",
        )
        with self.assertRaises(ValueError):
            view_gain_filename("pond", (1280, 720), "diagonal")

    def test_local_file_name_keeps_centre_legacy_and_isolates_each_sector(self) -> None:
        self.assertEqual(
            local_gain_filename("pond", (1280, 720)),
            "local-pond-1280x720.json",
        )
        self.assertEqual(
            local_gain_filename("pond", (1280, 720), None),
            "local-pond-1280x720.json",
        )
        self.assertEqual(
            local_gain_filename("pond", (1280, 720), "right"),
            "local-pond-1280x720-right.json",
        )
        self.assertEqual(
            local_gain_filename("coastal", (1920, 1080), "down_right"),
            "local-coastal-1920x1080-down_right.json",
        )
        with self.assertRaises(ValueError):
            local_gain_filename("pond", (1280, 720), "diagonal")


class GuardedCastAimLearningTests(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = patch.dict(os.environ, {"MAAPETIT_DATA_DIR": str(self.root)})
        env.start()
        self.addCleanup(env.stop)
        self.base = CastAimGainStore("pond", (1280, 720))
        self.assertTrue(self.base.save((5.0, 6.0)))
        self.view = CastAimGainStore(
            "pond",
            (1280, 720),
            path=self.base.path.with_name(
                view_gain_filename("pond", (1280, 720), "left")
            ),
        )
        self.adapter = entry_mod._CastAimFlickAdapter(self.view, "left")
        self.rt = SimpleNamespace(
            stopped=False,
            frame_viewport=SimpleNamespace(content_size=(1280, 720)),
            log=Mock(),
        )
        self.hit = cv_mod.AimResult("hit_cast", None)

    def _start(self, tracker: cv_mod.CoastalAdaptiveTracker) -> None:
        tracker.start_aim_session(self.adapter, guarded_learning=True)

    def _finish(
        self,
        tracker: cv_mod.CoastalAdaptiveTracker,
        hit: cv_mod.AimResult | None = None,
    ) -> None:
        tracker.record_reticle_gain(5.1, 6.1)
        tracker.finish_flick(self.rt, hit or self.hit)

    def _bind_logs(self, tracker: cv_mod.CoastalAdaptiveTracker) -> list[str]:
        logs: list[str] = []
        self.rt.log = lambda message, **_kwargs: logs.append(str(message))
        tracker.bind_diagnostic_runtime(self.rt)
        return logs

    def test_single_valid_observation_updates_memory_and_flushes_at_cast_end(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.record_reticle_gain(5.0, 6.0)
        logs = self._bind_logs(tracker)
        self._start(tracker)
        tracker.record_reticle_gain(5.1, 6.1)
        self.assertEqual(tracker.reticle_gain, (5.035, 6.035))
        self.assertFalse(hasattr(tracker, "_guarded_pending"))
        self.assertFalse(hasattr(tracker, "_guarded_pending_by_key"))
        # Servo-frame updates must stay in memory until the cast-end boundary.
        self.assertIsNone(self.view.load())
        self.assertTrue(
            any(
                "自学习更新" in message
                and "source=record" in message
                and "x:5.0000→5.0350" in message
                and "y:6.0000→6.0350" in message
                and "samples=(2,2)" in message
                and "reason=ema_update" in message
                and "cache_saved=False" in message
                and "deferred=True" in message
                for message in logs
            ),
            logs,
        )

        tracker.finish_flick(self.rt, self.hit)
        learned = self.view.load()
        self.assertIsNotNone(learned)
        assert learned is not None
        self.assertAlmostEqual(learned[0], 5.035)
        self.assertAlmostEqual(learned[1], 6.035)
        self.assertEqual(self.base.load(), (5.0, 6.0))
        self.assertTrue(
            any(
                "自学习收尾落盘" in message
                and "observed=(True,True)" in message
                and "cache_saved=True" in message
                for message in logs
            ),
            logs,
        )
        self.assertTrue(
            any(
                "自学习结算" in message
                and "reason=continuous_updates" in message
                and "source=servo" in message
                and "outcome=hit_cast" in message
                and "key=('pond', 1280, 720, 'left')" in message
                for message in logs
            ),
            logs,
        )

    def _finish_xy(
        self, tracker: cv_mod.CoastalAdaptiveTracker, x: float, y: float
    ) -> None:
        tracker.record_reticle_gain(x, y)
        tracker.finish_flick(self.rt, self.hit)

    def test_ema_step_is_bounded_and_outlier_or_invalid_samples_are_skipped(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.record_reticle_gain(1.0, 1.0)
        logs = self._bind_logs(tracker)
        self._start(tracker)
        self._finish_xy(tracker, 2.0, 2.0)
        # +100% raw observation is accepted, but the EMA weight (0.35) and
        # per-step 8% cap bound the update to 1.08 instead of jumping to 2.0.
        self.assertEqual(tracker.reticle_gain, (1.08, 1.08))
        learned = self.view.load()
        self.assertIsNotNone(learned)
        assert learned is not None
        self.assertAlmostEqual(learned[0], 1.08)
        self.assertAlmostEqual(learned[1], 1.08)

        logs.clear()
        self._start(tracker)
        tracker.record_reticle_gain(3.0, 1.08)  # 2.78x > outlier ratio 2.0 on x.
        self.assertEqual(tracker.reticle_gain, (1.08, 1.08))
        self.assertTrue(
            any(
                "自学习未写入" in message
                and "x=outlier_ratio" in message
                and "source=record" in message
                for message in logs
            ),
            logs,
        )
        tracker.finish_flick(self.rt, self.hit)

        logs.clear()
        self._start(tracker)
        tracker.record_reticle_gain(200.0, float("nan"))  # out of range on both axes.
        self.assertEqual(tracker.reticle_gain, (1.08, 1.08))
        self.assertTrue(
            any(
                "自学习未写入" in message
                and "x=axis_out_of_range" in message
                and "y=axis_out_of_range" in message
                for message in logs
            ),
            logs,
        )
        tracker.finish_flick(self.rt, self.hit)

        logs.clear()
        self._start(tracker)
        tracker.record_reticle_gain(1.2, float("nan"))
        self.assertEqual(tracker.reticle_gain, (1.122, 1.08))
        self.assertFalse(hasattr(tracker, "_guarded_pending"))
        self.assertFalse(hasattr(tracker, "_guarded_pending_by_key"))
        learned = self.view.load()
        assert learned is not None
        self.assertAlmostEqual(learned[0], 1.08)
        self.assertAlmostEqual(learned[1], 1.08)
        self.assertTrue(
            any(
                "自学习更新" in message
                and "y:skipped(axis_out_of_range)" in message
                for message in logs
            ),
            logs,
        )
        # The one-axis update is visible in memory immediately and written at
        # the cast-end boundary, not between servo frames.
        learned_before = self.view.load()
        assert learned_before is not None
        self.assertAlmostEqual(learned_before[0], 1.08)
        self.assertAlmostEqual(learned_before[1], 1.08)
        tracker.finish_flick(self.rt, self.hit)
        learned = self.view.load()
        assert learned is not None
        self.assertAlmostEqual(learned[0], 1.122)
        self.assertAlmostEqual(learned[1], 1.08)

    def test_dirty_cancelled_and_aborted_casts_keep_immediate_valid_updates(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.record_reticle_gain(5.0, 6.0)
        logs = self._bind_logs(tracker)
        self._start(tracker)
        tracker.mark_cast_dirty("鱼影掉头")
        self._finish(tracker, cv_mod.AimResult("cancelled", None))
        self.assertEqual(tracker.reticle_gain, (5.035, 6.035))
        learned = self.view.load()
        self.assertIsNotNone(learned)
        assert learned is not None
        self.assertAlmostEqual(learned[0], 5.035)
        self.assertAlmostEqual(learned[1], 6.035)
        self.assertTrue(
            any(
                "自学习结算" in message
                and "outcome=cancelled" in message
                and "cast_state=鱼影掉头" in message
                for message in logs
            ),
            logs,
        )

        self._start(tracker)
        tracker.record_reticle_gain(5.2, 6.2)
        tracker.abort_aim_session()
        self.assertIsNone(tracker._flick_trial)
        self.assertFalse(hasattr(tracker, "_guarded_pending"))
        learned = self.view.load()
        assert learned is not None
        self.assertAlmostEqual(
            learned[0], round(5.035 + (5.2 - 5.035) * 0.35, 4), places=4
        )
        self.assertAlmostEqual(
            learned[1], round(6.035 + (6.2 - 6.035) * 0.35, 4), places=4
        )

    def test_finish_flick_flushes_pending_learning_when_learning_raises(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.record_reticle_gain(5.0, 6.0)
        self._bind_logs(tracker)
        self._start(tracker)
        tracker.record_reticle_gain(5.1, 6.1)
        self.assertIsNone(self.view.load())
        with patch.object(
            tracker, "_finish_guarded_learning", side_effect=RuntimeError("boom")
        ):
            with self.assertRaises(RuntimeError):
                tracker.finish_flick(self.rt, self.hit)
        learned = self.view.load()
        self.assertIsNotNone(learned)
        assert learned is not None
        self.assertAlmostEqual(learned[0], 5.035)
        self.assertAlmostEqual(learned[1], 6.035)

    def test_non_clean_learning_is_still_immediate_when_not_guarded(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.record_reticle_gain(5.0, 6.0)
        tracker.start_aim_session(self.adapter)
        self._finish(tracker)
        learned = self.view.load()
        self.assertIsNotNone(learned)
        self.assertNotEqual(learned, (5.0, 6.0))

    def test_resolution_mismatch_is_not_written_to_the_previous_cache(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.record_reticle_gain(5.0, 6.0)
        logs = self._bind_logs(tracker)
        self.assertTrue(self.view.save((5.0, 6.0)))
        self._start(tracker)
        self.rt.frame_viewport = SimpleNamespace(content_size=(1920, 1080))

        tracker.record_reticle_gain(5.1, 6.1)

        self.assertEqual(tracker.reticle_gain, (5.035, 6.035))
        self.assertEqual(self.view.load(), (5.0, 6.0))
        self.assertTrue(
            any(
                "自学习更新" in message
                and "reason=resolution_changed" in message
                and "cache_saved=None" in message
                for message in logs
            ),
            logs,
        )

        tracker.finish_flick(self.rt, self.hit)
        self.assertTrue(
            any(
                "自学习结算" in message and "resolution_changed=True" in message
                for message in logs
            ),
            logs,
        )

    def test_no_cache_records_in_memory_update_reason(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.record_reticle_gain(5.0, 6.0)
        logs = self._bind_logs(tracker)
        tracker.start_aim_session(None, guarded_learning=True)

        tracker.record_reticle_gain(5.1, 6.1)

        self.assertEqual(tracker.reticle_gain, (5.035, 6.035))
        self.assertTrue(
            any(
                "自学习更新" in message
                and "reason=ema_update_memory_only" in message
                and "cache_saved=None" in message
                for message in logs
            ),
            logs,
        )
        self.assertFalse(any("cache_save_failed" in message for message in logs), logs)


class LocalGainLearningTests(unittest.TestCase):
    def test_local_observation_has_bounded_ema_and_skips_outliers(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "local-pond-1280x720.json"
            table = CastAimLocalGainTable("pond", (1280, 720), path=path)
            self.assertTrue(
                table.save(
                    (
                        LocalGainPoint(640, 400, 4.0, 4.0, 0.9, 8),
                        LocalGainPoint(760, 400, 4.0, 4.0, 0.9, 8),
                    )
                )
            )
            update = table.observe(645, 400, gain_x=5.0, gain_y=5.0)
            self.assertIsNotNone(update)
            assert update is not None
            self.assertEqual(update.reason, "ema_update")
            # delta=+0.35 is clamped to the 8% per-step cap (+0.32).
            self.assertAlmostEqual(update.current.mouse_per_screen_px_x, 4.32)
            self.assertAlmostEqual(update.current.mouse_per_screen_px_y, 4.32)
            self.assertEqual(update.current.samples, 9)
            self.assertTrue(table.dirty)

            # The observation is visible in memory immediately, while the file
            # still holds the previous snapshot until an explicit flush.
            before_flush = CastAimLocalGainTable("pond", (1280, 720), path=path)
            self.assertTrue(before_flush.load())
            self.assertAlmostEqual(
                before_flush.points[0].mouse_per_screen_px_x, 4.0
            )
            self.assertEqual(before_flush.points[0].samples, 8)
            self.assertTrue(table.flush())
            self.assertFalse(table.dirty)
            self.assertIsNone(table.flush())

            reloaded = CastAimLocalGainTable("pond", (1280, 720), path=path)
            self.assertTrue(reloaded.load())
            self.assertAlmostEqual(reloaded.points[0].mouse_per_screen_px_x, 4.32)
            self.assertAlmostEqual(reloaded.points[0].mouse_per_screen_px_y, 4.32)
            self.assertEqual(reloaded.points[0].samples, 9)

            # 9.0/4.32 > 2.0 is rejected without touching the saved table.
            self.assertIsNone(
                reloaded.observe(645, 400, gain_x=9.0, gain_y=4.32)
            )
            self.assertEqual(reloaded.last_observe_reason, "outlier_ratio")
            self.assertEqual(
                reloaded.points[0].mouse_per_screen_px_x, 4.32
            )
            self.assertIsNone(
                reloaded.observe(float("nan"), 400, gain_x=4.2, gain_y=4.2)
            )
            self.assertEqual(reloaded.last_observe_reason, "invalid_position")

            # Far from support a new point requires both axes.
            self.assertIsNone(
                reloaded.observe(100, 600, gain_x=4.5, gain_y=None)
            )
            self.assertEqual(
                reloaded.last_observe_reason, "new_point_requires_both_axes"
            )
            created = reloaded.observe(100, 600, gain_x=4.5, gain_y=5.5)
            self.assertIsNotNone(created)
            assert created is not None
            self.assertEqual(created.reason, "created_point")
            self.assertEqual(created.current.samples, 1)
            self.assertLess(created.current.confidence, 0.5)
            self.assertEqual(len(reloaded.points), 3)

    def test_first_observation_stays_in_memory_and_is_not_compared_to_builtin(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "local-pond-1280x720.json"
            table = CastAimLocalGainTable("pond", (1280, 720), path=path)
            first = table.observe(520, 340, gain_x=20.0, gain_y=30.0)
            self.assertIsNotNone(first)
            assert first is not None
            self.assertEqual(first.reason, "created_point")
            self.assertEqual(len(table.points), 1)
            self.assertFalse(path.exists())
            queried = table.query(520, 340)
            self.assertIsNotNone(queried)
            assert queried is not None
            self.assertAlmostEqual(queried[0], 20.0, places=4)
            self.assertAlmostEqual(queried[1], 30.0, places=4)

            near = table.observe(525, 340, gain_x=20.5, gain_y=30.5)
            self.assertIsNotNone(near)
            assert near is not None
            self.assertEqual(near.reason, "ema_update")
            self.assertEqual(len(table.points), 1)
            self.assertFalse(path.exists())

            second = table.observe(900, 340, gain_x=21.0, gain_y=31.0)
            self.assertIsNotNone(second)
            assert second is not None
            self.assertEqual(second.reason, "created_point")
            # Covered observations are deferred until an explicit flush.
            self.assertFalse(path.exists())
            self.assertTrue(table.dirty)
            self.assertTrue(table.flush())
            self.assertTrue(path.exists())
            reloaded = CastAimLocalGainTable("pond", (1280, 720), path=path)
            self.assertTrue(reloaded.load())
            self.assertEqual(len(reloaded.points), 2)
            self.assertEqual(
                {round(point.x): point.samples for point in reloaded.points},
                {520: 2, 900: 1},
            )

    def test_partial_coverage_requires_explicit_opt_in_while_default_stays_two_points(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "local-pond-1280x720-right.json"
            default = CastAimLocalGainTable("pond", (1280, 720), path=path)
            self.assertIsNotNone(default.observe(520, 340, gain_x=4.0, gain_y=4.0))
            self.assertFalse(default.dirty)
            self.assertFalse(default.save(default.points))
            self.assertFalse(path.exists())

            with self.assertRaises(ValueError):
                CastAimLocalGainTable(
                    "pond", (1280, 720), path=path, min_persist_points=0
                )
            partial = CastAimLocalGainTable(
                "pond", (1280, 720), path=path, min_persist_points=1
            )
            self.assertIsNotNone(
                partial.observe(520, 340, gain_x=4.0, gain_y=4.0)
            )
            self.assertEqual(len(partial.points), 1)
            self.assertTrue(partial.dirty)
            self.assertTrue(partial.flush())
            self.assertTrue(path.exists())

            # A single loaded point uses the unchanged inverse-distance query:
            # support within MAX_QUERY_RADIUS_PX, None outside it.
            queried = partial.query(800, 340)
            self.assertIsNotNone(queried)
            assert queried is not None
            self.assertAlmostEqual(queried[0], 4.0, places=4)
            self.assertAlmostEqual(queried[1], 4.0, places=4)
            self.assertIsNone(partial.query(900, 340))

            default_reloaded = CastAimLocalGainTable(
                "pond", (1280, 720), path=path
            )
            self.assertFalse(default_reloaded.load())
            partial_reloaded = CastAimLocalGainTable(
                "pond", (1280, 720), path=path, min_persist_points=1
            )
            self.assertTrue(partial_reloaded.load())
            self.assertEqual(len(partial_reloaded.points), 1)
            loaded_query = partial_reloaded.query(520, 340)
            self.assertIsNotNone(loaded_query)
            assert loaded_query is not None
            self.assertAlmostEqual(loaded_query[0], 4.0, places=4)
            self.assertAlmostEqual(loaded_query[1], 4.0, places=4)

    def test_wrapper_keeps_builtin_local_points_read_only_and_uses_current_observations(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, {"MAAPETIT_DATA_DIR": tmp}
        ):
            base = CastAimGainStore("coastal", (1280, 720))
            local_path = base.path.with_name("local-coastal-1280x720.json")
            rt = SimpleNamespace(
                stopped=False,
                frame_viewport=SimpleNamespace(content_size=(1280, 720)),
                log=lambda *args, **kwargs: None,
            )
            tracker = cv_mod.CoastalAdaptiveTracker()
            queries: list[tuple[float, float] | None] = []
            persisted_after_first: list[bool] = []

            def fake_core(*_args, tracker=None, local_gain=None, local_observer=None, **_kwargs):
                assert local_gain is not None
                assert local_observer is not None
                queries.append(local_gain(520, 340))
                local_observer(520, 340, (20.0, 30.0), (None, None))
                persisted_after_first.append(local_path.exists())
                queries.append(local_gain(520, 340))
                local_observer(900, 340, (21.0, 31.0), (None, None))
                queries.append(local_gain(900, 340))
                return cv_mod.AimResult("hit_cast", None)

            with patch.object(
                entry_mod, "_aim_and_cast_reticle_v2_core", side_effect=fake_core
            ):
                result = entry_mod.aim_and_cast_reticle_v2(
                    rt, None, None, None,  # type: ignore[arg-type]
                    calibration_mode="coastal",
                    session_tracker=tracker,
                )
            self.assertEqual(result.status, "hit_cast")
            self.assertEqual(persisted_after_first, [False])
            self.assertIsNotNone(queries[0])
            self.assertIsNotNone(queries[1])
            self.assertIsNotNone(queries[2])
            assert (
                queries[0] is not None
                and queries[1] is not None
                and queries[2] is not None
            )
            self.assertLess(queries[0][1], 20.0)
            self.assertAlmostEqual(queries[1][0], 20.0, places=4)
            self.assertAlmostEqual(queries[1][1], 30.0, places=4)
            self.assertGreater(queries[2][0], 20.0)

            reloaded = CastAimLocalGainTable("coastal", (1280, 720), path=local_path)
            self.assertTrue(reloaded.load())
            self.assertEqual(len(reloaded.points), 2)
            self.assertEqual(
                [round(point.x) for point in reloaded.points], [520, 900]
            )
            self.assertAlmostEqual(reloaded.points[0].mouse_per_screen_px_x, 20.0, places=4)
            self.assertAlmostEqual(reloaded.points[0].mouse_per_screen_px_y, 30.0, places=4)
            self.assertAlmostEqual(reloaded.points[1].mouse_per_screen_px_x, 21.0, places=4)
            self.assertAlmostEqual(reloaded.points[1].mouse_per_screen_px_y, 31.0, places=4)

    def test_complete_cache_without_local_table_uses_read_only_builtin_fallback(self) -> None:
        from maapetit.agent.action import cast_aim_mapping as mapping

        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, {"MAAPETIT_DATA_DIR": tmp}
        ):
            base = CastAimGainStore("coastal", (1280, 720))
            self.assertTrue(base.save((4.2, 4.4), needs_local=True))
            local_path = base.path.with_name("local-coastal-1280x720.json")
            rt = SimpleNamespace(
                stopped=False,
                frame_viewport=SimpleNamespace(content_size=(1280, 720)),
                log=lambda *args, **kwargs: None,
            )
            tracker = cv_mod.CoastalAdaptiveTracker()
            self.assertTrue(
                mapping.ensure_cast_aim_ready(
                    rt, None, None, None,  # type: ignore[arg-type]
                    mode="coastal",
                    tracker=tracker,
                )
            )
            self.assertEqual(tracker.reticle_gain, (4.2, 4.4))
            self.assertFalse(local_path.exists())
            queries: list[tuple[float, float] | None] = []
            persisted_after_first: list[bool] = []

            def fake_core(*_args, tracker=None, local_gain=None, local_observer=None, **_kwargs):
                assert local_gain is not None
                assert local_observer is not None
                queries.append(local_gain(520, 340))
                local_observer(520, 340, (20.0, 30.0), (None, None))
                persisted_after_first.append(local_path.exists())
                return cv_mod.AimResult("hit_cast", None)

            with patch.object(
                entry_mod, "_aim_and_cast_reticle_v2_core", side_effect=fake_core
            ):
                result = entry_mod.aim_and_cast_reticle_v2(
                    rt, None, None, None,  # type: ignore[arg-type]
                    calibration_mode="coastal",
                    session_tracker=tracker,
                )
            self.assertEqual(result.status, "hit_cast")
            self.assertEqual(persisted_after_first, [False])
            self.assertIsNotNone(queries[0])
            assert queries[0] is not None
            self.assertLess(queries[0][1], 20.0)
            self.assertFalse(local_path.exists())

    def test_multiple_local_observations_merge_into_one_flush_and_queries_are_live(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "local-pond-1280x720.json"
            table = CastAimLocalGainTable("pond", (1280, 720), path=path)
            self.assertTrue(
                table.save(
                    (
                        LocalGainPoint(500, 340, 4.0, 4.0, 0.9, 8),
                        LocalGainPoint(620, 340, 4.0, 4.0, 0.9, 8),
                    )
                )
            )
            with patch.object(table, "save", wraps=table.save) as save_spy:
                table.observe(500, 340, gain_x=4.4, gain_y=4.2)
                table.observe(500, 340, gain_x=4.5, gain_y=4.3)
                self.assertEqual(save_spy.call_count, 0)
                self.assertTrue(table.dirty)

                # The read path sees this cast's in-memory update immediately.
                queried = table.query(500, 340)
                assert queried is not None
                self.assertGreater(queried[0], 4.0)
                self.assertGreater(queried[1], 4.0)

                self.assertTrue(table.flush())
                self.assertEqual(save_spy.call_count, 1)
                self.assertFalse(table.dirty)
                self.assertIsNone(table.flush())
                self.assertEqual(save_spy.call_count, 1)

                reloaded = CastAimLocalGainTable("pond", (1280, 720), path=path)
                self.assertTrue(reloaded.load())
                self.assertGreater(reloaded.points[0].mouse_per_screen_px_x, 4.0)
                self.assertEqual(reloaded.points[0].samples, 10)

    def test_local_servo_observation_fills_local_table_not_global_gain(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.record_reticle_gain(5.0, 6.0)
        events: list[object] = []
        servo = entry_mod._CastAimReticleServo(
            tracker,
            1.0,
            local_gain=lambda _x, _y: (5.0, 6.0),
            local_observer=lambda *event: events.append(event),
        )
        before = cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50)
        servo.approach_move(before, 600, 340, 100)
        self.assertTrue(servo._used_local)
        servo._history.record(before, (100, 0))
        after = cv_mod.CastReticle("miss", 520, 340, 0.9, 0.4, 8, 50)
        servo.calibrate(after)
        self.assertEqual(events, [(500, 340, (5.0, None), (None, "command_too_small"))])
        self.assertEqual(tracker.reticle_gain, (5.0, 6.0))

    def test_wrapper_local_observer_updates_local_file_without_global_write(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, {"MAAPETIT_DATA_DIR": tmp}
        ):
            base = CastAimGainStore("pond", (1280, 720))
            self.assertTrue(base.save((5.0, 6.0), needs_local=True))
            local_path = base.path.with_name(
                local_gain_filename("pond", (1280, 720), "left")
            )
            table = CastAimLocalGainTable("pond", (1280, 720), path=local_path)
            self.assertTrue(
                table.save(
                    (
                        LocalGainPoint(500, 340, 4.0, 4.0, 0.9, 8),
                        LocalGainPoint(620, 340, 4.0, 4.0, 0.9, 8),
                    )
                )
            )
            rt = SimpleNamespace(
                stopped=False,
                frame_viewport=SimpleNamespace(content_size=(1280, 720)),
                log=lambda *args, **kwargs: None,
            )
            tracker = cv_mod.CoastalAdaptiveTracker()
            target = cv_mod.FishShadow(520, 420, 300, 30.0, (500, 410, 40, 20), 120.0)
            observed: list[object] = []

            def fake_core(*_args, tracker=None, local_gain=None, local_observer=None, **_kwargs):
                assert local_gain is not None
                assert local_observer is not None
                before_query = local_gain(500, 340)
                local_observer(505, 340, (4.4, None), (None, "command_too_small"))
                after_query = local_gain(500, 340)
                on_disk = json.loads(local_path.read_text(encoding="utf-8"))
                observed.append(
                    (
                        before_query,
                        after_query,
                        on_disk["points"][0]["mouse_per_screen_px_x"],
                    )
                )
                return cv_mod.AimResult("hit_cast", None)

            with patch.object(
                entry_mod, "_aim_and_cast_reticle_v2_core", side_effect=fake_core
            ):
                result = entry_mod.aim_and_cast_reticle_v2(
                    rt, None, None, None,  # type: ignore[arg-type]
                    initial_target=target,
                    calibration_mode="pond",
                    session_tracker=tracker,
                )
            self.assertEqual(result.status, "hit_cast")
            self.assertEqual(tracker.reticle_gain, (5.0, 6.0))
            self.assertEqual(base.load(), (5.0, 6.0))
            before_query, after_query, disk_x = observed[0]  # type: ignore[index]
            assert isinstance(before_query, tuple)
            assert isinstance(after_query, tuple)
            self.assertAlmostEqual(before_query[0], 4.0, places=1)
            self.assertGreater(after_query[0], before_query[0])
            self.assertAlmostEqual(float(disk_x), 4.0, places=3)
            reloaded = CastAimLocalGainTable("pond", (1280, 720), path=local_path)
            self.assertTrue(reloaded.load())
            self.assertAlmostEqual(reloaded.points[0].mouse_per_screen_px_x, 4.14, places=3)
            self.assertAlmostEqual(reloaded.points[0].mouse_per_screen_px_y, 4.0, places=3)

    def test_wrapper_flushes_deferred_local_and_tracker_learning_on_exception(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, {"MAAPETIT_DATA_DIR": tmp}
        ):
            base = CastAimGainStore("pond", (1280, 720))
            self.assertTrue(base.save((5.0, 6.0), needs_local=True))
            local_path = base.path.with_name(
                local_gain_filename("pond", (1280, 720), "left")
            )
            table = CastAimLocalGainTable("pond", (1280, 720), path=local_path)
            self.assertTrue(
                table.save(
                    (
                        LocalGainPoint(500, 340, 4.0, 4.0, 0.9, 8),
                        LocalGainPoint(620, 340, 4.0, 4.0, 0.9, 8),
                    )
                )
            )
            rt = SimpleNamespace(
                stopped=False,
                frame_viewport=SimpleNamespace(content_size=(1280, 720)),
                log=lambda *args, **kwargs: None,
            )
            tracker = cv_mod.CoastalAdaptiveTracker()
            target = cv_mod.FishShadow(520, 420, 300, 30.0, (500, 410, 40, 20), 120.0)

            def crashing_core(*_args, local_observer=None, **_kwargs):
                assert local_observer is not None
                local_observer(505, 340, (4.4, None), (None, "command_too_small"))
                self.assertTrue(
                    CastAimLocalGainTable("pond", (1280, 720), path=local_path).load()
                )
                self.assertAlmostEqual(
                    json.loads(local_path.read_text(encoding="utf-8"))["points"][0][
                        "mouse_per_screen_px_x"
                    ],
                    4.0,
                )
                raise RuntimeError("boom")

            with patch.object(
                entry_mod, "_aim_and_cast_reticle_v2_core", side_effect=crashing_core
            ):
                with self.assertRaises(RuntimeError):
                    entry_mod.aim_and_cast_reticle_v2(
                        rt, None, None, None,  # type: ignore[arg-type]
                        initial_target=target,
                        calibration_mode="pond",
                        session_tracker=tracker,
                    )
            reloaded = CastAimLocalGainTable("pond", (1280, 720), path=local_path)
            self.assertTrue(reloaded.load())
            self.assertAlmostEqual(
                reloaded.points[0].mouse_per_screen_px_x, 4.14, places=3
            )


class SectorScopedLocalGainTests(unittest.TestCase):
    @staticmethod
    def _write_table(path: Path, gain_x: float, gain_y: float) -> bool:
        table = CastAimLocalGainTable("pond", (1280, 720), path=path)
        return table.save(
            (
                LocalGainPoint(500, 340, gain_x, gain_y, 0.9, 8),
                LocalGainPoint(620, 340, gain_x, gain_y, 0.9, 8),
            )
        )

    @staticmethod
    def _runtime(logs: list[str] | None = None) -> SimpleNamespace:
        def log(message: object, *_args: object, **_kwargs: object) -> None:
            if logs is not None:
                logs.append(str(message))

        return SimpleNamespace(
            stopped=False,
            frame_viewport=SimpleNamespace(content_size=(1280, 720)),
            log=log,
        )

    def test_sector_tables_are_isolated_and_flush_only_their_own_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, {"MAAPETIT_DATA_DIR": tmp}
        ):
            base = CastAimGainStore("pond", (1280, 720))
            self.assertTrue(base.save((5.0, 6.0), needs_local=True))
            legacy_path = base.path.with_name(
                local_gain_filename("pond", (1280, 720))
            )
            right_path = base.path.with_name(
                local_gain_filename("pond", (1280, 720), "right")
            )
            left_path = base.path.with_name(
                local_gain_filename("pond", (1280, 720), "left")
            )
            self.assertTrue(self._write_table(legacy_path, 9.0, 9.5))
            self.assertTrue(self._write_table(right_path, 4.0, 4.0))
            self.assertTrue(self._write_table(left_path, 6.0, 6.0))
            logs: list[str] = []
            rt = self._runtime(logs)
            tracker = cv_mod.CoastalAdaptiveTracker()
            target = cv_mod.FishShadow(
                760.0, 420.0, 300, 30.0, (740, 410, 40, 20), 120.0
            )
            observed: list[
                tuple[
                    tuple[float, float] | None,
                    tuple[float, float] | None,
                    float,
                ]
            ] = []

            def fake_core(
                *_args, tracker=None, local_gain=None, local_observer=None, **_kwargs
            ):
                assert local_gain is not None
                assert local_observer is not None
                before = local_gain(500, 340)
                local_observer(
                    500, 340, (4.4, None), (None, "command_too_small")
                )
                after = local_gain(500, 340)
                on_disk = json.loads(right_path.read_text(encoding="utf-8"))
                observed.append(
                    (
                        before,
                        after,
                        float(
                            on_disk["points"][0]["mouse_per_screen_px_x"]
                        ),
                    )
                )
                return cv_mod.AimResult("hit_cast", None)

            with patch.object(
                entry_mod,
                "_aim_and_cast_reticle_v2_core",
                side_effect=fake_core,
            ):
                result = entry_mod.aim_and_cast_reticle_v2(
                    rt, None, None, None,  # type: ignore[arg-type]
                    initial_target=target,
                    calibration_mode="pond",
                    session_tracker=tracker,
                )
            self.assertEqual(result.status, "hit_cast")
            before, after, disk_x = observed[0]
            assert before is not None and after is not None
            self.assertAlmostEqual(before[0], 4.0, places=4)
            self.assertAlmostEqual(before[1], 4.0, places=4)
            self.assertGreater(after[0], 4.0)
            self.assertAlmostEqual(after[1], 4.0, places=4)
            # The in-memory table serves this cast, while the file still holds
            # the pre-observation snapshot until the cast-end flush.
            self.assertAlmostEqual(disk_x, 4.0, places=4)

            right_reloaded = CastAimLocalGainTable(
                "pond", (1280, 720), path=right_path
            )
            self.assertTrue(right_reloaded.load())
            self.assertAlmostEqual(
                right_reloaded.points[0].mouse_per_screen_px_x, 4.14, places=4
            )
            self.assertAlmostEqual(
                right_reloaded.points[0].mouse_per_screen_px_y, 4.0, places=4
            )
            left_reloaded = CastAimLocalGainTable(
                "pond", (1280, 720), path=left_path
            )
            self.assertTrue(left_reloaded.load())
            self.assertAlmostEqual(
                left_reloaded.points[0].mouse_per_screen_px_x, 6.0, places=4
            )
            self.assertAlmostEqual(
                left_reloaded.points[0].mouse_per_screen_px_y, 6.0, places=4
            )
            legacy_reloaded = CastAimLocalGainTable(
                "pond", (1280, 720), path=legacy_path
            )
            self.assertTrue(legacy_reloaded.load())
            self.assertAlmostEqual(
                legacy_reloaded.points[0].mouse_per_screen_px_x, 9.0, places=4
            )
            self.assertAlmostEqual(
                legacy_reloaded.points[0].mouse_per_screen_px_y, 9.5, places=4
            )
            self.assertEqual(base.load(), (5.0, 6.0))
            self.assertTrue(
                any(
                    "局部增益表按鱼影方向隔离" in message
                    and "view_sector=right" in message
                    and legacy_path.name in message
                    for message in logs
                ),
                logs,
            )

    def test_missing_sector_table_cold_starts_from_builtin_without_reading_legacy(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, {"MAAPETIT_DATA_DIR": tmp}
        ):
            base = CastAimGainStore("pond", (1280, 720))
            self.assertTrue(base.save((5.0, 6.0), needs_local=True))
            legacy_path = base.path.with_name(
                local_gain_filename("pond", (1280, 720))
            )
            right_path = base.path.with_name(
                local_gain_filename("pond", (1280, 720), "right")
            )
            self.assertTrue(self._write_table(legacy_path, 22.0, 32.0))
            self.assertFalse(right_path.exists())
            rt = self._runtime()
            tracker = cv_mod.CoastalAdaptiveTracker()
            target = cv_mod.FishShadow(
                760.0, 420.0, 300, 30.0, (740, 410, 40, 20), 120.0
            )
            queries: list[tuple[float, float] | None] = []
            persisted_after_first: list[bool] = []

            def fake_core(
                *_args, tracker=None, local_gain=None, local_observer=None, **_kwargs
            ):
                assert local_gain is not None
                assert local_observer is not None
                queries.append(local_gain(520, 340))
                local_observer(520, 340, (20.0, 30.0), (None, None))
                persisted_after_first.append(right_path.exists())
                queries.append(local_gain(520, 340))
                return cv_mod.AimResult("hit_cast", None)

            with patch.object(
                entry_mod,
                "_aim_and_cast_reticle_v2_core",
                side_effect=fake_core,
            ):
                result = entry_mod.aim_and_cast_reticle_v2(
                    rt, None, None, None,  # type: ignore[arg-type]
                    initial_target=target,
                    calibration_mode="pond",
                    session_tracker=tracker,
                )
            self.assertEqual(result.status, "hit_cast")
            # Flush is deferred until the cast ends even when one point is enough.
            self.assertEqual(persisted_after_first, [False])
            self.assertEqual(len(queries), 2)
            self.assertIsNotNone(queries[0])
            self.assertIsNotNone(queries[1])
            assert queries[0] is not None and queries[1] is not None
            # The empty direction reads the read-only builtin fallback, not the
            # legacy unscoped table (which holds much larger gains here).
            self.assertLess(queries[0][0], 20.0)
            self.assertLess(queries[0][1], 20.0)
            self.assertAlmostEqual(queries[1][0], 20.0, places=4)
            self.assertAlmostEqual(queries[1][1], 30.0, places=4)

            # The single measured point was persisted by the cast-end flush,
            # without persisting any builtin fallback point.
            self.assertTrue(right_path.exists())
            right_reloaded = CastAimLocalGainTable(
                "pond", (1280, 720), path=right_path, min_persist_points=1
            )
            self.assertTrue(right_reloaded.load())
            self.assertEqual(len(right_reloaded.points), 1)
            self.assertAlmostEqual(right_reloaded.points[0].x, 520.0, places=4)
            self.assertAlmostEqual(right_reloaded.points[0].y, 340.0, places=4)
            self.assertAlmostEqual(
                right_reloaded.points[0].mouse_per_screen_px_x, 20.0, places=4
            )
            self.assertAlmostEqual(
                right_reloaded.points[0].mouse_per_screen_px_y, 30.0, places=4
            )
            legacy_reloaded = CastAimLocalGainTable(
                "pond", (1280, 720), path=legacy_path
            )
            self.assertTrue(legacy_reloaded.load())
            self.assertEqual(len(legacy_reloaded.points), 2)
            self.assertAlmostEqual(
                legacy_reloaded.points[0].mouse_per_screen_px_x, 22.0, places=4
            )
            self.assertAlmostEqual(
                legacy_reloaded.points[0].mouse_per_screen_px_y, 32.0, places=4
            )
            self.assertEqual(base.load(), (5.0, 6.0))

    def test_sector_one_point_table_loads_and_accumulates_next_session(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, {"MAAPETIT_DATA_DIR": tmp}
        ):
            base = CastAimGainStore("pond", (1280, 720))
            self.assertTrue(base.save((5.0, 6.0), needs_local=True))
            legacy_path = base.path.with_name(
                local_gain_filename("pond", (1280, 720))
            )
            right_path = base.path.with_name(
                local_gain_filename("pond", (1280, 720), "right")
            )
            self.assertTrue(self._write_table(legacy_path, 22.0, 32.0))
            target = cv_mod.FishShadow(
                760.0, 420.0, 300, 30.0, (740, 410, 40, 20), 120.0
            )

            first_queries: list[tuple[float, float] | None] = []

            def first_core(
                *_args, tracker=None, local_gain=None, local_observer=None, **_kwargs
            ):
                assert local_gain is not None
                assert local_observer is not None
                first_queries.append(local_gain(520, 340))
                local_observer(520, 340, (20.0, 30.0), (None, None))
                return cv_mod.AimResult("hit_cast", None)

            with patch.object(
                entry_mod,
                "_aim_and_cast_reticle_v2_core",
                side_effect=first_core,
            ):
                first_result = entry_mod.aim_and_cast_reticle_v2(
                    self._runtime(),
                    None,
                    None,
                    None,  # type: ignore[arg-type]
                    initial_target=target,
                    calibration_mode="pond",
                    session_tracker=cv_mod.CoastalAdaptiveTracker(),
                )
            self.assertEqual(first_result.status, "hit_cast")
            self.assertIsNotNone(first_queries[0])
            assert first_queries[0] is not None
            self.assertLess(first_queries[0][0], 20.0)
            self.assertTrue(right_path.exists())
            first_table = CastAimLocalGainTable(
                "pond", (1280, 720), path=right_path, min_persist_points=1
            )
            self.assertTrue(first_table.load())
            self.assertEqual(len(first_table.points), 1)
            self.assertAlmostEqual(
                first_table.points[0].mouse_per_screen_px_x, 20.0, places=4
            )

            logs: list[str] = []
            loaded_queries: list[tuple[float, float] | None] = []
            near_queries: list[tuple[float, float] | None] = []
            far_queries: list[tuple[float, float] | None] = []

            def second_core(
                *_args, tracker=None, local_gain=None, local_observer=None, **_kwargs
            ):
                assert local_gain is not None
                assert local_observer is not None
                loaded_queries.append(local_gain(520, 340))
                local_observer(525, 340, (20.5, 30.5), (None, None))
                near_queries.append(local_gain(525, 340))
                local_observer(900, 340, (21.0, 31.0), (None, None))
                far_queries.append(local_gain(900, 340))
                return cv_mod.AimResult("hit_cast", None)

            with patch.object(
                entry_mod,
                "_aim_and_cast_reticle_v2_core",
                side_effect=second_core,
            ):
                second_result = entry_mod.aim_and_cast_reticle_v2(
                    self._runtime(logs),
                    None,
                    None,
                    None,  # type: ignore[arg-type]
                    initial_target=target,
                    calibration_mode="pond",
                    session_tracker=cv_mod.CoastalAdaptiveTracker(),
                )
            self.assertEqual(second_result.status, "hit_cast")
            self.assertTrue(
                any(
                    "独立瞄准已加载局部增益表" in message
                    and "view_sector=right" in message
                    and "points=1" in message
                    for message in logs
                ),
                logs,
            )
            self.assertIsNotNone(loaded_queries[0])
            self.assertIsNotNone(near_queries[0])
            self.assertIsNotNone(far_queries[0])
            assert (
                loaded_queries[0] is not None
                and near_queries[0] is not None
                and far_queries[0] is not None
            )
            self.assertAlmostEqual(loaded_queries[0][0], 20.0, places=4)
            self.assertAlmostEqual(loaded_queries[0][1], 30.0, places=4)
            self.assertAlmostEqual(near_queries[0][0], 20.175, places=4)
            self.assertAlmostEqual(near_queries[0][1], 30.175, places=4)
            self.assertAlmostEqual(far_queries[0][0], 20.9833, places=4)
            self.assertAlmostEqual(far_queries[0][1], 30.9833, places=4)

            reloaded = CastAimLocalGainTable(
                "pond", (1280, 720), path=right_path, min_persist_points=1
            )
            self.assertTrue(reloaded.load())
            self.assertEqual(len(reloaded.points), 2)
            by_x = {round(point.x): point for point in reloaded.points}
            self.assertEqual(set(by_x), {520, 900})
            self.assertEqual(by_x[520].samples, 2)
            self.assertEqual(by_x[900].samples, 1)
            self.assertAlmostEqual(
                by_x[520].mouse_per_screen_px_x, 20.175, places=4
            )
            self.assertAlmostEqual(
                by_x[520].mouse_per_screen_px_y, 30.175, places=4
            )
            self.assertAlmostEqual(by_x[900].mouse_per_screen_px_x, 21.0, places=4)
            self.assertAlmostEqual(by_x[900].mouse_per_screen_px_y, 31.0, places=4)

            legacy_reloaded = CastAimLocalGainTable(
                "pond", (1280, 720), path=legacy_path
            )
            self.assertTrue(legacy_reloaded.load())
            self.assertEqual(len(legacy_reloaded.points), 2)
            self.assertAlmostEqual(
                legacy_reloaded.points[0].mouse_per_screen_px_x, 22.0, places=4
            )
            self.assertEqual(base.load(), (5.0, 6.0))

    def test_centre_deadzone_keeps_reading_and_flushing_legacy_local_table(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, {"MAAPETIT_DATA_DIR": tmp}
        ):
            base = CastAimGainStore("pond", (1280, 720))
            self.assertTrue(base.save((5.0, 6.0), needs_local=True))
            legacy_path = base.path.with_name(
                local_gain_filename("pond", (1280, 720))
            )
            self.assertTrue(self._write_table(legacy_path, 4.0, 4.0))
            rt = self._runtime()
            tracker = cv_mod.CoastalAdaptiveTracker()
            target = cv_mod.FishShadow(
                640.0, 420.0, 300, 30.0, (620, 410, 40, 20), 120.0
            )
            observed: list[
                tuple[tuple[float, float] | None, tuple[float, float] | None]
            ] = []

            def fake_core(
                *_args, tracker=None, local_gain=None, local_observer=None, **_kwargs
            ):
                assert local_gain is not None
                assert local_observer is not None
                before = local_gain(500, 340)
                local_observer(
                    500, 340, (4.4, None), (None, "command_too_small")
                )
                after = local_gain(500, 340)
                observed.append((before, after))
                return cv_mod.AimResult("hit_cast", None)

            with patch.object(
                entry_mod,
                "_aim_and_cast_reticle_v2_core",
                side_effect=fake_core,
            ):
                result = entry_mod.aim_and_cast_reticle_v2(
                    rt, None, None, None,  # type: ignore[arg-type]
                    initial_target=target,
                    calibration_mode="pond",
                    session_tracker=tracker,
                )
            self.assertEqual(result.status, "hit_cast")
            before, after = observed[0]
            assert before is not None and after is not None
            self.assertAlmostEqual(before[0], 4.0, places=4)
            self.assertGreater(after[0], 4.0)
            self.assertEqual(
                list(base.path.parent.glob("local-pond-1280x720-*.json")), []
            )
            reloaded = CastAimLocalGainTable(
                "pond", (1280, 720), path=legacy_path
            )
            self.assertTrue(reloaded.load())
            self.assertAlmostEqual(
                reloaded.points[0].mouse_per_screen_px_x, 4.14, places=4
            )
            self.assertAlmostEqual(
                reloaded.points[0].mouse_per_screen_px_y, 4.0, places=4
            )
            self.assertEqual(base.load(), (5.0, 6.0))


class GainCacheStateMergeTests(unittest.TestCase):
    def test_y_only_view_merges_x_from_base(self) -> None:
        base = GainCacheState(5.7143, 7.2727, True, True, False)
        view = GainCacheState(None, 6.8109, False, True, True)
        merged = merge_gain_cache_states(base, view)
        assert merged is not None
        self.assertEqual((merged.x, merged.y), (5.7143, 6.8109))
        self.assertEqual((merged.observed_x, merged.observed_y), (True, True))
        self.assertTrue(merged.complete)
        self.assertFalse(merged.needs_local)

    def test_x_only_view_merges_y_from_base(self) -> None:
        base = GainCacheState(5.0, 6.0, True, False, True)
        view = GainCacheState(5.25, None, True, False, False)
        merged = merge_gain_cache_states(base, view)
        assert merged is not None
        self.assertEqual((merged.x, merged.y), (5.25, 6.0))
        self.assertEqual((merged.observed_x, merged.observed_y), (True, False))
        self.assertTrue(merged.complete)
        self.assertFalse(merged.needs_local)

    def test_complete_view_keeps_existing_precedence(self) -> None:
        base = GainCacheState(5.0, 6.0, True, True, True)
        view = GainCacheState(5.2, 6.2, False, True, False)
        merged = merge_gain_cache_states(base, view)
        assert merged is not None
        self.assertEqual((merged.x, merged.y), (5.2, 6.2))
        self.assertEqual((merged.observed_x, merged.observed_y), (False, True))
        self.assertTrue(merged.complete)
        self.assertFalse(merged.needs_local)

    def test_missing_axes_never_become_zero(self) -> None:
        self.assertIsNone(merge_gain_cache_states(None, None))
        base = GainCacheState(None, 6.0, False, True, True)
        view = GainCacheState(None, 6.5, False, True, True)
        merged = merge_gain_cache_states(base, view)
        assert merged is not None
        self.assertIsNone(merged.x)
        self.assertEqual(merged.y, 6.5)
        self.assertFalse(merged.observed_x)
        self.assertFalse(merged.complete)
        self.assertTrue(merged.needs_local)
        self.assertIs(merge_gain_cache_states(base, None), base)
        self.assertIs(merge_gain_cache_states(None, view), view)

    def test_complementary_partial_states_merge_into_complete_state(self) -> None:
        base = GainCacheState(5.0, None, True, False, True)
        view = GainCacheState(None, 6.0, False, True, True)
        merged = merge_gain_cache_states(base, view)
        assert merged is not None
        self.assertEqual((merged.x, merged.y), (5.0, 6.0))
        self.assertEqual((merged.observed_x, merged.observed_y), (True, True))
        self.assertTrue(merged.complete)
        self.assertTrue(merged.needs_local)

    def test_gain_seed_from_state_uses_cast_aim_v2_source(self) -> None:
        state = GainCacheState(5.0, 6.8109, True, True, True)
        seed = gain_seed_from_state(state)
        assert seed is not None
        self.assertEqual((seed.x, seed.y), (5.0, 6.8109))
        self.assertEqual((seed.observed_x, seed.observed_y), (True, True))
        self.assertEqual(seed.source, "cast_aim_v2")
        self.assertIsNone(gain_seed_from_state(None))


class GainStateMergeWrapperTests(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = patch.dict(os.environ, {"MAAPETIT_DATA_DIR": str(self.root)})
        env.start()
        self.addCleanup(env.stop)
        self.base = CastAimGainStore("pond", (1280, 720))
        self.view = CastAimGainStore(
            "pond",
            (1280, 720),
            path=self.base.path.with_name(
                view_gain_filename("pond", (1280, 720), "right")
            ),
        )
        self.logs: list[str] = []
        self.rt = SimpleNamespace(
            stopped=False,
            frame_viewport=SimpleNamespace(content_size=(1280, 720)),
            log=lambda message, **_kwargs: self.logs.append(str(message)),
        )
        self.target = cv_mod.FishShadow(
            760.0, 420.0, 300, 30.0, (740, 410, 40, 20), 120.0
        )

    def _run_loaded(
        self,
        tracker: cv_mod.CoastalAdaptiveTracker,
        *,
        sample: tuple[float, float] | None = None,
    ) -> list[tuple[object, object]]:
        loads: list[tuple[object, object]] = []

        def fake_core(*_args, tracker=None, local_gain=None, **_kwargs):
            loads.append((tracker.reticle_gain, local_gain))
            if sample is not None:
                tracker.record_reticle_gain(*sample)
            return cv_mod.AimResult("hit_cast", None)

        with patch.object(
            entry_mod, "_aim_and_cast_reticle_v2_core", side_effect=fake_core
        ):
            entry_mod.aim_and_cast_reticle_v2(
                self.rt, None, None, None,  # type: ignore[arg-type]
                initial_target=self.target,
                calibration_mode="pond",
                session_tracker=tracker,
            )
        return loads

    def test_y_only_view_cache_loads_merged_gain(self) -> None:
        self.assertTrue(self.base.save((5.7143, 7.2727)))
        self.assertTrue(self.view.save((0.0, 6.8109), observed=(False, True)))
        state = self.view.load_state()
        assert state is not None
        self.assertIsNone(state.x)
        self.assertEqual(state.y, 6.8109)

        loads = self._run_loaded(cv_mod.CoastalAdaptiveTracker())
        gain, local_gain = loads[0]
        self.assertEqual(gain, (5.7143, 6.8109))
        self.assertIsNotNone(local_gain)
        self.assertEqual(self.base.load(), (5.7143, 7.2727))
        self.assertTrue(any("按鱼影方向加载" in message for message in self.logs))
        self.assertFalse(
            any("当前没有可用的实测抛竿标定" in message for message in self.logs)
        )

    def test_x_only_view_cache_loads_merged_gain(self) -> None:
        self.assertTrue(self.base.save((5.0, 6.0)))
        self.assertTrue(self.view.save((5.25, 0.0), observed=(True, False)))
        state = self.view.load_state()
        assert state is not None
        self.assertIsNone(state.y)
        self.assertEqual(state.x, 5.25)

        loads = self._run_loaded(cv_mod.CoastalAdaptiveTracker())
        gain, local_gain = loads[0]
        self.assertEqual(gain, (5.25, 6.0))
        self.assertIsNotNone(local_gain)

    def test_complete_view_cache_keeps_existing_precedence(self) -> None:
        self.assertTrue(self.base.save((5.0, 6.0)))
        self.assertTrue(self.view.save((5.2, 6.2)))

        loads = self._run_loaded(cv_mod.CoastalAdaptiveTracker())
        gain, local_gain = loads[0]
        self.assertEqual(gain, (5.2, 6.2))
        self.assertIsNotNone(local_gain)

    def test_incomplete_merged_state_falls_back_to_builtin_default(self) -> None:
        self.assertTrue(self.base.save((5.0, 6.0), observed=(True, False)))
        self.assertTrue(self.view.save((5.2, 6.0), observed=(True, False)))
        base_state = self.base.load_state()
        view_state = self.view.load_state()
        assert base_state is not None
        assert view_state is not None
        self.assertIsNone(base_state.y)
        self.assertIsNone(view_state.y)

        loads = self._run_loaded(cv_mod.CoastalAdaptiveTracker())
        gain, local_gain = loads[0]
        expected = default_gain("pond", (1280, 720))
        assert expected is not None
        self.assertEqual(gain, (round(expected[0], 4), round(expected[1], 4)))
        self.assertIsNotNone(local_gain)
        self.assertTrue(
            any("当前没有可用的实测抛竿标定" in message for message in self.logs)
        )
        self.assertFalse(any("按鱼影方向加载" in message for message in self.logs))

    def test_partial_view_needs_local_false_disables_local_gain(self) -> None:
        self.assertTrue(self.base.save((5.0, 6.0)))
        self.assertTrue(
            self.view.save((0.0, 6.2), observed=(False, True), needs_local=False)
        )

        loads = self._run_loaded(
            cv_mod.CoastalAdaptiveTracker(), sample=(5.1, 6.1)
        )
        gain, local_gain = loads[0]
        self.assertEqual(gain, (5.0, 6.2))
        self.assertIsNone(local_gain)
        self.assertEqual(self.base.load(), (5.0, 6.0))
        saved = self.view.load_state()
        assert saved is not None
        self.assertFalse(saved.needs_local)


class SectorScopedEntryTests(unittest.TestCase):
    def test_wrapper_keeps_base_cache_isolated_and_updates_each_sector_immediately(self) -> None:
        frame = None
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        env = patch.dict(os.environ, {"MAAPETIT_DATA_DIR": str(root)})
        env.start()
        self.addCleanup(env.stop)
        base = CastAimGainStore("pond", (1280, 720))
        self.assertTrue(base.save((5.0, 6.0)))
        rt = SimpleNamespace(
            stopped=False,
            frame_viewport=SimpleNamespace(content_size=(1280, 720)),
            log=lambda *args, **kwargs: None,
        )
        tracker = cv_mod.CoastalAdaptiveTracker()
        sample = [(5.1, 6.1)]

        def fake_core(*_args, tracker=None, **_kwargs):
            tracker.record_reticle_gain(*sample[0])
            return cv_mod.AimResult("hit_cast", frame)

        right = cv_mod.FishShadow(760.0, 420.0, 300, 30.0, (740, 410, 40, 20), 120.0)
        left = cv_mod.FishShadow(520.0, 420.0, 300, 30.0, (500, 410, 40, 20), 120.0)
        right_path = base.path.with_name(
            view_gain_filename("pond", (1280, 720), "right")
        )
        left_path = base.path.with_name(
            view_gain_filename("pond", (1280, 720), "left")
        )
        with patch.object(
            entry_mod, "_aim_and_cast_reticle_v2_core", side_effect=fake_core
        ):
            entry_mod.aim_and_cast_reticle_v2(
                rt, None, None, None,  # type: ignore[arg-type]
                initial_target=right,
                calibration_mode="pond",
                session_tracker=tracker,
            )
            self.assertTrue(right_path.exists())
            self.assertEqual(base.load(), (5.0, 6.0))
            self.assertFalse(left_path.exists())
            self.assertEqual(tracker.reticle_gain, (5.035, 6.035))
            self.assertFalse(hasattr(tracker, "_guarded_pending"))
            self.assertFalse(hasattr(tracker, "_guarded_pending_by_key"))
            right_store = CastAimGainStore(
                "pond", (1280, 720), path=right_path
            )
            first_right = right_store.load()
            assert first_right is not None
            self.assertAlmostEqual(first_right[0], 5.035)
            self.assertAlmostEqual(first_right[1], 6.035)

            entry_mod.aim_and_cast_reticle_v2(
                rt, None, None, None,  # type: ignore[arg-type]
                initial_target=right,
                calibration_mode="pond",
                session_tracker=tracker,
            )
            learned = right_store.load()
            assert learned is not None
            self.assertGreater(learned[0], first_right[0])
            self.assertGreater(learned[1], first_right[1])
            self.assertEqual(base.load(), (5.0, 6.0))
            self.assertFalse(left_path.exists())
            right_after_second = learned

            sample[0] = (5.1, 6.1)
            entry_mod.aim_and_cast_reticle_v2(
                rt, None, None, None,  # type: ignore[arg-type]
                initial_target=left,
                calibration_mode="pond",
                session_tracker=tracker,
            )
            self.assertTrue(left_path.exists())
            left_store = CastAimGainStore("pond", (1280, 720), path=left_path)
            left_learned = left_store.load()
            assert left_learned is not None
            self.assertAlmostEqual(left_learned[0], 5.035)
            self.assertAlmostEqual(left_learned[1], 6.035)
            self.assertFalse(hasattr(tracker, "_guarded_pending"))
            self.assertFalse(hasattr(tracker, "_guarded_pending_by_key"))
            self.assertEqual(base.load(), (5.0, 6.0))
            self.assertEqual(right_store.load(), right_after_second)

    def test_centre_target_never_replaces_the_base_cache(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        env = patch.dict(os.environ, {"MAAPETIT_DATA_DIR": str(root)})
        env.start()
        self.addCleanup(env.stop)
        base = CastAimGainStore("pond", (1280, 720))
        self.assertTrue(base.save((5.0, 6.0)))
        rt = SimpleNamespace(
            stopped=False,
            frame_viewport=SimpleNamespace(content_size=(1280, 720)),
            log=lambda *args, **kwargs: None,
        )
        tracker = cv_mod.CoastalAdaptiveTracker()

        def fake_core(*_args, tracker=None, **_kwargs):
            tracker.record_reticle_gain(5.1, 6.1)
            return cv_mod.AimResult("hit_cast", None)

        centre = cv_mod.FishShadow(640.0, 420.0, 300, 30.0, (620, 410, 40, 20), 120.0)
        with patch.object(
            entry_mod, "_aim_and_cast_reticle_v2_core", side_effect=fake_core
        ):
            for _ in range(3):
                entry_mod.aim_and_cast_reticle_v2(
                    rt, None, None, None,  # type: ignore[arg-type]
                    initial_target=centre,
                    calibration_mode="pond",
                    session_tracker=tracker,
                )
        self.assertEqual(base.load(), (5.0, 6.0))
        self.assertEqual(list(base.path.parent.glob("view-pond-*.json")), [])

    def test_view_learning_inherits_needs_local_false_and_cannot_reenable_local_gain(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        env = patch.dict(os.environ, {"MAAPETIT_DATA_DIR": tmp.name})
        env.start()
        self.addCleanup(env.stop)
        base = CastAimGainStore("coastal", (1280, 720))
        self.assertTrue(base.save((5.0, 6.0), needs_local=False))
        rt = SimpleNamespace(
            stopped=False,
            frame_viewport=SimpleNamespace(content_size=(1280, 720)),
            log=lambda *args, **kwargs: None,
        )
        target = cv_mod.FishShadow(760.0, 420.0, 300, 30.0, (740, 410, 40, 20), 120.0)
        calls: list[object] = []

        def fake_core(*_args, tracker=None, local_gain=None, **_kwargs):
            calls.append(local_gain)
            tracker.record_reticle_gain(5.1, 6.1)
            return cv_mod.AimResult("hit_cast", None)

        def run_wrapper(tracker: cv_mod.CoastalAdaptiveTracker) -> None:
            entry_mod.aim_and_cast_reticle_v2(
                rt, None, None, None,  # type: ignore[arg-type]
                initial_target=target,
                calibration_mode="coastal",
                session_tracker=tracker,
            )

        view = CastAimGainStore(
            "coastal",
            (1280, 720),
            path=base.path.with_name(
                view_gain_filename("coastal", (1280, 720), "right")
            ),
        )
        tracker = cv_mod.CoastalAdaptiveTracker()
        with patch.object(
            entry_mod, "_aim_and_cast_reticle_v2_core", side_effect=fake_core
        ):
            run_wrapper(tracker)
            self.assertTrue(view.path.exists())
            learned = view.load_state()
            self.assertIsNotNone(learned)
            assert learned is not None
            self.assertFalse(learned.needs_local)
            self.assertAlmostEqual(learned.x, 5.035)
            self.assertAlmostEqual(learned.y, 6.035)
            run_wrapper(tracker)
            learned = view.load_state()
            assert learned is not None
            self.assertGreater(learned.x, 5.035)
            self.assertEqual(base.load_state().needs_local, False)  # type: ignore[union-attr]
            self.assertEqual(base.load(), (5.0, 6.0))
            self.assertEqual(calls, [None, None])

            # Even a direction file already contaminated by the old default
            # cannot override an explicit needs_local=False calibration.
            data = json.loads(view.path.read_text(encoding="utf-8"))
            data["needs_local"] = True
            view.path.write_text(json.dumps(data), encoding="utf-8")
            fresh_tracker = cv_mod.CoastalAdaptiveTracker()
            run_wrapper(fresh_tracker)
        self.assertEqual(calls, [None, None, None])
        self.assertEqual(base.load(), (5.0, 6.0))
        self.assertEqual(base.load_state().needs_local, False)  # type: ignore[union-attr]

    def test_pending_state_removed_and_dirty_transition_log_reason(self) -> None:
        logs: list[str] = []
        rt = SimpleNamespace(
            stopped=False,
            log=lambda message, **_kwargs: logs.append(str(message)),
        )
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.bind_diagnostic_runtime(rt)
        self.assertFalse(hasattr(tracker, "_guarded_pending"))
        self.assertFalse(hasattr(tracker, "_guarded_pending_by_key"))
        cache = SimpleNamespace(key=("pond", (1280, 720), "left"))
        tracker.start_aim_session(cache, guarded_learning=True)  # type: ignore[arg-type]
        tracker.begin_flick(rt, "pond")  # type: ignore[arg-type]
        self.assertFalse(any("pending" in message for message in logs))
        self.assertFalse(hasattr(tracker, "_guarded_pending"))
        self.assertFalse(hasattr(tracker, "_guarded_pending_by_key"))

        logs.clear()
        tracker.begin_cast_learning()
        tracker.mark_cast_dirty("鱼影掉头")
        tracker.mark_cast_unknown("提前量探测未锁定")
        dirty = [message for message in logs if "clean→dirty" in message]
        self.assertEqual(len(dirty), 1)
        self.assertIn("reason=鱼影掉头", dirty[0])

    def test_speed_learning_logs_reasons_and_threshold_update(self) -> None:
        logs: list[str] = []
        rt = SimpleNamespace(
            stopped=False,
            log=lambda message, **_kwargs: logs.append(str(message)),
        )
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.bind_diagnostic_runtime(rt)
        tracker.begin_cast_learning()
        tracker.note_release_attempt(38.0, 0.0, "direct")
        tracker.confirm_cast_caught()
        self.assertTrue(
            any(
                "catch 评分" in message
                and "reason=updated" in message
                and "confidence=1.00" in message
                and "updated=true" in message
                and "direct_old=38.0" in message
                and "direct_new=40.0" in message
                and "sector=" in message
                for message in logs
            )
        )
        logs.clear()
        tracker.confirm_cast_caught()
        self.assertTrue(
            any("reason=no_release_attempt" in message for message in logs)
        )

        logs.clear()
        tracker.begin_cast_learning()
        tracker.note_release_attempt(38.0, 0.0, "direct")
        tracker.mark_cast_dirty("鱼影掉头")
        logs.clear()
        tracker.confirm_cast_caught()
        self.assertTrue(
            any(
                "catch 评分" in message
                and "reason=updated" in message
                and "confidence=0.50" in message
                and "clean=false" in message
                and "dirty_reason=鱼影掉头" in message
                and "updated=true" in message
                for message in logs
            )
        )

        logs.clear()
        tracker.begin_cast_learning()
        tracker.note_release_attempt(38.0, 0.0, "direct")
        tracker.confirm_cast_miss()
        self.assertTrue(
            any(
                "miss 评分" in message
                and "reason=tightened" in message
                and "confirmed_detected=false" in message
                and "confidence=0.50" in message
                and "clean=true" in message
                and "updated=true" in message
                for message in logs
            )
        )

        logs.clear()
        promoter = cv_mod.CoastalAdaptiveTracker()
        promoter.bind_diagnostic_runtime(rt)
        promoter.begin_cast_learning()
        for _ in range(3):
            promoter.note_release_attempt(38.0, 0.0, "direct")
            promoter.confirm_cast_caught()
        self.assertTrue(
            any(
                "updated=true" in message
                and "direct_old=38.0" in message
                and "direct_new=40.0" in message
                for message in logs
            )
        )


class CastMissAttributionTests(unittest.TestCase):
    def test_pre_bite_landing_miss_is_speed_attributable(self) -> None:
        self.assertTrue(CastMiss(cause="no_knock").speed_attributable)

    def test_wait_bite_and_post_bite_reel_failures_are_not_speed_samples(self) -> None:
        for outcome in (
            CastMiss(cause="cast_unconfirmed"),
            CastMiss(cause="bite_cancelled"),
            CastMiss(cause="bite_timeout"),
            CastMiss(cause="reel_incomplete"),
            CastMiss(cause="reel_incomplete", after_bite=True),
            CastMiss(cause="no_knock", after_bite=True),
            CastMiss(),
            CastMiss(cause="unknown_future_cause"),
        ):
            with self.subTest(cause=outcome.cause, after_bite=outcome.after_bite):
                self.assertFalse(outcome.speed_attributable)


if __name__ == "__main__":
    unittest.main()
