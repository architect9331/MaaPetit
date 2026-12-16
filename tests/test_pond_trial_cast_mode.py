from __future__ import annotations

import math
import json
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import numpy as np

from maapetit.agent import inland_fishing_vision as vision
from maapetit.agent.action.inland_lake_fishing import _confirm_inland_fish
from maapetit.agent.coastal_ai import FishDetection
from maapetit.agent.coastal_vision import FishShadow
from tests._fishing_fakes import FakeRuntime
from tests.test_tree_chopping import _VirtualTileWorld
from maapetit.agent.action.inland_lake_fishing import _ContinuousLinePatrol
from maapetit.agent.navigation.line_contour import LineContour2DPlan


def fish(x: int, y: int) -> FishShadow:
    return FishShadow(x, y, 80, 50, (x - 5, y - 5, 10, 10), math.hypot(x - 640, y - 420))


class TrialCastModeTests(unittest.TestCase):
    def test_seven_tiles_is_opt_in_and_requires_connected_water(self):
        self.assertEqual(vision.normalize_trial_cast_mode(None), 'original')
        self.assertEqual(vision.normalize_trial_cast_mode('unknown'), 'original')
        water = np.full((720, 1280), 255, np.uint8)
        for target in (fish(1240, 180), fish(40, 180), fish(640, 165)):
            self.assertFalse(vision.is_ready_to_cast_inland(target, water_mask=water))
            self.assertTrue(vision.is_ready_to_cast_inland(target, water_mask=water, trial_cast_mode='seven_tiles'))
            self.assertFalse(vision.is_ready_to_cast_inland(target, trial_cast_mode='seven_tiles'))
        target = fish(1240, 180)
        self.assertEqual(vision.filter_castable_inland_fishes([target]), [])
        self.assertEqual(vision.filter_castable_inland_fishes([target], trial_cast_mode='seven_tiles'), [target])
        self.assertFalse(vision.is_ready_to_cast_inland(fish(1240, 171), water_mask=water, trial_cast_mode='seven_tiles'))
        water[:, 880:1020] = 0
        self.assertFalse(vision.is_ready_to_cast_inland(target, water_mask=water, trial_cast_mode='seven_tiles'))

    def test_confirmation_retries_only_in_enhanced_mode(self):
        target = fish(420, 420)
        for mode, success, attempts in [('seven_tiles', True, 2), ('original', False, 1)]:
            runtime = Mock(stopped=False)
            detector = Mock(side_effect=[[], [target]])
            result = _confirm_inland_fish(runtime, target, detector, target_quality='all', skip_zones=[], trial_cast_mode=vision.normalize_trial_cast_mode(mode))
            self.assertEqual(result is not None, success)
            self.assertEqual(runtime.capture.call_count, attempts)

    def test_water_crop_coordinates_and_threshold_do_not_leak_between_modes(self):
        image = np.full((720, 1280, 3), 150, np.uint8)
        water = np.full(image.shape[:2], 255, np.uint8)
        local = FishDetection(cx=31, cy=47, box=(26, 42, 10, 10), area_px=55, confidence=0.27, is_gold=False, dist_to_player=336)
        full_hit = FishDetection(cx=311, cy=352, box=(306, 347, 10, 10), area_px=55, confidence=0.27, is_gold=False, dist_to_player=336)
        net = Mock()
        with patch.object(vision, 'get_fish_detector', return_value=net):
            for mode in ('original', 'seven_tiles', 'original'):
                enhanced = mode == 'seven_tiles'
                net.reset_mock()
                net.detect.side_effect = [[full_hit], [local]] if enhanced else [[]]
                result = vision.detect_inland_fish_shadows(
                    image, water_mask=water, mask_route_line=False,
                    trial_cast_mode=vision.normalize_trial_cast_mode(mode), zoom_water=enhanced, water_crop_index=1,
                )
                self.assertEqual([c.kwargs['conf_fish'] for c in net.detect.call_args_list], [0.30, 0.25] if enhanced else [0.30])
                self.assertEqual([(f.cx, f.cy, f.box) for f in result], [(311, 352, (306, 347, 10, 10))] if enhanced else [])

    def test_crop_fallback_is_opt_in_and_single_region_per_call(self):
        image = np.full((720, 1280, 3), 150, np.uint8)
        water = np.full(image.shape[:2], 255, np.uint8)
        net = Mock()
        with patch.object(vision, 'get_fish_detector', return_value=net):
            net.detect.return_value = []
            vision.detect_inland_fish_shadows(image, water_mask=water, mask_route_line=False)
            self.assertEqual(net.detect.call_count, 1)
            net.reset_mock()
            vision.detect_inland_fish_shadows(image, water_mask=water, mask_route_line=False,
                                              trial_cast_mode='seven_tiles', zoom_water=False)
            self.assertEqual(net.detect.call_count, 1)
            net.reset_mock()
            vision.detect_inland_fish_shadows(image, water_mask=water, mask_route_line=False,
                                              trial_cast_mode='seven_tiles', zoom_water=True, water_crop_index=0)
            self.assertEqual(net.detect.call_count, 2)
            self.assertEqual(net.detect.call_args_list[1].args[0].shape[:2], (414, 720))


    def test_original_pivot_lock_regression_fixture_is_preserved(self):
        moves = []
        patrol = _ContinuousLinePatrol(camera_move_fn=lambda _c, dx, _dy: moves.append(dx))
        runtime, adapter, frame = FakeRuntime(), _VirtualTileWorld({}), np.zeros((720, 1280, 3), np.uint8)

        def step(bearing):
            return patrol.step(
                runtime, adapter, frame,
                LineContour2DPlan(found=True, at_dead_end=False, bearing_deg=bearing,
                                  preview_bearing_deg=bearing, reach_px=180.0),
                now=1.0, align_camera=True, loop_at_end=True, has_fish_candidate=False,
                enable_sprint=False,
            )

        step(-82.0)
        self.assertLess(moves[-1], 0)
        step(82.0)
        self.assertLess(moves[-1], 0)
        step(65.0)
        self.assertGreater(moves[-1], 0)

    def test_pipeline_declares_original_trial_mode(self):
        root = Path(__file__).resolve().parents[1]
        common = json.loads((root / 'resource' / 'pipeline' / 'common.json').read_text(encoding='utf-8'))
        self.assertEqual(common['MaaPetit_InlandLakeFishing']['custom_action_param']['trial_cast_mode'], 'original')
