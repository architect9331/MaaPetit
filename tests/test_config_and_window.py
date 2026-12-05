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
        for opt_name, opt_def in raw.get("option", {}).items():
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
                        default_val,
                        expected_default,
                        f"{opt_name} ({node_name}) default {default_val!r} != {expected_default!r}",
                    )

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


if __name__ == "__main__":
    unittest.main()
