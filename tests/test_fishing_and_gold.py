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


def _fish(
    cx: float,
    cy: float,
    *,
    dist: float,
    is_gold: bool = False,
    source: str = "primary",
) -> FishShadow:
    return FishShadow(
        cx=cx,
        cy=cy,
        area_px=300,
        peak_contrast=40.0,
        box=(int(cx) - 15, int(cy) - 15, 30, 30),
        dist_to_player=dist,
        is_gold=is_gold,
        source=source,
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

    def test_glowing_blue_surf_band_excluded_from_ocean_and_fish_detection(self) -> None:
        if not hasattr(cv_mod.cv2, "cvtColor"):
            self.skipTest("requires real OpenCV runtime")
        # Synthetic night coastal scene: dark wet sand on left, bright electric-blue lacy
        # surf ribbon with dark enclosed pockets in middle, calm deep teal ocean + real
        # dark fish shadow on right.
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        frame[:, :340] = (50, 56, 76)  # dark wet sand
        frame[:, 340:560] = (46, 52, 70)  # surf zone base
        frame[:, 560:] = (116, 84, 0)  # calm deep ocean (H~98, S=255, V=116, B-G=32)

        # Bright glowing blue surf band (H~104, V=225, B-G=75) with dark lacy pockets.
        cv_mod.cv2.rectangle(frame, (360, 120), (540, 620), (225, 150, 30), -1)
        for py in (250, 380, 490):
            cv_mod.cv2.ellipse(frame, (450, py), (28, 18), 15, 0, 360, (70, 52, 22), -1)

        # Real dark fish silhouette inside calm deep ocean on the right.
        cv_mod.cv2.ellipse(frame, (960, 360), (42, 18), 0, 0, 360, (68, 42, 6), -1)

        ocean = cv_mod.segment_open_ocean(frame)
        fishes = cv_mod.detect_fish_shadows(frame, ocean_mask=ocean)

        # Glowing surf band must not be swallowed into ocean or flagged as fish.
        self.assertEqual(int(ocean[380, 450]), 0)
        self.assertEqual(len(fishes), 1)
        self.assertGreater(fishes[0].cx, 850.0)

    def test_sunset_dusk_ocean_and_cool_chroma_fish_detection(self) -> None:
        if not hasattr(cv_mod.cv2, "cvtColor"):
            self.skipTest("requires real OpenCV runtime")
        # Synthetic sunset coastal scene: warm red sunset beach on left, pink surf band,
        # green shallow reef strip, dark slate-violet sunset ocean on right with a cooler,
        # more saturated steel-blue fish silhouette matching ocean brightness.
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        frame[:, :360] = (68, 62, 138)  # warm red sunset beach (R >> B)
        frame[:, 360:430] = (145, 118, 138)  # bright pink-lavender sunset surf foam
        frame[:, 430:560] = (62, 92, 48)  # green shallow reef (G > B)
        frame[:, 560:] = (64, 52, 46)  # muted slate-violet sunset deep ocean (R/B ~ 0.72)

        # Real sunset fish: same/similar brightness V, stronger blue chroma & saturation.
        cv_mod.cv2.ellipse(frame, (920, 300), (36, 16), 0, 0, 360, (74, 56, 36), -1)

        ocean = cv_mod.segment_open_ocean(frame)
        fishes = cv_mod.detect_fish_shadows(frame, ocean_mask=ocean)

        self.assertEqual(int(ocean[360, 200]), 0)  # beach excluded
        self.assertEqual(int(ocean[360, 395]), 0)  # pink surf foam excluded
        self.assertEqual(int(ocean[360, 500]), 0)  # green reef excluded
        self.assertEqual(int(ocean[360, 920]), 255)  # dusk deep ocean segmented
        self.assertEqual(len(fishes), 1)
        self.assertAlmostEqual(fishes[0].cx, 920.0, delta=15.0)
        self.assertAlmostEqual(fishes[0].cy, 300.0, delta=15.0)

    def test_night_bright_rim_fish_detected_while_purple_surf_lace_rejected(self) -> None:
        if not hasattr(cv_mod.cv2, "cvtColor"):
            self.skipTest("requires real OpenCV runtime")
        # Dark night ocean (BGR=(70, 50, 24) -> H~103, S~167, V~70) with shore grass on bottom.
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        frame[:, :] = (70, 50, 24)
        frame[500:, :] = (58, 108, 48)  # night grass shore

        # Real underwater night fish: neutral/cyan-shifted bright Fresnel rim (H~102, V~90).
        cv_mod.cv2.ellipse(frame, (620, 240), (24, 12), 0, 0, 360, (86, 62, 32), -1)
        cv_mod.cv2.ellipse(frame, (620, 240), (24, 12), 0, 0, 360, (96, 70, 36), 2)

        # Moonlight purple-indigo surf foam patch (H~107, dH=+4, V~94) -> must be rejected.
        cv_mod.cv2.ellipse(frame, (920, 240), (26, 14), 0, 0, 360, (94, 56, 34), -1)

        ocean = cv_mod.segment_open_ocean(frame)
        fishes = cv_mod.detect_fish_shadows(frame, ocean_mask=ocean)

        self.assertEqual(int(ocean[240, 620]), 255)
        self.assertEqual(len(fishes), 1)
        self.assertAlmostEqual(fishes[0].cx, 620.0, delta=15.0)
        self.assertAlmostEqual(fishes[0].cy, 240.0, delta=15.0)

    def test_peak_crimson_plum_sunset_ocean_and_inland_rejection(self) -> None:
        if not hasattr(cv_mod.cv2, "cvtColor"):
            self.skipTest("requires real OpenCV runtime")
        # Peak crimson-plum sunset reflection ocean on top + red sunset beach on bottom.
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        frame[:380, :] = (50, 54, 78)  # muted low-sat plum sunset ocean (R-B=28, S~92, V=78)
        frame[380:, :] = (48, 62, 142)  # saturated red sunset sand (S~169, R-B=94)
        # Cool dark fish breaking red sky glare in plum sunset ocean.
        cv_mod.cv2.ellipse(frame, (720, 220), (30, 14), 0, 0, 360, (54, 48, 46), -1)

        ocean = cv_mod.segment_open_ocean(frame)
        fishes = cv_mod.detect_fish_shadows(frame, ocean_mask=ocean)

        self.assertEqual(int(ocean[220, 720]), 255)
        self.assertEqual(int(ocean[560, 720]), 0)  # red sand excluded
        self.assertEqual(len(fishes), 1)
        self.assertAlmostEqual(fishes[0].cx, 720.0, delta=15.0)

        # Inland beige tiled plaza must never trigger sunset ocean segmentation.
        plaza = np.full((720, 1280, 3), (85, 115, 135), dtype=np.uint8)
        self.assertEqual(int(np.count_nonzero(cv_mod.segment_open_ocean(plaza))), 0)


class TestCoastalOnlineAdaptation(unittest.TestCase):
    def test_adaptive_tracker_reticle_closed_loop_and_bounds(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        self.assertEqual(tracker.branch_scale("primary"), 1.0)
        self.assertEqual(tracker.branch_scale("night_rim"), 1.0)

        # Confirmed on_target_miss tightens ONLY the offending branch, leaving others untouched.
        miss_res = cv_mod.AimResult(
            "cancelled",
            None,
            (500, 300),
            cancel_reason="on_target_miss",
            target_source="night_rim",
        )
        note = tracker.record_aim_outcome(miss_res, now=10.0)
        self.assertIsNotNone(note)
        self.assertGreater(tracker.branch_scale("night_rim"), 1.05)
        self.assertEqual(tracker.branch_scale("primary"), 1.0)
        self.assertEqual(tracker.branch_scale("dusk_chroma"), 1.0)

        # Out-of-range / timeout cancellations must NOT penalize detector thresholds.
        before_scale = tracker.branch_scale("night_rim")
        tracker.record_aim_outcome(
            cv_mod.AimResult("cancelled", None, (500, 300), cancel_reason="out_of_range", target_source="night_rim"),
            now=12.0,
        )
        tracker.record_aim_outcome(
            cv_mod.AimResult("cancelled", None, (500, 300), cancel_reason="timeout", target_source="night_rim"),
            now=14.0,
        )
        self.assertEqual(tracker.branch_scale("night_rim"), before_scale)

        # Repeated false positives stay strictly capped at MAX_SCALE (1.35).
        for i in range(10):
            tracker.record_aim_outcome(miss_res, now=20.0 + i)
        self.assertAlmostEqual(tracker.branch_scale("night_rim"), tracker.MAX_SCALE, places=4)

        # Confirmed hit_cast relaxes prior branch penalty gently.
        hit_res = cv_mod.AimResult("hit_cast", None, (500, 300), target_source="night_rim")
        tracker.record_aim_outcome(hit_res, now=35.0)
        self.assertLess(tracker.branch_scale("night_rim"), tracker.MAX_SCALE)

        # Prolonged zero-fish patrol over open ocean relaxes global_scale down to MIN_SCALE,
        # while gold respects its stricter GOLD_MIN_SCALE floor.
        t2 = cv_mod.CoastalAdaptiveTracker()
        self.assertIsNone(t2.record_patrol_tick(0.0, ocean_ratio=0.35, had_candidates=False))
        # Turning inland (ocean_ratio < 0.06) resets dry-spell timer and never relaxes.
        self.assertIsNone(t2.record_patrol_tick(25.0, ocean_ratio=0.02, had_candidates=False))
        self.assertEqual(t2.global_scale, 1.0)
        # Sustained ocean patrol without candidates steps global_scale down smoothly.
        for ts in (48.0, 63.0, 78.0, 93.0, 108.0):
            t2.record_patrol_tick(ts, ocean_ratio=0.35, had_candidates=False)
        self.assertAlmostEqual(t2.global_scale, t2.MIN_SCALE, places=4)
        self.assertAlmostEqual(t2.branch_scale("primary"), t2.MIN_SCALE, places=4)
        self.assertAlmostEqual(t2.branch_scale("gold"), t2.GOLD_MIN_SCALE, places=4)

        # A confirmed hit_cast under loosened global_scale retains the working loosened probe.
        t2.record_aim_outcome(cv_mod.AimResult("hit_cast", None, (400, 300), target_source="primary"), now=115.0)
        self.assertAlmostEqual(t2.global_scale, t2.MIN_SCALE, places=4)

        # A false positive immediately reels loosened global_scale back toward 1.0.
        t2.record_aim_outcome(
            cv_mod.AimResult("cancelled", None, (400, 300), cancel_reason="on_target_miss", target_source="primary"),
            now=120.0,
        )
        self.assertGreater(t2.global_scale, t2.MIN_SCALE)
        self.assertGreater(t2.branch_scale("primary"), t2.MIN_SCALE)

        # 3 consecutive multi-angle rejections gently nudge only the candidate's branch.
        t3 = cv_mod.CoastalAdaptiveTracker()
        cand = _fish(400, 300, dist=180, source="day_neutral")
        self.assertIsNone(t3.record_verify_result(verified=False, candidate=cand, now=1.0))
        self.assertIsNone(t3.record_verify_result(verified=False, candidate=cand, now=2.0))
        v_note = t3.record_verify_result(verified=False, candidate=cand, now=3.0)
        self.assertIsNotNone(v_note)
        self.assertGreater(t3.branch_scale("day_neutral"), 1.0)
        self.assertEqual(t3.branch_scale("primary"), 1.0)

    def test_aim_and_cast_reticle_reports_cancel_reason_and_rejected_sources(self) -> None:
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

        # 1. Strict mode: reticle covers candidate yet stays dashed -> on_target_miss.
        fake_fish = _fish(400, 300, dist=180, source="night_rim")
        ret_miss = iter([
            CastReticle("miss", 400, 300, 0.9, 0.4, 8, 50),
            CastReticle("miss", 405, 300, 0.9, 0.4, 8, 50),
            CastReticle("miss", 400, 305, 0.9, 0.4, 8, 50),
            CastReticle("red", 900, 300, 0.2, 0.6, 0, 500),
        ])
        coastal_miss = SimpleNamespace(detect_cast_reticle=lambda _f: next(ret_miss, None))
        with (
            patch("navigation.controller.relative_camera", return_value=True),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "segment_open_ocean", return_value=np.ones((720, 1280), dtype=np.uint8) * 255),
            patch.object(cv_mod, "detect_fish_shadows", return_value=[fake_fish]),
        ):
            res_miss = cv_mod.aim_and_cast_reticle(
                rt,
                adapter,
                coastal_miss,
                fvision,
                mode="strict",
                initial_target=fake_fish,
                ocean_side="left",
            )
        self.assertEqual(res_miss.status, "cancelled")
        self.assertEqual(res_miss.cancel_reason, "on_target_miss")
        self.assertEqual(res_miss.target_source, "night_rim")

        # 2. Strict mode: reticle clamped at max radius without moving -> out_of_range.
        far_fish = _fish(120, 160, dist=540, source="primary")
        ret_clamp = iter([
            CastReticle("miss", 450, 320, 0.9, 0.4, 8, 50),
            CastReticle("miss", 450, 320, 0.9, 0.4, 8, 50),
            CastReticle("miss", 450, 320, 0.9, 0.4, 8, 50),
            CastReticle("miss", 450, 320, 0.9, 0.4, 8, 50),
            CastReticle("red", 900, 320, 0.2, 0.6, 0, 500),
        ])
        coastal_clamp = SimpleNamespace(detect_cast_reticle=lambda _f: next(ret_clamp, None))
        with (
            patch("navigation.controller.relative_camera", return_value=True),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "segment_open_ocean", return_value=np.ones((720, 1280), dtype=np.uint8) * 255),
            patch.object(cv_mod, "detect_fish_shadows", return_value=[far_fish]),
        ):
            res_clamp = cv_mod.aim_and_cast_reticle(
                rt,
                adapter,
                coastal_clamp,
                fvision,
                mode="strict",
                initial_target=far_fish,
                ocean_side="left",
            )
        self.assertEqual(res_clamp.status, "cancelled")
        self.assertEqual(res_clamp.cancel_reason, "out_of_range")

        # 3. Stationary mode: candidate fails on_target_miss, then sweep hits real fish.
        bad_cand = _fish(400, 300, dist=180, source="day_neutral")
        ret_stat = iter([
            CastReticle("miss", 400, 300, 0.9, 0.4, 8, 50),
            CastReticle("miss", 412, 300, 0.9, 0.4, 8, 50),
            CastReticle("miss", 400, 312, 0.9, 0.4, 8, 50),
            CastReticle("hit", 320, 300, 0.95, 0.95, 0, 120),
        ])
        coastal_stat = SimpleNamespace(detect_cast_reticle=lambda _f: next(ret_stat, None))
        with (
            patch("navigation.controller.relative_camera", return_value=True),
            patch.object(fv_mod, "set_left_hold", return_value=True),
        ):
            res_stat = cv_mod.aim_and_cast_reticle(
                rt,
                adapter,
                coastal_stat,
                fvision,
                mode="stationary",
                initial_target=bad_cand,
                fish_detector=lambda _f: [bad_cand],
            )
        self.assertEqual(res_stat.status, "hit_cast")
        self.assertEqual(res_stat.rejected_sources, ("day_neutral",))

    def test_ema_ocean_tracks_midnight_and_twilight_gaps_without_land_drift(self) -> None:
        if not hasattr(cv_mod.cv2, "cvtColor"):
            self.skipTest("requires real OpenCV runtime")

        # 1. Seed EMA on calm static dark-night ocean, then darken below static B-G/V floors.
        tracker = cv_mod.CoastalAdaptiveTracker()
        for bgr_water in ((62, 44, 10), (54, 38, 8), (46, 31, 6)):
            f = np.zeros((720, 1280, 3), dtype=np.uint8)
            f[:, :380] = (34, 38, 52)  # dark wet sand
            f[:, 380:] = bgr_water
            oc = cv_mod.segment_open_ocean(f, tracker=tracker)
            self.assertEqual(int(oc[360, 900]), 255)
        self.assertTrue(tracker.ocean_ready)

        # Smoothly darken through dark-night static gaps (B-G < 14 and V < 30) down to V=26
        # with a realistic glowing blue surf ribbon present on every frame.
        for bgr_dark in ((40, 27, 5), (36, 25, 5), (32, 22, 4), (29, 20, 4), (26, 18, 4)):
            midnight = np.zeros((720, 1280, 3), dtype=np.uint8)
            midnight[:, :360] = (24, 28, 34)  # dark wet sand (dimmed with night lighting)
            midnight[:, 360:520] = (22, 26, 32)  # surf zone base
            midnight[:, 520:] = bgr_dark
            cv_mod.cv2.rectangle(midnight, (425, 120), (455, 600), (210, 140, 24), -1)

            static_only = cv_mod.segment_open_ocean(midnight)
            self.assertEqual(int(static_only[360, 900]), 0)

            ema_ocean = cv_mod.segment_open_ocean(midnight, tracker=tracker)
            self.assertEqual(tracker.last_ocean_mode, "ema_tracked")
            self.assertEqual(int(ema_ocean[360, 900]), 255)  # ocean smoothly rescued
            self.assertEqual(int(ema_ocean[360, 200]), 0)  # wet sand rejected
            self.assertEqual(int(ema_ocean[360, 440]), 0)  # glowing blue surf rejected

        # Hard anti-land guardrails: abrupt jump to plaza / red sand / grass must return 0.
        for land_bgr in ((85, 115, 135), (48, 62, 142), (58, 108, 48)):
            land = np.full((720, 1280, 3), land_bgr, dtype=np.uint8)
            self.assertEqual(int(np.count_nonzero(cv_mod.segment_open_ocean(land, tracker=tracker))), 0)

        # 2. Bright transitional twilight gap (V=138 > bright_dusk 128, R/B=0.52 > muted 0.42).
        t_twilight = cv_mod.CoastalAdaptiveTracker()
        for _ in range(3):
            f_bd = np.zeros((720, 1280, 3), dtype=np.uint8)
            f_bd[:, :360] = (68, 62, 138)  # red sunset sand
            f_bd[:, 360:] = (122, 100, 62)  # bright_dusk static ocean (V=122)
            self.assertEqual(int(cv_mod.segment_open_ocean(f_bd, tracker=t_twilight)[360, 900]), 255)

        gap = np.zeros((720, 1280, 3), dtype=np.uint8)
        gap[:, :360] = (72, 66, 145)  # red sunset sand
        gap[:, 360:430] = (176, 148, 168)  # bright pink surf foam
        gap[:, 430:] = (138, 114, 72)  # transitional twilight gap
        # Cool steel-blue fish silhouette inside the transitional twilight water.
        cv_mod.cv2.ellipse(gap, (920, 320), (36, 16), 0, 0, 360, (144, 110, 46), -1)

        self.assertEqual(int(np.count_nonzero(cv_mod.segment_open_ocean(gap))), 0)
        gap_ocean = cv_mod.segment_open_ocean(gap, tracker=t_twilight)
        self.assertEqual(int(gap_ocean[360, 900]), 255)
        self.assertEqual(int(gap_ocean[360, 200]), 0)
        self.assertEqual(int(gap_ocean[360, 395]), 0)
        gap_fishes = cv_mod.detect_fish_shadows(gap, ocean_mask=gap_ocean, tracker=t_twilight)
        self.assertEqual(len(gap_fishes), 1)
        self.assertEqual(gap_fishes[0].source, "dusk_chroma")
        self.assertAlmostEqual(gap_fishes[0].cx, 920.0, delta=15.0)

    def test_closed_loop_sensitivity_recovers_faint_fish_and_decays_on_lighting_shift(self) -> None:
        if not hasattr(cv_mod.cv2, "cvtColor"):
            self.skipTest("requires real OpenCV runtime")

        # Daytime ocean with a slightly faint neutral-hue fish (dv/V = 0.169: below default 0.19,
        # above loosened 0.80x = 0.152) plus a shore-attached shadow that stays rejected.
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        frame[:, :340] = (150, 172, 186)  # bright sand
        frame[:, 340:] = (160, 130, 16)  # bright ocean (V=160, G=130)
        cv_mod.cv2.ellipse(frame, (880, 340), (38, 16), 0, 0, 360, (133, 106, 13), -1)
        # Shore-attached dark pier/boulder shadow touching the sand boundary at x=340.
        cv_mod.cv2.rectangle(frame, (340, 220), (430, 280), (90, 70, 8), -1)

        ocean = cv_mod.segment_open_ocean(frame)
        self.assertEqual(len(cv_mod.detect_fish_shadows(frame, ocean_mask=ocean)), 0)

        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.global_scale = 0.80
        found = cv_mod.detect_fish_shadows(frame, ocean_mask=ocean, tracker=tracker)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0].source, "day_neutral")
        self.assertAlmostEqual(found[0].cx, 880.0, delta=15.0)

        # Tighten day_neutral via simulated on_target_miss -> borderline patch suppressed again.
        tracker.record_aim_outcome(
            cv_mod.AimResult("cancelled", None, (880, 340), cancel_reason="on_target_miss", target_source="day_neutral"),
            now=10.0,
        )
        tracker.record_aim_outcome(
            cv_mod.AimResult("cancelled", None, (880, 340), cancel_reason="on_target_miss", target_source="day_neutral"),
            now=12.0,
        )
        self.assertGreater(tracker.branch_scale("day_neutral"), 1.0)
        self.assertEqual(len(cv_mod.detect_fish_shadows(frame, ocean_mask=ocean, tracker=tracker)), 0)

        # Significant lighting shift (day V=160 -> night V=66) decays stale branch penalty halfway to 1.0.
        day_f = np.full((720, 1280, 3), (160, 130, 16), dtype=np.uint8)
        cv_mod.segment_open_ocean(day_f, tracker=tracker)
        penalized_bias = tracker.branch_bias["day_neutral"]
        self.assertGreater(penalized_bias, 1.10)

        night_f = np.full((720, 1280, 3), (66, 46, 12), dtype=np.uint8)
        for _ in range(4):
            cv_mod.segment_open_ocean(night_f, tracker=tracker)
        self.assertLess(tracker.branch_bias["day_neutral"], penalized_bias)
        self.assertGreaterEqual(tracker.branch_bias["day_neutral"], 1.0)


if __name__ == "__main__":
    unittest.main()
