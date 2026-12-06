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
        # Det 4: far inland at (1150, 300) -> letterbox (575, 162) (must be excluded by water_mask)
        det = ai_mod.FishDetectorAI(model_path=ai_mod.FISH_MODEL_PATH.with_name("__missing__.onnx"))
        det._net = _FakeNet(
            [
                (200.0, 162.0, 40.0, 30.0, 0.82, 0.05),
                (350.0, 142.0, 44.0, 32.0, 0.08, 0.76),
                (250.0, 182.0, 36.0, 28.0, 0.90, 0.01),
                (480.0, 162.0, 40.0, 30.0, 0.88, 0.02),
                (575.0, 162.0, 40.0, 30.0, 0.85, 0.02),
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
            max_water_dist_px=120.0,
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
            self.assertTrue(seg.ready)
            res = seg.segment(np.zeros((720, 1280, 3), dtype=np.uint8))
            self.assertIsNotNone(res)
            assert res is not None
            self.assertEqual(res.ocean_mask.shape, (720, 1280))
            self.assertEqual(res.pier_mask.shape, (720, 1280))
        if ai_mod.FISH_MODEL_PATH.is_file():
            det = ai_mod.FishDetectorAI()
            self.assertTrue(det.ready)
            hits = det.detect(np.zeros((720, 1280, 3), dtype=np.uint8))
            self.assertIsInstance(hits, list)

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

    def test_stationary_aim_ai_center_nudge_converges_and_skips_when_already_centered(self) -> None:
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
                rt, adapter, coastal, fvision, mode="stationary", initial_target=ai_fish_1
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
                rt, adapter, coastal, fvision, mode="stationary", initial_target=ai_fish_1
            )

        self.assertEqual(res2.status, "hit_cast")
        self.assertEqual(len(moves_2), 1)
        self.assertEqual(res2.drop_xy, (492, 340))

    def test_stationary_aim_ai_center_nudge_rolls_back_when_slipping_off_solid(self) -> None:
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
                rt, adapter, coastal, fvision, mode="stationary", initial_target=ai_fish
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


if __name__ == "__main__":
    unittest.main()
