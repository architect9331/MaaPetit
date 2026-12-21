"""Regression coverage for queue retries and the confirmed-results boundary."""
import json
from pathlib import Path
from unittest.mock import Mock

import cv2
import numpy as np
import pytest

from maapetit.agent import rhythm_challenge as rhythm
from maapetit.agent.daily.runtime import OCRHit


def test_trace_masks_uid_and_reuses_slots(tmp_path):
    runner = object.__new__(rhythm.RhythmChallenge)
    runner.log = Mock()
    runner._trace_dir = tmp_path
    frame = np.full((720, 1280, 3), 255, np.uint8)
    runner._trace("报名", frame)
    saved = cv2.imdecode(np.frombuffer((tmp_path / "01.jpg").read_bytes(), np.uint8),
                         cv2.IMREAD_COLOR)
    assert saved[710, 1200].max() < 10
    assert saved[300, 640].min() > 245
    assert frame.min() == 255
    runner._trace_index = 60
    runner._trace("结算", frame)
    assert len(list(tmp_path.glob("*.jpg"))) == 1


def test_trace_write_failure_does_not_stop_task(tmp_path):
    runner = object.__new__(rhythm.RhythmChallenge)
    runner.log = Mock()
    runner._trace_dir = tmp_path / "missing"
    runner._trace("报名", np.zeros((720, 1280, 3), np.uint8))
    assert runner._trace_dir is None
    runner.log.assert_called_once()


def test_search_keeps_camera_level_across_sweeps(monkeypatch):
    runner = runtime()
    runner.controller = Mock()
    search = rhythm.SignSearch()
    search.templates.clear()
    turn = Mock()
    monkeypatch.setattr(rhythm, "relative_camera", turn)
    for _ in range(66):
        rhythm.RhythmChallenge._approach_target(runner, search, runner.capture())
    assert turn.call_count == 66
    assert all(call.args == (runner.controller, 360, 0) for call in turn.call_args_list)


@pytest.mark.parametrize("first", [True, False])
def test_pitch_initialized_once_before_first_interaction(monkeypatch, first):
    runner = runtime()
    vision = Mock()
    vision.detect_banner.return_value = None
    runner._initialize_pitch.side_effect = lambda: rhythm.RhythmChallenge._initialize_pitch(runner)
    pitch = Mock()
    pitch.set_pitch.return_value.succeeded = True
    pitch.set_pitch.return_value.achieved_u = 0.60
    monkeypatch.setattr(rhythm.PitchController, "from_runtime", Mock(return_value=pitch))
    prompt = [label("报名", 915, 445)]
    runner.ocr.side_effect = [prompt] * (3 if first else 2) + [[label("匹配中 3/4", 130, 36)]]
    assert rhythm.RhythmChallenge._signup(runner, vision, first=first)
    assert runner.press_key.call_count == 2
    if first:
        pitch.set_pitch.assert_called_once_with(0.60, reanchor=False)
    else:
        pitch.set_pitch.assert_not_called()


def test_failed_pitch_setup_stops_before_interaction(monkeypatch):
    runner = runtime()
    runner.ocr.return_value = [label("报名", 915, 445)]
    vision = Mock()
    vision.detect_banner.return_value = None
    runner._initialize_pitch.side_effect = lambda: rhythm.RhythmChallenge._initialize_pitch(runner)
    pitch = Mock()
    pitch.set_pitch.return_value.succeeded = False
    monkeypatch.setattr(rhythm.PitchController, "from_runtime", Mock(return_value=pitch))
    assert not rhythm.RhythmChallenge._signup(runner, vision, first=True)
    runner.press_key.assert_not_called()


def sign_scene(search, center):
    frame = np.zeros((360, 640, 3), np.uint8)
    sign = next(t for t in search.templates if t.shape[1] == 38)
    frame[60:60 + sign.shape[0], center-19:center+19] = sign
    return frame


def test_tracking_preserves_sign_center_and_resets_after_focus_loss():
    search = rhythm.SignSearch()
    assert search.next_move(sign_scene(search, 220)).dx < 0
    covered = sign_scene(search, 320)
    covered[90:] = 0
    search.templates.clear()
    assert search.next_move(covered).forward == 1.0
    search.reset()
    assert search.next_move(covered).dx == 360


@pytest.mark.parametrize("center, shift, probe", [(220, 100, True), (220, -100, False), (590, -160, False)])
def test_lost_sign_recovery_is_bounded(center, shift, probe):
    search = rhythm.SignSearch()
    background = np.random.default_rng(1).integers(0, 160, (360, 640, 3), dtype=np.uint8)
    frame = sign_scene(search, center)
    frame[150:] = background[150:]
    turn = search.next_move(frame)
    search.templates.clear()
    blank = np.zeros((360, 640, 3), np.uint8)
    blank[150:] = np.roll(background[150:], shift, axis=1)
    if probe:
        assert search.next_move(blank).forward == 0.25
    moves = [search.next_move(blank) for _ in range(3)]
    assert moves[0].dx * turn.dx < 0
    assert sum(m.dx for m in moves) == 0
    assert not any(m.forward for m in moves)
    assert search.next_move(blank).dx == 360


@pytest.mark.parametrize("center", [267, 373])
def test_reacquiring_slightly_off_center_sign_breaks_turn_loop(center):
    search = rhythm.SignSearch()
    frame = sign_scene(search, center)
    turn = search.next_move(frame)
    search.templates.clear()
    back = search.next_move(np.zeros_like(frame))
    assert turn.dx * back.dx < 0
    assert search.next_move(frame).forward == 0.25
    assert search.next_move(frame).dx == turn.dx


def test_stale_frame_cannot_trigger_predicted_step(monkeypatch):
    runner = runtime()
    runner._viewport_generation = 1
    monkeypatch.setattr(rhythm, "active_session", lambda: Mock(generation=2))
    search = Mock()
    search.next_move.return_value.forward = 0.25
    rhythm.RhythmChallenge._approach_target(runner, search, runner.capture())
    runner.hold_key.assert_not_called()
    search.reset.assert_called_once()


def test_host_prompt_does_not_trigger_signup_interaction():
    runner = runtime()
    runner.ui = Mock()
    runner.ui.is_main_hud.return_value = True
    runner.ocr.return_value = [label("阿莱", 905, 438)]
    runner._approach_target.side_effect = lambda *_: setattr(runner, "stopped", True)
    vision = Mock()
    vision.detect_banner.return_value = None
    assert not rhythm.RhythmChallenge._signup(runner, vision, first=False)
    runner.press_key.assert_not_called()
    runner._approach_target.assert_called_once()


def label(text, x, y):
    return OCRHit(text, (x, y, 20, 10))


def runtime():
    runner = Mock(spec=rhythm.RhythmChallenge)
    runner.anchor_roi.side_effect = tuple
    runner.hud_roi.side_effect = tuple
    runner.capture.return_value = np.zeros((80, 120, 3), np.uint8)
    runner._drain_transition_frame.side_effect = lambda: rhythm.RhythmChallenge._drain_transition_frame(runner)
    runner._accept_prompt.side_effect = lambda screen: rhythm.RhythmChallenge._accept_prompt(runner, screen)
    runner._accept_side_vote.side_effect = lambda frame, screen: rhythm.RhythmChallenge._accept_side_vote(
        runner, frame, screen
    )
    runner.stopped = False
    return runner


def test_waits_full_interval_after_full_group_or_rejected_vote(monkeypatch):
    runner = runtime()
    now = 0
    requests = []

    def advance(_seconds):
        nonlocal now
        now += 1
        runner.stopped = now > 24

    def queue(**_kwargs):
        seats = 4 if 5 <= now <= 9 else 3
        return [label(f"匹配中 {seats}/4", 130, 36), label("提前开始", 329, 590)]

    monkeypatch.setattr(rhythm.task_time, "monotonic", lambda: now)
    runner.ocr.side_effect = queue
    runner.sleep.side_effect = advance
    runner.click.side_effect = lambda *_args, **_kwargs: requests.append(now)
    vision = Mock()
    vision.detect_banner.return_value = None
    rhythm.RhythmChallenge._match_and_play(runner, vision, 6)
    assert requests == [15, 21]


def test_busy_stage_defers_request_until_toast_disappears(monkeypatch):
    runner = runtime()
    queued = [label("匹配中 3/4", 130, 36), label("提前开始", 329, 590)]
    busy = label("舞台活动中，请稍候再报名。", 524, 170)
    runner.ocr.side_effect = [queued, [*queued, busy], queued]
    times = iter([0, 0, 60, 61, 61])
    monkeypatch.setattr(rhythm.task_time, "monotonic", lambda: next(times))
    runner.click.side_effect = lambda *args, **kwargs: setattr(runner, "stopped", True)
    vision = Mock()
    vision.detect_banner.return_value = None
    rhythm.RhythmChallenge._match_and_play(runner, vision, 60)
    assert runner.ocr.call_count == 3
    runner.click.assert_called_once_with(339, 595, hold_alt=True)


def test_hidden_first_track_drags_list_without_confirming_previous_selection():
    runner = runtime()
    screen = rhythm.Screen(runner, [label("飞行、公路与探险的艺术", 300, 290),
                                    label("简单节奏", 645, 670),
                                    label("确认报名", 1100, 659)])
    rhythm.RhythmChallenge._select_song(runner, runner.capture(), screen)
    x1, y1, x2, y2 = runner.swipe.call_args.args
    assert 150 < x1 == x2 < 420 and 120 < y1 < y2 < 600
    runner.click_box.assert_not_called()


def test_existing_queue_dialog_takes_priority_over_song_selector():
    runner = runtime()
    confirm = label("确认", 650, 440)
    screen = rhythm.Screen(runner, [label("选择街舞音乐", 100, 40),
                                    label("是否加入挑战？", 620, 340), confirm,
                                    label("确认报名", 1100, 659)])
    assert rhythm.RhythmChallenge._accept_prompt(runner, screen)
    runner.click_box.assert_called_once_with(confirm.box)


def test_visible_match_panel_prevents_signup_clicks_even_when_seats_unreadable():
    runner = runtime()
    vision = Mock()
    vision.detect_banner.return_value = None
    runner.ocr.return_value = [label("提前开始", 329, 590), label("阿莱", 360, 480)]
    assert rhythm.RhythmChallenge._signup(runner, vision, first=False)
    runner.click_panel.assert_not_called()
    runner.click_box.assert_not_called()
    runner.press_key.assert_not_called()


@pytest.mark.parametrize("buffered, missed", [(False, False), (True, False), (True, True)])
def test_signup_confirmation_waits_for_fresh_frame_and_retries(buffered, missed):
    runner = runtime()
    vision = Mock()
    vision.detect_banner.return_value = None
    confirm = label("确认", 655, 449)
    dialog = [label("发起节奏挑战", 620, 340), confirm]
    queue = [label("退出匹配", 110, 590), label("匹配中 3/4", 130, 36)]
    # The panel only opens after a successful click. A buffered capture
    # returns the previous screen once, even when the game has moved on.
    pending = False

    def capture():
        nonlocal pending
        opened = runner.click_box.call_count > int(missed)
        visible = pending if buffered else opened
        pending = opened
        return np.full((80, 120, 3), int(visible), np.uint8)

    runner.capture.side_effect = capture
    runner.ocr.side_effect = lambda frame: queue if frame[0, 0, 0] else dialog
    assert rhythm.RhythmChallenge._signup(runner, vision, first=True)
    assert runner.click_box.call_count == 1 + int(missed)
    runner.click_panel.assert_not_called()


def test_after_signup_confirmation_does_not_click_blank_during_transition():
    runner = runtime()
    vision = Mock()
    vision.detect_banner.return_value = None
    confirm = label("确认", 650, 440)
    runner.ocr.side_effect = [
        [label("是否加入挑战？", 620, 340), confirm],
        [label("阿莱", 360, 480)],
        [label("匹配中 3/4", 130, 36)],
    ]
    assert rhythm.RhythmChallenge._signup(runner, vision, first=True)
    runner.click_box.assert_called_once_with(confirm.box)
    runner.click_panel.assert_not_called()
    runner.press_key.assert_not_called()


def test_after_failed_signup_explicit_interaction_can_be_retried(monkeypatch):
    runner = runtime()
    vision = Mock()
    vision.detect_banner.return_value = None
    now = 0.0
    confirm = label("确认", 650, 440)

    def advance(seconds):
        nonlocal now
        now += seconds

    def queue(**_kwargs):
        if now == 0:
            return [label("是否加入挑战？", 620, 340), confirm]
        if runner.press_key.called:
            return [label("匹配中 3/4", 130, 36)]
        return [label("报名", 895, 438)]

    runner.ocr.side_effect = queue
    runner.sleep.side_effect = advance
    monkeypatch.setattr(rhythm.task_time, "monotonic", lambda: now)
    assert rhythm.RhythmChallenge._signup(runner, vision, first=True)
    assert 2.5 <= now <= 3.0
    runner.press_key.assert_called_once_with("interact")
    runner.click_panel.assert_not_called()


@pytest.mark.parametrize("scale_y", [1.0, 0.9])
def test_side_vote_accepts_yellow_button_on_right(scale_y):
    runner = runtime()
    frame = np.zeros((720, 1280, 3), np.uint8)
    cy = round(201 * scale_y)
    cv2.ellipse(frame, (1164, cy), (30, round(30 * scale_y)), 0, 0, 360, (192, 200, 201), -1)
    cv2.ellipse(frame, (1238, cy), (30, round(30 * scale_y)), 0, 0, 360, (100, 208, 245), -1)
    cv2.rectangle(frame, (1248, cy + 37), (1260, cy + 42), (100, 208, 245), -1)
    screen = rhythm.Screen(runner, [label("是否提前开始？", 1000, round(206 * scale_y))])
    assert rhythm.RhythmChallenge._accept_side_vote(runner, frame, screen)
    runner.click.assert_called_once_with(1238, cy, hold_alt=True)


def test_side_vote_requires_both_request_and_button():
    runner = runtime()
    frame = np.zeros((720, 1280, 3), np.uint8)
    screen = rhythm.Screen(runner, [label("是否提前开始？", 1000, 206)])
    assert rhythm.RhythmChallenge._accept_side_vote(runner, frame, screen)
    cv2.circle(frame, (1238, 201), 30, (100, 208, 245), -1)
    screen = rhythm.Screen(runner, [label("是否接受邀请？", 1000, 206)])
    assert not rhythm.RhythmChallenge._accept_side_vote(runner, frame, screen)
    runner.click.assert_not_called()


def test_match_handles_side_vote_even_with_hidden_queue(monkeypatch):
    runner = runtime()
    frame = np.zeros((720, 1280, 3), np.uint8)
    cv2.circle(frame, (1238, 201), 30, (100, 208, 245), -1)
    runner.capture.return_value = frame
    runner.ocr.return_value = [label("是否提前开始?", 1000, 206)]
    runner.click.side_effect = lambda *args, **kwargs: setattr(runner, "stopped", True)
    vision = Mock()
    vision.detect_banner.return_value = None
    monkeypatch.setattr(rhythm.task_time, "monotonic", lambda: 0)
    rhythm.RhythmChallenge._match_and_play(runner, vision, 30)
    runner.click.assert_called_once_with(1238, 201, hold_alt=True)
    runner._accept_prompt.assert_not_called()


def test_hidden_matching_window_reopens_without_resetting_early_start_timer(monkeypatch):
    runner = runtime()
    now = 0
    requests = []
    expanded = False

    def advance(_seconds):
        nonlocal now
        now += 1
        runner.stopped = now > 10

    def queue(**_kwargs):
        hits = [label("匹配中 3/4...", 180, 36)]
        if expanded:
            hits += [label("退出匹配", 150, 590), label("提前开始", 329, 590)]
        return hits

    def click(x, y, **_kwargs):
        nonlocal expanded
        requests.append((now, x, y))
        expanded = True

    runner.ocr.side_effect = queue
    runner.sleep.side_effect = advance
    runner.click.side_effect = click
    vision = Mock()
    vision.detect_banner.return_value = None
    monkeypatch.setattr(rhythm.task_time, "monotonic", lambda: now)
    rhythm.RhythmChallenge._match_and_play(runner, vision, 6)
    assert requests == [(2, 190, 41), (6, 339, 595)]


@pytest.mark.parametrize("intro", ["大家好，我是主持人阿莱！", "记住我的动作，轮到你时，重复动作！"])
def test_full_team_goes_straight_to_stage_without_queue(intro):
    runner = runtime()
    vision = Mock()
    vision.detect_banner.return_value = None
    runner.ocr.return_value = [label(intro, 610, 220)]
    assert rhythm.RhythmChallenge._signup(runner, vision, first=False)
    runner._approach_target.assert_not_called()
    runner.press_key.assert_not_called()


def test_direct_join_catches_dim_banner_before_ocr():
    runner = runtime()
    vision = Mock()
    vision.detect_banner.side_effect = [None, Mock(phase="LISTEN")]
    assert rhythm.RhythmChallenge._signup(runner, vision, first=True)
    runner.ocr.assert_not_called()


def test_refocus_during_song_discards_notes_and_recognizes_results(monkeypatch):
    runner = runtime()
    runner.controller = Mock()
    runner._viewport_generation = 10
    session = Mock(generation=10)
    def capture():
        runner._viewport_generation = session.generation
        return np.zeros((80, 120, 3), np.uint8)

    runner.capture.side_effect = capture
    monkeypatch.setattr(rhythm, "active_session", lambda: session)

    def play(*args, is_stopped, **kwargs):
        assert not is_stopped()
        session.generation += 1
        is_stopped()
        pytest.fail("The previous performance phase should have been discarded")

    monkeypatch.setattr(rhythm, "run_rhythm_session", play)
    vision = Mock()
    vision.detect_banner.side_effect = [Mock(phase="LISTEN"), None, None]
    runner.ocr.return_value = [label("本场奖励", 590, 433), label("舞台总成绩", 378, 413)]
    assert rhythm.RhythmChallenge._match_and_play(runner, vision, 30)
    runner.click.assert_not_called()


def test_settlement_waits_for_world_after_dismissal(monkeypatch):
    runner = runtime()
    results = [label("本场奖励", 590, 433), label("舞台总成绩", 378, 413)]
    world = [label("Esc", 30, 12), label("Tab", 1200, 600)]
    runner.ui = Mock()
    runner.ui.is_main_hud.return_value = False
    runner.ocr.side_effect = [world, results, results, [], world]
    runner.click_panel.return_value = True
    monkeypatch.setattr(rhythm.task_time, "monotonic", lambda: 0)
    assert rhythm.RhythmChallenge._settle(runner)
    assert runner.click_panel.call_count == 2
    assert runner.ocr.call_count == 5


def test_no_extra_signup_after_configured_count():
    runner = runtime()
    runner._settle.return_value = True
    assert rhythm.RhythmChallenge.run_challenges(runner, 2, 60)
    assert [call.kwargs["first"] for call in runner._signup.call_args_list] == [True, False]
    assert runner._settle.call_count == 2


def test_task_options_match_pipeline_and_runtime():
    root = Path(__file__).resolve().parents[1]
    config = json.loads((root / "tasks/RhythmChallenge.json").read_text(encoding="utf-8"))
    task, = config["task"]
    assert task["group"] == ["galactic_bazaar"]
    pipeline = json.loads((root / "resource/pipeline/common.json").read_text(encoding="utf-8"))
    params = pipeline[task["entry"]]["custom_action_param"]
    assert rhythm.parse_settings(params) == rhythm.parse_settings({}) == (2, 60)
    assert len(task["option"]) == 2
    for key in task["option"]:
        option = config["option"][key]
        field, = option["inputs"]
        name = field["name"]
        assert field["default"] == str(params[name])
        override = option["pipeline_override"][task["entry"]]["custom_action_param"]
        assert override == {name: "{" + name + "}"}
    assert rhythm.parse_settings('{"rounds":"1","interval":"9999"}') == (1, 9999)


@pytest.mark.parametrize("value", [0, -1, 10000, "01", "1.0", " 1", True, None])
def test_invalid_options(value):
    for key in ("rounds", "interval"):
        with pytest.raises(ValueError):
            rhythm.parse_settings({key: value})


@pytest.mark.parametrize(("first", "limit"), [(True, 45), (False, 100)])
def test_signup_deadline(monkeypatch, first, limit):
    runner = runtime()
    clock = iter([0, limit - 1, limit])
    monkeypatch.setattr(rhythm.task_time, "monotonic", lambda: next(clock))
    runner.ocr.return_value = []
    runner.ui = Mock()
    vision = Mock()
    vision.detect_banner.return_value = None
    assert not rhythm.RhythmChallenge._signup(runner, vision, first=first)
    runner.capture.assert_called_once()


def test_visible_queue_refreshes_stage_timeout(monkeypatch):
    runner = runtime()
    clock = iter([0, 121, 241, 242])
    monkeypatch.setattr(rhythm.task_time, "monotonic", lambda: next(clock))
    runner.ocr.side_effect = [[label("匹配中 3/4", 130, 36)], [], []]
    vision = Mock()
    vision.detect_banner.return_value = None
    assert not rhythm.RhythmChallenge._match_and_play(runner, vision, 30)
    assert runner.ocr.call_count == 3


def test_result_without_return_to_world_does_not_count(monkeypatch):
    runner = runtime()
    clock = iter([0, 99, 100])
    monkeypatch.setattr(rhythm.task_time, "monotonic", lambda: next(clock))
    runner.ocr.return_value = [label("本场奖励", 590, 433), label("舞台总成绩", 378, 413)]
    assert not rhythm.RhythmChallenge._settle(runner)
    runner.click_panel.assert_called_once()
    monkeypatch.setattr(rhythm.task_time, "monotonic", lambda: 100)
    runner._settle.return_value = False
    assert not rhythm.RhythmChallenge.run_challenges(runner, 2, 30)
    runner._signup.assert_called_once()
    assert "完成 0 场" in runner.log.call_args.args[0]
