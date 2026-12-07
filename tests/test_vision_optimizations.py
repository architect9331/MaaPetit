"""Regression & optimization tests for vision hot paths, ORT ctypes, and fishing actions."""
from __future__ import annotations

import os
from pathlib import Path
import tempfile
import unittest
from collections import Counter
from types import SimpleNamespace
from unittest.mock import patch

import cv2
import numpy as np

from _support import ensure_runtime_stubs

ensure_runtime_stubs()

import bazaar_fishing_vision as bv_mod
import coastal_ai as ai_mod
import coastal_samples as cs_mod
import coastal_vision as cv_mod
import cooking_vision as ck_mod
import fishing_vision as fv_mod
import ort_ctypes as ort_mod
from action import bazaar_bridge_fishing as bf_mod
from action import coastal_fishing as cf_mod
from game_keys import Binding
from navigation.controller import NavigationError


def _make_bazaar_scene() -> np.ndarray:
    frame = np.zeros((720, 1280, 3), dtype=np.uint8)
    frame[75:410, :] = (145, 95, 4)  # royal-blue artificial canal (H~100, S~248, R=4)
    frame[410:, :] = (165, 160, 175)  # stone plaza + curb below canal
    frame[:75, :] = (120, 130, 140)  # top plaza / HUD band
    frame[90:520, 960:1240] = (205, 110, 80)  # right-side periwinkle bridge deck
    return frame


class TestBazaarCanalFastPath(unittest.TestCase):
    def test_detect_bazaar_canal_fish_ai_fast_path_skips_gaussian_blur_and_matches_output(self) -> None:
        frame = _make_bazaar_scene()
        fake_det = ai_mod.FishDetection(
            cx=520.0,
            cy=240.0,
            area_px=960,
            confidence=0.84,
            box=(495, 220, 50, 40),
            dist_to_player=170.0,
            is_gold=True,
        )
        seen_kwargs: list[dict] = []

        class _FakeFishAI:
            def detect(self, bgr, **kw):
                seen_kwargs.append(kw)
                return [fake_det]

        with (
            patch.object(bv_mod, "get_fish_detector", return_value=_FakeFishAI()),
            patch.object(bv_mod.cv2, "GaussianBlur", wraps=cv2.GaussianBlur) as spy_blur,
        ):
            out = bv_mod.detect_bazaar_canal_fish(frame, active_side="left", use_ai=True)

        self.assertEqual(spy_blur.call_count, 0, "AI fast path must skip legacy GaussianBlur")
        self.assertEqual(len(out), 1)
        self.assertEqual((out[0].cx, out[0].cy, out[0].is_gold, out[0].source), (520.0, 240.0, True, "ai_gold"))
        self.assertAlmostEqual(out[0].peak_contrast, 84.0, places=3)
        self.assertEqual(len(seen_kwargs), 1)
        self.assertIsNotNone(seen_kwargs[0]["water_mask"])
        self.assertIsNone(seen_kwargs[0]["max_water_dist_px"])

        # Passing precomputed static masks must avoid re-segmenting water and bridge.
        water_m, bridge_m, search_m, _ = bv_mod.build_bazaar_canal_search_mask(frame, active_side="left")
        with (
            patch.object(bv_mod, "get_fish_detector", return_value=_FakeFishAI()),
            patch.object(bv_mod, "segment_bazaar_canal", side_effect=AssertionError("should reuse water_mask")),
            patch.object(bv_mod, "segment_bazaar_bridge", side_effect=AssertionError("should reuse bridge_mask")),
            patch.object(bv_mod, "build_bazaar_canal_search_mask", side_effect=AssertionError("should reuse search_mask")),
        ):
            cached_out = bv_mod.detect_bazaar_canal_fish(
                frame,
                water_mask=water_m,
                bridge_mask=bridge_m,
                search_mask=search_m,
                active_side="left",
                use_ai=True,
            )
        self.assertEqual(cached_out, out)

        # Legacy CV path (use_ai=False) still executes GaussianBlur baseline.
        with patch.object(bv_mod.cv2, "GaussianBlur", wraps=cv2.GaussianBlur) as spy_legacy_blur:
            bv_mod.detect_bazaar_canal_fish(frame, active_side="left", use_ai=False)
        self.assertGreaterEqual(spy_legacy_blur.call_count, 2)

    def test_bazaar_hud_mask_cached_and_readonly(self) -> None:
        h1 = bv_mod.build_bazaar_hud_mask(720, 1280)
        h2 = bv_mod.build_bazaar_hud_mask(720, 1280)
        self.assertIs(h1, h2)
        self.assertFalse(h1.flags.writeable)
        with self.assertRaises(ValueError):
            h1[0, 0] = 1

    def test_detect_bazaar_bobber_reuses_dist_water_without_cvtcolor(self) -> None:
        frame = _make_bazaar_scene()
        cv2.circle(frame, (500, 240), 7, (70, 90, 235), -1)
        water_m, _, _, dist_w = bv_mod.build_bazaar_canal_search_mask(frame, active_side="left")
        with (
            patch.object(bv_mod.cv2, "distanceTransform", side_effect=AssertionError("should reuse dist_water")),
            patch.object(bv_mod.cv2, "cvtColor", side_effect=AssertionError("should avoid BGR2HSV")),
        ):
            bob = bv_mod.detect_bazaar_bobber(frame, water_mask=water_m, dist_water=dist_w)
        self.assertIsNotNone(bob)
        assert bob is not None
        self.assertLess(abs(bob[0] - 500.0), 4.0)
        self.assertLess(abs(bob[1] - 240.0), 4.0)


class TestCoastalAIOptimizations(unittest.TestCase):
    def test_within_water_distance_matches_exact_distance_transform(self) -> None:
        rng = np.random.default_rng(2026)
        masks: list[np.ndarray] = []
        # 1. Left shoreline
        m1 = np.zeros((180, 240), dtype=np.uint8)
        m1[:, :110] = 255
        masks.append(m1)
        # 2. Diagonal cove + island
        m2 = np.zeros((180, 240), dtype=np.uint8)
        yy, xx = np.ogrid[:180, :240]
        m2[(xx + yy) < 200] = 255
        m2[((xx - 190) ** 2 + (yy - 130) ** 2) <= 18**2] = 255
        masks.append(m2)
        # 3. Empty mask
        masks.append(np.zeros((120, 160), dtype=np.uint8))

        for mask in masks:
            h, w = mask.shape
            if np.any(mask):
                dt_exact = cv2.distanceTransform(cv2.bitwise_not(mask), cv2.DIST_L2, cv2.DIST_MASK_PRECISE)
            else:
                dt_exact = np.full((h, w), 1e9, dtype=np.float32)

            xs = np.concatenate(([0, 1, w - 2, w - 1], rng.integers(0, w, size=80)))
            ys = np.concatenate(([0, 1, h - 2, h - 1], rng.integers(0, h, size=80)))
            for ix, iy in zip(xs.tolist(), ys.tolist()):
                for max_d in (0.0, 5.0, 14.5, 22.0, 35.0):
                    got = ai_mod._within_water_distance(mask, ix, iy, max_d)
                    expected = bool(dt_exact[iy, ix] <= max_d + 1e-5)
                    # Skip exact floating-point tie within 1e-4 px between exact sqrt and float32 DT.
                    if abs(float(dt_exact[iy, ix]) - max_d) < 1e-3:
                        continue
                    self.assertEqual(got, expected, f"mismatch at ({ix},{iy}) max_d={max_d}")

    def test_fish_detector_detect_skips_full_distance_transform(self) -> None:
        det = ai_mod.FishDetectorAI.__new__(ai_mod.FishDetectorAI)
        det.input_w = 640
        det.input_h = 640
        det._lock = ai_mod.threading.Lock()
        det._net = object()

        # Two detections inside a YOLO-shaped (1, 6, N) tensor (N > 6 so transpose triggers):
        # one inside water (cx=300, cy=300), one far inland (cx=900, cy=300).
        # In 640x640 letterbox of 1280x720 (scale=0.5, pad_x=0, pad_y=140):
        # x_lb = x * 0.5, y_lb = y * 0.5 + 140.
        raw = np.zeros((1, 6, 8), dtype=np.float32)
        raw[0, :, 0] = [150.0, 290.0, 30.0, 20.0, 0.90, 0.05]  # -> (300, 300)
        raw[0, :, 1] = [450.0, 290.0, 30.0, 20.0, 0.90, 0.05]  # -> (900, 300)

        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        water = np.zeros((720, 1280), dtype=np.uint8)
        water[:, :400] = 255

        with (
            patch.object(ai_mod, "_infer_net", return_value=raw),
            patch.object(ai_mod.cv2, "distanceTransform", side_effect=AssertionError("must not run full DT")),
        ):
            hits = det.detect(frame, water_mask=water, max_water_dist_px=22.0)

        self.assertEqual(len(hits), 1)
        self.assertAlmostEqual(hits[0].cx, 300.0, delta=2.0)
        self.assertAlmostEqual(hits[0].cy, 300.0, delta=2.0)

    def test_double_checked_locking_returns_empty_if_closed_before_lock(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)

        class _ClosingLock:
            def __init__(self, owner):
                self._owner = owner

            def __enter__(self):
                self._owner._net = None
                return self

            def __exit__(self, *_a):
                return False

        det = ai_mod.FishDetectorAI.__new__(ai_mod.FishDetectorAI)
        det.input_w = 640
        det.input_h = 640
        det._net = object()
        det._lock = _ClosingLock(det)
        with patch.object(ai_mod, "_infer_net", side_effect=AssertionError("must not infer after close")):
            self.assertEqual(det.detect(frame), [])

        seg = ai_mod.CoastalSegmenterAI.__new__(ai_mod.CoastalSegmenterAI)
        seg.input_w = 320
        seg.input_h = 192
        seg._net = object()
        seg._lock = _ClosingLock(seg)
        with patch.object(ai_mod, "_infer_net", side_effect=AssertionError("must not infer after close")):
            self.assertIsNone(seg.segment(frame))

    def test_analyze_pier_obstacle_histogram_matches_np_percentile(self) -> None:
        rng = np.random.default_rng(7)
        cases: list[np.ndarray] = [
            np.zeros((720, 1280), dtype=np.uint8),
        ]
        # Tiny pixel counts test _hist_percentiles directly; analyze_pier_obstacle returns None bounds below 1200 px.
        m_one = np.zeros((720, 1280), dtype=np.uint8)
        m_one[250, 640] = 255
        cases.append(m_one)
        for sample_vals in (
            np.array([640]),
            np.array([10, 10, 250, 900]),
            rng.integers(0, 1280, size=50),
        ):
            counts = np.bincount(sample_vals, minlength=1280)
            got_p = ai_mod._hist_percentiles(counts, int(sample_vals.size), (2.0, 50.0, 98.0))
            exp_p = tuple(float(np.percentile(sample_vals, q)) for q in (2.0, 50.0, 98.0))
            for g, e in zip(got_p, exp_p):
                self.assertAlmostEqual(g, e, places=6)
        # Solid ahead pier rectangle
        m_rect = np.zeros((720, 1280), dtype=np.uint8)
        m_rect[110:340, 420:790] = 255
        cases.append(m_rect)
        # Diagonal polygon pier touching near-feet region
        m_poly = np.zeros((720, 1280), dtype=np.uint8)
        pts = np.array([[220, 140], [720, 190], [660, 440], [180, 360]], dtype=np.int32)
        cv2.fillPoly(m_poly, [pts], 255)
        cases.append(m_poly)
        # Sparse random mask (>= 1200 px)
        m_sparse = np.zeros((720, 1280), dtype=np.uint8)
        rx = rng.integers(100, 1180, size=5000)
        ry = rng.integers(80, 620, size=5000)
        m_sparse[ry, rx] = 255
        cases.append(m_sparse)

        for idx, mask in enumerate(cases):
            got = ai_mod.analyze_pier_obstacle(mask)
            ys, xs = np.nonzero(mask)
            total_px = int(xs.size)
            self.assertEqual(got.total_px, total_px, f"case {idx}")
            if total_px < 4000:
                self.assertFalse(got.detected)
                self.assertIsNone(got.pier_cx)
                self.assertIsNone(got.pier_left_x)
                continue
            exp_left = float(np.percentile(xs, 2))
            exp_right = float(np.percentile(xs, 98))
            exp_top = float(np.percentile(ys, 2))
            exp_bottom = float(np.percentile(ys, 98))
            h_m, w_m = mask.shape[:2]
            ay0, ay1 = int(h_m * 0.10), int(h_m * 0.61)
            ax0, ax1 = int(w_m * 0.18), int(w_m * 0.82)
            _, ahead_xs = np.nonzero(mask[ay0:ay1, ax0:ax1])
            exp_cx = float(ax0 + np.mean(ahead_xs)) if ahead_xs.size > 0 else float(np.mean(xs))
            self.assertAlmostEqual(got.pier_left_x, exp_left, places=5, msg=f"case {idx} left")
            self.assertAlmostEqual(got.pier_right_x, exp_right, places=5, msg=f"case {idx} right")
            self.assertAlmostEqual(got.pier_top_y, exp_top, places=5, msg=f"case {idx} top")
            self.assertAlmostEqual(got.pier_bottom_y, exp_bottom, places=5, msg=f"case {idx} bottom")
            self.assertAlmostEqual(got.pier_cx, exp_cx, places=5, msg=f"case {idx} cx")


class TestCoastalVisionOptimizations(unittest.TestCase):
    def test_extend_ocean_with_surf_distance_transform_geometry(self) -> None:
        frame = np.full((720, 1280, 3), (120, 150, 165), dtype=np.uint8)  # warm dry sand
        ocean = np.zeros((720, 1280), dtype=np.uint8)
        ocean[100:620, :360] = 255

        # Cool bright surf band touching ocean within 60px (must be attached).
        frame[150:550, 360:420] = (232, 222, 210)
        # Disconnected bright cool snow/plaza 140px inland (must NOT be attached).
        frame[180:460, 560:720] = (235, 225, 215)
        # Pier mask overlapping part of surf must stay excluded.
        pier = np.zeros((720, 1280), dtype=np.uint8)
        pier[200:260, 355:430] = 255

        with patch.object(cv_mod.cv2, "dilate", side_effect=AssertionError("should use distanceTransform")):
            extended = cv_mod.extend_ocean_with_surf(frame, ocean, pier_mask=pier)

        self.assertGreater(int(np.count_nonzero(extended[300:500, 365:415])), 5000)
        self.assertEqual(int(np.count_nonzero(extended[180:460, 560:720])), 0)
        self.assertEqual(int(np.count_nonzero(extended[210:250, 370:415])), 0)

    def test_build_hud_mask_cached_readonly_and_exclude_xy_safe(self) -> None:
        h1 = cv_mod.build_hud_mask(720, 1280)
        h2 = cv_mod.build_hud_mask(720, 1280)
        self.assertIs(h1, h2)
        self.assertFalse(h1.flags.writeable)
        with self.assertRaises(ValueError):
            h1[0, 0] = 1

        frame = np.full((720, 1280, 3), (150, 110, 40), dtype=np.uint8)
        ocean = np.zeros((720, 1280), dtype=np.uint8)
        ocean[100:600, :500] = 255
        # Must not raise ValueError on read-only cached hud mask when exclude_xy is provided.
        cv_mod.detect_fish_shadows(frame, ocean_mask=ocean, exclude_xy=(300.0, 300.0), use_ai=False)

    def test_bullseye_beacon_crops_before_bgr2hsv_and_matches_full_hsv(self) -> None:
        frame = np.full((720, 1280, 3), (175, 125, 20), dtype=np.uint8)
        # Paint a synthetic 3-layer concentric cyan bullseye beacon `◎` near (448, 300).
        cv2.circle(frame, (420, 300), 16, (245, 225, 25), -1)
        cv2.circle(frame, (420, 300), 9, (55, 52, 48), -1)
        cv2.circle(frame, (420, 300), 4, (245, 245, 245), -1)

        full_hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
        hh, ss, vv = full_hsv[:, :, 0], full_hsv[:, :, 1], full_hsv[:, :, 2]
        expected_pos = cv_mod._has_nearby_bullseye_beacon(hh, ss, vv, 448.0, 300.0)
        expected_neg = cv_mod._has_nearby_bullseye_beacon(hh, ss, vv, 900.0, 300.0)

        cvt_shapes: list[tuple[int, ...]] = []
        orig_cvt = cv2.cvtColor

        def _spy_cvt(src, code, *a, **kw):
            cvt_shapes.append(tuple(src.shape))
            return orig_cvt(src, code, *a, **kw)

        with patch.object(cv_mod.cv2, "cvtColor", side_effect=_spy_cvt):
            got_pos = cv_mod._has_nearby_bullseye_beacon_bgr(frame, 448.0, 300.0)
            got_neg = cv_mod._has_nearby_bullseye_beacon_bgr(frame, 900.0, 300.0)

        self.assertEqual(got_pos, expected_pos)
        self.assertEqual(got_neg, expected_neg)
        self.assertTrue(got_pos)
        self.assertFalse(got_neg)
        self.assertEqual(len(cvt_shapes), 2)
        for sh in cvt_shapes:
            self.assertLessEqual(sh[0], 137)
            self.assertLessEqual(sh[1], 137)

    def test_aim_and_cast_reticle_strict_empty_fishes_does_not_assert(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture=lambda: frame,
            sleep=lambda _s: None,
            find_text=lambda *a, **kw: None,
            log=lambda *a, **kw: None,
        )
        ad = SimpleNamespace(
            buttons=set(),
            foreground=lambda: True,
            capturable=lambda: True,
            check=lambda: None,
            release=lambda: None,
            mouse_down=lambda _b: ad.buttons.add(_b),
            release_mouse=lambda _b: ad.buttons.discard(_b),
        )
        coastal = SimpleNamespace(
            detect_cast_reticle=lambda _f, **kw: cv_mod.CastReticle("miss", 640, 300, 0.5, 0.8, 0, 200)
        )
        fvision = SimpleNamespace(tool_tab_ready=False, is_tool_visible=lambda _f: False)

        with patch("navigation.controller.relative_camera", return_value=None):
            res = cv_mod.aim_and_cast_reticle(
                rt,
                ad,
                coastal,
                fvision,
                mode="strict",
                initial_target=None,
                fish_detector=lambda _f: [],
                timeout_s=1.0,
            )
        self.assertEqual(res.status, "cancelled")
        self.assertEqual(res.cancel_reason, "no_target")


class TestOrtCtypesOptimizations(unittest.TestCase):
    def test_resolve_intra_op_threads_caps_default_and_honors_explicit(self) -> None:
        with patch.object(ort_mod.os, "cpu_count", return_value=16):
            self.assertEqual(ort_mod._resolve_intra_op_threads(0), 4)
            self.assertEqual(ort_mod._resolve_intra_op_threads(-1), 4)
            self.assertEqual(ort_mod._resolve_intra_op_threads(6), 6)
        with patch.object(ort_mod.os, "cpu_count", return_value=4):
            self.assertEqual(ort_mod._resolve_intra_op_threads(0), 2)
        with patch.object(ort_mod.os, "cpu_count", return_value=2):
            self.assertEqual(ort_mod._resolve_intra_op_threads(0), 1)
        with patch.object(ort_mod.os, "cpu_count", return_value=None):
            self.assertEqual(ort_mod._resolve_intra_op_threads(0), 2)

    def test_get_ort_runtime_caches_by_normalized_dll_path(self) -> None:
        created: list[Path] = []

        class _FakeRT:
            def __init__(self, p: Path) -> None:
                created.append(p)
                self.dll_path = p

        with tempfile.TemporaryDirectory() as td:
            dll = Path(td) / "onnxruntime_maa.dll"
            dll.write_bytes(b"fake")
            alt_case = Path(str(dll).upper()) if os.name == "nt" else dll
            with (
                patch.object(ort_mod, "_OrtRuntime", _FakeRT),
                patch.dict(ort_mod._RUNTIMES_BY_PATH, {}, clear=True),
            ):
                r1 = ort_mod.get_ort_runtime(dll)
                r2 = ort_mod.get_ort_runtime(alt_case)
                self.assertIs(r1, r2)
                self.assertEqual(len(created), 1)

    def test_ort_session_run_releases_output_tensor_on_run_error(self) -> None:
        released: list[int] = []

        class _FakeRT:
            def CreateTensorWithDataAsOrtValue(self, _mem, _ptr, _nbytes, _dims, _ndims, _et, out_ptr):
                out_ptr._obj.value = 0x1111
                return None

            def check_status(self, st):
                if st:
                    raise RuntimeError("ort run failed")

            def Run(self, _sess, _ro, _in_names, _in_vals, _ni, _out_names, _no, out_vals):
                out_vals[0] = 0x2222
                return 0xDEAD  # non-null error status

            def ReleaseValue(self, val):
                released.append(int(val.value))

        sess = ort_mod.OrtCtypesSession.__new__(ort_mod.OrtCtypesSession)
        sess._rt = _FakeRT()
        sess._rt.cpu_mem_info = ort_mod.ctypes.c_void_p(0x3333)
        sess._session = ort_mod.ctypes.c_void_p(0x4444)
        sess._closed = False
        sess._in_names = (ort_mod.ctypes.c_char_p * 1)(b"images")
        sess._out_names = (ort_mod.ctypes.c_char_p * 1)(b"output0")
        sess._lock = ort_mod.threading.Lock()

        blob = np.zeros((1, 3, 4, 4), dtype=np.float32)
        with self.assertRaises(RuntimeError):
            sess.run(blob)

        self.assertIn(0x1111, released, "input tensor must be released")
        self.assertIn(0x2222, released, "output tensor must be released even when Run returns error")


class _TrackingArray(np.ndarray):
    """ndarray subclass recording shapes converted via `.astype(np.float32)`."""

    float32_shapes: list[tuple[int, ...]] = []

    def astype(self, dtype, *args, **kwargs):
        if np.dtype(dtype) == np.float32:
            self.float32_shapes.append(tuple(self.shape))
        return super().astype(dtype, *args, **kwargs)


class TestCookingFishingVisionAndSamplesOptimizations(unittest.TestCase):
    def test_cooking_vision_crops_before_float32_and_short_circuits_hq_structure(self) -> None:
        v = ck_mod.CookingVision()
        raw = np.full((720, 1280, 3), 80, dtype=np.uint8)
        # Draw a normal right-column slot at (1206, 260) so inspect_slots finds it.
        cv2.circle(raw, (1206, 260), 34, (215, 232, 238), 3)
        cv2.circle(raw, (1206, 260), 27, (198, 203, 203), 6)

        _TrackingArray.float32_shapes = []
        tracked = raw.view(_TrackingArray)
        rep = v.inspect_slots(tracked)
        self.assertTrue(rep.safe_normal_only)
        self.assertEqual(len(rep.slots), 1)
        self.assertTrue(_TrackingArray.float32_shapes)
        for sh in _TrackingArray.float32_shapes:
            self.assertLess(sh[0] * sh[1], 720 * 1280 // 10, f"converted overly large array: {sh}")

        # _match_hq_modal_structure crops small ROIs instead of full frame and short-circuits on hdr_l.
        non_modal = np.full((720, 1280, 3), (200, 100, 50), dtype=np.uint8).view(_TrackingArray)
        _TrackingArray.float32_shapes = []
        self.assertFalse(v._match_hq_modal_structure(non_modal))
        self.assertEqual(len(_TrackingArray.float32_shapes), 1)
        self.assertEqual(_TrackingArray.float32_shapes[0], (34, 125, 3))

        # detect_high_quality_warning short-circuits _match_hq_modal_structure when scores are low.
        blank = np.zeros((720, 1280, 3), dtype=np.uint8)
        with patch.object(v, "_match_hq_modal_structure", side_effect=AssertionError("should short-circuit")):
            self.assertIsNone(v.detect_high_quality_warning(blank, allow_structural_fallback=False))

        # With allow_structural_fallback=True, _match_hq_modal_structure IS called.
        with patch.object(v, "_match_hq_modal_structure", return_value=True) as mock_struct:
            hit = v.detect_high_quality_warning(blank, allow_structural_fallback=True)
        self.assertIsNotNone(hit)
        self.assertEqual(mock_struct.call_count, 1)

    def test_fishing_vision_pre_eat_dedup_toast_v_and_red_line(self) -> None:
        # 1. make_pre_eat_ready_fn on real FishingVision calls is_tool_visible only once.
        fv = fv_mod.FishingVision.__new__(fv_mod.FishingVision)
        fv._fullscreen = False
        fv._tool_tab = np.ones((10, 10, 3), dtype=np.uint8)
        fv._rod_action_templates = [np.ones((10, 10), dtype=np.uint8)]
        tab_calls = 0

        def _fake_vis(_f):
            nonlocal tab_calls
            tab_calls += 1
            return True

        ready_fn = fv_mod.make_pre_eat_ready_fn(fv, check_map=False, check_call_popup=False)
        self.assertIsNotNone(ready_fn)
        assert ready_fn is not None
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        with (
            patch.object(fv, "is_tool_visible", side_effect=_fake_vis),
            patch.object(fv, "rod_action_score", side_effect=AssertionError("should not score active rod when tab visible")),
        ):
            self.assertTrue(ready_fn(frame))
        self.assertEqual(tab_calls, 1)

        # 2. _is_map_blocking rejects all-zero frame fast.
        self.assertFalse(fv_mod._is_map_blocking(None, frame))

        # 3. score_catch_toast_frame matches BGR2HSV-V values on a synthetic toast.
        toast = np.full((720, 1280, 3), (120, 140, 150), dtype=np.uint8)
        toast[388:434, 66:220] = (35, 38, 42)
        cv2.putText(toast, "FISH", (74, 418), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (250, 250, 250), 2)
        cv2.circle(toast, (43, 411), 16, (240, 240, 240), 2)
        cv2.circle(toast, (43, 411), 9, (60, 180, 240), -1)
        self.assertGreater(fv_mod.score_catch_toast_frame(toast), 100.0)

        # 4. Vectorized detect_red_line detects thin vivid red line and rejects thick red block.
        canvas = np.full((720, 1280, 3), (130, 110, 60), dtype=np.uint8)
        cv2.line(canvas, (350, 180), (510, 330), (35, 35, 245), 2)
        self.assertIsNotNone(fv_mod.FishingVision.detect_red_line(canvas))
        block = np.full((720, 1280, 3), (130, 110, 60), dtype=np.uint8)
        block[200:340, 400:560] = (35, 35, 245)
        self.assertIsNone(fv_mod.FishingVision.detect_red_line(block))

    def test_coastal_samples_hdr_ttl_single_lighting_metrics_and_write_json(self) -> None:
        # 1. 60s TTL cache on _is_windows_hdr_enabled (on Windows).
        if os.name == "nt":
            now_t = [100.0]
            with (
                patch.object(cs_mod, "_query_windows_hdr_enabled", side_effect=[False, True]) as mock_q,
                patch.object(cs_mod.time, "monotonic", side_effect=lambda: now_t[0]),
                patch.object(cs_mod, "_HDR_CACHE_EXPIRES_AT", 0.0),
                patch.object(cs_mod, "_HDR_CACHE_VALUE", None),
            ):
                self.assertFalse(cs_mod._is_windows_hdr_enabled())
                now_t[0] = 130.0
                self.assertFalse(cs_mod._is_windows_hdr_enabled())
                self.assertEqual(mock_q.call_count, 1)
                now_t[0] = 165.0
                self.assertTrue(cs_mod._is_windows_hdr_enabled())
                self.assertEqual(mock_q.call_count, 2)

        # 2. maybe_capture_lighting_shift -> submit -> _upload_masked_frame computes _scene_lighting_metrics ONCE
        #    and does not leak internal `_lighting_metrics` into JPEG metadata.
        class _SyncThread:
            def __init__(self, target, args=(), kwargs=None, **_kw):
                self._target = target
                self._args = args
                self._kwargs = dict(kwargs or {})

            def start(self):
                self._target(*self._args, **self._kwargs)

        captured_payloads: list[bytes] = []

        class _FakeResp:
            def __enter__(self):
                return self

            def __exit__(self, *_a):
                return False

            def read(self, _n=256):
                return b"ok"

        def _fake_urlopen(req, timeout=8.0):
            captured_payloads.append(req.data)
            return _FakeResp()

        frame = np.full((720, 1280, 3), (170, 160, 150), dtype=np.uint8)
        env = {
            "PI_MAAPETIT_COASTAL_SAMPLES": "1",
            "PI_MAAPETIT_DEV_MODE": "0",
            "PI_MAAPETIT_COASTAL_UPLOAD_URL": "https://example.invalid/coastal-samples/upload",
            "PI_MAAPETIT_APP_VERSION": "0.1.99",
        }
        with tempfile.TemporaryDirectory() as td:
            qpath = Path(td) / "quota.json"
            with (
                patch.dict(os.environ, env, clear=False),
                patch.object(cs_mod.threading, "Thread", _SyncThread),
                patch.object(cs_mod, "collect_environment_metadata", return_value={"hdr": False}),
                patch.object(cs_mod, "diagnostic_image", return_value=(frame.copy(), (0, 0, 10, 10))),
                patch.object(cs_mod.urllib.request, "urlopen", side_effect=_fake_urlopen),
                patch.object(cs_mod, "_scene_lighting_metrics", wraps=cs_mod._scene_lighting_metrics) as spy_lm,
                patch.object(cs_mod, "write_json", wraps=cs_mod.write_json) as spy_write,
            ):
                collector = cs_mod.CoastalSampleCollector(mode="coastal", quota_path=qpath)
                collector._last_climate_check_at = -1000.0
                self.assertTrue(collector.maybe_capture_lighting_shift(frame))

            self.assertEqual(spy_lm.call_count, 1, "_scene_lighting_metrics should only run once")
            self.assertEqual(spy_write.call_count, 1, "_reserve_daily_slot should persist via file_io.write_json")
            self.assertEqual(len(captured_payloads), 1)
            meta = cs_mod.read_sample_metadata(captured_payloads[0])
            self.assertIsNotNone(meta)
            assert meta is not None
            self.assertNotIn("_lighting_metrics", meta)
            self.assertIn("scene", meta)


class TestFishingActionCorrectnessAndCaching(unittest.TestCase):
    def test_coastal_exhausted_recoveries_circuit_breaker_and_reset_on_confirmed_cast(self) -> None:
        action = cf_mod.CoastalFishingAction()
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        stamina_active = [True]

        rt = SimpleNamespace(
            stopped=False,
            capture=lambda: frame,
            sleep=lambda _s: None,
            log=lambda *a, **kw: None,
            find_text=lambda kw, **_: (object() if (stamina_active[0] and kw is cf_mod.NO_STAMINA_KEYWORDS) else None),
        )
        ad = SimpleNamespace(release=lambda: None)
        fv_fish = SimpleNamespace(
            tool_tab_ready=True,
            rod_action_ready=False,
            is_tool_visible=lambda _f: False,
            detect_bite=lambda _f: None,
        )
        det = SimpleNamespace(detect=lambda _f: None)
        fv_food = SimpleNamespace(ready=False)

        with (
            patch.object(cf_mod, "perform_safe_eat", return_value=(True, 1, frame)),
            patch.object(cf_mod, "retract_cast_and_wait", return_value=True),
        ):
            # 1st & 2nd stamina bounces attempt eat (exhausted_recoveries 0->1->2) and return "miss".
            o1, e1 = action._finish_cast_and_reel(
                rt, ad, fv_fish, det, fv_food,
                bite_timeout=1.0, reel_timeout=5.0, auto_eat=True,
                record_harvest=False, harvest_counts=Counter(), cast_idx=1,
            )
            o2, e2 = action._finish_cast_and_reel(
                rt, ad, fv_fish, det, fv_food,
                bite_timeout=1.0, reel_timeout=5.0, auto_eat=True,
                record_harvest=False, harvest_counts=Counter(), cast_idx=2,
            )
            # 3rd consecutive stamina bounce MUST hit MAX_EAT_ATTEMPTS circuit breaker -> "stop".
            o3, e3 = action._finish_cast_and_reel(
                rt, ad, fv_fish, det, fv_food,
                bite_timeout=1.0, reel_timeout=5.0, auto_eat=True,
                record_harvest=False, harvest_counts=Counter(), cast_idx=3,
            )
            self.assertEqual((o1, e1), ("miss", 1))
            self.assertEqual((o2, e2), ("miss", 1))
            self.assertEqual((o3, e3), ("stop", 0))
            self.assertEqual(action._exhausted_recoveries, cf_mod.MAX_EAT_ATTEMPTS)
            self.assertTrue(bool(action._last_stop_reason))

            # Confirmed cast (no stamina toast) resets _exhausted_recoveries back to 0.
            stamina_active[0] = False
            action._exhausted_recoveries = 1
            t_seq = [0.0]

            def _mono():
                t_seq[0] += 0.6
                return t_seq[0]

            with patch.object(cf_mod.task_time, "monotonic", side_effect=_mono):
                o4, _ = action._finish_cast_and_reel(
                    rt, ad, fv_fish, det, fv_food,
                    bite_timeout=0.5, reel_timeout=5.0, auto_eat=True,
                    record_harvest=False, harvest_counts=Counter(), cast_idx=4,
                )
            self.assertEqual(o4, "miss")
            self.assertEqual(action._exhausted_recoveries, 0)

    def test_bazaar_exhausted_recoveries_circuit_breaker_and_reset(self) -> None:
        action = bf_mod.BazaarBridgeFishingAction()
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        rt = SimpleNamespace(
            stopped=False,
            capture=lambda: frame,
            sleep=lambda _s: None,
            log=lambda *a, **kw: None,
            find_text=lambda kw, **_: (object() if kw is bf_mod.NO_STAMINA_KEYWORDS else None),
        )
        ad = SimpleNamespace(release=lambda: None)
        fv_fish = SimpleNamespace(
            tool_tab_ready=True,
            rod_action_ready=False,
            is_tool_visible=lambda _f: False,
            detect_bite=lambda _f: None,
        )
        det = SimpleNamespace(detect=lambda _f: None)
        fv_food = SimpleNamespace(ready=False)

        with patch.object(bf_mod, "perform_safe_eat", return_value=(True, 1, frame)):
            o1, e1 = action._finish_cast_and_reel(
                rt, ad, fv_fish, det, fv_food,
                active_side="left", bite_timeout=1.0, reel_timeout=5.0,
                auto_eat=True, record_harvest=False, harvest_counts=Counter(), cast_idx=1,
            )
            o2, e2 = action._finish_cast_and_reel(
                rt, ad, fv_fish, det, fv_food,
                active_side="left", bite_timeout=1.0, reel_timeout=5.0,
                auto_eat=True, record_harvest=False, harvest_counts=Counter(), cast_idx=2,
            )
            o3, e3 = action._finish_cast_and_reel(
                rt, ad, fv_fish, det, fv_food,
                active_side="left", bite_timeout=1.0, reel_timeout=5.0,
                auto_eat=True, record_harvest=False, harvest_counts=Counter(), cast_idx=3,
            )
        self.assertEqual((o1, e1), ("miss", 1))
        self.assertEqual((o2, e2), ("miss", 1))
        self.assertEqual((o3, e3), ("stop", 0))
        self.assertEqual(action._exhausted_recoveries, bf_mod.MAX_EAT_ATTEMPTS)
        self.assertTrue(bool(action._last_stop_reason))

    def test_finally_blocks_release_without_throwing_or_masking_errors(self) -> None:
        fwd = Binding("key", 0x57)
        right = Binding("key", 0x44)
        left = Binding("key", 0x41)
        back = Binding("key", 0x53)

        class _SafeReleaseAdapter:
            def __init__(self, *, use_release_binding: bool) -> None:
                self.bindings = {"forward": fwd, "right": right, "left": left, "backward": back}
                self.released_bindings: list = []
                self.released_keys: list[int] = []
                self.release_all_calls = 0
                if use_release_binding:
                    self.release_binding = self._rel_binding

            def check(self) -> None:
                pass

            def _down(self, _b) -> None:
                pass

            def _up(self, _b) -> None:
                raise NavigationError("_up must not be called in finally when release_binding/release_key exists")

            def wait(self, _s: float, *, restore: bool = False) -> None:
                raise NavigationError("focus lost during hold")

            def _rel_binding(self, b) -> None:
                self.released_bindings.append(b)

            def release_key(self, code: int) -> None:
                self.released_keys.append(code)

            def release(self) -> None:
                self.release_all_calls += 1

        # 1. CoastalFishingAction._hold_keys_timed with release_binding
        ad1 = _SafeReleaseAdapter(use_release_binding=True)
        with self.assertRaisesRegex(NavigationError, "focus lost during hold"):
            cf_mod.CoastalFishingAction._hold_keys_timed(ad1, ("forward", "right"), 0.5)
        self.assertEqual(ad1.released_bindings, [right, fwd])

        # 2. CoastalFishingAction._hold_keys_timed falling back to release_key
        ad2 = _SafeReleaseAdapter(use_release_binding=False)
        with self.assertRaisesRegex(NavigationError, "focus lost during hold"):
            cf_mod.CoastalFishingAction._hold_keys_timed(ad2, ("forward",), 0.5)
        self.assertEqual(ad2.released_keys, [0x57])

        # 3. BazaarBridgeFishingAction._hold_key_timed & _set_sprint
        bf = bf_mod.BazaarBridgeFishingAction()
        ad3 = _SafeReleaseAdapter(use_release_binding=True)
        with self.assertRaisesRegex(NavigationError, "focus lost during hold"):
            bf._hold_key_timed(ad3, "forward", 0.5)
        self.assertEqual(ad3.released_bindings, [fwd])

        ad4 = _SafeReleaseAdapter(use_release_binding=False)
        with patch.object(bf_mod, "_is_sprinting", return_value=False):
            with self.assertRaisesRegex(NavigationError, "focus lost during hold"):
                bf._set_sprint(ad4, np.zeros((10, 10, 3), dtype=np.uint8), 10.0, 0.0, want_sprint=True)
        self.assertEqual(ad4.released_keys, [bf_mod.VK_LSHIFT])

    def test_bazaar_bite_wait_and_aim_cache_static_masks_across_frames(self) -> None:
        action = bf_mod.BazaarBridgeFishingAction()
        frame = _make_bazaar_scene()
        water_m = np.zeros((720, 1280), dtype=np.uint8)
        bridge_m = np.zeros((720, 1280), dtype=np.uint8)
        search_m = np.zeros((720, 1280), dtype=np.uint8)
        dist_w = np.zeros((720, 1280), dtype=np.float32)

        # Simulate multiple escape checks (elapsed >= 2.8s, every 0.25s) in _finish_cast_and_reel:
        # build_bazaar_canal_search_mask must be called ONCE and reused on all ticks.
        cur_t = [0.0]

        def _mono():
            cur_t[0] += 0.20
            return cur_t[0]

        rt = SimpleNamespace(
            stopped=False,
            capture=lambda: frame,
            sleep=lambda _s: None,
            log=lambda *a, **kw: None,
            find_text=lambda *a, **kw: None,
        )
        ad = SimpleNamespace(release=lambda: None)
        fv_fish = SimpleNamespace(
            tool_tab_ready=False,
            rod_action_ready=False,
            is_tool_visible=lambda _f: False,
            detect_bite=lambda _f: None,
        )
        det = SimpleNamespace(detect=lambda _f: None)
        fv_food = SimpleNamespace(ready=False)

        bobber_calls: list[dict] = []
        fish_calls: list[dict] = []

        def _fake_bobber(_f, **kw):
            bobber_calls.append(kw)
            return (500.0, 240.0)

        def _fake_fish(_f, **kw):
            fish_calls.append(kw)
            return [
                cv_mod.FishShadow(
                    cx=505.0, cy=242.0, area_px=300, peak_contrast=80.0,
                    box=(490, 230, 30, 24), dist_to_player=160.0, is_gold=False, source="ai_fish",
                )
            ]

        with (
            patch.object(bf_mod.task_time, "monotonic", side_effect=_mono),
            patch.object(
                bf_mod,
                "build_bazaar_canal_search_mask",
                return_value=(water_m, bridge_m, search_m, dist_w),
            ) as mock_build,
            patch.object(bf_mod, "detect_bazaar_bobber", side_effect=_fake_bobber),
            patch.object(bf_mod, "detect_bazaar_canal_fish", side_effect=_fake_fish),
            patch.object(bf_mod, "retract_cast_and_wait", return_value=True),
        ):
            outcome, _ = action._finish_cast_and_reel(
                rt, ad, fv_fish, det, fv_food,
                active_side="left", bite_timeout=5.0, reel_timeout=5.0,
                auto_eat=False, record_harvest=False, harvest_counts=Counter(), cast_idx=1,
            )

        self.assertEqual(outcome, "miss")
        self.assertEqual(mock_build.call_count, 1, "bite-wait loop must cache static canal masks")
        self.assertGreaterEqual(len(bobber_calls), 3)
        for kw in bobber_calls:
            self.assertIs(kw["water_mask"], water_m)
            self.assertIs(kw["dist_water"], dist_w)
        for kw in fish_calls:
            self.assertIs(kw["water_mask"], water_m)
            self.assertIs(kw["bridge_mask"], bridge_m)
            self.assertIs(kw["search_mask"], search_m)

        # Also verify _fish_current_spot aiming callback caches static canal masks across aiming frames.
        aim_target = cv_mod.FishShadow(
            cx=505.0, cy=242.0, area_px=300, peak_contrast=80.0,
            box=(490, 230, 30, 24), dist_to_player=160.0, is_gold=False, source="ai_fish",
        )
        aim_fish_calls: list[dict] = []

        def _aim_stub(*_a, **kw):
            det_fn = kw["fish_detector"]
            # Invoke fish_detector 3 times across locked aiming frames.
            det_fn(frame)
            det_fn(frame)
            det_fn(frame)
            return cv_mod.AimResult("cancelled", frame, cancel_reason="timeout")

        spot_fish_seq = iter([[aim_target], [], []])

        def _spot_or_aim_fish(f, **kw):
            if "search_mask" in kw:
                aim_fish_calls.append(kw)
                return [aim_target]
            return next(spot_fish_seq, [])

        sampler = SimpleNamespace(
            maybe_capture_lighting_shift=lambda _f: False,
            submit=lambda *a, **kw: False,
        )
        ad_spot = SimpleNamespace(check=lambda: None, release=lambda: None)
        with (
            patch.object(
                bf_mod,
                "build_bazaar_canal_search_mask",
                return_value=(water_m, bridge_m, search_m, dist_w),
            ) as mock_aim_build,
            patch.object(bf_mod, "detect_bazaar_canal_fish", side_effect=_spot_or_aim_fish),
            patch.object(bf_mod, "aim_and_cast_reticle", side_effect=_aim_stub),
        ):
            status, _, _, _ = action._fish_current_spot(
                rt, ad_spot, SimpleNamespace(reticle_ready=True), fv_fish, det, fv_food, sampler,
                side="left", spot_label="南岸西角", max_catches=0, catches=0, casts=0,
                bite_timeout=5.0, reel_timeout=5.0, auto_eat=False, record_harvest=False,
                avoid_competition=False, harvest_counts=Counter(),
            )
        self.assertEqual(status, "done")
        self.assertEqual(mock_aim_build.call_count, 1, "aiming callback must build static masks once per cast")
        self.assertEqual(len(aim_fish_calls), 3)
        for kw in aim_fish_calls:
            self.assertIs(kw["water_mask"], water_m)
            self.assertIs(kw["bridge_mask"], bridge_m)
            self.assertIs(kw["search_mask"], search_m)


if __name__ == "__main__":
    unittest.main()
