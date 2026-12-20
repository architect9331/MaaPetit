from unittest.mock import MagicMock, Mock, patch

import pytest

from maapetit.agent.action.glen_food import selection
from maapetit.agent.glen_food import Cell, Dish, Unreadable, servings


def test_picker_anchors_partial_last_page_by_quantity():
    # Two identical complete pages followed by a bottom-clamped overlap.
    row = [Cell(i, 295, 31) for i in range(7)]
    last = [Cell(0, 435, 29)]
    with patch("maapetit.agent.glen_food.price_rows", side_effect=[
        [row, row], [row, row], [row, row, last],
    ]), patch("maapetit.agent.glen_food.picker_open", return_value=True), patch("maapetit.agent.glen_food.wait_frame", return_value=MagicMock()):
        assert servings(Mock(), MagicMock(), 29, 897) == [31] * 28 + [29]


def test_picker_rejects_wrong_sum_and_changed_order():
    cells = [Cell(365, 294, 53), Cell(456, 294, 31)]
    with patch("maapetit.agent.glen_food.price_rows", return_value=[cells]):
        with pytest.raises(Unreadable):
            servings(Mock(), Mock(), 2, 106)
        with pytest.raises(Unreadable):
            servings(Mock(), Mock(), 2, 84, expected=[31, 53])


def test_keep_indices_are_per_physical_stack():
    dish = Dish(14, "果香鱼壶", 70, True, False, [53] * 9 + [31])
    assert selection([dish], {"14": list(range(9))}) == {14: (dish, {9})}
    for invalid in ({"14": [0, 0]}, {"14": [10]}, {"13": [0]}, {"14": [False]}):
        with pytest.raises(ValueError):
            selection([dish], invalid)


@pytest.mark.parametrize(("text", "stamina"), [
    ("荤素菜·炖菜 增加 70 力气 生效时长 25秒", 70),
    ("Strength +80", 80),
    ("增加90力氣", 90),
])
def test_shop_stamina_order(text, stamina):
    from maapetit.agent.glen_food import read_stamina

    assert read_stamina(text) == stamina

