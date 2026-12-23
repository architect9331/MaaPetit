import pytest

from maapetit.agent.action.music_play import (
    INSTRUMENT_KEYS,
    PLAY_KEYS,
    MusicPlayEvent,
    MusicPlaySchedule,
    build_key_timeline,
    parse_play_schedule,
)


def test_key_layouts_match_the_game_instruments():
    assert PLAY_KEYS == ("A", "S", "D", "F", "J", "K", "L")
    assert set(INSTRUMENT_KEYS) == {"recorder", "guitar", "maracas", "snare"}
    assert INSTRUMENT_KEYS["recorder"] == set(PLAY_KEYS)
    assert INSTRUMENT_KEYS["guitar"] == set(PLAY_KEYS)
    assert INSTRUMENT_KEYS["maracas"] == {"F", "J"}
    assert INSTRUMENT_KEYS["snare"] == {"F", "J"}


def test_parse_schedule_defaults_to_recorder_and_sorts_single_notes():
    schedule = parse_play_schedule({
        "leadInMs": 500,
        "events": [
            {"atMs": 900, "durationMs": 300, "keys": ["l"]},
            {"atMs": 100, "durationMs": 400, "keys": ["a"]},
        ],
    })
    assert schedule.instrument == "recorder"
    assert schedule.lead_in_ms == 500
    assert schedule.events == (
        MusicPlayEvent(100, 400, ("A",)),
        MusicPlayEvent(900, 300, ("L",)),
    )


def test_parse_schedule_routes_guitar_chords_and_percussion_keys_to_their_instruments():
    guitar = parse_play_schedule({
        "instrument": "guitar",
        "leadInMs": 0,
        "events": [{"atMs": 0, "durationMs": 70, "keys": ["j"]}],
    })
    assert guitar.instrument == "guitar"
    assert guitar.events == (MusicPlayEvent(0, 70, ("J",)),)

    for instrument, key in (("maracas", "F"), ("snare", "J")):
        percussion = parse_play_schedule({
            "instrument": instrument,
            "leadInMs": 0,
            "events": [{"atMs": 0, "durationMs": 70, "keys": [key]}],
        })
        assert percussion.instrument == instrument
        assert percussion.events == (MusicPlayEvent(0, 70, (key,)),)


@pytest.mark.parametrize(
    "payload",
    [
        None,
        {"events": []},
        {"events": "not-a-list"},
        {"instrument": "piano", "events": [{"atMs": 0, "durationMs": 100, "keys": ["A"]}]},
        {"instrument": [], "events": [{"atMs": 0, "durationMs": 100, "keys": ["A"]}]},
        {"events": [{"atMs": -1, "durationMs": 100, "keys": ["A"]}]},
        {"events": [{"atMs": 0, "durationMs": True, "keys": ["A"]}]},
        {"events": [{"atMs": 0, "durationMs": 0, "keys": ["A"]}]},
        {"events": [{"atMs": 0, "durationMs": 37, "keys": ["A"]}]},
        {"events": [{"atMs": 0, "durationMs": 100, "keys": []}]},
        {"events": [{"atMs": 0, "durationMs": 100, "keys": ["A", "D"]}]},
        {"events": [{"atMs": 0, "durationMs": 100, "keys": []}]},
        {"events": [{"atMs": 0, "durationMs": 100, "keys": ["A", "a"]}]},
        {"events": [{"atMs": 0, "durationMs": 100, "keys": ["G"]}]},
        {"instrument": "maracas", "events": [{"atMs": 0, "durationMs": 70, "keys": ["A"]}]},
        {"instrument": "snare", "events": [{"atMs": 0, "durationMs": 70, "keys": ["K"]}]},
        {"leadInMs": 5001, "events": [{"atMs": 0, "durationMs": 100, "keys": ["A"]}]},
    ],
)
def test_parse_schedule_rejects_invalid_input(payload):
    with pytest.raises(ValueError):
        parse_play_schedule(payload)


def test_timeline_has_lead_in_and_releases_before_retrigger():
    schedule = MusicPlaySchedule(500, (
        MusicPlayEvent(1000, 1000, ("A",)),
        MusicPlayEvent(1500, 1000, ("A",)),
    ))
    assert build_key_timeline(schedule) == [
        (1500, "down", "A"),
        (1976, "up", "A"),
        (2000, "down", "A"),
        (3000, "up", "A"),
    ]


def test_recorder_tie_chooses_one_key_deterministically():
    schedule = MusicPlaySchedule(400, (
        MusicPlayEvent(100, 300, ("D",)),
        MusicPlayEvent(100, 300, ("A",)),
    ))
    assert build_key_timeline(schedule) == [
        (500, "down", "A"),
        (800, "up", "A"),
    ]


def test_timeline_merges_same_start_and_skips_the_too_close_repeat_on_a_lane():
    schedule = MusicPlaySchedule(0, (
        MusicPlayEvent(0, 200, ("A",)),
        MusicPlayEvent(0, 600, ("A",)),
        MusicPlayEvent(50, 300, ("A",)),
        MusicPlayEvent(50, 300, ("D",)),
    ))
    assert build_key_timeline(schedule) == [
        (0, "down", "A"),
        (50, "up", "A"),
        (50, "down", "D"),
        (350, "up", "D"),
    ]


def test_timeline_shortens_to_the_retrigger_gap_and_skips_unplayably_dense_hits():
    schedule = MusicPlaySchedule(0, (
        MusicPlayEvent(0, 500, ("A",)),
        MusicPlayEvent(50, 500, ("A",)),
        MusicPlayEvent(100, 500, ("A",)),
        MusicPlayEvent(180, 500, ("A",)),
    ))
    assert build_key_timeline(schedule) == [
        (0, "down", "A"),
        (76, "up", "A"),
        (100, "down", "A"),
        (156, "up", "A"),
        (180, "down", "A"),
        (680, "up", "A"),
    ]


def test_recorder_keeps_long_notes_and_releases_before_change():
    schedule = parse_play_schedule({"leadInMs": 1800, "events": [
        {"atMs": 0, "durationMs": 2000, "keys": ["D"]},
        {"atMs": 2000, "durationMs": 800, "keys": ["F"]},
        {"atMs": 2400, "durationMs": 2250, "keys": ["K"]},
    ]})
    assert build_key_timeline(schedule) == [
        (1800, "down", "D"), (3800, "up", "D"),
        (3800, "down", "F"), (4200, "up", "F"),
        (4200, "down", "K"), (6450, "up", "K"),
    ]


def test_preparation_counts_toward_the_five_minute_limit():
    p = {"leadInMs": 1800, "events": [{"atMs": 298100, "durationMs": 100, "keys": ["A"]}]}
    assert build_key_timeline(parse_play_schedule(p))[-1][0] == 300000
    with pytest.raises(ValueError):
        parse_play_schedule({**p, "leadInMs": 1801})


def test_recorder_dense_stream_never_overlaps():
    events = tuple(MusicPlayEvent(i * 17, 230, (PLAY_KEYS[i % 7],)) for i in range(400))
    timeline = build_key_timeline(MusicPlaySchedule(0, events))
    assert timeline
    active = None
    for ms, kind, key in timeline:
        if kind == "down":
            assert active is None
            active = (ms, key)
        else:
            assert active is not None and active[1] == key and ms - active[0] >= 38
            active = None
    assert active is None


def test_music_play_action_run_executes_timeline_and_handles_errors(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import Mock

    from maapetit.agent.action import music_play as mod
    from maapetit.agent.task_control import TaskStopped

    fake_rt = Mock()
    monkeypatch.setattr(mod, "Runtime", lambda _ctx: fake_rt)

    action = mod.MusicPlayAction()
    argv = SimpleNamespace(
        node_name="MusicPlay",
        custom_action_param='{"instrument": "guitar", "leadInMs": 100, "events": [{"atMs": 0, "durationMs": 120, "keys": ["A"]}]}',
    )
    assert action.run(object(), argv) is True
    fake_rt.play_key_timeline.assert_called_once_with([(100, "down", "A"), (220, "up", "A")])

    # Invalid parameter returns False without calling play_key_timeline
    fake_rt.reset_mock()
    bad_argv = SimpleNamespace(node_name="MusicPlay", custom_action_param='{"events": []}')
    assert action.run(object(), bad_argv) is False
    fake_rt.play_key_timeline.assert_not_called()

    # RuntimeError is caught and returns False
    fake_rt.reset_mock()
    fake_rt.play_key_timeline.side_effect = RuntimeError("focus lost")
    assert action.run(object(), argv) is False

    # TaskStopped is handled cleanly by @agent_action (returns False or raises)
    fake_rt.reset_mock()
    fake_rt.play_key_timeline.side_effect = TaskStopped("stopped")
    try:
        assert action.run(object(), argv) is False
    except TaskStopped:
        pass
