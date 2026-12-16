from __future__ import annotations

import math
import json
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import numpy as np

from maapetit.agent import inland_fishing_vision as vision
from maapetit.agent.action.inland_lake_fishing import (
    _confirm_inland_fish,
    _select_inland_confirm_detector,
)
from maapetit.agent.coastal_ai import FishDetection
from maapetit.agent.coastal_vision import FishShadow
from tests._fishing_fakes import FakeRuntime


def fish(x: int, y: int) -> FishShadow:
    return FishShadow(x, y, 80, 50, (x - 5, y - 5, 10, 10), math.hypot(x - 640, y - 420))


class TrialCastModeTests(unittest.TestCase):
    def test_crop_only_supplement_skips_full_frame_and_normalized_full_frame_inference(self):
        image = np.full((720, 1280, 3), 150, np.uint8)
        water = np.full(image.shape[:2], 255, np.uint8)
        net = Mock()
        with patch.object(vision, 'get_fish_detector', return_value=net):
            net.detect.return_value = []
            result = vision.detect_inland_fish_shadows(
                image,
                water_mask=water,
                mask_route_line=False,
                trial_cast_mode='seven_tiles',
                zoom_water=True,
                water_crop_index=0,
                crop_only=True,
            )
        self.assertEqual(net.detect.call_count, 1)
        self.assertEqual(net.detect.call_args_list[0].args[0].shape[:2], (414, 720))
        self.assertEqual(net.detect.call_args_list[0].kwargs['conf_fish'], vision.INLAND_AI_CONF_FISH)
        self.assertEqual(result, [])

    def test_crop_only_is_opt_in_and_regular_calls_keep_full_frame_detection(self):
        image = np.full((720, 1280, 3), 150, np.uint8)
        water = np.full(image.shape[:2], 255, np.uint8)
        net = Mock()
        with patch.object(vision, 'get_fish_detector', return_value=net):
            net.detect.return_value = []
            vision.detect_inland_fish_shadows(
                image, water_mask=water, mask_route_line=False,
                trial_cast_mode='seven_tiles', zoom_water=True,
            )
        self.assertEqual(net.detect.call_count, 2)
        self.assertEqual([call.args[0].shape[:2] for call in net.detect.call_args_list],
                         [(720, 1280), (414, 720)])

    def test_crop_detection_records_the_actual_crop_index(self):
        image = np.full((720, 1280, 3), 150, np.uint8)
        water = np.full(image.shape[:2], 255, np.uint8)
        local = FishDetection(cx=31, cy=200, box=(26, 195, 10, 10), area_px=55,
                              confidence=0.44, is_gold=False, dist_to_player=250)
        net = Mock()
        with patch.object(vision, 'get_fish_detector', return_value=net):
            net.detect.side_effect = [[], [local]]
            detections = vision.detect_inland_fish_shadows(
                image, water_mask=water, mask_route_line=False,
                trial_cast_mode='seven_tiles', zoom_water=True, water_crop_index=0,
            )
        crop_fish = next(item for item in detections if item.source == 'ai_water_crop')
        self.assertEqual(detections.crop_indices[(crop_fish.cx, crop_fish.cy)], 0)

    def test_confirmation_uses_recorded_crop_not_vertical_guess(self):
        image = np.full((720, 1280, 3), 150, np.uint8)
        water = np.full(image.shape[:2], 255, np.uint8)
        # Crop 0 covers x >= 1000 at y=400; the old y-only selector chose crop 1,
        # whose x range [280, 1000) cannot contain this target.
        local = FishDetection(cx=1080, cy=350, box=(1060, 330, 40, 40), area_px=500,
                              confidence=0.5, is_gold=False, dist_to_player=470)
        net = Mock()
        with patch.object(vision, 'get_fish_detector', return_value=net):
            net.detect.side_effect = [[], [local]]
            detections = vision.detect_inland_fish_shadows(
                image, water_mask=water, mask_route_line=False,
                trial_cast_mode='seven_tiles', zoom_water=True, water_crop_index=0,
            )
        target = next(item for item in detections if item.source == 'ai_water_crop')
        runtime = FakeRuntime(frames=[image])
        calls = []

        def confirm(frame):
            calls.append(frame)
            return detections

        confirmed = _confirm_inland_fish(
            runtime, target, lambda _frame: [], target_quality='all', skip_zones=[],
            trial_cast_mode='seven_tiles', confirm_detector=confirm,
        )
        self.assertIsNotNone(confirmed)
        self.assertEqual(len(calls), 1)

    def test_crop_confirmation_asks_builtin_detector_to_segment_the_new_frame(self):
        target = FishShadow(1080, 350, 80, 50, (1075, 345, 10, 10), 470, source='ai_water_crop')
        patrol = vision.InlandFishDetections([target])
        patrol.crop_indices[(target.cx, target.cy)] = 1
        fallback = Mock(return_value=[])
        crop_detect = Mock(return_value=[target])
        detector = _select_inland_confirm_detector(
            detect_fish=fallback,
            detect_fish_with_water=crop_detect,
            best_fish=target,
            patrol_detections=patrol,
            trial_cast_mode='seven_tiles',
            injected_detector=False,
        )

        fresh_frame = np.ones((720, 1280, 3), np.uint8)
        self.assertEqual(detector(fresh_frame), [target])
        fallback.assert_not_called()
        # water_mask=None makes the built-in detector segment fresh_frame itself;
        # the patrol frame's mask must never be stretched onto this confirmation frame.
        crop_detect.assert_called_once_with(
            fresh_frame,
            water_mask=None,
            zoom_water=True,
            water_crop_index=1,
            crop_only=True,
        )

    def test_injected_detector_keeps_its_detector_for_crop_labelled_target(self):
        target = FishShadow(1080, 350, 80, 50, (1075, 345, 10, 10), 470, source='ai_water_crop')
        patrol = vision.InlandFishDetections([target])
        patrol.crop_indices[(target.cx, target.cy)] = 0

        def injected(_img):
            return [target]

        crop_detect = Mock(return_value=[target])
        detector = _select_inland_confirm_detector(
            detect_fish=injected,
            detect_fish_with_water=crop_detect,
            best_fish=target,
            patrol_detections=patrol,
            trial_cast_mode='seven_tiles',
            injected_detector=True,
        )

        self.assertIs(detector, injected)
        self.assertEqual(detector(np.zeros((720, 1280, 3), np.uint8)), [target])
        crop_detect.assert_not_called()

    def test_crop_confirmation_falls_back_without_recorded_crop_index(self):
        target = FishShadow(1080, 350, 80, 50, (1075, 345, 10, 10), 470, source='ai_water_crop')
        fallback = Mock(return_value=[])
        detector = _select_inland_confirm_detector(
            detect_fish=fallback,
            detect_fish_with_water=Mock(return_value=[target]),
            best_fish=target,
            patrol_detections=vision.InlandFishDetections([target]),
            trial_cast_mode='seven_tiles',
            injected_detector=False,
        )

        self.assertIs(detector, fallback)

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

    def test_crop_coordinates_and_threshold_do_not_leak_between_modes(self):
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
                self.assertTrue(net.detect.call_args_list)
                self.assertTrue(all(c.kwargs['conf_fish'] == vision.INLAND_AI_CONF_FISH for c in net.detect.call_args_list))
                self.assertEqual([(f.cx, f.cy, f.box) for f in result], [(311, 352, (306, 347, 10, 10))] if enhanced else [])

    def test_crop_only_supplement_is_opt_in_and_single_region_per_call(self):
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


    def test_pipeline_declares_original_trial_mode(self):
        root = Path(__file__).resolve().parents[1]
        common = json.loads((root / 'resource' / 'pipeline' / 'common.json').read_text(encoding='utf-8'))
        self.assertEqual(common['MaaPetit_InlandLakeFishing']['custom_action_param']['trial_cast_mode'], 'original')
