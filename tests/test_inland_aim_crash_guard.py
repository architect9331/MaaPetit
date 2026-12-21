"""Regression guards for the direct-flick confidence crash and session endings.

Live 2026-12-22: continuous reticle-gain learning grew ``_reticle_samples`` past
2 after several successful updates. A large diagonal direct flick then indexed
``(4, 7, 10)[confidence]`` with confidence > 2 and aborted the whole inland
session with ``IndexError: tuple index out of range``.  The session ``finally``
block also reported such a crash as a normal ``completed`` ending.
"""
from __future__ import annotations

import unittest

from maapetit.agent import cast_aim_entry as entry_mod
from maapetit.agent import coastal_vision as cv_mod
from maapetit.agent.action import inland_lake_fishing as ilf
from maapetit.agent.task_control import TaskStopped


class DirectConfidenceBudgetTests(unittest.TestCase):
    def test_samples_above_two_stay_on_the_three_level_scale(self) -> None:
        cases = (
            ((3, 3), 2, 10),
            ((4, 1), 1, 7),
            ((1, 4), 1, 7),
            ((100, 100), 2, 10),
            ((1_000_000, 1_000_000), 2, 10),
        )
        for samples, confidence, budget in cases:
            tracker = cv_mod.CoastalAdaptiveTracker()
            tracker._reticle_samples = samples
            self.assertEqual(tracker.direct_confidence(250.0, -200.0), confidence)
            self.assertEqual(tracker.direct_budget(250.0, -200.0), budget)
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker._reticle_samples = (100, 100)
        self.assertEqual(tracker.direct_fraction(250.0, -200.0), 1.0)

    def test_original_zero_one_two_behavior_is_preserved(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        for samples, expected in (((0, 0), 0), ((1, 1), 1), ((2, 2), 2), ((2, 0), 0), ((0, 2), 0)):
            tracker._reticle_samples = samples
            self.assertEqual(tracker.direct_confidence(250.0, -200.0), expected)
        tracker._reticle_samples = (0, 0)
        self.assertEqual(tracker.direct_budget(250.0, -200.0), 4)
        tracker._reticle_samples = (1, 1)
        self.assertEqual(tracker.direct_budget(250.0, -200.0), 7)

    def test_insignificant_minor_axis_still_counts_as_ready(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker._reticle_samples = (100, 0)
        self.assertEqual(tracker.direct_confidence(250.0, 2.0), 2)
        self.assertEqual(tracker.direct_budget(250.0, 2.0), 10)
        tracker._reticle_samples = (0, 100)
        self.assertEqual(tracker.direct_confidence(250.0, 2.0), 0)
        tracker._reticle_samples = (100, 0)
        self.assertEqual(tracker.direct_confidence(2.0, -200.0), 0)

    def test_both_servo_implementations_accept_large_diagonal_direct_moves(self) -> None:
        ret = cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50)
        for servo_factory in (
            lambda tracker: entry_mod._CastAimReticleServo(tracker, 1.0),
            lambda tracker: cv_mod._ReticleServo(tracker, 1.0),
        ):
            tracker = cv_mod.CoastalAdaptiveTracker()
            tracker.record_reticle_gain(4.0, 4.0)
            tracker._reticle_samples = (100, 100)
            servo = servo_factory(tracker)
            move = servo.approach_move(ret, 750.0, 140.0, 320.0, direct=True)
            self.assertIsInstance(move, tuple)
            self.assertEqual(len(move), 2)
            self.assertTrue(all(isinstance(value, int) for value in move))


class InlandSessionEndingTests(unittest.TestCase):
    def test_active_exception_is_marked_as_crash(self) -> None:
        ending, code, stop = ilf._inland_session_ending(
            runtime_stopped=False,
            bank_failed=False,
            telemetry_stop_reason="",
            stop_reason="",
            exception=IndexError("tuple index out of range"),
        )
        self.assertEqual(ending, "因程序异常中断")
        self.assertEqual(code, "exception")
        self.assertEqual(stop, "程序异常：IndexError: tuple index out of range")

    def test_existing_stop_reason_wins_when_present(self) -> None:
        _, code, stop = ilf._inland_session_ending(
            runtime_stopped=False,
            bank_failed=False,
            telemetry_stop_reason="",
            stop_reason="连续 5 分钟未有鱼获",
            exception=RuntimeError("boom"),
        )
        self.assertEqual(code, "exception")
        self.assertEqual(stop, "连续 5 分钟未有鱼获")

    def test_user_stop_is_not_a_crash(self) -> None:
        ending, code, stop = ilf._inland_session_ending(
            runtime_stopped=True,
            bank_failed=False,
            telemetry_stop_reason="",
            stop_reason="手动停止",
            exception=TaskStopped("stopped"),
        )
        self.assertEqual((ending, code, stop), ("已停止", "stopped", "手动停止"))

    def test_normal_and_failed_endings_are_unchanged(self) -> None:
        self.assertEqual(
            ilf._inland_session_ending(
                runtime_stopped=False,
                bank_failed=False,
                telemetry_stop_reason="",
                stop_reason="",
                exception=None,
            ),
            ("已完成", "completed", "completed"),
        )
        self.assertEqual(
            ilf._inland_session_ending(
                runtime_stopped=False,
                bank_failed=False,
                telemetry_stop_reason="no_catch_reached",
                stop_reason="连续 5 分钟未有鱼获",
                exception=None,
            ),
            ("已完成", "failed", "连续 5 分钟未有鱼获"),
        )
        self.assertEqual(
            ilf._inland_session_ending(
                runtime_stopped=False,
                bank_failed=True,
                telemetry_stop_reason="bank_lost",
                stop_reason="丢失内岸",
                exception=None,
            ),
            ("已停止", "failed", "丢失内岸"),
        )


if __name__ == "__main__":
    unittest.main()
