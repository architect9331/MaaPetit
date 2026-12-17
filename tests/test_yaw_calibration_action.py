"""Exercise the task entry and its persistence gate with simulated device I/O."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import cv2
import numpy as np

from maapetit.agent.action import yaw_calibration as action
from tests.test_yaw_control import Camera
from maapetit.agent.navigation.yaw_profile import YawProfile, load_yaw_profile
from maapetit.paths import app_root


class YawActionTests(unittest.TestCase):
    def test_fixed_origin_tracks_both_directions_without_atlas_match(self):
        localizer = action.get_coastal_pier_localizer()
        assert localizer is not None
        with np.load(app_root() / "resource/data/coastal_pier_atlas.npz") as atlas:
            projection = atlas["h_ipm"].astype(float)
            center = tuple(map(float, atlas["p_be"].ravel()))
        rng = np.random.default_rng(414)
        frame = np.zeros((720, 1280, 3), np.uint8)
        for x, y, size in rng.integers([300, 100, 3], [970, 580, 11], size=(400, 3)):
            cv2.circle(frame, (int(x), int(y)), int(size), (190, 170, 150), -1)
        _, origin = localizer.stationary_pose(frame, None)
        self.assertIsNotNone(origin)
        for target in (4, 16, -16, 27, 0, -37, 0):
            rotation = np.vstack([cv2.getRotationMatrix2D(center, target, 1), [0, 0, 1]])
            transform = np.linalg.inv(projection) @ rotation @ projection
            current = cv2.warpPerspective(frame, transform, (1280, 720))
            pose, reference = localizer.stationary_pose(current, origin)
            self.assertIs(reference, origin)
            assert pose is not None
            self.assertAlmostEqual(pose.yaw_deg, target, delta=0.5)
            if abs(target) == 16:
                with patch.object(localizer, "_match_keyframe", return_value=None):
                    recovered, _ = localizer.stationary_pose(current, origin, wide_flow=True)
                assert recovered is not None
                self.assertEqual(recovered.keyframe, "bidirectional_flow")
                self.assertAlmostEqual(recovered.yaw_deg, target, delta=0.5)
            if target == 4:
                with patch.object(localizer, "_match_keyframe", return_value=None):
                    fallback, _ = localizer.stationary_pose(current, origin)
                assert fallback is not None
                self.assertEqual(fallback.keyframe, "bidirectional_flow")
                self.assertAlmostEqual(fallback.yaw_deg, target, delta=0.5)
                drift = action.PierPose(-12.8, 26.1, 1, 24, "live_vo", 0.93)
                with patch.object(localizer, "_match_keyframe", return_value=drift):
                    recovered, _ = localizer.stationary_pose(current, origin)
                    assert recovered is not None
                    self.assertEqual(recovered.keyframe, "bidirectional_flow")
                    self.assertAlmostEqual(recovered.yaw_deg, target, delta=0.5)
                    with patch.object(localizer, "_stationary_flow", return_value=drift):
                        rejected, _ = localizer.stationary_pose(current, origin)
                        assert rejected is not None
                        self.assertFalse(rejected.consistent_with_stationary_turn())
        self.assertIsNone(localizer.stationary_pose(np.zeros_like(frame), origin)[0])

    def test_verified_trial_is_saved_and_focus_loss_is_not(self):
        for lose_focus in (False, True):
            with self.subTest(lose_focus=lose_focus), TemporaryDirectory() as config:
                camera = Camera(polarity=-1)
                session = SimpleNamespace(generation=3)
                adapter = SimpleNamespace(foreground=lambda: session.generation == 3)

                def send(dx, dy, *, expected_generation):
                    self.assertEqual((dy, expected_generation), (0, 3))
                    if lose_focus:
                        session.generation += 1
                    return camera.send(dx)

                def pose(frame, origin):
                    heading = action.angle_delta(camera.heading(), 355)
                    measured = action.PierPose(0, 0, heading, 40, "live_vo")
                    return measured, origin or SimpleNamespace(pose=measured)

                runtime = SimpleNamespace(
                    _foreground_input=lambda: adapter,
                    _foreground_guard=lambda **_: None,
                    stopped=False,
                    capture=lambda: object(),
                    sleep=lambda _: None,
                    relative_camera=send,
                    log=lambda _, **kwargs: None,
                )
                localizer = SimpleNamespace(
                    stationary_pose=pose,
                    stationary_reference=lambda frame, pose: SimpleNamespace(pose=pose),
                )
                with (
                    patch.object(action, "Runtime", return_value=runtime),
                    patch.object(action, "_lock_top_down"),
                    patch.object(action, "get_coastal_pier_localizer", return_value=localizer),
                    patch.object(action, "active_session", return_value=session),
                    patch("maapetit.agent.navigation.yaw_profile.app_root", return_value=Path(config)),
                ):
                    succeeded = action.YawCalibrationAction.run.__wrapped__(object(), None, None)
                    if succeeded:
                        self.assertEqual(load_yaw_profile().rate(-1), 8)
                files = list(Path(config).rglob("*.json"))
                self.assertEqual(succeeded, not lose_focus)
                if lose_focus:
                    self.assertEqual(len(camera.inputs), 1)
                    self.assertEqual(files, [])
                else:
                    self.assertEqual(len(files), 1)
                    report = json.loads(files[0].read_text(encoding="utf-8"))
                    self.assertEqual(report["polarity"], -1)
                    self.assertEqual(len(report["validation_errors"]), 4)
                    self.assertIsNone(report["failure"])


class GroundTurnTests(unittest.TestCase):
    def test_flow_reduces_next_batch_and_good_matches_restore_speed(self):
        poses = [
            action.PierPose(0, 0, 0, 55, "live_vo"),
            action.PierPose(0, 0, 3, 60, "bidirectional_flow"),
            action.PierPose(0, 0, 6, 30, "live_vo"),
            action.PierPose(0, 0, 12, 55, "live_vo"),
        ]
        sensor = action.GroundHeading(refresh_deg=2)
        localizer = action.get_coastal_pier_localizer()
        assert localizer is not None
        pairs = [(pose, SimpleNamespace(pose=pose)) for pose in poses]
        with patch.object(localizer, "stationary_pose", side_effect=pairs):
            for limit in (9.5, 3.5, 6.5, 9.5):
                sensor(np.zeros((10, 10, 3), dtype=np.uint8))
                self.assertEqual(sensor.step_limit(), limit)
        self.assertIn("flow=1", sensor.diagnostics())

    def test_no_line_or_map_required(self):
        with np.load(app_root() / "resource/data/coastal_pier_atlas.npz") as atlas:
            projection = atlas["h_ipm"].astype(float)
            center = tuple(map(float, atlas["p_be"].ravel()))
        rng = np.random.default_rng(414)
        ground = np.zeros((720, 1280, 3), np.uint8)
        for x, y, size in rng.integers([200, 100, 3], [1070, 620, 11], size=(650, 3)):
            cv2.circle(ground, (int(x), int(y)), int(size), (190, 170, 150), -1)
        profile = YawProfile("test", 1, 18, 18, 64)
        for degrees in (30, -45, 90):
            camera = Camera(cost=18)

            def capture():
                rotation = np.vstack([cv2.getRotationMatrix2D(center, camera.yaw - 355, 1), [0, 0, 1]])
                transform = np.linalg.inv(projection) @ rotation @ projection
                return cv2.warpPerspective(ground, transform, (1280, 720))

            def send(dx, dy, **kwargs):
                self.assertEqual(dy, 0)
                return camera.send(dx)

            logs = []
            runtime = SimpleNamespace(
                stopped=False, _foreground_input=lambda: SimpleNamespace(foreground=lambda: True),
                _foreground_guard=lambda **_: None, capture=capture, relative_camera=send,
                sleep=lambda _: None, log=lambda message, **kwargs: logs.append(message),
            )
            argv = SimpleNamespace(custom_action_param={"degrees": str(degrees)})
            with patch.object(action, "Runtime", return_value=runtime), patch(
                "maapetit.agent.action.yaw_calibration.load_yaw_profile", return_value=profile
            ):
                ok = action.StationaryTurnAction.run.__wrapped__(action.StationaryTurnAction(), None, argv)
            self.assertTrue(ok, logs)
            self.assertAlmostEqual(camera.yaw - 355, degrees, delta=2.5)


class StationaryComparisonTests(unittest.TestCase):
    def test_run_order_and_fail_fast(self):
        runtime = SimpleNamespace(stopped=False, _foreground_guard=lambda **_: None,
                                  _foreground_input=lambda: SimpleNamespace(foreground=lambda: True),
                                  log=lambda *args, **kw: None)
        first = [("R10", -90), ("R9", -90), ("R10", 90), ("R9", 90), ("R10", -90), ("R9", -90)]
        expected = [(version, signed) for revision, angle in first
                    for version in (revision, "R9" if revision == "R10" else "R10")
                    for signed in (angle, -angle)]
        entry = action.StationaryTurnCompareAction()
        profile = YawProfile("test", 1, 18, 19, 64)
        for total in (24, 7):
            with patch.object(action, "load_yaw_profile", return_value=profile) as load, patch.object(
                action, "Runtime", return_value=runtime
            ), patch.object(
                action, "_run_stationary_turn", side_effect=[True] * (total - 1) + [total == 24]
            ) as execute:
                ok = entry.run.__wrapped__(entry, None, None)
            self.assertEqual(ok, total == 24)
            load.assert_called_once_with()
            self.assertEqual([call.args[1:3] for call in execute.call_args_list], expected[:total])
            self.assertTrue(all(call.args[3] is profile for call in execute.call_args_list))


class PitchLimitTests(unittest.TestCase):
    def test_checks_stop_and_requires_a_visible_lift(self):
        image = np.random.default_rng(17).integers(0, 256, (240, 320, 3), dtype=np.uint8)
        for blocked in (False, True):
            pitch = 0

            def send(dx, dy, *, expected_generation):
                nonlocal pitch
                self.assertEqual((dx, expected_generation), (0, 3))
                if not blocked:
                    pitch = max(-3, min(0, pitch + dy // 200))
                return True

            runtime = SimpleNamespace(relative_camera=send, sleep=lambda _: None,
                                      capture=lambda: np.roll(image, pitch * 20, axis=0))
            if blocked:
                with self.assertRaisesRegex(action.YawError, "pitch_limit_unconfirmed"):
                    action._lock_top_down(runtime, lambda: None, 3)
            else:
                action._lock_top_down(runtime, lambda: None, 3)
                self.assertEqual(pitch, 0)
