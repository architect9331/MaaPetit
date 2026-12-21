"""Pre-calibration orientation: face the pond with WASD before the mapping scan."""
from __future__ import annotations

import os
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

import numpy as np

from maapetit.agent.action import cast_aim_mapping as mapping_mod
from maapetit.agent.action import inland_lake_fishing as inland_mod
from maapetit.agent.cast_aim_calibration import CastAimGainStore
from maapetit.agent.coastal_vision import CoastalAdaptiveTracker


def _mask_with_rect(x0: int, y0: int, x1: int, y1: int) -> np.ndarray:
    mask = np.zeros((720, 1280), dtype=np.uint8)
    mask[y0:y1, x0:x1] = 1
    return mask


def _front_water_mask() -> np.ndarray:
    return _mask_with_rect(200, 150, 1080, 450)


def _left_water_mask(near_x: int = 600) -> np.ndarray:
    """Water on the left; the bank's right-most water column is `near_x`."""
    return _mask_with_rect(100, 150, near_x, 600)


def _right_water_mask(near_x: int = 680) -> np.ndarray:
    """Water on the right; the bank's left-most water column is `near_x`."""
    return _mask_with_rect(near_x, 150, 1180, 600)


def _behind_water_mask() -> np.ndarray:
    return _mask_with_rect(150, 480, 1130, 650)


def _front_left_water_mask() -> np.ndarray:
    return _mask_with_rect(100, 100, 550, 200)


class _FakeAdapter:
    """Movement-binding stand-in; the actual key pulses are replaced in tests."""

    def __init__(self) -> None:
        self.bindings = {key: object() for key in ("left", "right", "forward", "backward")}


class _FakeRuntime:
    def __init__(self) -> None:
        self.frame_viewport = SimpleNamespace(content_size=(1280, 720))
        self.controller = object()
        self.stopped = False
        self.messages: list[str] = []
        self.sleeps: list[float] = []

    def capture(self):
        return np.zeros((720, 1280, 3), dtype=np.uint8)

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(float(seconds))

    def log(self, text: str, *, detail: bool = False, after_stop: bool = False) -> None:
        self.messages.append(text)


class CastAimWaterOrientationTests(TestCase):
    def _run_helper(
        self,
        masks: list[object],
        *,
        max_moves: int = 8,
        stop_after_first_move: bool = False,
        pulse_error: Exception | None = None,
    ):
        runtime = _FakeRuntime()
        adapter = _FakeAdapter()
        pulses: list[tuple[tuple[str, ...], float]] = []
        frame_masks = list(masks)

        def segment(_frame) -> SimpleNamespace | None:
            item = frame_masks.pop(0) if len(frame_masks) > 1 else frame_masks[0]
            if item is None:
                return None
            if isinstance(item, SimpleNamespace):
                return item
            return SimpleNamespace(water_mask=item)

        def pulse(use_adapter, keys, duration) -> None:
            pulses.append((tuple(keys), float(duration)))
            self.assertIs(use_adapter, adapter)
            if pulse_error is not None:
                raise pulse_error
            if stop_after_first_move:
                runtime.stopped = True

        with (
            patch.object(inland_mod, "_hold_keys_pulse", side_effect=pulse),
            patch.object(inland_mod, "_show_approach"),
            patch.object(inland_mod, "relative_camera") as mouse,
            patch.object(inland_mod, "CAST_AIM_WATER_FACING_MAX_MOVES", max_moves),
        ):
            ready = inland_mod._ensure_inland_cast_aim_faces_water(runtime, adapter, segment)
        mouse.assert_not_called()
        return ready, runtime, pulses

    def test_already_facing_water_does_not_press_wasd(self) -> None:
        ready, runtime, pulses = self._run_helper([_front_water_mask(), _front_water_mask()])
        self.assertTrue(ready)
        self.assertEqual(pulses, [])
        self.assertTrue(
            any("无需 WASD 移动" in message for message in runtime.messages),
            runtime.messages,
        )

    def test_segmenter_unavailable_fails_fast_without_wasd(self) -> None:
        ready, runtime, pulses = self._run_helper([None])
        self.assertFalse(ready)
        self.assertEqual(pulses, [])
        self.assertTrue(
            any("分割器不可用" in message for message in runtime.messages),
            runtime.messages,
        )
        self.assertTrue(
            any("不会在错误朝向下开始标定" in message for message in runtime.messages),
            runtime.messages,
        )

    def test_segmenter_unavailable_never_falls_back_to_backward_search(self) -> None:
        ready, _runtime, pulses = self._run_helper(
            [None, _left_water_mask(), _left_water_mask()]
        )
        self.assertFalse(ready)
        self.assertEqual(pulses, [])

    def test_missing_water_mask_fails_fast(self) -> None:
        ready, runtime, pulses = self._run_helper([SimpleNamespace(water_mask=None)])
        self.assertFalse(ready)
        self.assertEqual(pulses, [])
        self.assertTrue(
            any("未获得有效水面掩膜" in message for message in runtime.messages),
            runtime.messages,
        )
        self.assertTrue(
            any("不会在错误朝向下开始标定" in message for message in runtime.messages),
            runtime.messages,
        )

    def test_forward_cone_accepts_water_ahead_and_rejects_water_beside(self) -> None:
        left = _left_water_mask()
        self.assertTrue(inland_mod._cast_aim_water_faces_heading(left, (-1.0, 0.0)))
        self.assertFalse(inland_mod._cast_aim_water_faces_heading(left, (0.0, -1.0)))
        self.assertFalse(inland_mod._cast_aim_water_faces_heading(left, (1.0, 0.0)))
        self.assertFalse(
            inland_mod._cast_aim_water_faces_heading(_left_water_mask(400), (-1.0, 0.0))
        )
        self.assertFalse(inland_mod._cast_aim_water_faces_heading(None, (-1.0, 0.0)))

    def test_face_water_keys_follow_nearest_water_side(self) -> None:
        self.assertEqual(inland_mod._cast_aim_face_water_keys(_left_water_mask()), ("left",))
        self.assertEqual(inland_mod._cast_aim_face_water_keys(_right_water_mask()), ("right",))
        self.assertEqual(
            inland_mod._cast_aim_face_water_keys(_behind_water_mask()), ("backward",)
        )
        self.assertEqual(
            inland_mod._cast_aim_face_water_keys(_front_water_mask()), ("forward",)
        )
        self.assertEqual(
            set(inland_mod._cast_aim_face_water_keys(_front_left_water_mask())),
            {"left", "forward"},
        )
        self.assertEqual(inland_mod._cast_aim_face_water_keys(None), ())

    def test_left_water_approach_is_confirmed_while_water_stays_left(self) -> None:
        masks = [
            _left_water_mask(400),
            _left_water_mask(430),
            _left_water_mask(460),
            _left_water_mask(490),
            _left_water_mask(520),
            _left_water_mask(520),
        ]
        for mask in masks:
            # The walking-only screen-up probe never sees this side water.
            self.assertFalse(inland_mod.detect_water_ahead(mask))
        ready, runtime, pulses = self._run_helper(masks)
        self.assertTrue(ready)
        self.assertEqual([keys for keys, _duration in pulses], [("left",)] * 4)
        self.assertTrue(
            any("标定前已用 WASD 面向水面" in message for message in runtime.messages),
            runtime.messages,
        )

    def test_right_water_approach_is_confirmed_while_water_stays_right(self) -> None:
        masks = [
            _right_water_mask(881),
            _right_water_mask(851),
            _right_water_mask(821),
            _right_water_mask(791),
            _right_water_mask(761),
            _right_water_mask(761),
        ]
        for mask in masks:
            self.assertFalse(inland_mod.detect_water_ahead(mask))
        ready, _runtime, pulses = self._run_helper(masks)
        self.assertTrue(ready)
        self.assertEqual([keys for keys, _duration in pulses], [("right",)] * 4)

    def test_water_behind_uses_s_then_faces(self) -> None:
        ready, _runtime, pulses = self._run_helper(
            [_behind_water_mask(), _behind_water_mask(), _behind_water_mask()]
        )
        self.assertTrue(ready)
        self.assertEqual([keys for keys, _duration in pulses], [("backward",)])

    def test_diagonal_water_uses_w_and_a_combination(self) -> None:
        masks = [
            _mask_with_rect(100, 300, 550, 420),
            _mask_with_rect(120, 320, 570, 440),
            _mask_with_rect(140, 340, 590, 460),
        ]
        for mask in masks:
            self.assertFalse(inland_mod.detect_water_ahead(mask))
        ready, runtime, pulses = self._run_helper(masks)
        self.assertTrue(ready)
        self.assertEqual(len(pulses), 1)
        self.assertEqual(set(pulses[0][0]), {"left", "forward"})
        self.assertIn(
            "标定前先用 WASD 面向水面",
            " ".join(runtime.messages),
            runtime.messages,
        )

    def test_stable_confirmation_requires_consistent_water_coverage(self) -> None:
        smaller_front = _mask_with_rect(300, 150, 900, 450)
        ready, runtime, pulses = self._run_helper(
            [_front_water_mask(), smaller_front, smaller_front]
        )
        self.assertTrue(ready)
        self.assertEqual(pulses, [])
        self.assertEqual(len(runtime.sleeps), 2)

    def test_no_water_fails_without_blind_backward(self) -> None:
        ready, runtime, pulses = self._run_helper(
            [np.zeros((720, 1280), dtype=np.uint8)],
            max_moves=3,
        )
        self.assertFalse(ready)
        self.assertEqual(pulses, [])
        self.assertTrue(
            any("未识别到可用于靠近的水面" in message for message in runtime.messages),
            runtime.messages,
        )
        self.assertTrue(
            any("不会在错误朝向下开始标定" in message for message in runtime.messages),
            runtime.messages,
        )

    def test_unreachable_water_fails_after_bounded_wasd(self) -> None:
        ready, runtime, pulses = self._run_helper(
            [_left_water_mask(400)],
            max_moves=3,
        )
        self.assertFalse(ready)
        self.assertEqual([keys for keys, _duration in pulses], [("left",)] * 3)
        self.assertTrue(
            any("标定前用 WASD 面向水面未成功" in message for message in runtime.messages),
            runtime.messages,
        )
        self.assertTrue(
            any("不会在错误朝向下开始标定扫描" in message for message in runtime.messages),
            runtime.messages,
        )

    def test_runtime_stop_interrupts_search(self) -> None:
        ready, runtime, pulses = self._run_helper(
            [_left_water_mask()],
            stop_after_first_move=True,
        )
        self.assertFalse(ready)
        self.assertEqual(len(pulses), 1)
        self.assertTrue(runtime.stopped)

    def test_move_failure_interrupts_search(self) -> None:
        ready, runtime, pulses = self._run_helper(
            [_left_water_mask()],
            pulse_error=RuntimeError("movement input closed"),
        )
        self.assertFalse(ready)
        self.assertEqual(len(pulses), 1)
        self.assertTrue(
            any("移动失败" in message and "已取消本次标定扫描" in message for message in runtime.messages),
            runtime.messages,
        )


class CastAimCalibrationViewGateTests(TestCase):
    def _runtime(self) -> _FakeRuntime:
        runtime = _FakeRuntime()
        runtime.frame_viewport = None

        def capture():
            runtime.frame_viewport = SimpleNamespace(content_size=(1280, 720))
            return np.zeros((720, 1280, 3), dtype=np.uint8)

        runtime.capture = capture
        return runtime

    def test_existing_cache_never_calls_view_preparation(self) -> None:
        prepare = Mock(return_value=True)
        runtime = _FakeRuntime()
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {"MAAPETIT_DATA_DIR": tmp}):
            store = CastAimGainStore("pond", (1280, 720))
            self.assertTrue(store.save((4.2, 4.4)))
            with patch.object(mapping_mod, "run_input_mapping_diagnostic") as diagnostic:
                ready = mapping_mod.ensure_cast_aim_ready(
                    runtime,
                    None,
                    None,
                    None,
                    mode="pond",
                    tracker=CoastalAdaptiveTracker(),
                    prepare_view=prepare,
                )
        self.assertTrue(ready)
        prepare.assert_not_called()
        diagnostic.assert_not_called()

    def test_existing_cache_in_run_skips_prepare_view(self) -> None:
        runtime = self._runtime()
        prepare = Mock(return_value=True)
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {"MAAPETIT_DATA_DIR": tmp}):
            self.assertTrue(CastAimGainStore("pond", (1280, 720)).save((4.2, 4.4)))
            run = mapping_mod.run_cast_aim_calibration(
                runtime,
                SimpleNamespace(),
                SimpleNamespace(),
                SimpleNamespace(),
                mode="pond",
                prepare_view=prepare,
            )
        self.assertTrue(run.skipped)
        self.assertTrue(run.succeeded)
        prepare.assert_not_called()

    def test_prepare_view_true_starts_original_scan(self) -> None:
        runtime = self._runtime()
        events: list[str] = []

        def prepare() -> bool:
            events.append("prepare")
            return True

        def diagnostic(*_args, **_kwargs):
            events.append("diagnostic")
            self.assertTrue(
                any(
                    "已用 WASD 面向水面，开始原来的长按左键浮漂/准星标定" in message
                    for message in runtime.messages
                ),
                runtime.messages,
            )
            raise RuntimeError("stop after entering the original scan")

        with TemporaryDirectory() as tmp, patch.dict(os.environ, {"MAAPETIT_DATA_DIR": tmp}):
            with (
                patch.object(mapping_mod, "ensure_fishing_rod_equipped", return_value=True),
                patch.object(mapping_mod, "pitch_to_top_down"),
                patch.object(
                    mapping_mod,
                    "run_input_mapping_diagnostic",
                    side_effect=diagnostic,
                ) as diagnostic_mock,
            ):
                run = mapping_mod.run_cast_aim_calibration(
                    runtime,
                    SimpleNamespace(),
                    SimpleNamespace(),
                    SimpleNamespace(),
                    mode="pond",
                    prepare_view=prepare,
                )
        self.assertEqual(events, ["prepare", "diagnostic"])
        self.assertEqual(diagnostic_mock.call_count, 1)
        self.assertFalse(run.skipped)
        self.assertFalse(run.succeeded)

    def test_failed_view_check_skips_scan_and_does_not_write_cache(self) -> None:
        runtime = self._runtime()
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {"MAAPETIT_DATA_DIR": tmp}):
            with (
                patch.object(mapping_mod, "ensure_fishing_rod_equipped", return_value=True),
                patch.object(mapping_mod, "pitch_to_top_down"),
                patch.object(mapping_mod, "run_input_mapping_diagnostic") as diagnostic,
            ):
                run = mapping_mod.run_cast_aim_calibration(
                    runtime,
                    SimpleNamespace(),
                    SimpleNamespace(),
                    SimpleNamespace(),
                    mode="pond",
                    prepare_view=lambda: False,
                )
            cache_dir = os.path.join(tmp, "config", "cast_aim_v2")
            self.assertFalse(os.path.exists(cache_dir))
        self.assertFalse(run.skipped)
        self.assertFalse(run.succeeded)
        diagnostic.assert_not_called()
        self.assertTrue(
            any("不会在错误朝向下测量" in message for message in runtime.messages),
            runtime.messages,
        )

    def test_wasd_orientation_failure_skips_scan_and_does_not_write_cache(self) -> None:
        runtime = self._runtime()
        adapter = _FakeAdapter()
        pulses: list[tuple[tuple[str, ...], float]] = []

        def segment(_frame) -> SimpleNamespace:
            return SimpleNamespace(water_mask=_left_water_mask(400))

        def pulse(use_adapter, keys, duration) -> None:
            pulses.append((tuple(keys), float(duration)))
            self.assertIs(use_adapter, adapter)

        with TemporaryDirectory() as tmp, patch.dict(os.environ, {"MAAPETIT_DATA_DIR": tmp}):
            with (
                patch.object(mapping_mod, "ensure_fishing_rod_equipped", return_value=True),
                patch.object(mapping_mod, "pitch_to_top_down"),
                patch.object(mapping_mod, "run_input_mapping_diagnostic") as diagnostic,
                patch.object(inland_mod, "_hold_keys_pulse", side_effect=pulse),
                patch.object(inland_mod, "_show_approach"),
            ):
                run = mapping_mod.run_cast_aim_calibration(
                    runtime,
                    adapter,
                    SimpleNamespace(),
                    SimpleNamespace(),
                    mode="pond",
                    prepare_view=lambda: inland_mod._ensure_inland_cast_aim_faces_water(
                        runtime, adapter, segment
                    ),
                )
            cache_dir = os.path.join(tmp, "config", "cast_aim_v2")
            self.assertFalse(os.path.exists(cache_dir))
        self.assertFalse(run.skipped)
        self.assertFalse(run.succeeded)
        self.assertEqual(len(pulses), inland_mod.CAST_AIM_WATER_FACING_MAX_MOVES)
        self.assertTrue(
            any("标定前用 WASD 面向水面未成功" in message for message in runtime.messages),
            runtime.messages,
        )
        diagnostic.assert_not_called()

    def test_failed_view_check_inside_ensure_never_scans(self) -> None:
        runtime = _FakeRuntime()
        tracker = CoastalAdaptiveTracker()
        status: dict[str, object] = {}
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {"MAAPETIT_DATA_DIR": tmp}):
            with (
                patch.object(mapping_mod, "ensure_fishing_rod_equipped", return_value=True),
                patch.object(mapping_mod, "pitch_to_top_down"),
                patch.object(mapping_mod, "run_input_mapping_diagnostic") as diagnostic,
            ):
                ready = mapping_mod.ensure_cast_aim_ready(
                    runtime,
                    SimpleNamespace(),
                    SimpleNamespace(),
                    SimpleNamespace(),
                    mode="pond",
                    tracker=tracker,
                    prepare_view=lambda: False,
                    status_out=status,
                )
            cache_dir = os.path.join(tmp, "config", "cast_aim_v2")
            self.assertFalse(os.path.exists(cache_dir))
        diagnostic.assert_not_called()
        self.assertTrue(ready)
        self.assertEqual(status.get("source"), "calibration_fallback")
        self.assertIsNotNone(tracker.reticle_gain)
