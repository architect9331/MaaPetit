"""macOS bundle boundaries, dependency pins and release checksum validation."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
for extra in (ROOT / "src", ROOT / "scripts"):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))

import publish_release
import release_macos
from maapetit.agent.runtime_paths import data_directory


class TestMacPackaging(unittest.TestCase):
    def test_runtime_lock_and_requirements_match(self):
        lock = release_macos.read_lock()
        self.assertEqual(lock["python_version"], "3.12.10")
        self.assertIn("opencv-python-headless", [w["package"] for w in lock["wheels"]])
        self.assertNotIn("opencv-python", [w["package"] for w in lock["wheels"]])

    def test_bundle_and_source_data_locations(self):
        source = Path("/tmp/maapetit-source")
        fake_home = Path("/tmp/maapetit-home")
        with mock.patch.dict("os.environ", {}, clear=True), \
             mock.patch.object(Path, "home", return_value=fake_home):
            self.assertEqual(data_directory(source), source)
            app = Path("/Applications/MaaPetit.app/Contents/Resources/runtime")
            self.assertEqual(data_directory(app), fake_home / "Library/Application Support/MXU")
        with mock.patch.dict("os.environ", {"MAAPETIT_DATA_DIR": "/tmp/maapetit-data"}):
            self.assertEqual(data_directory(source), Path("/tmp/maapetit-data"))

    def test_mcp_macos_running_detection(self):
        from maapetit import mcp as mcp_server

        with mock.patch.object(
            mcp_server.subprocess, "run",
            return_value=mock.Mock(returncode=0, stdout="/Applications/MaaPetit.app/Contents/MacOS/MaaPetit\n/usr/sbin/syslogd\n"),
        ):
            self.assertTrue(mcp_server._macos_running())
        with mock.patch.object(
            mcp_server.subprocess, "run",
            return_value=mock.Mock(returncode=0, stdout="/usr/sbin/syslogd\n/bin/zsh\n"),
        ):
            self.assertFalse(mcp_server._macos_running())
        with mock.patch.object(mcp_server.subprocess, "run", side_effect=OSError("blocked")):
            self.assertTrue(mcp_server._macos_running())

    def test_notarization_rejects_invalid_status_even_when_command_succeeds(self):
        with mock.patch.object(release_macos.subprocess, "run", return_value=mock.Mock(stdout='{"status": "Invalid"}')):
            with self.assertRaises(RuntimeError):
                release_macos.notarize(Path("MaaPetit.zip"), "notary-profile")

    def test_sign_supports_fixed_self_signed_certificate_without_timestamp(self):
        with mock.patch.object(release_macos.subprocess, "run") as run:
            release_macos.sign(Path("MaaPetit.app"), "MaaPetit Release Cert", executable=True, self_signed=True)
        cmd = run.call_args.args[0]
        self.assertIn("MaaPetit Release Cert", cmd)
        self.assertIn("--entitlements", cmd)
        self.assertNotIn("--timestamp", cmd)
        self.assertNotIn("runtime", cmd)

    def test_native_release_checksums_accept_only_complete_mac_packages(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(publish_release, "ROOT", Path(folder)):
            artifacts = Path(folder)/"artifacts"
            artifacts.mkdir()
            prefix = "MaaPetit-v0.2.2"
            windows = [prefix+"-win-x86_64.zip", prefix+"-source.zip"]
            mac = [prefix+"-macos-aarch64.zip", prefix+"-macos-aarch64.dmg"]
            for name in windows+mac:
                (artifacts/name).write_bytes(name.encode())
            def write_sums(path, names):
                path.write_text("".join(f"{publish_release.digest(artifacts/n)}  {n}\n" for n in names))
            write_sums(artifacts/(prefix+"-SHA256SUMS.txt"), windows)
            mac_sums = artifacts/(prefix+"-macos-aarch64-SHA256SUMS.txt")
            write_sums(mac_sums, mac)
            self.assertEqual(len(publish_release.verify_packages("0.2.2")), 6)
            write_sums(mac_sums, mac[:1])
            with self.assertRaises(ValueError):
                publish_release.verify_packages("0.2.2")
            write_sums(mac_sums, mac)
            (artifacts/mac[1]).write_bytes(b"changed")
            with self.assertRaises(ValueError):
                publish_release.verify_packages("0.2.2")


if __name__ == "__main__":
    unittest.main()
