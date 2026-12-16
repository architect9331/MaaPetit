from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

import numpy as np

from maapetit.agent import cast_aim_entry as entry_mod
from maapetit.agent import coastal_vision as cv_mod
from maapetit.agent import fishing_vision as fv_mod
from maapetit.agent.cast_aim_calibration import CastAimGainStore


class CastAimGainStoreTests(TestCase):
    def test_new_cache_roundtrip_and_validation(self) -> None:
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "coastal.json"
            store = CastAimGainStore("coastal", (1280, 720), path=path)
            self.assertIsNone(store.load())
            self.assertTrue(store.save((4.2, 4.4)))
            self.assertEqual(store.load(), (4.2, 4.4))
            self.assertEqual(store.load_seed().source, "cast_aim_v2")  # type: ignore[union-attr]
            path.write_text("{broken", encoding="utf-8")
            self.assertIsNone(store.load())

    def test_legacy_cache_is_read_only_seed(self) -> None:
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "coastal.json"
            store = CastAimGainStore("coastal", (1280, 720), path=path)
            legacy = SimpleNamespace(
                load=lambda: (4.0, 4.5),
            )
            with patch(
                "maapetit.agent.cast_aim_calibration.FlickCalibration",
                return_value=legacy,
            ):
                seed = store.load_seed()
            self.assertIsNotNone(seed)
            self.assertEqual((seed.x, seed.y, seed.source), (4.0, 4.5, "legacy_flick_readonly"))  # type: ignore[union-attr]
            self.assertFalse(path.exists())


class IndependentCastAimEntryTests(TestCase):
    def test_entry_uses_own_tracker_and_reaches_hit(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        target = cv_mod.FishShadow(800, 340, 400, 82, (780, 325, 40, 30), 180, False, "ai_fish")
        rings = iter([
            cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50),
            cv_mod.CastReticle("hit", 900, 340, 0.95, 0.97, 0, 195),
        ])
        logs: list[tuple[object, ...]] = []
        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture_vertical_scale=1.0,
            capture=lambda: frame,
            sleep=lambda _seconds: None,
            log=lambda *args, **kwargs: logs.append(args),
        )
        with (
            patch("maapetit.agent.navigation.controller.relative_camera", return_value=True),
            patch.object(fv_mod, "set_left_hold", return_value=True),
        ):
            result = entry_mod.aim_and_cast_reticle_v2(
                rt,
                SimpleNamespace(release=lambda: None, check=lambda: None),  # type: ignore[arg-type]
                SimpleNamespace(detect_cast_reticle=lambda *a, **kw: next(rings)),  # type: ignore[arg-type]
                SimpleNamespace(tool_tab_ready=False),  # type: ignore[arg-type]
                mode="strict",
                initial_target=target,
                ocean_side="right",
                fish_detector=lambda _: [target],
                direct_first_move=False,
                predictive_lead=False,
                verify_fish_before_release=False,
            )
        self.assertEqual(result.status, "hit_cast")

    def test_entry_matches_legacy_baseline_without_new_cache(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        target = cv_mod.FishShadow(800, 340, 400, 82, (780, 325, 40, 30), 180, False, "ai_fish")

        def run(func):
            rings = iter([
                cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50),
                cv_mod.CastReticle("hit", 900, 340, 0.95, 0.97, 0, 195),
            ])
            rt = SimpleNamespace(
                stopped=False,
                controller=object(),
                capture_vertical_scale=1.0,
                capture=lambda: frame,
                sleep=lambda _seconds: None,
                log=lambda *args, **kwargs: None,
            )
            adapter = SimpleNamespace(release=lambda: None, check=lambda: None)
            coastal = SimpleNamespace(detect_cast_reticle=lambda *a, **kw: next(rings))
            fishing = SimpleNamespace(tool_tab_ready=False)
            with (
                patch("maapetit.agent.navigation.controller.relative_camera", return_value=True) as move,
                patch.object(fv_mod, "set_left_hold", return_value=True),
            ):
                result = func(
                    rt, adapter, coastal, fishing,  # type: ignore[arg-type]
                    mode="strict",
                    initial_target=target,
                    ocean_side="right",
                    fish_detector=lambda _: [target],
                    direct_first_move=False,
                    predictive_lead=False,
                    verify_fish_before_release=False,
                    **({"tracker": cv_mod.CoastalAdaptiveTracker()} if func is cv_mod.aim_and_cast_reticle else {}),
                )
            return result.status, [(call.args[1], call.args[2]) for call in move.call_args_list]

        legacy_status, legacy_moves = run(cv_mod.aim_and_cast_reticle)
        new_status, new_moves = run(entry_mod.aim_and_cast_reticle_v2)
        self.assertEqual((legacy_status, new_status), ("hit_cast", "hit_cast"))
        self.assertEqual(new_moves, legacy_moves)
