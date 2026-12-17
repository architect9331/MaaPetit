"""Offline unit tests for low-angle backward-walk tree chopping vision, ROI mask, pitch calibration, and loop."""
from __future__ import annotations

from pathlib import Path
import unittest

import numpy as np

from maapetit.agent.chop_viewgen_ai import (
    CHOP_VIEWGEN_MODEL_PATH,
    ChopViewGenSegmenterAI,
    ViewGenSegResult,
    build_low_angle_chop_roi_mask,
    build_low_angle_line_roi_mask,
)
from maapetit.agent.tree_chopping_low_angle import (
    LOWANGLE_CANON_H,
    LOWANGLE_CANON_W,
    LOWANGLE_FEET_X,
    analyze_low_angle_masks,
    backward_camera_turn_sign,
    observe_low_angle_route,
)
from maapetit.agent.action.tree_chopping_low_angle import (
    DEFAULT_LOWANGLE_PITCH_UP_DY,
    lock_low_angle_pitch,
    parse_low_angle_pitch_up_dy,
)


def _blank_masks() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    shape = (LOWANGLE_CANON_H, LOWANGLE_CANON_W)
    return (
        np.zeros(shape, dtype=np.uint8),
        np.zeros(shape, dtype=np.uint8),
        np.zeros(shape, dtype=np.uint8),
    )


class _StubSegmenter:
    def __init__(self, result: ViewGenSegResult) -> None:
        self._res = result
        self.last_low_angle_roi: bool | None = None

    @property
    def ready(self) -> bool:
        return True

    def segment(self, bgr: np.ndarray, *, low_angle_roi: bool = True) -> ViewGenSegResult:
        self.last_low_angle_roi = low_angle_roi
        return self._res


class LowAngleRoiAndGeometryTest(unittest.TestCase):
    def test_under_feet_roi_masks_out_upper_scene_and_player(self) -> None:
        line_roi = build_low_angle_line_roi_mask(LOWANGLE_CANON_H, LOWANGLE_CANON_W)
        chop_roi = build_low_angle_chop_roi_mask(LOWANGLE_CANON_H, LOWANGLE_CANON_W)
        # Upper sky / distant trees strictly masked out (0)
        self.assertEqual(int(np.count_nonzero(line_roi[:490, :])), 0)
        self.assertEqual(int(np.count_nonzero(chop_roi[:450, :])), 0)
        # Center bottom road strip below feet strictly kept (255)
        self.assertEqual(int(line_roi[650, 640]), 255)
        # Left/right near-feet chop flanks kept (255)
        self.assertEqual(int(chop_roi[600, 450]), 255)
        self.assertEqual(int(chop_roi[600, 820]), 255)
        # Standing player torso masked out (0)
        self.assertEqual(int(line_roi[520, 640]), 0)
        self.assertEqual(int(chop_roi[520, 640]), 0)

    def test_straight_backward_rail_and_side_tiles(self) -> None:
        wl, soil, chop = _blank_masks()
        # Straight vertical white line at x=650 from y=585 to y=719
        wl[585:720, 638:662] = 255
        soil[585:720, 575:725] = 255
        # Left ready tile at (455, 600) and right upcoming tile at (820, 670)
        chop[575:625, 415:495] = 255
        chop[645:695, 780:860] = 255

        view = analyze_low_angle_masks(wl, soil, chop)
        self.assertIsNotNone(view.rail_x)
        assert view.rail_x is not None
        self.assertAlmostEqual(view.rail_x, 649.5, delta=3.0)
        self.assertAlmostEqual(view.rail_angle_deg, 0.0, delta=2.0)
        self.assertTrue(view.bottom_continues)
        self.assertIsNone(view.branch_side)
        self.assertFalse(view.dead_end_likely)
        self.assertEqual(len(view.tiles), 2)
        self.assertEqual(view.tiles[0].side, "left")
        self.assertEqual(view.tiles[1].side, "right")

    def test_right_and_left_90_degree_corners_and_turn_signs(self) -> None:
        # Right-going L-corner below feet (no bottom continuation past y=640)
        wl_r, soil_r, chop_r = _blank_masks()
        wl_r[595:625, 625:1080] = 255
        soil_r[575:645, 590:1100] = 255
        view_r = analyze_low_angle_masks(wl_r, soil_r, chop_r)
        self.assertEqual(view_r.branch_side, "right")
        self.assertFalse(view_r.bottom_continues)
        self.assertFalse(view_r.dead_end_likely)
        # Walking backwards (`S`), right branch becomes Screen-DOWN via CCW (-1) rotation
        self.assertEqual(backward_camera_turn_sign("right"), -1)

        # Left-going L-corner below feet
        wl_l, soil_l, chop_l = _blank_masks()
        wl_l[595:625, 200:655] = 255
        soil_l[575:645, 180:690] = 255
        view_l = analyze_low_angle_masks(wl_l, soil_l, chop_l)
        self.assertEqual(view_l.branch_side, "left")
        self.assertFalse(view_l.bottom_continues)
        self.assertFalse(view_l.dead_end_likely)
        # Walking backwards (`S`), left branch becomes Screen-DOWN via CW (+1) rotation
        self.assertEqual(backward_camera_turn_sign("left"), 1)

    def test_dead_end_detection(self) -> None:
        wl, soil, chop = _blank_masks()
        # Short stub ending at y=640 with no side branch and no soil below y=678
        wl[585:640, 630:650] = 255
        soil[580:655, 590:690] = 255
        view = analyze_low_angle_masks(wl, soil, chop)
        self.assertFalse(view.bottom_continues)
        self.assertIsNone(view.branch_side)
        self.assertTrue(view.dead_end_likely)

    def test_observe_enables_low_angle_roi(self) -> None:
        wl, soil, chop = _blank_masks()
        wl[590:720, 630:650] = 255
        soil[590:720, 580:700] = 255
        stub = _StubSegmenter(
            ViewGenSegResult(
                white_line_mask=wl,
                soil_mask=soil,
                chop_tile_mask=chop,
                water_mask=np.zeros_like(wl),
                white_line_px=int(np.count_nonzero(wl)),
                soil_px=int(np.count_nonzero(soil)),
                chop_tile_px=0,
                water_px=0,
            )
        )
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        view = observe_low_angle_route(frame, segmenter=stub)
        self.assertIsNotNone(view)
        self.assertTrue(stub.last_low_angle_roi)
        assert view is not None and view.rail_x is not None
        self.assertAlmostEqual(view.rail_x, LOWANGLE_FEET_X, delta=2.0)

    def test_parse_pitch_up_dy_and_lock_calibration(self) -> None:
        self.assertEqual(parse_low_angle_pitch_up_dy(None), DEFAULT_LOWANGLE_PITCH_UP_DY)
        self.assertEqual(parse_low_angle_pitch_up_dy("0"), 0)
        self.assertEqual(parse_low_angle_pitch_up_dy("1250"), 1250)
        self.assertEqual(parse_low_angle_pitch_up_dy("9999"), 2400)
        self.assertEqual(parse_low_angle_pitch_up_dy("-50"), 0)

        moves: list[tuple[int, int]] = []

        class _DummyRuntime:
            stopped = False
            controller = object()

            def sleep(self, _s: float) -> None:
                pass

        class _DummyAdapter:
            def check(self) -> None:
                pass

        import maapetit.agent.action.tree_chopping_low_angle as mod

        orig_rel = mod.relative_camera
        try:
            mod.relative_camera = lambda _c, dx, dy, **_kw: moves.append((dx, dy)) or True  # type: ignore[assignment]
            # pitch_up_dy=0 must not move camera at all (manual pitch preserved)
            lock_low_angle_pitch(_DummyRuntime(), _DummyAdapter(), pitch_up_dy=0)  # type: ignore[arg-type]
            self.assertEqual(moves, [])

            # pitch_up_dy=1000 pushes down to top-down stop (+dy) then lifts up (-dy summing to -1000)
            lock_low_angle_pitch(_DummyRuntime(), _DummyAdapter(), pitch_up_dy=1000)  # type: ignore[arg-type]
            pos_dy = [dy for _, dy in moves if dy > 0]
            neg_dy = [dy for _, dy in moves if dy < 0]
            self.assertGreaterEqual(len(pos_dy), 6)
            self.assertEqual(sum(neg_dy), -1000)
        finally:
            mod.relative_camera = orig_rel

    def test_bundled_viewgen_onnx_loads_and_infers(self) -> None:
        if not Path(CHOP_VIEWGEN_MODEL_PATH).is_file():
            self.skipTest("chop_viewgen_seg.onnx not deployed yet")
        seg = ChopViewGenSegmenterAI(model_path=CHOP_VIEWGEN_MODEL_PATH)
        try:
            self.assertTrue(seg.ready)
            res = seg.segment(np.zeros((720, 1280, 3), dtype=np.uint8), low_angle_roi=True)
            self.assertIsNotNone(res)
            assert res is not None
            self.assertEqual(res.white_line_mask.shape, (720, 1280))
            self.assertEqual(res.chop_tile_mask.shape, (720, 1280))
            # Pure black frame must produce 0 false positives
            self.assertEqual(res.white_line_px, 0)
            self.assertEqual(res.chop_tile_px, 0)
        finally:
            seg.close()


if __name__ == "__main__":
    unittest.main()
