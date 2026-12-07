"""Offline regression tests for AI fish detector, coastal ocean/pier segmentation, and pier bypass."""
from __future__ import annotations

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
import coastal_ai as ai_mod  # noqa: E402
import coastal_vision as cv_mod  # noqa: E402


class _FakeNet:
    """Deterministic fake cv2.dnn.Net returning synthetic YOLO (1, 6, N) outputs."""

    def __init__(self, detections_640x384: list[tuple[float, float, float, float, float, float]]):
        # Each tuple: (cx, cy, w, h, p_fish, p_gold) in 640x384 letterbox coordinates.
        self._dets = detections_640x384

    def setInput(self, _blob) -> None:
        pass

    def forward(self) -> np.ndarray:
        arr = np.zeros((1, 6, max(12, len(self._dets))), dtype=np.float32)
        for i, row in enumerate(self._dets):
            arr[0, :, i] = row
        return arr


class TestCoastalAIHelpers(unittest.TestCase):
    def test_fish_detector_unmaps_letterbox_respects_exclude_hud_pier_and_water_gate(self) -> None:
        if not hasattr(cv_mod.cv2, "cvtColor"):
            self.skipTest("requires real OpenCV runtime")

        # 1280x720 -> 640x360 with pad_y=12, scale=0.5.
        # Det 0: normal fish at 1280x720 (400, 300) -> letterbox (200, 162), size (40, 30)
        # Det 1: gold fish at 1280x720 (700, 260) -> letterbox (350, 142), size (44, 32)
        # Det 2: overlapping reticle at (500, 340) -> letterbox (250, 182) (must be excluded)
        # Det 3: on wooden pier at (960, 300) -> letterbox (480, 162) (must be excluded)
        # Det 4: wet-sand beach creature 50px outside water (x=870) -> letterbox (435, 162) (must be excluded by 22px water gate)
        det = ai_mod.FishDetectorAI(model_path=ai_mod.FISH_MODEL_PATH.with_name("__missing__.onnx"))
        det._net = _FakeNet(
            [
                (200.0, 162.0, 40.0, 30.0, 0.82, 0.05),
                (350.0, 142.0, 44.0, 32.0, 0.08, 0.76),
                (250.0, 182.0, 36.0, 28.0, 0.90, 0.01),
                (480.0, 162.0, 40.0, 30.0, 0.88, 0.02),
                (435.0, 162.0, 40.0, 30.0, 0.85, 0.02),
            ]
        )

        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        water = np.zeros((720, 1280), dtype=np.uint8)
        water[:, :820] = 255
        pier = np.zeros((720, 1280), dtype=np.uint8)
        pier[200:400, 900:1040] = 255

        hits = det.detect(
            frame,
            conf_fish=0.25,
            conf_gold=0.35,
            hud_mask=cv_mod.build_hud_mask(720, 1280),
            exclude_xy=(500.0, 340.0),
            water_mask=water,
            max_water_dist_px=22.0,
            pier_mask=pier,
        )
        self.assertEqual(len(hits), 2)
        golds = [h for h in hits if h.is_gold]
        normals = [h for h in hits if not h.is_gold]
        self.assertEqual(len(golds), 1)
        self.assertEqual(len(normals), 1)
        self.assertAlmostEqual(golds[0].cx, 700.0, delta=3.0)
        self.assertAlmostEqual(golds[0].cy, 260.0, delta=3.0)
        self.assertAlmostEqual(normals[0].cx, 400.0, delta=3.0)
        self.assertAlmostEqual(normals[0].cy, 300.0, delta=3.0)

    def test_analyze_pier_obstacle_distinguishes_ahead_pier_from_empty_or_tiny_noise(self) -> None:
        empty = np.zeros((720, 1280), dtype=np.uint8)
        self.assertFalse(ai_mod.analyze_pier_obstacle(empty).detected)

        tiny = np.zeros((720, 1280), dtype=np.uint8)
        tiny[120:160, 500:540] = 255
        self.assertFalse(ai_mod.analyze_pier_obstacle(tiny).detected)

        ahead_pier = np.zeros((720, 1280), dtype=np.uint8)
        ahead_pier[140:380, 480:780] = 255
        st = ai_mod.analyze_pier_obstacle(ahead_pier)
        self.assertTrue(st.detected)
        self.assertTrue(st.blocking_center)
        self.assertGreater(st.ahead_px, 40000)

    def test_bundled_onnx_models_load_from_bytes_and_infer_cleanly(self) -> None:
        if not hasattr(cv_mod.cv2, "dnn"):
            self.skipTest("requires OpenCV dnn module")
        if ai_mod.COASTAL_SEG_MODEL_PATH.is_file():
            seg = ai_mod.CoastalSegmenterAI()
            try:
                self.assertTrue(seg.ready)
                res = seg.segment(np.zeros((720, 1280, 3), dtype=np.uint8))
                self.assertIsNotNone(res)
                assert res is not None
                self.assertEqual(res.ocean_mask.shape, (720, 1280))
                self.assertEqual(res.pier_mask.shape, (720, 1280))
            finally:
                seg.close()
        if ai_mod.FISH_MODEL_PATH.is_file():
            det = ai_mod.FishDetectorAI()
            try:
                self.assertTrue(det.ready)
                hits = det.detect(np.zeros((720, 1280, 3), dtype=np.uint8))
                self.assertIsInstance(hits, list)
            finally:
                det.close()
        if ai_mod.RETICLE_CLS_MODEL_PATH.is_file():
            clf = ai_mod.ReticleClassifierAI()
            try:
                self.assertTrue(clf.ready)
                cls = clf.classify(np.zeros((720, 1280, 3), dtype=np.uint8), 640, 360)
                self.assertIsNotNone(cls)
                assert cls is not None
                self.assertIn(cls.label, ai_mod.RETICLE_CLASSES)
                self.assertAlmostEqual(sum(cls.probs), 1.0, places=4)
            finally:
                clf.close()

    def test_ort_ctypes_backend_matches_cv2_dnn_and_falls_back_cleanly(self) -> None:
        if not hasattr(cv_mod.cv2, "dnn"):
            self.skipTest("requires OpenCV dnn module")
        import ort_ctypes as ort_mod

        # 1. Fallback path: when ORT session creation returns None (e.g. missing DLL),
        # both detectors transparently fall back to opencv_dnn.
        if ai_mod.COASTAL_SEG_MODEL_PATH.is_file():
            with patch.object(ai_mod, "create_ort_session", return_value=None):
                seg_fb = ai_mod.CoastalSegmenterAI()
                try:
                    self.assertTrue(seg_fb.ready)
                    self.assertEqual(seg_fb.backend, "opencv_dnn")
                finally:
                    seg_fb.close()

        # 2. When bundled maafw/onnxruntime_maa.dll is present, verify ORT ctypes runs,
        # produces numerically equivalent outputs to cv2.dnn, and handles close() safely.
        dll = ort_mod.find_onnxruntime_dll()
        if dll is None:
            return

        rng = np.random.default_rng(42)
        frame = rng.integers(0, 256, size=(720, 1280, 3), dtype=np.uint8)

        if ai_mod.COASTAL_SEG_MODEL_PATH.is_file():
            seg_ort = ai_mod.CoastalSegmenterAI(prefer_ort=True)
            seg_cv = ai_mod.CoastalSegmenterAI(prefer_ort=False)
            try:
                self.assertEqual(seg_ort.backend, "onnxruntime")
                self.assertEqual(seg_cv.backend, "opencv_dnn")
                small = cv_mod.cv2.resize(frame, (seg_ort.input_w, seg_ort.input_h), interpolation=cv_mod.cv2.INTER_AREA)
                blob = cv_mod.cv2.dnn.blobFromImage(
                    small, 1.0 / 255.0, (seg_ort.input_w, seg_ort.input_h), swapRB=True, crop=False
                )
                out_ort = ai_mod._infer_net(seg_ort._net, blob)
                out_cv = ai_mod._infer_net(seg_cv._net, blob)
                self.assertEqual(out_ort.shape, out_cv.shape)
                self.assertLess(float(np.max(np.abs(out_ort - out_cv))), 5e-4)
            finally:
                seg_ort.close()
                seg_cv.close()

        if ai_mod.FISH_MODEL_PATH.is_file():
            det_ort = ai_mod.FishDetectorAI(prefer_ort=True)
            det_cv = ai_mod.FishDetectorAI(prefer_ort=False)
            try:
                self.assertEqual(det_ort.backend, "onnxruntime")
                self.assertEqual(det_cv.backend, "opencv_dnn")
                canvas, _, _, _ = det_ort._letterbox(frame)
                blob = cv_mod.cv2.dnn.blobFromImage(
                    canvas, 1.0 / 255.0, (det_ort.input_w, det_ort.input_h), swapRB=True, crop=False
                )
                out_ort = ai_mod._infer_net(det_ort._net, blob)
                out_cv = ai_mod._infer_net(det_cv._net, blob)
                self.assertEqual(out_ort.shape, out_cv.shape)
                # Class probabilities (rows 4..5) match within 5e-4; pixel coords (0..640) within 1e-2 px.
                self.assertLess(float(np.max(np.abs(out_ort[0, 4:, :] - out_cv[0, 4:, :]))), 5e-4)
                self.assertLess(float(np.max(np.abs(out_ort[0, :4, :] - out_cv[0, :4, :]))), 1e-2)
                # Closing twice must be idempotent and subsequent run() must fail cleanly.
                raw_sess = det_ort._net
                det_ort.close()
                det_ort.close()
                self.assertFalse(det_ort.ready)
                self.assertEqual(det_ort.backend, "none")
                with self.assertRaises(ort_mod.OrtCtypesError):
                    raw_sess.run(blob)
            finally:
                det_ort.close()
                det_cv.close()

        if ai_mod.RETICLE_CLS_MODEL_PATH.is_file():
            clf_ort = ai_mod.ReticleClassifierAI(prefer_ort=True)
            clf_cv = ai_mod.ReticleClassifierAI(prefer_ort=False)
            try:
                self.assertEqual(clf_ort.backend, "onnxruntime")
                self.assertEqual(clf_cv.backend, "opencv_dnn")
                r_ort = clf_ort.classify(frame, 640, 360)
                r_cv = clf_cv.classify(frame, 640, 360)
                self.assertIsNotNone(r_ort)
                self.assertIsNotNone(r_cv)
                assert r_ort is not None and r_cv is not None
                self.assertEqual(r_ort.label, r_cv.label)
                self.assertLess(
                    max(abs(a - b) for a, b in zip(r_ort.probs, r_cv.probs)),
                    5e-4,
                )
            finally:
                clf_ort.close()
                clf_cv.close()

    def test_pier_bypass_detours_inland_and_reacquires_same_ocean_side(self) -> None:
        action = cf_mod.CoastalFishingAction()
        yaws: list[int] = []
        held_keys: list[str] = []

        class _FakeRuntime:
            stopped = False
            controller = SimpleNamespace()

            def capture(self):
                return np.zeros((720, 1280, 3), dtype=np.uint8)

            def sleep(self, _s):
                pass

            def log(self, _m, **kw):
                pass

        class _FakeAdapter:
            bindings = {"forward": "forward", "backward": "backward", "left": "left", "right": "right"}

            def release(self):
                pass

            def _down(self, key):
                held_keys.append(f"down:{key}")

            def _up(self, key):
                held_keys.append(f"up:{key}")

        # Realistic closed-loop pier-watching glide relative to player (640, 420):
        # 1) Pier ahead overlapping player (x=0..760, y=40..220) -> glide diagonally forward+right
        # 2) Pier shifted left clear of player (x=0..530, y=140..320) -> release right, walk forward
        # 3) Pier beside player (x=0..530, y=280..440) -> keep walking forward
        # 4) Pier trailing edge passed player feet (x=0..530, y=450..640) -> switch to forward+left return
        # 5) Back on normal shoreline lane (ocean left x<480, no pier) -> done!
        ocean_inland = np.zeros((720, 1280), dtype=np.uint8)
        ocean_inland[:, :180] = 255
        ocean_shore = np.zeros((720, 1280), dtype=np.uint8)
        ocean_shore[:, :480] = 255

        p1 = np.zeros((720, 1280), dtype=np.uint8)
        p1[40:220, :760] = 255
        p2 = np.zeros((720, 1280), dtype=np.uint8)
        p2[140:320, :530] = 255
        p3 = np.zeros((720, 1280), dtype=np.uint8)
        p3[280:440, :530] = 255
        p4 = np.zeros((720, 1280), dtype=np.uint8)
        p4[450:640, :530] = 255
        p5 = np.zeros((720, 1280), dtype=np.uint8)

        seg_seq = iter([
            (ocean_inland, p1),
            (ocean_inland, p2),
            (ocean_inland, p3),
            (ocean_inland, p4),
            (ocean_inland, p5),
            (ocean_shore, p5),
            (ocean_shore, p5),
        ])

        t_now = [0.0]

        def _fake_mono():
            t_now[0] += 0.30
            return t_now[0]

        with (
            patch.object(cf_mod, "relative_camera", side_effect=lambda _c, dx, _dy: yaws.append(dx)),
            patch.object(cf_mod, "segment_coastal_scene", side_effect=lambda *_a, **_kw: next(seg_seq, (ocean_shore, p5))),
            patch.object(cf_mod, "coastal_scene_motion", return_value=12.0),
            patch.object(cf_mod.task_time, "monotonic", side_effect=_fake_mono),
            patch.object(action, "_hold_keys_timed", side_effect=lambda _a, keys, _s: held_keys.append(f"timed:{keys}")),
        ):
            ok = action._bypass_pier_obstacle(
                _FakeRuntime(),
                _FakeAdapter(),
                "left",
                desired_offset_px=150.0,
                near_feet_px=3000,
            )

        self.assertTrue(ok)
        # Closed-loop pier-watching glide uses ZERO camera yaw and glides forward+right -> forward -> forward+left!
        self.assertEqual(yaws, [])
        self.assertIn("timed:('backward', 'right')", held_keys)
        downs = [k for k in held_keys if k.startswith("down:")]
        self.assertIn("down:forward", downs)
        self.assertIn("down:right", downs)
        self.assertIn("down:left", downs)

    def test_pier_bypass_still_walks_forward_when_pier_exits_side_edge_in_phase1(self) -> None:
        action = cf_mod.CoastalFishingAction()
        fwd_ticks = {"n": 0}
        holding_fwd = {"on": False}

        class _FakeRuntime:
            stopped = False
            controller = SimpleNamespace()

            def capture(self):
                if holding_fwd["on"]:
                    fwd_ticks["n"] += 1
                return np.zeros((720, 1280, 3), dtype=np.uint8)

            def sleep(self, _s):
                pass

            def log(self, _m, **kw):
                pass

        class _FakeAdapter:
            bindings = {"forward": "forward", "backward": "backward", "left": "left", "right": "right"}

            def release(self):
                pass

            def _down(self, key):
                if key == "forward":
                    holding_fwd["on"] = True

            def _up(self, key):
                if key == "forward":
                    holding_fwd["on"] = False

        # Wide ramp exits side edge after Phase 1 -> empty pier mask when Phase 2 begins.
        # Phase 2 must NOT exit on tick 1; it must walk forward for the fallback pass duration.
        empty_pier = np.zeros((720, 1280), dtype=np.uint8)
        ocean_right = np.zeros((720, 1280), dtype=np.uint8)
        ocean_right[:, 820:] = 255
        t_now = [0.0]

        def _fake_mono():
            t_now[0] += 0.35
            return t_now[0]

        with (
            patch.object(cf_mod, "segment_coastal_scene", return_value=(ocean_right, empty_pier)),
            patch.object(cf_mod, "coastal_scene_motion", return_value=12.0),
            patch.object(cf_mod.task_time, "monotonic", side_effect=_fake_mono),
        ):
            ok = action._bypass_pier_obstacle(
                _FakeRuntime(), _FakeAdapter(), "right", desired_offset_px=150.0, near_feet_px=0
            )

        self.assertTrue(ok)
        # Must walk forward >= 6 ticks (~2.1s), never breaking on tick 1!
        self.assertGreaterEqual(fwd_ticks["n"], 6)

    def test_pier_bypass_returns_false_when_inland_route_stalls(self) -> None:
        action = cf_mod.CoastalFishingAction()

        class _FakeRuntime:
            stopped = False
            controller = SimpleNamespace()

            def capture(self):
                return np.zeros((720, 1280, 3), dtype=np.uint8)

            def sleep(self, _s):
                pass

            def log(self, _m, **kw):
                pass

        class _FakeAdapter:
            bindings = {"forward": "forward", "backward": "backward", "left": "left", "right": "right"}

            def release(self):
                pass

            def _down(self, _key):
                pass

            def _up(self, _key):
                pass

        blocked_pier = np.zeros((720, 1280), dtype=np.uint8)
        blocked_pier[140:380, 480:780] = 255
        empty_oc = np.zeros((720, 1280), dtype=np.uint8)

        with (
            patch.object(cf_mod, "relative_camera"),
            patch.object(cf_mod, "segment_coastal_scene", return_value=(empty_oc, blocked_pier)),
            patch.object(cf_mod, "coastal_scene_motion", return_value=0.2),
        ):
            ok = action._bypass_pier_obstacle(
                _FakeRuntime(),
                _FakeAdapter(),
                "left",
                desired_offset_px=150.0,
                near_feet_px=0,
            )

        self.assertFalse(ok)

    def test_aim_reticle_ai_center_nudge_converges_and_skips_when_already_centered(self) -> None:
        import coastal_vision as cv_mod
        import fishing_vision as fv_mod

        oc = np.full((720, 1280), 255, dtype=np.uint8)
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        fake_clock = [10.0]

        def _sleep(sec: float) -> None:
            fake_clock[0] += sec

        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture=lambda: frame,
            sleep=_sleep,
            find_text=lambda *a, **kw: None,
            log=lambda *a, **kw: None,
        )
        adapter = SimpleNamespace(release=lambda: None, check=lambda: None)
        fvision = SimpleNamespace(tool_tab_ready=False)

        coastal = cv_mod.CoastalVision()

        # Case 1: approach lands on outer rim at 556 (76px from live AI fish center 480)
        # -> conservative approach step (<=320) + 1 safe center-nudge to 510!
        moves_1: list[tuple[int, int]] = []
        seq_1 = iter([
            cv_mod.CastReticle("miss", 620, 340, 0.9, 0.45, 18, 120),
            cv_mod.CastReticle("hit", 556, 340, 0.95, 0.96, 0, 195),
            cv_mod.CastReticle("hit", 510, 340, 0.95, 0.97, 0, 198),
        ])
        coastal.detect_cast_reticle = lambda _f, **kw: next(seq_1, None)
        ai_fish_1 = cv_mod.FishShadow(480.0, 340.0, 400, 80.0, (460, 325, 40, 30), 160.0, False, "ai_fish")

        with (
            patch("navigation.controller.relative_camera", side_effect=lambda _c, dx, dy: (moves_1.append((dx, dy)), True)[1]),
            patch("task_control.task_time.monotonic", side_effect=lambda: fake_clock[0]),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "segment_open_ocean", return_value=oc),
            patch.object(cv_mod, "detect_fish_shadows", return_value=[ai_fish_1]),
        ):
            res1 = cv_mod.aim_and_cast_reticle(
                rt, adapter, coastal, fvision, mode="strict", initial_target=ai_fish_1, ocean_side="left"
            )

        self.assertEqual(res1.status, "hit_cast")
        self.assertLessEqual(abs(moves_1[0][0]), 320)
        self.assertEqual(res1.drop_xy, (510, 340))
        self.assertEqual(len(moves_1), 2)

        # Case 2: approach already lands near center at 492 (12px from 480) -> immediate release, zero extra nudge!
        moves_2: list[tuple[int, int]] = []
        seq_2 = iter([
            cv_mod.CastReticle("miss", 620, 340, 0.9, 0.45, 18, 120),
            cv_mod.CastReticle("hit", 492, 340, 0.95, 0.97, 0, 198),
        ])
        coastal.detect_cast_reticle = lambda _f, **kw: next(seq_2, None)
        with (
            patch("navigation.controller.relative_camera", side_effect=lambda _c, dx, dy: (moves_2.append((dx, dy)), True)[1]),
            patch("task_control.task_time.monotonic", side_effect=lambda: fake_clock[0]),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "segment_open_ocean", return_value=oc),
            patch.object(cv_mod, "detect_fish_shadows", return_value=[ai_fish_1]),
        ):
            res2 = cv_mod.aim_and_cast_reticle(
                rt, adapter, coastal, fvision, mode="strict", initial_target=ai_fish_1, ocean_side="left"
            )

        self.assertEqual(res2.status, "hit_cast")
        self.assertEqual(len(moves_2), 1)
        self.assertEqual(res2.drop_xy, (492, 340))

        # Case 3: tighter 18px off-center lock (>14px) -> triggers one safe center-nudge!
        moves_3: list[tuple[int, int]] = []
        seq_3 = iter([
            cv_mod.CastReticle("miss", 620, 340, 0.9, 0.45, 18, 120),
            cv_mod.CastReticle("hit", 498, 340, 0.95, 0.96, 0, 195),
            cv_mod.CastReticle("hit", 484, 340, 0.95, 0.97, 0, 198),
        ])
        coastal.detect_cast_reticle = lambda _f, **kw: next(seq_3, None)
        with (
            patch("navigation.controller.relative_camera", side_effect=lambda _c, dx, dy: (moves_3.append((dx, dy)), True)[1]),
            patch("task_control.task_time.monotonic", side_effect=lambda: fake_clock[0]),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "segment_open_ocean", return_value=oc),
            patch.object(cv_mod, "detect_fish_shadows", return_value=[ai_fish_1]),
        ):
            res3 = cv_mod.aim_and_cast_reticle(
                rt, adapter, coastal, fvision, mode="strict", initial_target=ai_fish_1, ocean_side="left"
            )

        self.assertEqual(res3.status, "hit_cast")
        self.assertEqual(len(moves_3), 2)
        self.assertEqual(res3.drop_xy, (484, 340))

    def test_aim_reticle_coarse_to_fine_and_cross_cast_gain_memory(self) -> None:
        import coastal_vision as cv_mod
        import fishing_vision as fv_mod

        oc = np.full((720, 1280), 255, dtype=np.uint8)
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        fake_clock = [40.0]

        def _sleep(sec: float) -> None:
            fake_clock[0] += sec

        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture=lambda: frame,
            sleep=_sleep,
            find_text=lambda *a, **kw: None,
            log=lambda *a, **kw: None,
        )
        adapter = SimpleNamespace(release=lambda: None, check=lambda: None)
        fvision = SimpleNamespace(tool_tab_ready=False)
        tracker = cv_mod.CoastalAdaptiveTracker()
        ai_fish = cv_mod.FishShadow(760.0, 340.0, 400, 82.0, (740, 325, 40, 30), 180.0, False, "ai_fish")

        # Cast 1: starts far on red shore (x=520 -> dist=240px) with true PC ratio ~2.0 counts/px.
        # Uncalibrated step 1 uses capped 0.78x (dx=360) -> moves 180px to x=700 (dist=60px),
        # learning gain_x = 0.55*3.2 + 0.45*2.0 = 2.66; step 2 (dist=60 <= 75) brakes with 0.55x!
        moves_1: list[tuple[int, int]] = []
        seq_1 = iter([
            cv_mod.CastReticle("red", 520, 340, 0.2, 0.7, 0, 400),
            cv_mod.CastReticle("miss", 700, 340, 0.9, 0.45, 16, 110),
            cv_mod.CastReticle("hit", 756, 340, 0.96, 0.97, 0, 198),
        ])
        coastal = cv_mod.CoastalVision()
        coastal.detect_cast_reticle = lambda _f, **kw: next(seq_1, None)

        with (
            patch("navigation.controller.relative_camera", side_effect=lambda _c, dx, dy: (moves_1.append((dx, dy)), True)[1]),
            patch("task_control.task_time.monotonic", side_effect=lambda: fake_clock[0]),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "segment_open_ocean", return_value=oc),
            patch.object(cv_mod, "detect_fish_shadows", return_value=[ai_fish]),
        ):
            res1 = cv_mod.aim_and_cast_reticle(
                rt, adapter, coastal, fvision, mode="strict", initial_target=ai_fish, ocean_side="right", tracker=tracker
            )

        self.assertEqual(res1.status, "hit_cast")
        self.assertEqual(len(moves_1), 2)
        # Step 1 (far, uncalibrated) capped <= 360; step 2 (near dist=60px) finely damped << step 1!
        self.assertEqual(moves_1[0][0], 360)
        self.assertLess(moves_1[1][0], 110)
        self.assertIsNotNone(tracker.reticle_gain_x)
        assert tracker.reticle_gain_x is not None
        self.assertLess(tracker.reticle_gain_x, 2.8)

        # Cast 2: reuses persisted gain_x from tracker immediately on step 1 -> smaller, accurate coarse step!
        moves_2: list[tuple[int, int]] = []
        seq_2 = iter([
            cv_mod.CastReticle("red", 560, 340, 0.2, 0.7, 0, 400),  # dist=200px (>150 -> 0.92x with learned gain)
            cv_mod.CastReticle("hit", 755, 340, 0.96, 0.97, 0, 198),
        ])
        coastal.detect_cast_reticle = lambda _f, **kw: next(seq_2, None)
        with (
            patch("navigation.controller.relative_camera", side_effect=lambda _c, dx, dy: (moves_2.append((dx, dy)), True)[1]),
            patch("task_control.task_time.monotonic", side_effect=lambda: fake_clock[0]),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "segment_open_ocean", return_value=oc),
            patch.object(cv_mod, "detect_fish_shadows", return_value=[ai_fish]),
        ):
            res2 = cv_mod.aim_and_cast_reticle(
                rt, adapter, coastal, fvision, mode="strict", initial_target=ai_fish, ocean_side="right", tracker=tracker
            )

        self.assertEqual(res2.status, "hit_cast")
        self.assertEqual(len(moves_2), 1)
        expected_dx = int(round(200.0 * tracker.reticle_gain_x * 0.92))
        self.assertLessEqual(abs(moves_2[0][0] - expected_dx), 35)

    def test_aim_reticle_ai_center_nudge_rolls_back_immediately_when_slipping_off_solid(self) -> None:
        import coastal_vision as cv_mod
        import fishing_vision as fv_mod

        oc = np.full((720, 1280), 255, dtype=np.uint8)
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        fake_clock = [20.0]

        def _sleep(sec: float) -> None:
            fake_clock[0] += sec

        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture=lambda: frame,
            sleep=_sleep,
            find_text=lambda *a, **kw: None,
            log=lambda *a, **kw: None,
        )
        adapter = SimpleNamespace(release=lambda: None, check=lambda: None)
        fvision = SimpleNamespace(tool_tab_ready=False)

        moves: list[tuple[int, int]] = []
        # Step 1 ("miss") observes live AI fish on the locked aiming camera and calibrates gain;
        # Step 2 hits outer rim at 550 (70px from live AI center 480) -> center-nudge slips to "miss"
        # -> immediately steps back (-cdx, -cdy) and releases on confirmed solid back_ret at (550, 340).
        seq = iter([
            cv_mod.CastReticle("miss", 620, 340, 0.90, 0.45, 18, 120),
            cv_mod.CastReticle("hit", 550, 340, 0.95, 0.96, 0, 195),
            cv_mod.CastReticle("miss", 495, 340, 0.90, 0.48, 16, 110),
            cv_mod.CastReticle("hit", 550, 340, 0.95, 0.96, 0, 195),
        ])
        coastal = cv_mod.CoastalVision()
        coastal.detect_cast_reticle = lambda _f, **kw: next(seq, None)
        ai_fish = cv_mod.FishShadow(480.0, 340.0, 400, 82.0, (460, 325, 40, 30), 160.0, False, "ai_fish")

        with (
            patch("navigation.controller.relative_camera", side_effect=lambda _c, dx, dy: (moves.append((dx, dy)), True)[1]),
            patch("task_control.task_time.monotonic", side_effect=lambda: fake_clock[0]),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "segment_open_ocean", return_value=oc),
            patch.object(cv_mod, "detect_fish_shadows", return_value=[ai_fish]),
        ):
            res = cv_mod.aim_and_cast_reticle(
                rt, adapter, coastal, fvision, mode="strict", initial_target=ai_fish, ocean_side="left"
            )

        self.assertEqual(res.status, "hit_cast")
        self.assertEqual(res.drop_xy, (550, 340))
        # Move 0: miss->hit approach; Move 1: center-nudge; Move 2: exact inverse rollback!
        self.assertEqual(len(moves), 3)
        self.assertEqual(moves[2], (-moves[1][0], -moves[1][1]))

    def test_aim_reticle_never_nudges_toward_stale_pre_aim_coordinates_on_frame1_hit(self) -> None:
        import coastal_vision as cv_mod
        import fishing_vision as fv_mod

        oc = np.full((720, 1280), 255, dtype=np.uint8)
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        fake_clock = [30.0]

        def _sleep(sec: float) -> None:
            fake_clock[0] += sec

        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture=lambda: frame,
            sleep=_sleep,
            find_text=lambda *a, **kw: None,
            log=lambda *a, **kw: None,
        )
        adapter = SimpleNamespace(release=lambda: None, check=lambda: None)
        fvision = SimpleNamespace(tool_tab_ready=False)

        moves: list[tuple[int, int]] = []
        # Holding LMB panned the camera so reticle opens ALREADY on solid "hit" at (342, 330),
        # while `initial_target` (293, 322) is stale pre-aim coordinates (49px away).
        # Must release immediately without nudging left toward stale pre-aim coords!
        coastal = cv_mod.CoastalVision()
        coastal.detect_cast_reticle = lambda _f, **kw: cv_mod.CastReticle("hit", 342, 330, 0.96, 0.97, 0, 195)
        pre_aim_fish = cv_mod.FishShadow(293.0, 322.0, 3390, 88.0, (265, 300, 56, 44), 350.0, False, "ai_fish")

        with (
            patch("navigation.controller.relative_camera", side_effect=lambda _c, dx, dy: (moves.append((dx, dy)), True)[1]),
            patch("task_control.task_time.monotonic", side_effect=lambda: fake_clock[0]),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "segment_open_ocean", return_value=oc),
            patch.object(cv_mod, "detect_fish_shadows", return_value=[]),
        ):
            res = cv_mod.aim_and_cast_reticle(
                rt, adapter, coastal, fvision, mode="strict", initial_target=pre_aim_fish, ocean_side="left"
            )

        self.assertEqual(res.status, "hit_cast")
        self.assertEqual(res.drop_xy, (342, 330))
        self.assertEqual(moves, [])

    def test_solid_ring_tolerates_bright_shallow_arc_while_rejecting_dashed_ring(self) -> None:
        import cv2
        import coastal_vision as cv_mod

        coastal = cv_mod.CoastalVision()
        self.assertTrue(coastal.reticle_ready)
        # Synthesize a solid white ellipse over a half-bright shallow-water background (left half bright
        # green, right half deep blue) so ring contrast dips on one arc (cov ~ 0.55..0.75, tr <= 6).
        frame = np.zeros((320, 320, 3), dtype=np.uint8)
        frame[:, :155] = (140, 175, 115)  # bright shallow green-teal
        frame[:, 155:] = (110, 75, 35)    # deep blue water
        cx, cy = 160, 150
        # Draw solid outer ring (rx=56, ry=34) centered at (cx, cy + 8)
        cv2.ellipse(frame, (cx, cy + 8), (56, 34), 0, 0, 360, (240, 245, 240), 3, cv2.LINE_AA)
        hsv_roi = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
        solid_ret = coastal._classify_bobber_ring(hsv_roi, 0, 0, 0.90, 1.0, cx, cy)
        self.assertIsNotNone(solid_ret)
        assert solid_ret is not None
        self.assertEqual(solid_ret.state, "hit")
        self.assertLessEqual(solid_ret.transitions, 10)

        # Now draw a 20-dash ring on dark water -> must remain "miss" even with crisp bright dashes.
        frame_dash = np.full((320, 320, 3), (110, 75, 35), dtype=np.uint8)
        for k in range(20):
            a0 = k * 18.0
            cv2.ellipse(frame_dash, (cx, cy + 8), (56, 34), 0, a0, a0 + 8.0, (240, 245, 240), 3, cv2.LINE_AA)
        dash_ret = coastal._classify_bobber_ring(cv2.cvtColor(frame_dash, cv2.COLOR_BGR2HSV), 0, 0, 0.90, 1.0, cx, cy)
        self.assertIsNotNone(dash_ret)
        assert dash_ret is not None
        self.assertEqual(dash_ret.state, "miss")
        self.assertGreater(dash_ret.transitions, 16)

    def test_red_reticle_detects_thin_dashed_ring_with_center_star_and_rejects_empty_ring(self) -> None:
        import cv2
        import coastal_vision as cv_mod

        coastal = cv_mod.CoastalVision()
        frame = np.full((720, 1280, 3), (110, 165, 115), dtype=np.uint8)
        cx, cy = 640, 360
        # Thin red dashed ellipse (~0.06 fill ratio, matching live invalid-cast reticle) + center star.
        for k in range(18):
            a0 = k * 20.0
            cv2.ellipse(frame, (cx, cy), (38, 28), 0, a0, a0 + 8.0, (55, 60, 225), 2, cv2.LINE_AA)
        cv2.circle(frame, (cx, cy), 3, (55, 60, 225), -1)
        with patch.object(cv_mod, "get_reticle_classifier", return_value=None):
            ret = coastal.detect_cast_reticle(frame)
            self.assertIsNotNone(ret)
            assert ret is not None
            self.assertEqual(ret.state, "red")
            self.assertLess(ret.score, 0.08)
            self.assertLessEqual(abs(ret.cx - cx), 4)
            self.assertLessEqual(abs(ret.cy - cy), 4)

            # Same red dashed ring WITHOUT center star must be rejected.
            frame_no_star = frame.copy()
            cv2.circle(frame_no_star, (cx, cy), 10, (110, 165, 115), -1)
            self.assertIsNone(coastal.detect_cast_reticle(frame_no_star))

    def test_reticle_ai_refines_solid_miss_red_and_rejects_none_clutter(self) -> None:
        import coastal_vision as cv_mod

        coastal = cv_mod.CoastalVision()
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        base_miss = cv_mod.CastReticle("miss", 500, 320, 0.88, 0.48, 8, 90)

        class _FakeClf:
            def __init__(self, label: str, conf: float):
                self._label = label
                self._conf = conf

            def classify(self, _bgr, _cx, _cy, *, vertical_scale=1.0):
                return ai_mod.ReticleClassification(self._label, self._conf, (0.0, 0.0, 0.0, 0.0))

        # 1. AI confidently upgrades bright-shallow solid ring from OpenCV "miss" -> "hit".
        with patch.object(cv_mod, "get_reticle_classifier", return_value=_FakeClf("solid", 0.96)):
            out = coastal._refine_white_reticle(frame, base_miss, 0.88, 1.0, 500, 312, 1.0)
            self.assertIsNotNone(out)
            assert out is not None
            self.assertEqual(out.state, "hit")

        # 2. AI confidently rejects bright surf foam ("none") -> None.
        with patch.object(cv_mod, "get_reticle_classifier", return_value=_FakeClf("none", 0.94)):
            self.assertIsNone(coastal._refine_white_reticle(frame, base_miss, 0.88, 1.0, 500, 312, 1.0))

        # 3. Low-confidence AI preserves OpenCV classification.
        with patch.object(cv_mod, "get_reticle_classifier", return_value=_FakeClf("solid", 0.55)):
            out = coastal._refine_white_reticle(frame, base_miss, 0.88, 1.0, 500, 312, 1.0)
            self.assertIsNotNone(out)
            assert out is not None
            self.assertEqual(out.state, "miss")

        # 4. Strong bobber match with dipped ring contrast recovers via high-confidence AI.
        with patch.object(cv_mod, "get_reticle_classifier", return_value=_FakeClf("solid", 0.95)):
            out = coastal._refine_white_reticle(frame, None, 0.82, 1.0, 500, 312, 1.0)
            self.assertIsNotNone(out)
            assert out is not None
            self.assertEqual(out.state, "hit")

    def test_aim_reticle_center_nudge_skips_distant_target_beyond_single_fish_lock_radius(self) -> None:
        import coastal_vision as cv_mod
        import fishing_vision as fv_mod

        oc = np.full((720, 1280), 255, dtype=np.uint8)
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        fake_clock = [40.0]

        def _sleep(sec: float) -> None:
            fake_clock[0] += sec

        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture=lambda: frame,
            sleep=_sleep,
            find_text=lambda *a, **kw: None,
            log=lambda *a, **kw: None,
        )
        adapter = SimpleNamespace(release=lambda: None, check=lambda: None)
        fvision = SimpleNamespace(tool_tab_ready=False)

        moves: list[tuple[int, int]] = []
        # Reticle turns solid at 575 (95px away from live AI fish at 480 > 78px lock radius)
        # -> release immediately on confirmed solid lock instead of dragging off to another fish.
        seq = iter([
            cv_mod.CastReticle("miss", 620, 340, 0.90, 0.45, 18, 120),
            cv_mod.CastReticle("hit", 575, 340, 0.95, 0.96, 0, 195),
        ])
        coastal = cv_mod.CoastalVision()
        coastal.detect_cast_reticle = lambda _f, **kw: next(seq, None)
        ai_fish = cv_mod.FishShadow(480.0, 340.0, 400, 82.0, (460, 325, 40, 30), 160.0, False, "ai_fish")

        with (
            patch("navigation.controller.relative_camera", side_effect=lambda _c, dx, dy: (moves.append((dx, dy)), True)[1]),
            patch("task_control.task_time.monotonic", side_effect=lambda: fake_clock[0]),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "segment_open_ocean", return_value=oc),
            patch.object(cv_mod, "detect_fish_shadows", return_value=[ai_fish]),
        ):
            res = cv_mod.aim_and_cast_reticle(
                rt, adapter, coastal, fvision, mode="strict", initial_target=ai_fish, ocean_side="left"
            )

        self.assertEqual(res.status, "hit_cast")
        self.assertEqual(res.drop_xy, (575, 340))
        self.assertEqual(len(moves), 1)


    def test_detect_and_segment_return_safely_if_closed_during_inference(self) -> None:
        if not hasattr(cv_mod.cv2, "cvtColor"):
            self.skipTest("requires real OpenCV runtime")
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)

        det = ai_mod.FishDetectorAI(
            model_path=ai_mod.FISH_MODEL_PATH.with_name("__missing__.onnx"),
            prefer_ort=False,
        )
        det._net = _FakeNet([])
        with patch.object(det, "_letterbox", side_effect=lambda bgr: (det.close(), (np.zeros((384, 640, 3), dtype=np.uint8), 0.5, 0, 12))[1]):
            self.assertEqual(det.detect(frame), [])

        seg = ai_mod.CoastalSegmenterAI(
            model_path=ai_mod.COASTAL_SEG_MODEL_PATH.with_name("__missing__.onnx"),
            prefer_ort=False,
        )
        seg._net = _FakeNet([])
        with patch.object(ai_mod.cv2, "resize", side_effect=lambda *a, **kw: (seg.close(), np.zeros((192, 320, 3), dtype=np.uint8))[1]):
            self.assertIsNone(seg.segment(frame))

    def test_get_ort_runtime_caches_explicit_dll_path(self) -> None:
        import tempfile
        from pathlib import Path
        import ort_ctypes as ort_mod

        with tempfile.TemporaryDirectory() as tmp:
            dll = Path(tmp) / "onnxruntime_maa.dll"
            dll.write_bytes(b"placeholder")
            created: list[Path] = []
            with (
                patch.object(ort_mod, "_RUNTIMES_BY_PATH", {}),
                patch.object(ort_mod, "find_onnxruntime_dll", return_value=dll),
                patch.object(ort_mod, "_OrtRuntime", side_effect=lambda p: (created.append(p), object())[1]),
            ):
                rt1 = ort_mod.get_ort_runtime(dll)
                rt2 = ort_mod.get_ort_runtime(dll)
                self.assertIsNotNone(rt1)
                self.assertIs(rt1, rt2)
                self.assertEqual(len(created), 1)

    def test_find_onnxruntime_dll_prefers_maafw_binary_path_on_windows(self) -> None:
        import os
        import tempfile
        from pathlib import Path
        import ort_ctypes as ort_mod

        if os.name != "nt":
            self.skipTest("find_onnxruntime_dll is Windows-only")
        with tempfile.TemporaryDirectory() as tmp:
            dll = Path(tmp) / "onnxruntime_maa.dll"
            dll.write_bytes(b"placeholder")
            with patch.dict(os.environ, {"MAAFW_BINARY_PATH": tmp}):
                self.assertEqual(ort_mod.find_onnxruntime_dll(), dll)


if __name__ == "__main__":
    unittest.main()
