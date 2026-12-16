from __future__ import annotations

import unittest

import numpy as np

from maapetit.agent.navigation import water_edge as we


def _pond_mask(shape: tuple[int, int]) -> np.ndarray:
    """Right-side pond with the default player on its left-hand land bank."""
    h, w = shape
    mask = np.zeros((h, w), dtype=np.uint8)
    mask[int(h * 100 / 720) : int(h * 650 / 720), int(w * 650 / 1280) : int(w * 1200 / 1280)] = 255
    return mask


class WaterEdgeTests(unittest.TestCase):
    def test_ribbon_keeps_offset_band_on_land_and_rejects_tiny_masks(self) -> None:
        mask = _pond_mask((720, 1280))
        ribbon = we.build_water_edge_ribbon((720, 1280, 3), mask)

        self.assertIsNotNone(ribbon)
        assert ribbon is not None
        self.assertEqual(int(np.count_nonzero(ribbon & mask)), 0)
        self.assertGreater(int(np.count_nonzero(ribbon)), 5000)
        _ys, xs = np.where(ribbon > 0)
        self.assertTrue(np.any(xs < 650))

        tiny = np.zeros_like(mask)
        tiny[100:110, 650:670] = 255
        self.assertIsNone(we.build_water_edge_ribbon((720, 1280, 3), tiny))
        self.assertIsNone(we.build_water_edge_ribbon((720, 1280, 3), None))

    def test_water_on_right_is_detected_and_locked_direction_never_silently_reverses(self) -> None:
        mask = _pond_mask((720, 1280))
        self.assertEqual(we.detect_water_side(mask), 1)

        forward = we.plan_water_edge_contour_2d(np.zeros((720, 1280, 3), np.uint8), mask, locked_water_side=1)
        self.assertTrue(forward.found)
        self.assertFalse(forward.search_turn)
        self.assertLess(abs(forward.bearing_deg), 45.0)
        self.assertLess(forward.seed_xy[0], 650.0, "must attach to the near bank, not the opposite bank")

        reverse_requested = we.plan_water_edge_contour_2d(
            np.zeros((720, 1280, 3), np.uint8), mask, locked_water_side=-1,
        )
        self.assertTrue(reverse_requested.found)
        self.assertFalse(reverse_requested.search_turn)
        self.assertAlmostEqual(reverse_requested.bearing_deg, 176.0)
        self.assertEqual(reverse_requested.reach_px, 0.0)

    def test_no_forward_bank_in_view_returns_in_place_search_toward_locked_direction(self) -> None:
        mask = np.zeros((720, 1280), dtype=np.uint8)
        mask[540:700, 650:1200] = 255
        frame = np.zeros((720, 1280, 3), np.uint8)

        right_turn = we.plan_water_edge_contour_2d(frame, mask, locked_water_side=-1)
        left_turn = we.plan_water_edge_contour_2d(frame, mask, locked_water_side=1)

        self.assertTrue(right_turn.found and right_turn.search_turn)
        self.assertAlmostEqual(right_turn.bearing_deg, 88.0)
        self.assertTrue(left_turn.found and left_turn.search_turn)
        self.assertAlmostEqual(left_turn.bearing_deg, -88.0)

    def test_cross_water_filter_rejects_the_opposite_bank_but_allows_near_bank(self) -> None:
        mask = _pond_mask((720, 1280))
        self.assertTrue(we._segment_crosses_water(mask, (640.0, 450.0), (1220.0, 450.0)))
        self.assertFalse(we._segment_crosses_water(mask, (640.0, 450.0), (600.0, 450.0)))

    def test_1610_frame_uses_scaled_player_anchor_and_pixel_space_water_samples(self) -> None:
        mask = _pond_mask((1200, 1600))
        frame = np.zeros((1200, 1600, 3), np.uint8)

        self.assertEqual(we.detect_water_side(mask), 1)
        plan = we.plan_water_edge_contour_2d(frame, mask, locked_water_side=1)
        self.assertTrue(plan.found)
        self.assertFalse(plan.search_turn)
        self.assertLess(abs(plan.bearing_deg), 45.0)
        # The near-bank seed is on land just left of the water and follows the 1280x720 reference
        # geometry after converting the player anchor to live (1600x1200) pixels.
        self.assertLess(plan.seed_xy[0], 1600 * 650 / 1280)
        self.assertAlmostEqual(plan.seed_xy[0] / 1.25, 612.0, delta=16.0)
        self.assertAlmostEqual(plan.seed_xy[1] / (1200 / 720), 424.0, delta=16.0)


if __name__ == "__main__":
    unittest.main()
