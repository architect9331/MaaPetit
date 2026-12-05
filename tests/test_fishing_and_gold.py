"""Offline regression tests for fishing harvest OCR parsing, rod equip keys, and gold filtering."""
from __future__ import annotations

from collections import Counter
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np

try:
    from tests._support import ensure_runtime_stubs
except ImportError:
    from _support import ensure_runtime_stubs

ensure_runtime_stubs()
from action import coastal_fishing as cf_mod  # noqa: E402
import coastal_vision as cv_mod  # noqa: E402
from coastal_vision import (  # noqa: E402
    CastReticle,
    FishShadow,
    normalize_fish_target_quality,
    select_fish_shadows,
)
import fishing_vision as fv_mod  # noqa: E402
from game_keys import Binding  # noqa: E402


def _fish(cx: float, cy: float, *, dist: float, is_gold: bool = False) -> FishShadow:
    return FishShadow(
        cx=cx,
        cy=cy,
        area_px=300,
        peak_contrast=40.0,
        box=(int(cx) - 15, int(cy) - 15, 30, 30),
        dist_to_player=dist,
        is_gold=is_gold,
    )


class _FakeJob:
    def __init__(self, ok: bool = True):
        self.succeeded = ok

    def wait(self):
        return self


class _FakeController:
    def __init__(self):
        self.downs: list[int] = []
        self.clicks: list[int] = []

    def post_key_down(self, vk: int):
        self.downs.append(vk)
        return _FakeJob(True)

    def post_click_key(self, vk: int):
        self.clicks.append(vk)
        return _FakeJob(True)

    def post_move(self, x: int, y: int):
        return _FakeJob(True)


class _FakeAdapter:
    def __init__(self, controller: _FakeController):
        self.controller = controller
        self.held: set[int] = set()
        self.released: list[int] = []

    def check(self):
        pass

    def release(self):
        pass

    def release_key(self, vk: int):
        self.held.discard(vk)
        self.released.append(vk)


class TestFishingHarvestAndRodEquip(unittest.TestCase):
    def test_extract_catch_name_and_summary(self) -> None:
        self.assertEqual(fv_mod.extract_catch_name(["花鳉 ×1"]), "花鳉")
        self.assertEqual(fv_mod.extract_catch_name(["钓到了「红鲤鱼」！"], dialogue_only=True), "红鲤鱼")
        self.assertIsNone(fv_mod.extract_catch_name(["哇好大一条！"], dialogue_only=True))
        self.assertIsNone(fv_mod.extract_catch_name(["点击屏幕继续", "新纪录 28.5厘米"]))

        summary = fv_mod.format_harvest_summary(Counter({"花鳉": 3, "青鱼": 1}), total_catches=5)
        self.assertEqual(summary, "花鳉 ×3、青鱼 ×1（未识别名称 ×1）")

    def test_resolve_tool_ring_vk(self) -> None:
        self.assertEqual(fv_mod._resolve_tool_ring_vk(SimpleNamespace()), fv_mod.VK_TAB)
        self.assertEqual(
            fv_mod._resolve_tool_ring_vk(SimpleNamespace(game_keys=SimpleNamespace(get=lambda _: Binding("key", ord("Q"))))),
            ord("Q"),
        )
        # Non-keyboard or invalid codes must fall back cleanly to VK_TAB.
        self.assertEqual(
            fv_mod._resolve_tool_ring_vk(SimpleNamespace(game_keys=SimpleNamespace(get=lambda _: Binding("mouse", 3)))),
            fv_mod.VK_TAB,
        )
        self.assertEqual(
            fv_mod._resolve_tool_ring_vk(SimpleNamespace(game_keys=SimpleNamespace(get=lambda _: Binding("key", 0)))),
            fv_mod.VK_TAB,
        )

    def test_ensure_fishing_rod_equipped_uses_configured_key(self) -> None:
        custom_vk = ord("Q")
        ctrl = _FakeController()
        adapter = _FakeAdapter(ctrl)
        badge_hits = iter([True, True, True])

        class _FakeRuntime:
            stopped = False
            controller = ctrl
            game_keys = SimpleNamespace(get=lambda name: Binding("key", custom_vk))

            def capture(self):
                return np.zeros((720, 1280, 3), dtype=np.uint8)

            def sleep(self, _seconds):
                pass

            def find_text(self, texts, roi=None, frame=None):
                if "工具焕新" in texts:
                    return SimpleNamespace(text="工具焕新") if next(badge_hits, False) else None
                return None

            def click(self, x, y, post_delay=0.0):
                return True

            def log(self, msg, **kw):
                pass

        checks = iter([False, True])
        vision = SimpleNamespace(
            rod_action_ready=True,
            is_fishing_rod_equipped=lambda _frame: next(checks, True),
            find_wheel_rod_slot=lambda _frame: (642, 206),
            is_wheel_slot_highlighted=lambda _frame, _xy: True,
        )

        with patch("navigation.controller.relative_camera", return_value=True):
            ok = fv_mod.ensure_fishing_rod_equipped(_FakeRuntime(), adapter, vision)
        self.assertTrue(ok)
        self.assertEqual(ctrl.downs, [custom_vk])
        self.assertEqual(adapter.released, [custom_vk])
        self.assertEqual(ctrl.clicks, [custom_vk])
        self.assertNotIn(fv_mod.VK_TAB, ctrl.downs)
        self.assertFalse(adapter.held)


class TestGoldFishTargetFiltering(unittest.TestCase):
    def test_normalize_and_select_fish_shadows(self) -> None:
        self.assertEqual(normalize_fish_target_quality(None), "all")
        self.assertEqual(normalize_fish_target_quality("invalid"), "all")
        self.assertEqual(normalize_fish_target_quality(" GOLD_ONLY "), "gold_only")
        self.assertEqual(normalize_fish_target_quality("gold_priority"), "gold_priority")

        n1 = _fish(400, 300, dist=120, is_gold=False)
        g1 = _fish(350, 280, dist=200, is_gold=True)
        n2 = _fish(420, 320, dist=240, is_gold=False)
        g2 = _fish(300, 260, dist=290, is_gold=True)
        mixed = [n1, g1, n2, g2]

        self.assertEqual(select_fish_shadows(mixed, "all"), [n1, g1, n2, g2])
        self.assertEqual(select_fish_shadows(mixed, "gold_priority"), [g1, g2, n1, n2])
        self.assertEqual(select_fish_shadows(mixed, "gold_only"), [g1, g2])
        self.assertEqual(select_fish_shadows([n1, n2], "gold_only"), [])

    def test_verify_fish_multi_angle_respects_target_quality(self) -> None:
        action = cf_mod.CoastalFishingAction()
        n1 = _fish(420, 300, dist=140, is_gold=False)
        g1 = _fish(360, 290, dist=230, is_gold=True)
        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            sleep=lambda _s: None,
            capture=lambda: np.zeros((720, 1280, 3), dtype=np.uint8),
        )
        adapter = SimpleNamespace(check=lambda: None)

        moves: list[tuple[int, int]] = []
        with patch.object(cf_mod, "relative_camera", side_effect=lambda _c, dx, dy: (moves.append((dx, dy)), True)[1]):
            # gold_only: frame1 has gold, both frame2 & transient retry frame2b only have ordinary fish -> reject & restore yaw.
            with patch.object(cf_mod, "detect_fish_shadows", side_effect=[[g1], [n1], [n1]]):
                fish, yaw = action._verify_fish_multi_angle(rt, adapter, "left", target_quality="gold_only")
            self.assertIsNone(fish)
            self.assertEqual(yaw, 0)
            self.assertEqual(moves, [(-65, 0), (65, 0)])

            # Transient surf-shimmer retry: frame2 misses once, frame2b recovers -> confirms without restoring yaw.
            moves.clear()
            with patch.object(cf_mod, "detect_fish_shadows", side_effect=[[g1], [], [g1]]):
                fish, yaw = action._verify_fish_multi_angle(rt, adapter, "left", target_quality="gold_only")
            self.assertIsNotNone(fish)
            self.assertTrue(fish.is_gold)
            self.assertEqual(yaw, -65)
            self.assertEqual(moves, [(-65, 0)])

            moves.clear()
            with patch.object(cf_mod, "detect_fish_shadows", side_effect=[[n1, g1], [n1, g1]]):
                fish, yaw = action._verify_fish_multi_angle(rt, adapter, "right", target_quality="gold_priority")
            self.assertIsNotNone(fish)
            self.assertTrue(fish.is_gold)
            self.assertEqual(yaw, 65)

    def test_aim_gold_only_pass_through_and_flicker_guard(self) -> None:
        gold_target = _fish(250, 300, dist=300, is_gold=True)
        intervening_ordinary = _fish(500, 300, dist=140, is_gold=False)
        flickered_gold_body = _fish(255, 300, dist=295, is_gold=False)
        distant_ordinary = _fish(520, 420, dist=130, is_gold=False)

        fish_seq = iter([
            [intervening_ordinary, gold_target],
            [distant_ordinary, flickered_gold_body],
            [gold_target],
        ])
        ret_seq = iter([
            CastReticle("hit", 500, 300, 0.9, 0.9, 0, 100),
            CastReticle("miss", 380, 300, 0.9, 0.4, 8, 80),
            CastReticle("hit", 260, 300, 0.95, 0.95, 0, 120),
        ])

        coastal = SimpleNamespace(detect_cast_reticle=lambda _f: next(ret_seq, None))
        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture=lambda: np.zeros((720, 1280, 3), dtype=np.uint8),
            sleep=lambda _s: None,
            find_text=lambda *a, **kw: None,
            log=lambda *a, **kw: None,
        )
        adapter = SimpleNamespace(release=lambda: None, check=lambda: None)
        fvision = SimpleNamespace(tool_tab_ready=False)
        moves: list[tuple[int, int]] = []

        with (
            patch("navigation.controller.relative_camera", side_effect=lambda _c, dx, dy: (moves.append((dx, dy)), True)[1]),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "segment_open_ocean", return_value=np.ones((720, 1280), dtype=np.uint8) * 255),
            patch.object(cv_mod, "detect_fish_shadows", side_effect=lambda _f, **kw: next(fish_seq, [gold_target])),
        ):
            res = cv_mod.aim_and_cast_reticle(
                rt,
                adapter,
                coastal,
                fvision,
                mode="strict",
                initial_target=gold_target,
                ocean_side="left",
                target_quality="gold_only",
            )

        self.assertEqual(res.status, "hit_cast")
        self.assertEqual(res.drop_xy, (260, 300))
        self.assertEqual(len(moves), 2)
        self.assertLess(moves[0][0], 0)
        self.assertLess(moves[1][0], 0)


@unittest.skipUnless(hasattr(cv_mod.cv2, "GaussianBlur"), "requires real OpenCV runtime")
class TestAdaptiveCoastalFishVision(unittest.TestCase):
    @staticmethod
    def _synth_ocean(
        water_bgr: tuple[int, int, int],
        *,
        fish_scale: tuple[float, float, float] | None = None,
        caustic_amp: float = 0.0,
        noise_std: float = 1.5,
        shore_foam: bool = False,
        seed: int = 42,
    ) -> np.ndarray:
        cv2 = cv_mod.cv2
        rng = np.random.default_rng(seed)
        h, w = 720, 1280
        img = np.zeros((h, w, 3), dtype=np.float32)
        img[:, :680] = np.array(water_bgr, dtype=np.float32)
        img[:, 680:] = np.array([150, 175, 195], dtype=np.float32)
        gx = np.linspace(1.06, 0.90, 680, dtype=np.float32)[None, :, None]
        img[:, :680] *= gx
        if caustic_amp > 0.0:
            yy, xx = np.mgrid[0:h, 0:680]
            wave = (np.sin(xx * 0.09 + yy * 0.06) * np.cos(xx * 0.05 - yy * 0.11)).astype(np.float32)
            img[:, :680, 1] += caustic_amp * wave
            img[:, :680, 0] += caustic_amp * 0.55 * wave
        if shore_foam:
            cv2.ellipse(img, (655, 320), (14, 90), 0, 0, 360, (235, 240, 245), -1)
            cv2.ellipse(img, (635, 320), (8, 70), 0, 0, 360, (40, 45, 50), -1)
        if noise_std > 0.0:
            img += rng.normal(0.0, noise_std, size=img.shape).astype(np.float32)
        if fish_scale is not None:
            mask = np.zeros((h, w), dtype=np.uint8)
            cv2.ellipse(mask, (380, 320), (26, 11), -25, 0, 360, 255, -1)
            f_blur = cv2.GaussianBlur(mask.astype(np.float32) / 255.0, (5, 5), 1.0)
            for c in range(3):
                img[:, :, c] = img[:, :, c] * (1.0 - f_blur * (1.0 - fish_scale[c]))
        return np.clip(img, 0, 255).astype(np.uint8)

    def test_adaptive_projection_suppresses_green_caustics_and_tracks_warm_tint(self) -> None:
        caustic_frame = self._synth_ocean((185, 165, 22), caustic_amp=18.0)
        ocean = cv_mod.segment_open_ocean(caustic_frame)
        _, (wb, wg, wr) = cv_mod.compute_adaptive_water_projection(caustic_frame, ocean)
        self.assertGreater(wb, wg)
        self.assertGreaterEqual(wb, 0.55)
        self.assertLess(wr, 0.15)

        sunset_frame = self._synth_ocean((110, 92, 58), caustic_amp=5.0)
        sunset_ocean = cv_mod.segment_open_ocean(sunset_frame)
        _, (sb, sg, sr) = cv_mod.compute_adaptive_water_projection(sunset_frame, sunset_ocean)
        self.assertGreater(sr, wr)
        self.assertAlmostEqual(sb + sg + sr, 1.0, places=4)

    def test_detects_fish_in_pitch_dark_midnight_and_warm_sunset_without_duplicates(self) -> None:
        # 1. Pitch-dark midnight sea
        night = self._synth_ocean((42, 30, 12), fish_scale=(0.60, 0.58, 0.62), caustic_amp=2.0, noise_std=1.0)
        night_ocean = cv_mod.segment_open_ocean(night)
        self.assertGreater(float(np.mean(night_ocean[:, :680] > 0)), 0.85)
        night_hits = cv_mod.detect_fish_shadows(night, ocean_mask=night_ocean)
        self.assertEqual(len(night_hits), 1)
        self.assertLess(abs(night_hits[0].cx - 380.0), 6.0)
        self.assertLess(abs(night_hits[0].cy - 320.0), 6.0)

        # 2. Warm sunset amber-blue sea
        sunset = self._synth_ocean((110, 92, 58), fish_scale=(0.64, 0.64, 0.65), caustic_amp=6.0)
        sunset_ocean = cv_mod.segment_open_ocean(sunset)
        self.assertGreater(float(np.mean(sunset_ocean[:, :680] > 0)), 0.85)
        sunset_hits = cv_mod.detect_fish_shadows(sunset, ocean_mask=sunset_ocean)
        self.assertEqual(len(sunset_hits), 1)
        self.assertLess(abs(sunset_hits[0].cx - 380.0), 6.0)

        # 3. Sunlit turquoise sea with caustics: must produce exactly 1 deduplicated detection
        sunlit = self._synth_ocean((185, 165, 22), fish_scale=(0.66, 0.72, 0.75), caustic_amp=18.0)
        sunlit_hits = cv_mod.detect_fish_shadows(sunlit)
        self.assertEqual(len(sunlit_hits), 1)

    def test_zero_false_positives_on_caustics_dark_noise_and_dry_night_land(self) -> None:
        for frame in (
            self._synth_ocean((185, 165, 22), fish_scale=None, caustic_amp=24.0, noise_std=2.0, shore_foam=True),
            self._synth_ocean((40, 28, 12), fish_scale=None, caustic_amp=2.5, noise_std=2.2),
            self._synth_ocean((110, 92, 58), fish_scale=None, caustic_amp=10.0, noise_std=2.0, shore_foam=True),
        ):
            self.assertEqual(cv_mod.detect_fish_shadows(frame), [])

        # Dry dark inland grass / gray stone / dim night sand must not segment as ocean
        inland = np.zeros((720, 1280, 3), dtype=np.uint8)
        inland[:, :420] = (32, 48, 28)   # dark night grass
        inland[:, 420:860] = (52, 50, 48)  # gray night stone
        inland[:, 860:] = (45, 55, 62)   # dark warm sand
        self.assertEqual(int(np.count_nonzero(cv_mod.segment_open_ocean(inland))), 0)
        self.assertEqual(cv_mod.detect_fish_shadows(inland), [])


if __name__ == "__main__":
    unittest.main()
