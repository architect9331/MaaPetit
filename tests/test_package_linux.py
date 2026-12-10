"""Offline unit tests for scripts/package_linux.py helpers."""
from __future__ import annotations

from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import package_linux  # noqa: E402
import release  # noqa: E402


class TestPackageLinuxHelpers(unittest.TestCase):
    def test_linux_maafw_archive_matches_locked_version(self) -> None:
        info = package_linux.linux_maafw_archive()
        ver = release.locked_maafw_version()
        self.assertEqual(info["name"], f"MAA-linux-x86_64-v{ver}.zip")
        self.assertIn(f"/v{ver}/MAA-linux-x86_64-v{ver}.zip", info["url"])
        self.assertEqual(len(info["sha256"]), 64)

    def test_linux_maafw_archive_rejects_unknown_version(self) -> None:
        with self.assertRaises(ValueError):
            package_linux.linux_maafw_archive("99.99.99")

    def test_extract_linux_maafw_sdk_reads_nested_bin_and_license(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sdk_zip = root / "sdk.zip"
            with zipfile.ZipFile(sdk_zip, "w") as zf:
                zf.writestr("MAA/bin/libMaaFramework.so", b"fake-so")
                zf.writestr("MAA/bin/libonnxruntime.so.1", b"fake-ort")
                zf.writestr("MAA/bin/readme.txt", b"ignored")
                zf.writestr("MAA/share/MaaAgentBinary/agent_bin", b"bin-data")
                zf.writestr("MAA/LICENSE.md", b"LGPL-3.0")

            out = root / "stage"
            package_linux.extract_linux_maafw_sdk(sdk_zip, out)

            self.assertEqual((out / "maafw/libMaaFramework.so").read_bytes(), b"fake-so")
            self.assertEqual((out / "maafw/libonnxruntime.so.1").read_bytes(), b"fake-ort")
            self.assertFalse((out / "maafw/readme.txt").exists())
            self.assertEqual((out / "maafw/MaaAgentBinary/agent_bin").read_bytes(), b"bin-data")
            self.assertEqual((out / "licenses/MaaFramework-LGPL-3.0.md").read_bytes(), b"LGPL-3.0")

    def test_collect_tar_entries_and_write_tar_gz_excludes_runtime_junk(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            stage = root / "stage"
            (stage / "agent/__pycache__").mkdir(parents=True)
            (stage / "debug").mkdir(parents=True)
            (stage / "cache").mkdir(parents=True)
            (stage / "maafw").mkdir(parents=True)

            (stage / "MaaPetit").write_bytes(b"elf")
            (stage / "MaaPetit.sh").write_text(package_linux.LAUNCHER_SCRIPT, encoding="utf-8", newline="\n")
            (stage / "interface.json").write_text('{"version": "0.2.5-beta.1"}', encoding="utf-8")
            (stage / "agent/main.py").write_text("print('ok')\n", encoding="utf-8")
            (stage / "agent/__pycache__/main.cpython-312.pyc").write_bytes(b"pyc")
            (stage / "debug/maa.log").write_text("log", encoding="utf-8")
            (stage / "cache/tmp.dat").write_text("tmp", encoding="utf-8")
            (stage / "maafw/libMaaFramework.so").write_bytes(b"so")

            entries = package_linux.collect_tar_entries(stage)
            rel_names = [p.relative_to(stage).as_posix() for p in entries]
            self.assertEqual(
                rel_names,
                ["MaaPetit", "MaaPetit.sh", "agent/main.py", "interface.json", "maafw/libMaaFramework.so"],
            )

            tar_path = root / "artifacts/MaaPetit-v0.2.5-beta.1-linux-x86_64.tar.gz"
            package_linux.write_tar_gz(tar_path, entries, stage)
            self.assertTrue(tar_path.is_file())
            with tarfile.open(tar_path, "r:gz") as tar:
                members = tar.getnames()
                self.assertEqual(sorted(members), rel_names)
                for member in tar.getmembers():
                    self.assertEqual(member.uid, 0)
                    self.assertEqual(member.gid, 0)


if __name__ == "__main__":
    unittest.main()
