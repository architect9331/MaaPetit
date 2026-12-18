from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from maapetit.agent import coastal_vision as cv
from maapetit.agent.flick_calibration import FlickCalibration
from maapetit.agent.game_view import GameViewport


class FlickCalibrationTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        local = patch('maapetit.agent.flick_calibration.app_root', return_value=self.root)
        local.start()
        self.addCleanup(local.stop)
        self.rt = SimpleNamespace(frame_viewport=GameViewport((1920, 1200), 0, 1200), log=Mock(), stopped=False)
        self.hit = cv.AimResult('hit_cast', None)

    def test_resume_after_restart_and_keep_learning_per_axis(self):
        tracker = cv.CoastalAdaptiveTracker()
        tracker.begin_flick(self.rt, 'coastal')
        tracker.record_reticle_gain(6.5, 3.2, observed=(True, False))
        tracker.finish_flick(self.rt, self.hit)
        fresh = cv.CoastalAdaptiveTracker()
        fresh.begin_flick(self.rt, 'coastal')
        self.assertEqual(fresh.reticle_gain, (6.5, 3.2))
        self.assertEqual(fresh.direct_confidence(200, 0), 1)
        self.assertEqual(fresh.direct_confidence(0, 200), 0)
        fresh.record_reticle_gain(6.5, 5.4, observed=(False, True))
        fresh.finish_flick(self.rt, self.hit)
        another = cv.CoastalAdaptiveTracker()
        another.begin_flick(self.rt, 'coastal')
        servo = cv._ReticleServo(another, self.rt.frame_viewport.vertical_scale, flick=True)
        self.assertAlmostEqual(servo.gain_y, 6.0)
        self.assertEqual(servo.gain_x, 6.5)
        another.begin_flick(self.rt, 'pond')
        self.assertIsNone(another.reticle_gain)
        self.rt.frame_viewport = GameViewport((1920, 1080), 0, 1080)
        another.begin_flick(self.rt, 'coastal')
        self.assertIsNone(another.reticle_gain)

    def test_cancellation_and_unobserved_axes_cannot_replace_saved_values(self):
        tracker = cv.CoastalAdaptiveTracker()
        for status, gain, observed in [('hit_cast', (5, 6), (True, True)),
                                       ('cancelled', (9, 9), (True, True)),
                                       ('hit_cast', (9, 7), (False, True))]:
            tracker.begin_flick(self.rt, 'pond')
            tracker.record_reticle_gain(*gain, observed=observed)
            tracker.finish_flick(self.rt, cv.AimResult(status, None))
        self.assertEqual(FlickCalibration(('pond', 1920, 1200)).load(), (5, 6.25))
        self.assertEqual(tracker.reticle_gain, (5, 6.25))
        tracker.begin_flick(self.rt, 'pond')
        tracker.record_reticle_gain(8, 8)
        self.rt.stopped = True
        tracker.finish_flick(self.rt, self.hit)
        self.assertEqual(FlickCalibration(('pond', 1920, 1200)).load(), (5, 6.25))

    def test_failed_cast_does_not_promote_temporary_gain_or_candidate(self):
        tracker = cv.CoastalAdaptiveTracker()
        tracker.begin_flick(self.rt, 'coastal')
        tracker.record_reticle_gain(6.58, 4.24)
        tracker.finish_flick(self.rt, self.hit)
        for reason in ('timeout', 'out_of_range', 'on_target_miss'):
            tracker.begin_flick(self.rt, 'coastal')
            for x in (6.15, 6.66, 7.32, 8.03):
                tracker.record_reticle_gain(x, 4.24, observed=(True, False))
            self.assertIsNone(tracker.confirm_correction_gain(0, 9.0))
            tracker.finish_flick(self.rt, cv.AimResult('cancelled', None, cancel_reason=reason))
            self.assertEqual(cv._ReticleServo(tracker, 1.0, flick=True).gain_x, 6.58)
            self.assertEqual(tracker.direct_confidence(100, 0), 1)
        self.assertEqual(FlickCalibration(('coastal', 1920, 1200)).load(), (6.58, 4.24))

    def test_noisy_hits_do_not_update_stable_gain(self):
        tracker = cv.CoastalAdaptiveTracker()
        for case in ('retry', 'probe', 'long'):
            tracker.begin_flick(self.rt, 'pond')
            trial = tracker._flick_trial
            assert trial is not None
            for _ in range(4 if case == 'long' else 1):
                trial.motion(direct=False, probing=case == 'probe', retry=case == 'retry')
            tracker.record_reticle_gain(9.13, 4.69)
            tracker.finish_flick(self.rt, self.hit)
            self.assertIsNone(tracker.reticle_gain)
        self.assertFalse(self.root.joinpath('config').exists())

    def test_overshoot_soft_downgrade_recovery_and_unobserved_axis_isolation(self):
        tr = cv.CoastalAdaptiveTracker()
        for _ in range(2):
            tr.begin_flick(self.rt, 'pond')
            tr.record_reticle_gain(8.0, 8.0)
            tr.finish_flick(self.rt, self.hit)
        self.assertEqual(tr.direct_confidence(200, 200), 2)
        tr.begin_flick(self.rt, 'pond')
        assert tr._flick_trial is not None
        tr.record_flick_result(overshot=True)
        tr.record_flick_result(overshot=True)
        self.assertEqual((tr.allow_flick(), tr.direct_confidence(200, 200), tr.reticle_gain), (False, 1, (8.0, 8.0)))
        for _ in range(5):
            tr._flick_trial.motion(direct=False, probing=False, retry=False)
        tr.record_reticle_gain(6.0, 6.0)
        tr.finish_flick(self.rt, self.hit)
        assert tr.reticle_gain is not None
        self.assertTrue(tr.reticle_gain[0] < 8.0 and tr.reticle_gain[1] < 8.0 and FlickCalibration(('pond', 1920, 1200)).load() == tr.reticle_gain)

        FlickCalibration(('pond', 1920, 1200)).save((8.0, 3.2), (True, False))
        tr2 = cv.CoastalAdaptiveTracker()
        tr2.begin_flick(self.rt, 'pond')
        self.assertEqual((tr2.direct_confidence(200, 0), tr2.direct_confidence(0, 200)), (1, 0))
        tr2.record_flick_result(overshot=True)
        tr2.record_flick_result(overshot=True)
        tr2.record_reticle_gain(8.0, 20.0, observed=(False, True))
        tr2.finish_flick(self.rt, self.hit)
        self.assertEqual((tr2.allow_flick(), tr2.reticle_gain, FlickCalibration(('pond', 1920, 1200)).load()), (False, (8.0, 20.0), (8.0, 20.0)))

    def test_outlier_bounded_and_median_keeps_stable_gain(self):
        tracker = cv.CoastalAdaptiveTracker()
        for x in (5.4, 5.4, 5.4, 9.9):
            tracker.begin_flick(self.rt, 'coastal')
            tracker.record_reticle_gain(x, 4.2)
            tracker.finish_flick(self.rt, self.hit)
        self.assertEqual(tracker.reticle_gain, (5.4, 4.2))
        fresh = cv.CoastalAdaptiveTracker()
        fresh.begin_flick(self.rt, 'coastal')
        fresh.record_reticle_gain(10, 4.2)
        fresh.finish_flick(self.rt, self.hit)
        self.assertEqual(fresh.reticle_gain, (5.832, 4.2))

    def test_invalid_cache_and_failed_replace_are_nonfatal(self):
        store = FlickCalibration(('pond', 1920, 1200))
        store.path.parent.mkdir(parents=True)
        for data in ('{', '[]', '{"version":2,"x":true,"y":5}', '{"version":2,"x":NaN,"y":1}',
                     '{"version":2,"x":41,"y":2}', '{"version":1,"x":8,"y":2}'):
            store.path.write_text(data, encoding='utf8')
            self.assertIsNone(store.load())
        self.assertTrue(store.save((24.5, 35.0), (True, True)))
        self.assertEqual(store.load(), (24.5, 35.0))
        self.assertTrue(store.save((5, 6), (True, True)))
        with patch('maapetit.agent.flick_calibration.os.replace', side_effect=PermissionError):
            self.assertFalse(store.save((9, 9), (True, True)))
        self.assertEqual(store.load(), (5, 6))
        self.assertEqual(list(store.path.parent.iterdir()), [store.path])

    def test_gain_history_established_lock_and_first_cast_cap(self):
        from maapetit.agent.flick_calibration import GainHistory

        # Unseeded axis established after 4 casts stays bounded by +-8% even after 2-shift window shrink.
        hist, g = GainHistory((None, None)), 4.0
        for _ in range(4):
            g = hist.accept(1, 4.0, g, confirmed_large=False)
        self.assertAlmostEqual(hist.accept(1, 12.0, g, confirmed_large=True), 4.0, places=4)
        g = hist.accept(1, 12.0, g, confirmed_large=True)
        self.assertAlmostEqual(g, 4.8, places=4)
        self.assertGreaterEqual(hist.accept(1, 2.0, g, confirmed_large=True), round(4.8 * 0.92, 4))

        # Cast-1 confirmed_large is capped at +75% (5.60), Cast-2 reaches 7.56, and high-DPI 20.0 converges in 6 casts.
        h1 = GainHistory((None, None))
        g1 = h1.accept(1, 10.3417, 3.2, confirmed_large=True)
        self.assertEqual((round(g1, 4), list(h1.samples[1])), (round(3.2 * 1.75, 4), [g1]))
        self.assertEqual((round(h1.accept(1, 7.6, g1, confirmed_large=True), 4), h1.is_established(1)), (round(g1 * 1.35, 4), False))
        hi, gh = GainHistory((None, None)), 3.2
        for _ in range(6):
            gh = hi.accept(0, 20.0, gh, confirmed_large=True)
        self.assertTrue(gh > 16.0 and hi.is_established(0))
