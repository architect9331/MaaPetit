from unittest.mock import MagicMock, Mock, patch

import pytest

from maapetit.agent.action.glenn_food import selection
from maapetit.agent.glenn_food import Cell, Dish, Unreadable, servings
from maapetit.agent.glenn_food_view import ShopView


def test_picker_anchors_partial_last_page_by_quantity():
    # Two identical complete pages followed by a bottom-clamped overlap.
    row = [Cell(i, 295, 31) for i in range(7)]
    last = [Cell(0, 435, 29)]
    with (
        patch(
            "maapetit.agent.glenn_food.price_rows",
            side_effect=[
                [row, row],
                [row, row],
                [row, row, last],
            ],
        ),
        patch("maapetit.agent.glenn_food.picker_open", return_value=True),
        patch("maapetit.agent.glenn_food.wait_frame", return_value=MagicMock()),
    ):
        view = ShopView(Mock(capture_horizontal_scale=0.75, capture_vertical_scale=1), panel="picker")
        assert servings(view, MagicMock(), 29, 897) == [31] * 28 + [29]


def test_picker_rejects_wrong_sum_and_changed_order():
    cells = [Cell(365, 294, 53), Cell(456, 294, 31)]
    with patch("maapetit.agent.glenn_food.price_rows", return_value=[cells]):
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


@pytest.mark.parametrize(
    ("text", "stamina"),
    [
        ("荤素菜·炖菜 增加 70 力气 生效时长 25秒", 70),
        ("Strength +80", 80),
        ("增加90力氣", 90),
    ],
)
def test_shop_stamina_order(text, stamina):
    from maapetit.agent.glenn_food import read_stamina

    assert read_stamina(text) == stamina


def test_failed_price_read_cancels_picker_before_retrying_grid():
    from maapetit.agent.glenn_food import pick_servings

    view = Mock(stopped=False, panel="shop")
    with (
        patch("maapetit.agent.glenn_food.wait_frame", side_effect=["open", "closed"]),
        patch("maapetit.agent.glenn_food.picker_open", side_effect=[True, True, False]),
        patch("maapetit.agent.glenn_food.servings", side_effect=Unreadable("price")),
    ):
        with pytest.raises(Unreadable, match="price"):
            pick_servings(view, Mock(), 3, 10, {0}, [3, 3, 4], None)
    assert view.panel == "shop"
    assert view.click.call_args.args == (521, 544)

def test_shop_switch_account_stops_before_any_game_input(tmp_path):
    from maapetit.agent.action import glenn_food as action

    with (
        patch.object(action, "app_root", return_value=tmp_path),
        patch.object(action, "shop_uid", return_value="100000002"),
        patch.object(action, "read_json", side_effect=[
            [{"name": "料理", "id": "料理"}], {"scan": "s", "uid": "100000001"},
        ]),
        patch.object(action, "filter_food") as start,
    ):
        with pytest.raises(Unreadable, match="账号"):
            action.run_shop(Mock(), {"scan": "s", "sell": {"0": [0]}})
        start.assert_not_called()
