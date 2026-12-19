from dataclasses import replace
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import cv2
import numpy as np

from maapetit.agent import coastal_vision as cv
from maapetit.agent import fishing_vision
from maapetit.agent.action.inland_lake_fishing import _track_pond_scans


class PondPatrolTests(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(25)
        self.frame = cv2.GaussianBlur(rng.integers(0, 256, (720, 1280, 3), dtype=np.uint8), (7, 7), 0)
        self.water = np.ones((720, 1280), dtype=np.uint8)
        self.fish = cv.FishShadow(700, 340, 400, 82, (680, 325, 40, 30), 180, lead_water=self.water)
        self.tracker = cv.CoastalAdaptiveTracker()
        self.history = self.tracker.start_pond_patrol()
        self.ring = cv.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50)

    def opening(self, frame, live, *, t=0.25, extra=()):
        rt = SimpleNamespace(log=lambda *a, **kw: None)
        self.tracker.begin_flick(rt, "pond")
        servo = cv._ReticleServo(self.tracker, 1, flick=True)
        fishes = [live, *extra]
        cv._observe_flick(servo.trial, self.ring, live, fishes, t, None, (0, 0), rt, reset=True)
        self.history.handoff(servo.trial, frame, fishes, self.fish, live, t, 52)
        return cv._pond_intercept(servo, cv._TrackedFish.from_live(live, t))

    def test_remove_pan_zoom_and_rotation_before_first_push(self):
        self.history.observe(self.frame, [self.fish], 0)
        matrix = cv2.getRotationMatrix2D((640, 360), 1.5, 1.025)
        matrix[:, 2] += (-26, 12)
        frame = cv2.warpAffine(self.frame, matrix, (1280, 720))
        x, y = matrix @ (700, 340, 1)
        self.assertEqual(self.opening(frame, replace(self.fish, cx=x, cy=y)), (0, 0))
        lead = self.opening(frame, replace(self.fish, cx=x + 20, cy=y))
        self.assertAlmostEqual(lead[0], 10, delta=1)
        self.assertAlmostEqual(lead[1], 0, delta=1)

    def test_stale_ambiguous_reversed_or_unregistered_views_have_no_lead(self):
        live = replace(self.fish, cx=720)
        self.history.observe(self.frame, [self.fish], 0)
        self.assertEqual(self.opening(self.frame, live, t=1), (0, 0))
        self.assertEqual(self.opening(np.zeros_like(self.frame), live), (0, 0))
        self.assertEqual(self.opening(self.frame, live, extra=[replace(live, cx=735)]), (0, 0))
        self.assertEqual(self.opening(self.frame, replace(live, is_gold=True)), (0, 0))
        self.history.observe(self.frame, [replace(self.fish, cx=720)], 1)
        self.history.observe(self.frame, [self.fish], 1.25)
        self.assertEqual(self.opening(self.frame, live, t=1.5), (0, 0))

    def test_unregistered_zoom_only_carries_unique_patrol_velocity_once(self):
        self.history.observe(self.frame, [replace(self.fish, cx=680)], 0)
        self.history.observe(self.frame, [self.fish], 0.25)
        self.history.observe(self.frame, [self.fish], 0.26)  # duplicate shore scan
        blank = np.zeros_like(self.frame)
        live = replace(self.fish, cx=610, cy=260)
        lead = self.opening(blank, live, t=0.5)
        self.assertAlmostEqual(lead[0], 10, delta=0.5)
        self.assertAlmostEqual(lead[1], 0, delta=0.5)
        self.assertIsNone(self.tracker._flick_trial.pond_motion.velocity)
        other = replace(live, cx=820)
        self.assertEqual(self.opening(blank, live, t=0.5, extra=[other]), (0, 0))
        self.assertEqual(self.opening(blank, replace(live, is_gold=True), t=0.5), (0, 0))
        self.assertEqual(self.opening(blank, live, t=1.0), (0, 0))

    def test_large_zoom_with_fixed_quest_overlay_does_not_move_stationary_fish(self):
        matrix = cv2.getRotationMatrix2D((640, 360), 0, 1.12)
        matrix[:, 2] += (-110, -75)
        frame = cv2.warpAffine(self.frame, matrix, (1280, 720))
        frame[:320, :400] = self.frame[:320, :400]
        self.history.observe(self.frame, [self.fish], 0)
        x, y = matrix @ (700, 340, 1)
        self.assertEqual(self.opening(frame, replace(self.fish, cx=x, cy=y)), (0, 0))
        dx, dy = self.opening(frame, replace(self.fish, cx=x, cy=y + 20))
        self.assertAlmostEqual(dx, 0, delta=1)
        self.assertAlmostEqual(dy, 10, delta=1)

    def test_patrol_to_occluded_white_ring_leads_on_first_input_only(self):
        for bank in (False, True):
            with self.subTest(bank=bank):
                if bank:
                    self.water[:, 737:] = 0
                clock = [0.0]
                frames = iter([[self.fish], [replace(self.fish, cx=720)], []])
                scan, patrol = _track_pond_scans(self.tracker, lambda _: next(frames),
                                                lambda *_: [replace(self.fish, cx=680)])
                hit = replace(self.ring, state="hit", cx=720 if bank else 740)
                rings = iter([self.ring, hit, hit])
                sends = []
                rt = SimpleNamespace(stopped=False, controller=object(), capture_vertical_scale=1.0,
                                     capture=lambda: self.frame, sleep=lambda _: None, log=lambda *a, **kw: None)
                with (
                    patch("maapetit.agent.task_control.task_time.monotonic", side_effect=lambda: clock[0]),
                    patch("maapetit.agent.navigation.controller.relative_camera",
                          side_effect=lambda _, x, y, **kw: sends.append((x, y))),
                    patch.object(fishing_vision, "set_left_hold", return_value=True),
                ):
                    patrol(self.frame, self.water)
                    clock[0] = 0.25
                    initial = scan(self.frame)[0]
                    clock[0] = 0.5
                    self.tracker.begin_flick(rt, "pond")
                    result = cv.aim_and_cast_reticle(
                        rt, SimpleNamespace(release=lambda: None, check=lambda: None),
                        SimpleNamespace(detect_cast_reticle=lambda *a, **kw: next(rings)),
                        SimpleNamespace(tool_tab_ready=False), initial_target=initial, tracker=self.tracker,
                        fish_detector=scan, direct_first_move=True, verify_fish_before_release=True,
                        predictive_lead=True,
                    )
                self.assertEqual(result.status, "hit_cast")
                self.assertAlmostEqual(sum(x for x, _ in sends) / 3.2, hit.cx - 500, delta=0.5)
                self.assertEqual(self.tracker._flick_trial.best, [None, None])
                self.tracker = cv.CoastalAdaptiveTracker()
