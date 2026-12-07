"""Offline checks for interface JSON wiring, key defaults, and window title consistency."""
from __future__ import annotations

import json
import re
import unittest

try:
    from tests._support import ROOT, ensure_paths
except ImportError:
    from _support import ROOT, ensure_paths

ensure_paths()
import game_keys
import publish_release
import start_game


class TestConfigAndWindowConsistency(unittest.TestCase):
    def test_interface_imports_and_presets_valid(self) -> None:
        interface = json.loads((ROOT / "interface.json").read_text(encoding="utf-8"))
        all_tasks: set[str] = set()
        all_options: set[str] = set()
        presets: list[dict] = []

        for rel in interface.get("import", []):
            path = ROOT / rel
            self.assertTrue(path.is_file(), f"missing import {rel}")
            data = json.loads(path.read_text(encoding="utf-8"))
            for task in data.get("task", []):
                all_tasks.add(task["name"])
            all_options.update(data.get("option", {}).keys())
            presets.extend(data.get("preset", []))

        self.assertIn("fishing_spot", all_tasks)
        self.assertIn("fishing_coastal", all_tasks)
        self.assertIn("Fishing_TargetQuality", all_options)
        self.assertIn("CoastalFishing_TargetQuality", all_options)

        for preset in presets:
            for item in preset.get("task", []):
                self.assertIn(
                    item["name"],
                    all_tasks,
                    f"preset {preset['name']!r} references unknown task {item['name']!r}",
                )

    def test_game_keys_option_defaults_match_agent_defaults(self) -> None:
        raw = json.loads((ROOT / "options" / "GameKeys.json").read_text(encoding="utf-8"))
        node_to_key = {node: key for key, node in game_keys.NODE_ALIASES.items()}
        checked = 0
        for opt_name, opt_def in raw.get("option", {}).items():
            opt_type = opt_def.get("type", "select")
            if opt_type == "select":
                default_case = opt_def.get("default_case")
                cases = opt_def.get("cases", [])
                matched_cases = [c for c in cases if c.get("name") == default_case]
                if not matched_cases:
                    if opt_name.startswith("GameKey_"):
                        self.fail(f"{opt_name} default_case {default_case!r} missing from cases")
                    continue
                override = matched_cases[0].get("pipeline_override", {})
                for node_name, node_cfg in override.items():
                    semantic = node_to_key.get(node_name)
                    if semantic and semantic in game_keys.DEFAULTS:
                        action_param = (node_cfg or {}).get("custom_action_param", {})
                        default_val = action_param.get("key", action_param.get("value"))
                        expected_default = game_keys.DEFAULTS[semantic][0]
                        self.assertIsNotNone(
                            default_val,
                            f"{opt_name} ({node_name}) missing default key value",
                        )
                        self.assertEqual(
                            game_keys.parse_key(default_val),
                            game_keys.parse_key(expected_default),
                            f"{opt_name} ({node_name}) default {default_val!r} != {expected_default!r}",
                        )
                        checked += 1
            else:
                override = opt_def.get("pipeline_override", {})
                inputs = opt_def.get("inputs", [])
                if not inputs:
                    continue
                default_val = inputs[0].get("default")
                for node_name in override:
                    semantic = node_to_key.get(node_name)
                    if semantic and semantic in game_keys.DEFAULTS:
                        expected_default = game_keys.DEFAULTS[semantic][0]
                        self.assertEqual(
                            game_keys.parse_key(default_val),
                            game_keys.parse_key(expected_default),
                            f"{opt_name} ({node_name}) default {default_val!r} != {expected_default!r}",
                        )
                        checked += 1
        self.assertGreater(checked, 0, "expected at least one GameKey_* option default to be verified")

    def test_window_title_regex_consistent_across_repo(self) -> None:
        interface = json.loads((ROOT / "interface.json").read_text(encoding="utf-8"))
        iface_re = re.compile(interface["controller"][0]["win32"]["window_regex"])

        close_src = (ROOT / "agent" / "action" / "close_game.py").read_text(encoding="utf-8")
        close_match = re.search(r'TITLE_PATTERN\s*=\s*re\.compile\(r"([^"]+)"\)', close_src)
        self.assertIsNotNone(close_match)
        close_re = re.compile(close_match.group(1))

        ctrl_src = (ROOT / "agent" / "navigation" / "controller.py").read_text(encoding="utf-8")
        ctrl_match = re.search(r're\.fullmatch\(r"([^"]+)",\s*title\.value\)', ctrl_src)
        self.assertIsNotNone(ctrl_match)
        ctrl_re = re.compile(ctrl_match.group(1))

        good_titles = [
            "PetitPlanet",
            "Petit Planet",
            "  PetitPlanet  ",
            "Petit   Planet",
            "星布谷地",
            " 星布谷地 ",
        ]
        bad_titles = [
            "",
            "MaaPetit",
            "PetitPlanet Launcher",
            "Petit Planet - Wiki",
            "星布谷地助手",
            "Notepad",
        ]

        patterns = {
            "interface.json": iface_re,
            "start_game.py": start_game.GAME_TITLE_PATTERN,
            "close_game.py": close_re,
            "controller.py": ctrl_re,
        }
        for name, pattern in patterns.items():
            for title in good_titles:
                self.assertIsNotNone(pattern.fullmatch(title), f"{name} rejected valid title {title!r}")
            for title in bad_titles:
                self.assertIsNone(pattern.fullmatch(title), f"{name} accepted invalid title {title!r}")

    def test_win32_screencap_fallbacks_include_print_window(self) -> None:
        interface = json.loads((ROOT / "interface.json").read_text(encoding="utf-8"))
        win32 = interface["controller"][0]["win32"]
        self.assertEqual(win32["screencap"], "FramePool")
        fallbacks = win32.get("screencap_fallbacks", [])
        self.assertIn("DXGI_DesktopDup_Window", fallbacks)
        self.assertIn("ScreenDC", fallbacks)
        self.assertIn("PrintWindow", fallbacks)

    def test_changelog_sections_parseable(self) -> None:
        content = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8-sig")
        matches = list(publish_release.SECTION_RE.finditer(content))
        self.assertGreaterEqual(len(matches), 1)
        self.assertTrue(publish_release.has_notes(matches[0][3]))

    def test_release_notes_prepend_full_package_download_guidance(self) -> None:
        import os

        prev_repo = os.environ.get("GITHUB_REPOSITORY")
        os.environ["GITHUB_REPOSITORY"] = "architect9331/MaaPetit"
        try:
            notes = publish_release.release_notes("0.1.11", "v0.1.11", "deadbeef")
        finally:
            if prev_repo is None:
                os.environ.pop("GITHUB_REPOSITORY", None)
            else:
                os.environ["GITHUB_REPOSITORY"] = prev_repo
        self.assertIn("MaaPetit-v0.1.11-win-x86_64.zip", notes)
        self.assertIn(".patch.zip", notes)

    def test_tauri_startup_avoids_local_appdata_dependencies(self) -> None:
        import tomllib

        cargo_toml = tomllib.loads(
            (ROOT / "client" / "src-tauri" / "Cargo.toml").read_text(encoding="utf-8")
        )
        http_dep = cargo_toml["dependencies"]["tauri-plugin-http"]
        self.assertIsInstance(http_dep, dict)
        self.assertIs(http_dep.get("default-features"), False)
        self.assertNotIn("cookies", http_dep.get("features", []))

        tauri_conf = json.loads(
            (ROOT / "client" / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8")
        )
        main_windows = [
            w for w in tauri_conf.get("app", {}).get("windows", []) if w.get("label") == "main"
        ]
        self.assertEqual(len(main_windows), 1)
        self.assertIs(main_windows[0].get("create"), False)

    def test_incremental_baselines_support_prerelease_semver_ordering(self) -> None:
        import incremental

        ordered = ["0.1.16", "0.1.17-beta.1", "0.1.17-beta.2", "0.1.17-beta.10", "0.1.17"]
        keys = [incremental.parse_semver_key(v) for v in ordered]
        self.assertTrue(all(k is not None for k in keys))
        self.assertEqual(keys, sorted(keys))
        self.assertIsNone(incremental.parse_semver_key("not-a-version"))

        h_a = "a" * 64
        h_b = "b" * 64
        snap = incremental.validate_snapshot(
            {"version": "0.1.17-beta.1", "files": {"interface.json": h_a, "MaaPetit.exe": h_b}}
        )
        self.assertEqual(snap["version"], "0.1.17-beta.1")


if __name__ == "__main__":
    unittest.main()
