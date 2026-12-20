"""地图选树离屏定位和扫描覆盖的离线回归。"""
import json
from unittest.mock import MagicMock, patch

import cv2
import numpy as np
import pytest

from maapetit.agent import orchard_map
from maapetit.agent.action.tree_chopping_orchard import Controller
from maapetit.agent.navigation.orchard_view import player
from maapetit.agent.orchard import OrchardError, Point
from maapetit.agent.orchard_map import Atlas, OX, OY
from tests.test_map_player_locator import _draw_in_view_player, _draw_off_screen_marker
from tests.test_orchard import action, config, fake_controller


def scene_pair(x=790, *, extra=None):
    ground = np.random.default_rng(9321).integers(0, 126, (920, 1280, 3), dtype=np.uint8)
    first, after = ground[:720].copy(), ground[200:].copy()
    _draw_off_screen_marker(first, 790, 505, arrow_offset=(0, 26), arrow_angle_deg=90, scale=.77)
    _draw_in_view_player(after, x, 428, scale=.77)
    if extra is not None:
        _draw_in_view_player(first, extra, 321, scale=.77)
    for frame in (first, after):
        frame[20:60, 1190:1230] = 255
        frame[615:640, 65:135] = (34, 184, 225)
    return first, after


def scan_controller(first, after):
    c = fake_controller()
    c.opts = config(orchard_code="")
    c.rt.capture.return_value = first
    c.rt.swipe.return_value = True
    c._wait_map = MagicMock(side_effect=[first, first, after])
    c.close_map, c.hud, c.scan = MagicMock(), MagicMock(), MagicMock()
    return c


def test_beach_and_inventory_text_do_not_look_like_the_map_close_button():
    from maapetit.agent.game_view import REFERENCE_VIEWPORT
    from maapetit.agent.navigation.orchard_view import map_open

    frame = np.zeros((720, 1280, 3), np.uint8)
    frame[624:660, :400] = (60, 170, 202)
    for x in range(1186, 1249, 9):
        frame[19:29, x:x+4] = 255
    assert not map_open(frame, REFERENCE_VIEWPORT)
    cv2.line(frame, (1212, 29), (1232, 49), (255, 255, 255), 5)
    cv2.line(frame, (1212, 49), (1232, 29), (255, 255, 255), 5)
    assert map_open(frame, REFERENCE_VIEWPORT)


def test_offscreen_pointer_guides_empty_selection():
    first, after = scene_pair()
    c = scan_controller(first, after)
    with patch.object(action, "locate_player_on_map_4way", return_value={"found": False}) as search:
        assert c.map_frame(scan=True) is after
    c.scan.assert_called_once()
    search.assert_not_called()
    c.rt.swipe.assert_called_once()
    x0, y0, x1, y1 = c.rt.swipe.call_args.args
    assert y1 < y0 and x0 == x1
    c.adapter._down.assert_not_called()


def test_arrow_must_not_confirm_a_different_label_after_drag():
    first, after = scene_pair(907)
    c = scan_controller(first, after)
    with (patch.object(action, "locate_player_on_map_4way", return_value={"found": False}) as search,
          pytest.raises(OrchardError, match="不一致")):
        c.map_frame(scan=True)
    search.assert_not_called()
    c.scan.assert_not_called()
    c.adapter._down.assert_not_called()


def test_arrow_and_second_player_require_stop():
    first, after = scene_pair(extra=468)
    c = scan_controller(first, after)
    with pytest.raises(OrchardError, match="不唯一"):
        c.map_frame(scan=True)
    c.rt.swipe.assert_not_called()
    c.scan.assert_not_called()


def test_missed_drag_retries_until_verified():
    first, after = scene_pair()
    c = scan_controller(first, after)
    c._wait_map = MagicMock(side_effect=[first, first, first, after])
    with patch.object(action, "locate_player_on_map_4way", return_value={"found": False}) as search:
        assert c.map_frame(scan=True) is after
    assert c.rt.swipe.call_count == 2
    search.assert_not_called()


def test_unchanged_southern_marker_stops_after_three_drags():
    first, after = scene_pair()
    c = scan_controller(first, after)
    c._wait_map = MagicMock(return_value=first)
    with pytest.raises(OrchardError, match="仍不可见"):
        c.map_frame(scan=True)
    assert c.rt.swipe.call_count == 3
    c.scan.assert_not_called()
    c.adapter._down.assert_not_called()


def test_marker_between_the_arrow_and_the_dock_needs_second_vertical_pan():
    land = np.random.default_rng(11).integers(0, 124, (1080, 1280, 3), dtype=np.uint8)
    first, middle, shown = [land[i:i+720].copy() for i in (0, 152, 304)]
    _draw_off_screen_marker(first, 790, 505, arrow_offset=(0, 26), arrow_angle_deg=90, scale=.77)
    _draw_in_view_player(middle, 790, 628, scale=.77)
    _draw_in_view_player(shown, 790, 476, scale=.77)
    for frame in (first, middle, shown):
        frame[20:60, 1190:1230] = 255
        frame[615:640, 65:135] = (34, 184, 225)
    c = scan_controller(first, shown)
    c._wait_map = MagicMock(side_effect=[first, first, middle, shown])
    with patch.object(action, "locate_player_on_map_4way", return_value={"found": False}) as search:
        assert c.map_frame(scan=True) is shown
    assert c.rt.swipe.call_count == 2
    c.scan.assert_called_once()
    assert c.scan.call_args.args[1][0] is first and c.scan.call_args.args[1][1] is middle
    c.adapter._down.assert_not_called()
    search.assert_not_called()


def test_restoring_after_sideways_slip_is_forbidden():
    first, after = scene_pair()
    c = scan_controller(first, np.roll(after, 90, axis=1))
    with pytest.raises(OrchardError):
        c.map_frame(scan=True)
    c.rt.swipe.assert_called_once()
    c.scan.assert_not_called()


def test_scan_retains_verified_initial_map_without_moving_again(tmp_path):
    first, shown = scene_pair()
    c = scan_controller(first, shown)
    c.scan = Controller.scan.__get__(c)
    c.folder = tmp_path
    c.identify_account = MagicMock(return_value=None)
    c.rt.capture.side_effect = lambda: shown if c.rt.swipe.called else first
    assert c.map_frame(scan=True) is shown
    data = json.JSONDecoder().raw_decode(
        (c.folder / "picker.html").read_text(encoding="utf8").partition("const data=")[2]
    )[0]
    assert data["views"] == 2
    assert data["start"] == [round(player(shown).x + OX), round(player(shown).y + OY)]
    saved = cv2.imread(str(tmp_path / "atlas.png"))
    assert saved[OY-75, OX+430].any()
    assert not saved[OY-180, OX+430].any()
    assert c.rt.swipe.call_count == 25
    assert not c.adapter._down.called


def test_north_gap_and_south_gap_are_detected_separately():
    first, shown = scene_pair()
    atlas = Atlas(shown)
    assert "北" in atlas.missing_directions()
    assert "南" in atlas.missing_directions()
    assert atlas.add(first)
    assert "北" not in atlas.missing_directions()
    assert "南" in atlas.missing_directions()
    assert "西" in atlas.missing_directions()
    assert "东" in atlas.missing_directions()


def test_incoherent_approach_does_not_expose_unknown_ground():
    _, shown = scene_pair()
    atlas = Atlas(shown)
    original = atlas.image.copy()
    noise = np.random.default_rng(212).integers(0, 126, shown.shape, dtype=np.uint8)
    assert not atlas.add(noise)
    assert np.array_equal(original, atlas.image)
    assert "北" in atlas.missing_directions()


def test_selection_does_not_trigger_survey_on_southern_hint():
    first, shown = scene_pair()
    c = scan_controller(first, shown)
    c.opts = config()
    assert c.map_frame() is shown
    c.scan.assert_not_called()
    assert c.rt.swipe.call_count == 1
    assert not c.adapter._down.called


def test_survey_extracts_landmarks_once_per_new_view():
    first, shown = scene_pair()
    noise = np.random.default_rng(52).integers(0, 126, shown.shape, dtype=np.uint8)
    with patch.object(orchard_map, "map_features", wraps=orchard_map.map_features) as extract:
        atlas = Atlas(shown)
        assert atlas.add(first)
        assert not atlas.add(noise)
        assert not atlas.add(shown)
    assert extract.call_count == 3
    assert len(atlas.frames) == 2


def test_survey_can_show_a_blank_view_but_never_align_it_to_a_tree_row():
    _, shown = scene_pair()
    blank = np.full_like(shown, 41)
    for base, extra in ((shown, blank), (blank, shown)):
        atlas = Atlas(base)
        original = atlas.image.copy()
        assert not atlas.add(extra)
        assert len(atlas.frames) == 1
        assert np.array_equal(original, atlas.image)


def test_four_way_search_keeps_the_intermediate_view_needed_to_join_the_north():
    from maapetit.agent.navigation import map_return

    ground = np.random.default_rng(191).integers(5, 120, (1120, 1280, 3), dtype=np.uint8)
    first, middle, shown = (ground[y:y+720].copy() for y in (0, 200, 400))
    _draw_in_view_player(shown, 790, 428, scale=.77)
    c = fake_controller()
    c.opts = config(orchard_code="")
    c.rt.capture.side_effect = [first, middle, shown]
    c._wait_map = MagicMock(return_value=shown)
    history = []
    missing = (None, None, None)
    with (patch.object(map_return, "is_star_sea_island", return_value=False),
          patch.object(map_return._bn, "_is_map_open", return_value=True),
          patch.object(map_return, "detect_offscreen_player_dir", return_value="south"),
          patch.object(map_return, "_scan_map_player",
                       side_effect=[missing, missing, ((790, 428), "marker", None)])):
        assert c._recover_marker(first, None, history) is shown
    assert c.rt.swipe.call_count == 2
    atlas = Atlas(shown)
    for view in reversed(history):
        atlas.add(view)
    assert len(atlas.frames) == 3
    assert "北" not in atlas.missing_directions()


def test_four_way_search_waits_for_a_stationary_marker_after_swipe():
    first, still = scene_pair()
    first[455:555, 670:920] = 0
    moving = still.copy()
    moving[363:480, 673:920] = 0
    _draw_in_view_player(moving, 797, 451, scale=.77)
    c = fake_controller()
    c.language_checked = True
    c.rt.capture.side_effect = [moving, still, still]
    found = {"found": True, "frame": moving, "xy": (797., 451.), "swipes": ["south"]}
    history = []
    with patch.object(action, "locate_player_on_map_4way", return_value=found):
        assert c._recover_marker(first, None, history) is still
    assert c.rt.capture.call_count == 3
    assert len(history) == 1 and history[0] is first
    c.adapter._down.assert_not_called()


def test_four_way_search_refuses_settled_second_player():
    first, found_frame = scene_pair()
    first[455:555, 670:920] = 0
    both = found_frame.copy()
    _draw_in_view_player(both, 495, 320, scale=.77)
    c = fake_controller()
    c.language_checked = True
    c.rt.capture.return_value = both
    found = {"found": True, "frame": found_frame, "xy": (790., 428.), "swipes": ["south"]}
    with (patch.object(action, "locate_player_on_map_4way", return_value=found),
          pytest.raises(OrchardError, match="不唯一")):
        c._recover_marker(first, None)
    c.rt.swipe.assert_not_called()
    c.adapter._down.assert_not_called()


def test_four_way_search_cannot_switch_to_another_marker():
    first, reported = scene_pair()
    first[455:555, 670:920] = 0
    _, shifted = scene_pair(930)
    c = fake_controller()
    c.language_checked = True
    c.rt.capture.return_value = shifted
    found = {"found": True, "frame": reported, "xy": (790., 428.), "swipes": ["south"]}
    with (patch.object(action, "locate_player_on_map_4way", return_value=found),
          pytest.raises(OrchardError, match="不一致")):
        c._recover_marker(first, None)
    c.adapter._down.assert_not_called()


def continuous_pair():
    # 地图用零值标记未知区域。测试完整重叠时，底图不应随机出现空洞。
    return tuple(np.maximum(f, 5) for f in scene_pair())


def test_known_pan_can_recover_an_adjacent_view_when_the_first_match_fails():
    first, second = continuous_pair()
    atlas = Atlas(first)
    original = atlas.image.copy()
    with patch.object(orchard_map, "match_features", side_effect=OrchardError("无普通匹配")):
        assert atlas.add(second, pan=(0, -200))
    before = original[:, :, 1] != 0
    assert np.array_equal(original[before], atlas.image[before])
    assert "南" not in atlas.missing_directions()
    assert "北" in atlas.missing_directions()


@pytest.mark.parametrize("pan", [None, (0, 200), (200, 0), (0, 40), (120, -200)])
def test_fallback_requires_one_compatible_pan(pan):
    first, second = continuous_pair()
    atlas = Atlas(first)
    original = atlas.image.copy()
    with patch.object(orchard_map, "match_features", side_effect=OrchardError("无普通匹配")):
        assert not atlas.add(second, pan=pan)
    assert np.array_equal(original, atlas.image)
    assert len(atlas.frames) == 1


def test_rejected_view_breaks_the_adjacent_match_chain():
    first, second = continuous_pair()
    atlas = Atlas(first)
    assert not atlas.add(np.zeros_like(second), pan=(0, -200))
    with (patch.object(orchard_map, "match_features", side_effect=OrchardError("无普通匹配")),
          patch.object(orchard_map, "_adjacent_transform") as adjacent):
        assert not atlas.add(second, pan=(0, -200))
    adjacent.assert_not_called()


def test_texture_check_rejects_unrelated_or_too_small_overlap():
    first, _ = continuous_pair()
    other = np.random.default_rng(645).integers(30, 126, first.shape, dtype=np.uint8)
    with pytest.raises(OrchardError, match="纹理"):
        orchard_map._check_texture(first, other, np.eye(3))
    partial = np.zeros_like(first)
    partial[148:198] = first[148:198]
    with pytest.raises(OrchardError, match="重叠"):
        orchard_map._check_texture(first, partial, np.eye(3))
