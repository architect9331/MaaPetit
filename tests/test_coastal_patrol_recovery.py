"""Offline checks for the coastal patrol movement and fish confirmation sequence."""
from contextlib import ExitStack, nullcontext
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from tests._support import ensure_runtime_stubs

ensure_runtime_stubs()
from action import coastal_fishing as coastal
from coastal_vision import CoastlineState, FishShadow
from task_control import TaskStopped


def fish(x, y):
    return FishShadow(x, y, 100, 25, (x - 5, y - 5, 10, 10), 140)


class TestCoastalPatrolRecovery(unittest.TestCase):
    def setUp(self):
        patches = ExitStack()
        self.addCleanup(patches.close)
        self.events = []
        self.adapter = Mock(bindings={"forward": "W", "backward": "S", "left": "A", "right": "D"}, generation=0)
        self.adapter._down.side_effect = lambda key: self.events.append(("down", key))
        self.adapter._up.side_effect = lambda key: self.events.append(("up", key))
        self.adapter.release.side_effect = lambda: self.events.append(("release",))
        self.runtime = Mock(stopped=False)
        self.runtime._foreground_input.return_value = self.adapter
        self.runtime.capture.return_value = object()
        self.runtime.find_text.return_value = None
        self.action = coastal.CoastalFishingAction()
        self.context = Mock()
        coast = CoastlineState("left", 0.30, 500, 500, 0, 10, 10, True)

        for name, value in {
            "Runtime": self.runtime,
            "FishingVision": SimpleNamespace(bite_ready=True, tool_tab_ready=True),
            "CoastalVision": SimpleNamespace(reticle_ready=True),
            "DialogueDetector": Mock(**{"detect.return_value": None}),
            "FoodVision": Mock(),
            "CoastalSampleCollector": Mock(),
            "ensure_fishing_rod_equipped": True,
            "segment_open_ocean": object(),
            "detect_ocean_side": "left",
            "is_idle_hud": True,
            "segment_coastal_scene": (object(), object()),
            "analyze_coastline": coast,
            "analyze_pier_obstacle": SimpleNamespace(detected=False),
        }.items():
            patches.enter_context(patch.object(coastal, name, return_value=value))
        patches.enter_context(patch.object(coastal.task_time, "monotonic", return_value=100))
        patches.enter_context(patch("registration.task_session", return_value=nullcontext()))
        patches.enter_context(patch("registration.traceback.print_exc"))
        patches.enter_context(patch("telemetry.record_task_metrics"))
        patches.enter_context(patch.object(self.action, "_pitch_to_top_down"))
        patches.enter_context(patch.object(self.action, "_ensure_stamina", return_value=(True, 0, None)))
        self.verify = patches.enter_context(patch.object(self.action, "_verify_fish_multi_angle"))
        self.verify.side_effect = self.stop_at_verify
        self.detect = patches.enter_context(patch.object(coastal, "detect_fish_shadows"))

    def stop_at_verify(self, *args, **kwargs):
        self.runtime.stopped = True
        return None, 0

    def run_patrol(self):
        return self.action.run(self.context, SimpleNamespace(node_name="CoastalTest", custom_action_param="{}"))

    def test_stays_still_during_gap_then_turns_once(self):
        rear = fish(570, 500)
        self.detect.side_effect = [[], [rear], [], [rear], [rear]]
        self.assertFalse(self.run_patrol())
        self.verify.assert_called_once()
        self.assertEqual(self.events, [
            ("down", "W"), ("up", "W"), ("down", "S"), ("down", "A"),
            ("up", "A"), ("up", "S"), ("release",),
        ])

    def test_front_fish_needs_no_movement_pulse(self):
        front = fish(660, 300)
        self.detect.side_effect = [[front], [front]]
        self.assertFalse(self.run_patrol())
        self.verify.assert_called_once()
        self.assertEqual(self.events, [("release",)])

    def test_two_missed_frames_resume_walking_without_guessing_direction(self):
        rear = fish(570, 500)
        self.detect.side_effect = [[], [rear], [], []]
        frame = self.runtime.capture.return_value
        self.runtime.capture.side_effect = [frame] * 5 + [TaskStopped("已停止")]
        self.assertFalse(self.run_patrol())
        self.verify.assert_not_called()
        self.assertEqual(self.events, [
            ("down", "W"), ("up", "W"), ("down", "W"), ("up", "W"), ("release",),
        ])

    def test_verify_failure_retries_without_walking_or_second_step(self):
        rear = fish(570, 500)
        self.detect.side_effect = [[rear], [rear], [rear], [rear], [rear]]
        self.verify.side_effect = [(None, 0), TaskStopped("已停止")]
        self.assertFalse(self.run_patrol())
        self.assertEqual(self.verify.call_count, 2)
        self.assertEqual(self.events, [
            ("down", "S"), ("down", "A"), ("up", "A"), ("up", "S"), ("release",),
        ])

    def test_lost_fish_after_step_does_not_start_verification(self):
        rear = fish(710, 500)
        self.detect.side_effect = [[rear], [rear], []]
        frame = self.runtime.capture.return_value
        self.runtime.capture.side_effect = [frame] * 4 + [TaskStopped("已停止")]
        self.assertFalse(self.run_patrol())
        self.verify.assert_not_called()
        self.assertEqual(self.events, [
            ("down", "S"), ("down", "D"), ("up", "D"), ("up", "S"), ("release",),
        ])

    def test_move_failure_releases_input_and_reports_failure(self):
        rear = fish(640, 500)
        self.detect.side_effect = [[rear], [rear]]
        self.adapter.wait.side_effect = RuntimeError("移动输入测试故障")
        self.assertFalse(self.run_patrol())
        self.verify.assert_not_called()
        self.assertEqual(self.events, [("down", "S"), ("up", "S"), ("release",)])
        self.assertIn("移动输入测试故障", str(self.context.run_task.call_args))
