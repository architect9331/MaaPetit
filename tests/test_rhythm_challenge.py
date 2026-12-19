"""Regression coverage for queue retries and the confirmed-results boundary."""
from unittest.mock import Mock

import cv2
import numpy as np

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


def test_host_back_requires_purple_ears_above_pink_head():
    hsv = np.zeros((270, 640, 3), np.uint8)
    hsv[130:170, 360:420] = (155, 145, 205)
    detect = rhythm.SignupTargets._host_back
    assert detect(cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR))[0] is None
    hsv[95:130, 365:375] = hsv[95:130, 400:410] = (132, 190, 200)
    offset, _ = detect(cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR))
    assert offset == 390/640 - 0.5


def test_occlusion_after_turn_allows_only_one_step(monkeypatch):
    runner = object.__new__(rhythm.RhythmChallenge)
    runner._turned_to_target = False
    runner._foreground_guard = Mock()
    runner.hold_key = Mock()
    runner.controller = Mock()
    turn = Mock(return_value=True)
    monkeypatch.setattr(rhythm, "relative_camera", turn)
    targets = Mock()
    targets.locate.side_effect = [(-0.12, 0.85), (None, 0.65), (None, 0.65)]
    for _ in range(3):
        runner._approach_target(targets, np.zeros((10, 10, 3), np.uint8))
    assert turn.call_count == 2
    assert turn.call_args_list[0].args[1] < 0
    runner.hold_key.assert_called_once_with("forward", 0.35)


def label(text, x, y):
    return OCRHit(text, (x, y, 20, 10))


def runtime():
    runner = Mock(spec=rhythm.RhythmChallenge)
    runner.anchor_roi.side_effect = tuple
    runner.capture.return_value = np.zeros((80, 120, 3), np.uint8)
    runner._accept_prompt.side_effect = lambda screen: rhythm.RhythmChallenge._accept_prompt(runner, screen)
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


def test_full_team_goes_straight_to_stage_without_queue():
    runner = runtime()
    vision = Mock()
    vision.detect_banner.return_value = None
    runner.ocr.return_value = [label("大家好，我是主持人阿莱！", 610, 220)]
    assert rhythm.RhythmChallenge._signup(runner, Mock(), vision, first=False)
    runner._approach_target.assert_not_called()
    runner.press_key.assert_not_called()


def test_direct_join_catches_dim_banner_before_ocr():
    runner = runtime()
    vision = Mock()
    vision.detect_banner.side_effect = [None, Mock(phase="LISTEN")]
    assert rhythm.RhythmChallenge._signup(runner, Mock(), vision, first=True)
    runner.ocr.assert_not_called()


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
    assert rhythm.RhythmChallenge.run_challenges(runner, 2, 60)
    assert [call.kwargs["first"] for call in runner._signup.call_args_list] == [True, False]
    assert runner._settle.call_count == 2
