"""林区连击的体力复核不改变挥斧次数。"""
from types import SimpleNamespace
from unittest.mock import MagicMock

import numpy as np
import pytest

from tests.test_orchard import fake_controller
from tests.test_orchard_map import scene


@pytest.mark.parametrize("scale", [1., .9])
def test_starting_number_can_be_visible_before_the_hud_ring(scale):
    c = fake_controller()
    c.rt.capture_vertical_scale = scale
    c.energy = MagicMock(side_effect=[None, None, 16, 15, 14])
    frames = [np.zeros((720, 1280, 3), np.uint8) for _ in range(5)]
    y = round(720 - 157 * scale)
    frames[1][y:y+14, 1042:1058] = (210, 240, 255)
    c.rt.ocr.side_effect = lambda *, frame, **kw: (
        [SimpleNamespace(text="17", score=.96)] if frame.any() else []
    )
    assert c.swing_levels(frames, 3) == (17, 16, 15, 14)
    c.adapter._down.assert_not_called()


@pytest.mark.parametrize("digits", [(None, 17, 17), (17, 17, 18), (17, None, None), (18, 18, 18)])
def test_partial_hud_needs_the_original_and_matching_mask(digits):
    c = fake_controller()
    c.rt.capture_vertical_scale = 1.
    c.energy = MagicMock(side_effect=[None, None, 16, 15, 14, 14])
    c.rt.ocr.side_effect = [[] if n is None else [SimpleNamespace(text=str(n), score=.99)] for n in digits]
    assert c.swing_levels([np.zeros((720, 1280, 3), np.uint8)] * 6, 3) == (16, 15, 14, 14)


@pytest.mark.parametrize(("raw", "digits", "expected"), [
    ([6, 15, 14, 13, 13, 13], [None, 16, 16], (16, 15, 14, 13, 13, 13)),
    ([7, 6, 5, 49], [4, 4, None], (7, 6, 5, 4)),
    ([7, 6, 5, 49], [4, 4, 9], (7, 6, 5, 49)),
    ([7, 6, 5, 49], [None, 4, None], (7, 6, 5, 49)),
    ([7, 6, 5, 49], [3, 3, 3], (7, 6, 5, 49)),
    ([7, 6, 5, 49], [40, 40, 40], (7, 6, 5, 49)),
])
def test_swing_rereads_only_an_inconsistent_edge_with_agreeing_digits(raw, digits, expected):
    c = fake_controller()
    c.rt.capture_vertical_scale = 1.
    c.energy = MagicMock(side_effect=raw)
    c.rt.ocr.side_effect = [[] if n is None else [SimpleNamespace(text=str(n), score=.98)] for n in digits]
    assert c.swing_levels([scene() for _ in raw], 3) == expected
    c.adapter._down.assert_not_called()


@pytest.mark.parametrize("values", [[0, 0], [17, 16, 16, 15], [6, 5, 4, 3], [1, 3, 2],
                                   [1, 5, 5, 5], [7, 5, 6, 4], [4, 8, 7, 5]])
def test_no_extra_ocr_for_clear_or_inconclusive_sequences(values):
    c = fake_controller()
    c.energy = MagicMock(side_effect=values)
    assert c.swing_levels([scene() for _ in values], 3) == tuple(values)
    c.rt.ocr.assert_not_called()
