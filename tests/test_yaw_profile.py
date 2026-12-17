"""Verify the publication boundary shared by independent task processes."""

import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from maapetit.agent.navigation import yaw_profile


def _report(positive=18):
    return {"schema": 2, "reference": "segmented_session_bev", "polarity": -1,
            "units_per_degree": {"1": positive, "-1": 20}, "max_calibrated_dx": 64,
            "failure": None, "validation_errors": [0, 1, -1, 0], "repeatability_error": 0.08}


class YawProfileTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.directory = self.root / "config" / "yaw-calibration"
        self.directory.mkdir(parents=True)
        root_override = patch.object(yaw_profile, "app_root", return_value=self.root)
        root_override.start()
        self.addCleanup(root_override.stop)

    def _publish(self, report, guard=lambda: None):
        return yaw_profile.publish_yaw_profile(report, max_dx=64, min_inliers=30, check_active=guard)

    def test_loads_legacy_in_place_and_reuses_parsed_snapshot(self):
        legacy = self.directory / "old.json"
        legacy.write_text(json.dumps(_report()), encoding="utf-8")
        newer = self.directory / "invalid.json"
        newer.write_text("{}", encoding="utf-8")
        os.utime(legacy, (10, 10))
        os.utime(newer, (20, 20))
        first = yaw_profile.load_yaw_profile()
        self.assertEqual(first.name, legacy.name)
        self.assertIs(yaw_profile.load_yaw_profile(), first)
        self.assertFalse((self.directory / "active.json").exists())
        newer.unlink()
        legacy.unlink()
        with self.assertRaises(yaw_profile.YawError):
            yaw_profile.load_yaw_profile()

    def test_publication_refreshes_next_task_and_failure_keeps_previous_snapshot(self):
        self._publish(_report())
        first = yaw_profile.load_yaw_profile()
        self.assertIs(yaw_profile.load_yaw_profile(), first)
        self._publish(_report(24))
        second = yaw_profile.load_yaw_profile()
        self.assertEqual((first.rate(-1), second.rate(-1), second.rate(1)), (18, 24, 20))
        with self.assertRaises(ValueError):
            self._publish({**_report(), "failure": "poor_repeatability"})

        def abort():
            self.assertIs(yaw_profile.load_yaw_profile(), second)
            raise InterruptedError

        with self.assertRaises(InterruptedError):
            self._publish(_report(), abort)
        self.assertIs(yaw_profile.load_yaw_profile(), second)
        self.assertEqual([path.name for path in self.directory.iterdir()], ["active.json"])

    def test_running_agent_observes_other_process_and_restart_loads_record(self):
        self._publish(_report())
        self.assertEqual(yaw_profile.load_yaw_profile().rate(-1), 18)
        env = {**os.environ, "MAAPETIT_ROOT": str(self.root)}

        def run_agent(command):
            return subprocess.check_output(
                [sys.executable, "-c", "from maapetit.agent.navigation.yaw_profile import "
                 "load_yaw_profile, publish_yaw_profile; " + command],
                env=env, text=True,
            ).strip()

        run_agent(f"publish_yaw_profile({_report(24)!r}, max_dx=64, min_inliers=30, check_active=lambda: None)")
        self.assertEqual(yaw_profile.load_yaw_profile().rate(-1), 24)
        self.assertEqual(run_agent("print(load_yaw_profile().rate(-1))"), "24.0")
