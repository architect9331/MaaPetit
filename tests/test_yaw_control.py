"""Focused controller tests with a simulated heading sensor and instrumented input."""
import unittest
from types import SimpleNamespace

from maapetit.agent.navigation.yaw_control import TurnCompensation, YawController, YawError, YawProfile, YawTrial


class Camera:
    def __init__(self, cost=8, polarity=1, negative_multiplier=1):
        self.yaw = 355.0
        self.cost = cost
        self.polarity = polarity
        self.negative_multiplier = negative_multiplier
        self.inputs = []

    def heading(self):
        return self.yaw % 360

    def send(self, dx):
        self.inputs.append(dx)
        cost = self.cost if dx > 0 else self.cost * self.negative_multiplier
        self.yaw += dx * self.polarity / cost
        return True


class YawTests(unittest.TestCase):
    def test_compensation_is_directional_and_session_local(self):
        gain = TurnCompensation()
        for _ in range(10):
            gain.observe(-15, -13.5)
        self.assertAlmostEqual(gain.scale(-1), 1 / 0.9, places=3)
        self.assertEqual(gain.scale(1), 1)
        self.assertEqual(TurnCompensation().scale(-1), 1)

    def test_compensation_rejects_probe_and_outliers(self):
        gain = TurnCompensation()
        for nominal, actual in [(3, 2.5), (14, -14), (14, 0), (14, 18)]:
            gain.observe(nominal, actual)
        self.assertEqual(gain.scale(1), 1)


    def test_independent_angles_and_returns(self):
        for cost in (4, 8, 17.2, 24):
            for polarity in (-1, 1):
                with self.subTest(cost=cost, polarity=polarity):
                    camera = Camera(cost, polarity, 1.08)
                    trial = YawTrial(camera.heading, camera.send)
                    report = trial.run()
                    self.assertIsNone(report.failure)
                    self.assertEqual(report.polarity, polarity)
                    self.assertAlmostEqual(report.units_per_degree[1], cost)
                    self.assertAlmostEqual(report.units_per_degree[-1], cost * 1.08)
                    self.assertEqual(len(report.validation_errors), 4)
                    self.assertLessEqual(abs(camera.yaw - 355), 2.5)
                    for target in (90, -180, 180, 0):
                        trial.turn_to(target)
                        self.assertLessEqual(abs(camera.yaw - 355 - target), 2.5)

    def test_drops_and_rejected_inputs_stop_immediately(self):
        camera = Camera()

        def read():
            if camera.inputs:
                raise YawError("focus_lost")
            return camera.heading()

        self.assertEqual(YawTrial(read, camera.send).run().failure, "focus_lost")
        self.assertEqual(len(camera.inputs), 1)
        report = YawTrial(camera.heading, lambda _: False).run()
        self.assertEqual(report.failure, "input_rejected")
        self.assertEqual(report.pulses, 1)

    def test_rejects_static_and_overlarge_step(self):
        self.assertEqual(YawTrial(lambda: 0, lambda _: True).run().failure, "no_resolvable_probe")
        camera = Camera(cost=0.04)
        report = YawTrial(camera.heading, camera.send).run()
        self.assertEqual(report.failure, "step_outside_observation_range")
        self.assertEqual(report.pulses, 1)


if __name__ == "__main__":
    unittest.main()


class SharedControllerTests(unittest.TestCase):
    def setUp(self):
        self.camera = Camera(cost=18, polarity=-1, negative_multiplier=1.1)
        self.profile = YawProfile("test", -1, 18, 19.8, 64)
        self.runtime = SimpleNamespace(
            stopped=False, foreground=lambda: True, capture=self.camera.heading,
            sleep=lambda _: None, log=lambda *args, **kwargs: None,
            relative_camera=self.send,
        )
        self.controller = YawController(self.runtime, self.runtime, self.profile, lambda angle: angle)

    def send(self, dx, dy, **kwargs):
        self.assertEqual(dy, 0)
        self.assertLessEqual(abs(dx), self.profile.pulse)
        return self.camera.send(dx)

    def test_confirmed_response_after_low_quality_coarse_turn(self):
        for mode in ("compensated", "confirmed"):
            messages = []
            self.runtime.log = lambda message, **kw: messages.append(message)
            profile = YawProfile("test", -1, 18, 18.5, 64)
            # Initial probe unlocks the first coarse step. Later poses pass the
            # stationary fit but all request the conservative visual limit.
            def limit():
                return 18 if len(self.camera.inputs) <= 1 else 3.5
            self.camera.inputs.clear()
            controller = YawController(self.runtime, self.runtime, profile, lambda a: a,
                                       mode=mode, step_limit=limit)
            result = controller.turn_by(90)
            self.assertLessEqual(abs(result.travel - 90), 1)
            learned = any("scale=1.0000->" in m and "scale=1.0000->1.0000" not in m for m in messages)
            self.assertEqual(learned, mode == "confirmed")

    def test_paced_retries_only_capture_after_coarse_step(self):
        samples = []
        waits = []

        def capture():
            samples.append(len(self.camera.inputs))
            return None if len(samples) in (3, 4) else self.camera.heading()

        self.runtime.capture = capture
        self.runtime.sleep = waits.append
        controller = YawController(self.runtime, self.runtime, self.profile, lambda a: a,
                                   mode="paced", step_limit=lambda: 18)
        result = controller.turn_by(-90)
        self.assertLessEqual(abs(result.travel + 90), 1)
        self.assertEqual(samples[2:5], [samples[2]] * 3)
        self.assertEqual(waits.count(0.025), 2)
        self.assertLessEqual(sum(self.camera.inputs[1:samples[2]]), 15.5 * self.profile.positive)

    def test_paced_gain_limits_single_sample_change(self):
        gain = TurnCompensation()
        gain.observe(-15, -13, max_change=0.02)
        self.assertAlmostEqual(gain.scale(-1), 1.02)
        gain.observe(-15, -17, max_change=0.02)
        self.assertAlmostEqual(gain.scale(-1), 1.0)

    def test_rechecked_disputed_end_uses_fresh_read_without_more_input(self):
        disputed = []
        repeated = []

        def capture():
            angle = self.camera.heading()
            if self.camera.yaw < 267 and not disputed:
                disputed.append(len(self.camera.inputs))
                return angle + 10
            return angle

        def recheck(angle):
            repeated.append(len(self.camera.inputs))
            return angle

        self.runtime.capture = capture
        controller = YawController(self.runtime, self.runtime, self.profile, lambda a: a,
                                   mode="rechecked", step_limit=lambda: 18, recheck=recheck)
        result = controller.turn_by(-90)
        self.assertTrue(disputed)
        self.assertEqual(disputed, repeated)
        self.assertLessEqual(abs(result.travel + 90), 0.5)

    def test_balanced_right_turn_recovers_after_a_large_under_response(self):
        for mode, expected in (("rechecked", 3.5), ("balanced", 8)):
            batches = []
            self.camera.yaw = 355.0
            self.camera.inputs.clear()

            def capture():
                batches.append(sum(abs(dx) for dx in self.camera.inputs))
                # The first coarse response is 18% short. Leave the
                # physically applied displacement consistent thereafter.
                if len(batches) == 3:
                    self.camera.yaw -= 2.79
                return self.camera.heading()

            self.runtime.capture = capture
            controller = YawController(self.runtime, self.runtime, self.profile, lambda a: a,
                                       mode=mode, step_limit=lambda: 18 if len(batches) < 3 else 3.5,
                                       recheck=lambda a: a)
            result = controller.turn_by(90)
            self.assertAlmostEqual((batches[3] - batches[2]) / self.profile.negative, expected, delta=0.1)
            self.assertAlmostEqual(result.travel, 90, delta=1.0)

    def test_absolute_and_signed_relative(self):
        self.assertAlmostEqual(self.controller.turn_to(5).travel, 10, delta=0.1)
        for angle in (-180, 180, -77, 53, 1, -1, 0):
            result = self.controller.turn_by(angle)
            self.assertAlmostEqual(result.travel, angle, delta=0.1)
            self.assertLessEqual(abs(self.controller.verify(result.heading)), 0.1)

    def test_no_blind_turns(self):
        for angle in (181, float("nan")):
            with self.assertRaises(YawError):
                self.controller.turn_by(angle)
        self.runtime.capture = lambda: None
        with self.assertRaisesRegex(YawError, "heading_unavailable"):
            self.controller.turn_by(45)
        self.assertFalse(self.camera.inputs)
