"""Offline tests for the rhythm audio runtime on a fake game audio capture (no audio device)."""
from __future__ import annotations

from collections.abc import Callable
import dataclasses
import threading
import time
import unittest
from unittest import mock

import numpy as np

from maapetit.agent import rhythm_audio_runtime as rar
from maapetit.agent.game_audio import AudioBlock, GameAudioCapture
from maapetit.agent.rhythm_audio import HOP, HPSS_WIN, SR, WINDOW_LEN, Note
from maapetit.agent.rhythm_song_card import SONG_START_SEC, SongCard

BLOCK_SEC = HOP / SR


class _FakeReader:
    def __init__(self, capture: _FakeCapture, start: int) -> None:
        self._capture = capture
        self._next = start
        self.closed = False

    def read(self, timeout: float = 0.05) -> list[AudioBlock]:
        with self._capture.cond:
            if not self.closed and self._next >= len(self._capture.blocks):
                self._capture.cond.wait(timeout)
            if self.closed:
                return []
            blocks = self._capture.blocks[self._next:]
            self._next += len(blocks)
            return blocks

    def close(self) -> None:
        with self._capture.cond:
            self.closed = True
            self._capture.cond.notify_all()


class _FakeCapture:
    """The public surface of ``GameAudioCapture`` the runtime uses, fed by the test."""

    def __init__(self) -> None:
        self.cond = threading.Condition()
        self.blocks: list[AudioBlock] = []
        self.readers: list[_FakeReader] = []
        self.running = False
        self.error: str | None = None
        self.stopped: Callable[[], bool] | None = None
        self.stops = 0

    def start(self, timeout: float = 4.0, *, stopped: Callable[[], bool] = lambda: False) -> bool:
        self.stopped = stopped
        self.running = True
        return True

    def stop(self) -> None:
        self.stops += 1
        self.running = False

    def push(self, t: float, position: int | None = None,
             samples: np.ndarray | None = None) -> AudioBlock:
        with self.cond:
            if position is None:
                position = self.blocks[-1].position + HOP if self.blocks else 0
            data = np.zeros(HOP) if samples is None else np.array(samples, dtype=np.float64)
            data.setflags(write=False)  # the real capture hands out read-only arrays
            block = AudioBlock(len(self.blocks), t, position, data, False)
            self.blocks.append(block)
            self.cond.notify_all()
            return block

    def blocks_since(self, t_min: float) -> list[AudioBlock]:
        with self.cond:
            return [block for block in self.blocks if block.t >= t_min]

    def reader(self, since: float | None = None) -> _FakeReader:
        with self.cond:
            start = len(self.blocks)
            if since is not None:
                start = next((b.index for b in self.blocks if b.t >= since), start)
            reader = _FakeReader(self, start)
            self.readers.append(reader)
            return reader


class _RecordingDetector:
    template_dir = rar.DEFAULT_TEMPLATE_DIR

    def __init__(self) -> None:
        self.fed: list[tuple[float, bool]] = []

    def feed(self, chunk: np.ndarray, t: float) -> list[Note]:
        self.fed.append((t, not np.any(chunk)))
        return []

    def reset(self) -> None:
        pass


def _wait_for(condition: Callable[[], bool], timeout: float = 5.0) -> bool:
    deadline = time.perf_counter() + timeout
    while not condition():
        if time.perf_counter() > deadline:
            return False
        time.sleep(0.005)
    return True


def _started_runtime(**kwargs: object) -> tuple[rar.RhythmAudioRuntime, _FakeCapture]:
    capture = _FakeCapture()
    rt = rar.RhythmAudioRuntime(capture=capture, **kwargs)  # type: ignore[arg-type]
    rt.start()
    return rt, capture


def _detection_runtime(bar: float) -> rar.RhythmAudioRuntime:
    """A runtime without the chart library: sessions replay the detected notes."""
    rt = rar.RhythmAudioRuntime(bar=bar)
    rt.tracker = None
    return rt


class TestRuntimeCapture(unittest.TestCase):
    def test_creates_a_capture_for_the_game_process(self) -> None:
        rt = rar.RhythmAudioRuntime(4321)
        self.assertIsInstance(rt.capture, GameAudioCapture)
        self.assertEqual(rt.capture.process_id, 4321)
        self.assertFalse(rt.available)
        self.assertFalse(rt.begin_session(1.0))

    def test_start_and_stop_drive_the_capture(self) -> None:
        capture = _FakeCapture()
        rt = rar.RhythmAudioRuntime(capture=capture)  # type: ignore[arg-type]
        stopped = mock.Mock(return_value=False)
        self.assertTrue(rt.start(stopped))
        self.assertIs(capture.stopped, stopped)
        self.assertTrue(rt.available)
        capture.error = "device removed"
        self.assertEqual(rt.error, "device removed")
        rt.stop()
        self.assertEqual(capture.stops, 1)
        self.assertFalse(rt.available)


class TestRuntimeSession(unittest.TestCase):
    def test_session_replays_preroll_and_follows_live_blocks(self) -> None:
        rt, capture = _started_runtime()
        now = time.perf_counter()
        # Captured before the session: only the last PREROLL_SEC is replayed.
        for i in range(20):
            capture.push(now - rar.PREROLL_SEC - 1.0 + i * BLOCK_SEC)
        replayed = 10
        for i in range(replayed):
            capture.push(now - 1.0 + i * BLOCK_SEC)
        try:
            self.assertTrue(rt.begin_session(5.0))
            self.assertEqual(rt.initial_ts, 5.0)
            for i in range(5):  # captured during the session
                capture.push(now + i * BLOCK_SEC)
            expected = (replayed + 5) * HOP
            self.assertTrue(_wait_for(lambda: rt.detector._signal.total >= expected))
            time.sleep(0.05)
            self.assertEqual(rt.detector._signal.total, expected)
        finally:
            rt.end_session()
        self.assertIsNone(rt._feed_thread)
        self.assertTrue(capture.readers[0].closed)

    def test_end_session_wakes_a_waiting_feed_thread(self) -> None:
        rt, capture = _started_runtime()
        with mock.patch.object(rar, "_READ_TIMEOUT", 30.0):
            self.assertTrue(rt.begin_session())
            thread = rt._feed_thread
            assert thread is not None
            time.sleep(0.05)  # let it block in read()
            started = time.perf_counter()
            rt.end_session()
        self.assertLess(time.perf_counter() - started, 1.0)
        self.assertFalse(thread.is_alive())

    def test_feed_thread_ends_when_the_capture_stops(self) -> None:
        rt, capture = _started_runtime()
        self.assertTrue(rt.begin_session())
        thread = rt._feed_thread
        assert thread is not None
        capture.running = False  # the device was removed
        self.assertTrue(_wait_for(lambda: not thread.is_alive(), timeout=2.0))
        self.assertTrue(capture.readers[0].closed)
        self.assertFalse(rt.begin_session())  # the next session runs on vision
        rt.end_session()

    def test_a_new_session_does_not_revive_the_old_feed_thread(self) -> None:
        rt, capture = _started_runtime()
        self.assertTrue(rt.begin_session())
        first = rt._feed_thread
        self.assertTrue(rt.begin_session())
        assert first is not None
        self.assertFalse(first.is_alive())
        self.assertTrue(capture.readers[0].closed)
        self.assertFalse(capture.readers[1].closed)
        rt.end_session()

    def test_a_new_session_restarts_the_phase_clock(self) -> None:
        rt, _capture = _started_runtime()
        rt.initial_ts = 10.13
        rt.detector.whooshes = [10.0]
        rt.detector.notes = [Note(10.5, "A", 0.9)]
        self.assertEqual(rt.banner_phase(10.6), "LISTEN")
        self.assertIsNotNone(rt.banner_delay)
        try:
            self.assertTrue(rt.begin_session(20.0))
            self.assertIsNone(rt.clock_offset)
            self.assertIsNone(rt.banner_delay)
            self.assertIsNone(rt.banner_phase(20.1))  # no whoosh in this session yet
        finally:
            rt.end_session()

    def test_countdown_is_searched_on_one_timeline(self) -> None:
        rt, capture = _started_runtime()
        now = time.perf_counter()
        capture.push(now - 9.0)  # outside the countdown window
        first = capture.push(now - 2.0, position=100 * HOP, samples=np.full(HOP, 0.25))
        capture.push(now - 2.0 + BLOCK_SEC, samples=np.full(HOP, 0.5))
        # 30 ms of audio lost before the last block
        capture.push(now - 2.0 + 3 * BLOCK_SEC + 0.03, position=103 * HOP + 1440,
                     samples=np.full(HOP, 0.75))
        seen: list[np.ndarray] = []

        def fake_countdown(audio: np.ndarray, _template_dir: object) -> tuple[float, float]:
            seen.append(audio)
            return 0.5, 0.6

        with mock.patch.object(rar, "beat_from_countdown", fake_countdown):
            self.assertTrue(rt.begin_session())
        rt.end_session()
        audio = seen[0]
        self.assertEqual(len(audio), 4 * HOP + 1440)
        np.testing.assert_array_equal(audio[:HOP], 0.25)
        np.testing.assert_array_equal(audio[HOP:2 * HOP], 0.5)
        np.testing.assert_array_equal(audio[2 * HOP:3 * HOP + 1440], 0.0)
        np.testing.assert_array_equal(audio[3 * HOP + 1440:], 0.75)
        self.assertEqual(rt.beat_zero, first.t + 0.5)
        self.assertEqual(rt.beat_period, 0.6)


class TestRuntimeLostAudio(unittest.TestCase):
    def _feed(self, *blocks: tuple[float, int]) -> list[tuple[float, bool]]:
        rt = rar.RhythmAudioRuntime(capture=_FakeCapture())  # type: ignore[arg-type]
        detector = _RecordingDetector()
        rt.detector = detector  # type: ignore[assignment]
        for index, (t, position) in enumerate(blocks):
            data = np.ones(HOP)
            data.setflags(write=False)
            rt._feed(AudioBlock(index, t, position, data, index > 0))
        return detector.fed

    def test_continuous_blocks_are_fed_as_they_are(self) -> None:
        fed = self._feed((1.0, 0), (1.02, HOP), (1.04, 2 * HOP))
        self.assertEqual(fed, [(1.0, False), (1.02, False), (1.04, False)])

    def test_lost_audio_is_fed_as_silence_before_the_next_block(self) -> None:
        # 3 blocks and 300 samples lost: the silence ends where the new block starts.
        fed = self._feed((1.0, 0), (1.0 + 4 * BLOCK_SEC + 300 / SR, 4 * HOP + 300))
        t = 1.0 + 4 * BLOCK_SEC + 300 / SR
        self.assertEqual(len(fed), 5)
        self.assertEqual([silent for _, silent in fed], [False, True, True, True, False])
        for (got, _), want in zip(fed[1:], [t - 3 * BLOCK_SEC, t - 2 * BLOCK_SEC, t - BLOCK_SEC, t]):
            self.assertAlmostEqual(got, want, delta=1e-12)

    def test_silence_for_long_losses_stops_at_the_detector_look_back(self) -> None:
        fed = self._feed((1.0, 0), (31.0, 30 * SR))
        silent = [t for t, quiet in fed if quiet]
        self.assertEqual(len(silent), rar._FILL_BLOCKS)
        self.assertGreaterEqual(rar._FILL_BLOCKS * HOP, WINDOW_LEN)
        self.assertGreaterEqual(rar._FILL_BLOCKS * HOP, HPSS_WIN * SR)
        self.assertLess((rar._FILL_BLOCKS - 1) * HOP, HPSS_WIN * SR)
        self.assertAlmostEqual(silent[0], 31.0 - rar._FILL_BLOCKS * BLOCK_SEC, delta=1e-9)
        self.assertEqual(fed[-1], (31.0, False))

    def test_a_new_session_does_not_fill_from_the_last_one(self) -> None:
        rt, capture = _started_runtime()
        detector = _RecordingDetector()
        rt.detector = detector  # type: ignore[assignment]
        now = time.perf_counter()
        with mock.patch.object(rar, "beat_from_countdown", return_value=None):
            self.assertTrue(rt.begin_session())
            # Live in the first session, too old for the next pre-roll.
            capture.push(now - 4.0, samples=np.ones(HOP))
            self.assertTrue(_wait_for(lambda: len(detector.fed) == 1))
            rt.end_session()
            capture.push(now - 0.5, position=500 * HOP, samples=np.ones(HOP))
            self.assertTrue(rt.begin_session())
            self.assertTrue(_wait_for(lambda: len(detector.fed) >= 2))
            time.sleep(0.05)
            rt.end_session()
        self.assertEqual(detector.fed, [(now - 4.0, False), (now - 0.5, False)])


class TestRuntimeRoundNotes(unittest.TestCase):
    """The phase clock and note windows on whoosh spacing alone (no chart library)."""

    def test_round_notes_uses_explicit_bar(self) -> None:
        rt = _detection_runtime(bar=2.0)
        rt.detector.notes = [Note(10.0, "A", 0.9), Note(12.5, "W", 0.9)]
        rt.detector.whooshes = [10.0]

        whoosh, notes = rt.round_notes(10.0, round_index=1, bar=3.0)
        self.assertEqual(whoosh, 10.0)
        self.assertEqual([n.key for n in notes], ["A", "W"])

        _, notes = rt.round_notes(10.0, round_index=1, bar=2.0)
        self.assertEqual([n.key for n in notes], ["A"])

    def test_round_notes_extrapolates_missing_whoosh(self) -> None:
        rt = _detection_runtime(bar=2.0)
        rt.detector.notes = [Note(10.4, "A", 0.9), Note(18.4, "W", 0.9)]
        rt.detector.whooshes = [10.0]

        whoosh, notes = rt.round_notes(10.0, round_index=1, bar=2.0)
        self.assertEqual(whoosh, 10.0)
        self.assertEqual([n.key for n in notes], ["A"])

        # Round 3's whoosh was masked; extrapolate 2 rounds from the anchor.
        whoosh, notes = rt.round_notes(18.0, round_index=3, bar=2.0)
        self.assertAlmostEqual(whoosh, 18.0, delta=1e-6)
        self.assertEqual([n.key for n in notes], ["W"])

    def test_notes_for_whoosh_snaps_and_deduplicates_by_slot(self) -> None:
        rt = _detection_runtime(bar=2.0)
        whoosh = 10.0
        downbeat = whoosh + 2.0 / 4.0
        step = 2.0 / 16.0
        rt.detector.notes = [
            Note(downbeat + 2 * step + 0.040, "W", 0.80),
            Note(downbeat + 2 * step - 0.030, "A", 0.90),
            Note(downbeat + 4 * step, "D", 0.70),
        ]

        notes = rt.notes_for_whoosh(whoosh, bar=2.0)

        self.assertEqual([n.key for n in notes], ["A", "D"])
        self.assertAlmostEqual(notes[0].t, downbeat + 2 * step, delta=1e-9)
        self.assertAlmostEqual(notes[1].t, downbeat + 4 * step, delta=1e-9)

    def test_beat_clock_reanchors_to_whoosh_spacing(self) -> None:
        rt = _detection_runtime(bar=2.8)
        rt.beat_period = 0.72  # slightly wrong count-in estimate
        rt.beat_zero = 0.0
        rt._beats_per_bar = 4
        rt.detector.whooshes = [10.0, 15.6]
        rt.detector.bar = 2.8
        rt.detector.notes = [
            Note(10.5, "D", 0.9),
            Note(15.6 + 2 * 0.7, "A", 0.9),
        ]

        notes = rt.notes_for_whoosh(15.6, bar=2.8)

        weight = rar.RhythmAudioRuntime._tempo_weight(2.0)
        expected_beat = 0.72 + weight * (0.7 - 0.72)
        self.assertAlmostEqual(rt.beat_period, expected_beat, delta=1e-9)
        self.assertEqual(rt.beat_zero, 15.6)
        self.assertEqual([n.key for n in notes], ["A"])
        step = expected_beat / 4.0
        index = round(1.4 / step)
        self.assertAlmostEqual(notes[0].t, 15.6 + index * step, delta=1e-9)

    def test_tempo_weight_curve_starts_0_3_and_falls_to_0_01(self) -> None:
        self.assertAlmostEqual(rar.RhythmAudioRuntime._tempo_weight(0.0), 0.3, delta=1e-9)
        self.assertAlmostEqual(rar.RhythmAudioRuntime._tempo_weight(17.0), 0.26375, delta=1e-9)
        self.assertAlmostEqual(rar.RhythmAudioRuntime._tempo_weight(34.0), 0.01, delta=1e-9)
        self.assertAlmostEqual(rar.RhythmAudioRuntime._tempo_weight(100.0), 0.01, delta=1e-9)
        weights = [rar.RhythmAudioRuntime._tempo_weight(float(b)) for b in range(0, 35, 2)]
        self.assertTrue(all(a >= b for a, b in zip(weights, weights[1:])))

    def test_weighted_tempo_blends_each_new_whoosh_once(self) -> None:
        rt = _detection_runtime(bar=2.181)
        rt.beat_period = 0.72
        rt._beats_per_bar = 4

        rt._update_tempo([10.0])
        self.assertAlmostEqual(rt.beat_period, 0.72, delta=1e-9)

        rt._update_tempo([10.0, 15.6])
        weight2 = rar.RhythmAudioRuntime._tempo_weight(2.0)
        beat1 = 0.72 + weight2 * (0.7 - 0.72)
        self.assertAlmostEqual(rt.beat_period, beat1, delta=1e-9)

        # Re-processing the same whooshes must not change the tempo again.
        rt._update_tempo([10.0, 15.6])
        self.assertAlmostEqual(rt.beat_period, beat1, delta=1e-9)

        rt._update_tempo([10.0, 15.6, 21.28])
        weight4 = rar.RhythmAudioRuntime._tempo_weight(4.0)
        beat2 = beat1 + weight4 * (5.68 / 8.0 - beat1)
        self.assertAlmostEqual(rt.beat_period, beat2, delta=1e-9)

    def test_weighted_tempo_infers_missed_whoosh_intervals(self) -> None:
        rt = _detection_runtime(bar=2.181)
        rt.beat_period = 0.70
        rt._beats_per_bar = 4

        rt._update_tempo([10.0, 21.3])  # two 2-bar intervals (one cue missed)

        weight = rar.RhythmAudioRuntime._tempo_weight(4.0)
        expected = 0.70 + weight * (11.3 / (2 * 2 * 4) - 0.70)
        self.assertAlmostEqual(rt.beat_period, expected, delta=1e-9)
        self.assertEqual(rt._tempo_intervals, 2)

    def test_phase_reanchors_to_whoosh_and_corrects_tempo(self) -> None:
        rt = _detection_runtime(bar=2.0)
        rt.initial_ts = 10.0
        rt.beat_period = 0.49  # count-in bar 1.96s, slightly fast
        rt.detector.whooshes = [10.0]
        rt.detector.notes = [Note(10.5, "A", 0.9)]

        self.assertEqual(rt.banner_phase(10.0), "LISTEN")
        self.assertEqual(rt.banner_phase(12.0), "PLAY")
        rt.detector.whooshes.append(14.0)
        rt.detector.notes.append(Note(14.5, "D", 0.9))
        self.assertEqual(rt.banner_phase(14.8), "LISTEN")
        weight = rar.RhythmAudioRuntime._tempo_weight(2.0)
        self.assertAlmostEqual(rt.beat_period, 0.49 + weight * (0.5 - 0.49), delta=1e-9)
        self.assertAlmostEqual(rt._phase_origin, 14.0, delta=1e-9)
        # Without the re-anchor the old 1.96s bar would already be in PLAY here.
        self.assertEqual(rt.banner_phase(15.9), "LISTEN")
        self.assertEqual(rt.banner_phase(16.1), "PLAY")

    def test_phase_ignores_whoosh_outside_anchor_tolerance(self) -> None:
        rt = _detection_runtime(bar=2.0)
        rt.initial_ts = 10.0
        rt.beat_period = 0.5
        rt.detector.whooshes = [10.0]
        rt.detector.notes = [Note(10.5, "A", 0.9)]

        self.assertEqual(rt.banner_phase(10.0), "LISTEN")
        rt.detector.whooshes.append(12.5)  # 1.5 s from predicted 14.0 LISTEN
        rt.detector.notes.append(Note(12.7, "D", 0.9))
        self.assertEqual(rt.banner_phase(13.0), "PLAY")
        self.assertAlmostEqual(rt._phase_origin, 10.0, delta=1e-9)

    def test_notes_for_session_uses_whoosh_bar_and_nearest_anchor(self) -> None:
        rt = _detection_runtime(bar=2.181)
        rt.beat_period = 0.704
        rt._clock_offset = 0.0
        rt.detector.whooshes = [10.0, 15.64, 21.28]
        rt.detector.notes = [
            Note(10.5, "A", 0.9),
            Note(15.7, "W", 0.9),
            Note(21.3, "D", 0.9),
        ]
        captured: dict[str, float] = {}
        original = rt.notes_for_window

        def spy(start: float, bar: float):
            captured["start"] = start
            captured["bar"] = bar
            return original(start, bar)

        rt.notes_for_window = spy  # type: ignore[method-assign]
        notes = rt.notes_for_session(15.6, 2.80)

        self.assertAlmostEqual(captured["bar"], rt.beat_period * 4.0, delta=1e-9)
        self.assertGreater(rt.beat_period, 0.704)
        self.assertLess(rt.beat_period, 0.706)
        self.assertEqual(rt.beat_zero, 15.64)
        self.assertEqual(rt._beats_per_bar, 4)
        self.assertEqual([n.key for n in notes], ["W"])

    def test_notes_for_session_waits_for_clock_offset(self) -> None:
        rt = _detection_runtime(bar=2.0)
        rt.detector.whooshes = [10.0]
        rt.detector.notes = [Note(10.5, "A", 0.9)]
        self.assertEqual(rt.notes_for_session(10.0, 2.0), [])

    def test_banner_phase_drives_phases_without_screen_capture(self) -> None:
        rt = _detection_runtime(bar=2.0)
        rt.initial_ts = 10.0
        rt.beat_period = 0.5
        rt.detector.whooshes = [10.0]
        rt.detector.bar = 2.0
        rt.detector.notes = [Note(10.5, "A", 0.9)]

        self.assertEqual(rt.banner_phase(10.0), "LISTEN")
        self.assertEqual(rt.banner_phase(12.0), "PLAY")
        # No valid whoosh for the rest of the song, but the beat clock keeps running.
        self.assertEqual(rt.banner_phase(14.2), "LISTEN")
        self.assertIsNone(rt.banner_phase(16.7))

    def test_banner_phase_waits_for_the_first_valid_whoosh(self) -> None:
        rt = _detection_runtime(bar=2.0)
        self.assertIsNone(rt.banner_phase(10.0))
        rt.detector.whooshes = [10.0]  # no note in its LISTEN bar yet: not valid
        self.assertIsNone(rt.banner_phase(10.2))
        self.assertIsNone(rt.clock_offset)
        rt.detector.notes = [Note(10.5, "A", 0.9)]
        self.assertEqual(rt.banner_phase(10.6), "LISTEN")
        self.assertEqual(rt.clock_offset, 0.0)
        self.assertEqual(rt._phase_origin, 10.0)
        self.assertIsNone(rt.banner_delay)  # no banner frame time was given

    def test_phase_starts_at_the_whoosh_not_the_banner_frame(self) -> None:
        # The resident loop saw the banner 130 ms after the whoosh. Timing the phase
        # from that frame would make every press of the session 130 ms late.
        rt = _detection_runtime(bar=2.0)
        rt.initial_ts = 10.13
        rt.beat_period = 0.5
        rt.detector.whooshes = [10.0]
        rt.detector.notes = [Note(10.5, "A", 0.9)]

        self.assertEqual(rt.banner_phase(10.6), "LISTEN")
        self.assertEqual(rt.clock_offset, 0.0)
        self.assertAlmostEqual(rt.banner_delay, 0.13, delta=1e-9)
        self.assertEqual(rt.banner_phase(11.99), "LISTEN")
        self.assertEqual(rt.banner_phase(12.01), "PLAY")

    def test_session_chart_window_starts_at_the_listen_start(self) -> None:
        # The session notices each LISTEN bar a little late (round 1 at the banner
        # frame, later rounds at a phase poll); a note on the first beat must stay in
        # the chart all the same.
        rt = _detection_runtime(bar=2.0)
        rt.initial_ts = 10.13
        rt.beat_period = 0.5
        rt.detector.whooshes = [10.0]  # the round-2 whoosh at 14.0 is missed
        rt.detector.notes = [
            Note(10.01, "W", 0.9),
            Note(11.5, "A", 0.9),
            Note(14.01, "D", 0.9),
        ]
        self.assertEqual(rt.banner_phase(10.6), "LISTEN")

        first = rt.notes_for_session(10.13, 2.0)
        self.assertEqual([n.key for n in first], ["W", "A"])
        self.assertAlmostEqual(first[0].t, 10.0, delta=1e-9)

        second = rt.notes_for_session(14.012, 2.0)
        self.assertEqual([n.key for n in second], ["D"])
        self.assertAlmostEqual(second[0].t, 14.0, delta=1e-9)

    def test_banner_phase_survives_missed_whooshes(self) -> None:
        rt = _detection_runtime(bar=2.0)
        rt.initial_ts = 10.0
        rt.beat_period = 0.5
        rt.detector.whooshes = [10.0]  # later cues are buried by the music
        rt.detector.bar = 2.0
        rt.detector.notes = [Note(10.5, "A", 0.9)]

        self.assertEqual(rt.banner_phase(10.0), "LISTEN")
        self.assertEqual(rt.banner_phase(12.0), "PLAY")
        rt.detector.notes.append(Note(14.6, "D", 0.9))
        self.assertEqual(rt.banner_phase(14.2), "LISTEN")
        self.assertEqual(rt.banner_phase(16.0), "PLAY")


class TestRuntimeCharts(unittest.TestCase):
    """The chart tracker's tempo and grid drive the phase clock and the session's end."""

    def _first_round(self, rt: rar.RhythmAudioRuntime) -> None:
        rt.detector.whooshes = [10.0]
        rt.detector.notes = [Note(10.5, "A", 0.9)]

    def test_a_half_beat_countdown_starts_the_phase_on_the_library_bar(self) -> None:
        # Charts 4-9 count in on half beats: 4 x 0.353 s would make a 1.41 s bar.
        rt = rar.RhythmAudioRuntime(bar=2.181)
        assert rt.tracker is not None
        rt.beat_period = 0.3529
        rt.tracker.note_countdown(0.3529)
        self._first_round(rt)
        self.assertEqual(rt.banner_phase(10.0), "LISTEN")
        self.assertEqual(rt.banner_phase(12.80), "LISTEN")
        self.assertEqual(rt.banner_phase(12.85), "PLAY")
        self.assertAlmostEqual(rt.bar_period or 0.0, 2.8233, delta=0.001)

    def test_a_whoosh_spacing_estimate_goes_on_the_library_tempo(self) -> None:
        rt = rar.RhythmAudioRuntime(bar=2.0)
        rt.beat_period = 0.5   # 2.0 s measured; the library's nearest tempo is 2.0339 s
        self._first_round(rt)
        self.assertEqual(rt.banner_phase(10.0), "LISTEN")
        self.assertEqual(rt.banner_phase(12.02), "LISTEN")
        self.assertEqual(rt.banner_phase(12.05), "PLAY")
        self.assertAlmostEqual(rt.bar_period or 0.0, 2.0339, delta=0.001)

    def test_a_tempo_far_from_the_library_is_kept(self) -> None:
        rt = rar.RhythmAudioRuntime(bar=2.5)
        rt.beat_period = 0.625
        self._first_round(rt)
        self.assertEqual(rt.banner_phase(10.0), "LISTEN")
        self.assertEqual(rt.banner_phase(12.49), "LISTEN")
        self.assertEqual(rt.banner_phase(12.51), "PLAY")

    def test_the_locked_grid_runs_the_phase_through_quiet_bars_to_the_end(self) -> None:
        rt = rar.RhythmAudioRuntime(bar=2.181)
        assert rt.tracker is not None
        self._first_round(rt)
        anchor, bar = 10.004, 2.1818
        end = anchor + 2 * 13 * bar
        with mock.patch.object(rt.tracker, "grid", return_value=(anchor, bar)), \
                mock.patch.object(rt.tracker, "song_end", return_value=end):
            self.assertEqual(rt.banner_phase(10.1), "LISTEN")
            self.assertEqual(rt.banner_phase(anchor + bar + 0.01), "PLAY")
            # Many bars without a detected note: the locked chart keeps the clock.
            self.assertEqual(rt.banner_phase(anchor + 24 * bar + 0.05), "LISTEN")
            self.assertEqual(rt.banner_phase(end - 0.05), "PLAY")
            self.assertEqual(rt.banner_phase(end + rar.SONG_END_GRACE_SEC + 0.01), "END")
        self.assertEqual(rt._phase_origin, anchor)

    def test_chart_round_asks_the_tracker_at_the_phase_clock_listen_start(self) -> None:
        rt = rar.RhythmAudioRuntime(bar=2.0)
        tracker = mock.Mock()
        tracker.tempo.return_value = 2.0
        tracker.grid.return_value = None
        tracker.clock.return_value = None
        rt.tracker = tracker
        self.assertIsNone(rt.chart_round(10.13, 2.0))   # the phase clock is not running
        tracker.evaluate.assert_not_called()
        self._first_round(rt)
        self.assertEqual(rt.banner_phase(10.6), "LISTEN")
        tracker.begin.assert_called_once_with(10.0)
        tracker.advance.assert_called()

        plan = rt.chart_round(14.12, 2.0)   # seen 120 ms into round 2

        args = tracker.evaluate.call_args.args
        self.assertAlmostEqual(args[0], 14.0, delta=1e-9)
        self.assertIs(args[1], rt.detector.evidence)
        self.assertEqual(args[2], rt.detector.notes)
        self.assertEqual(args[3], [10.0])
        self.assertIs(plan, tracker.evaluate.return_value)
        self.assertIs(rt.chart_keys(plan), tracker.keys.return_value)

    def test_without_the_chart_library_rounds_have_no_plan(self) -> None:
        with mock.patch.object(rar, "load_library", side_effect=FileNotFoundError("charts.json")):
            with self.assertLogs(rar._LOG, "WARNING"):
                rt = rar.RhythmAudioRuntime(bar=2.0)
        self.assertIsNone(rt.tracker)
        self._first_round(rt)
        self.assertEqual(rt.banner_phase(10.6), "LISTEN")
        self.assertIsNone(rt.chart_round(10.13, 2.0))
        self.assertIsNone(rt.chart_rejection)

    def test_a_masked_first_whoosh_starts_the_phase_from_the_banner(self) -> None:
        rt = rar.RhythmAudioRuntime(bar=2.181)
        assert rt.tracker is not None
        rt.initial_ts = 10.13
        rt.detector.notes = [Note(10.5, "A", 0.9)]
        self.assertIsNone(rt.banner_phase(10.5))    # still waiting for the whoosh
        self.assertIsNone(rt.phase_source)
        self.assertEqual(rt.banner_phase(10.13 - rar.BANNER_LAG_SEC + rar.BANNER_START_WAIT_SEC), "LISTEN")
        self.assertEqual(rt.phase_source, "banner")
        self.assertAlmostEqual(rt._phase_origin or 0.0, 10.13 - rar.BANNER_LAG_SEC, delta=1e-9)
        self.assertIsNone(rt.banner_delay)
        self.assertEqual(rt.clock_offset, 0.0)
        self.assertTrue(rt.tracker._approx)

    def test_note_silence_does_not_end_a_young_session_without_a_grid(self) -> None:
        # The first rounds of a song can be two notes each, masked by the music: no note is
        # detected for several bars, and the chart tracker has nothing to place yet.
        rt = rar.RhythmAudioRuntime(bar=2.181)
        assert rt.tracker is not None
        rt.initial_ts = 10.13
        rt.detector.notes = [Note(10.5, "A", 0.9)]
        origin = 10.13 - rar.BANNER_LAG_SEC
        self.assertEqual(rt.banner_phase(origin + rar.BANNER_START_WAIT_SEC), "LISTEN")
        bar = rt.tracker.snap_tempo(2.181) or 0.0    # the session bar: the library's 2.1818 s
        self.assertGreater(bar, 2.0)
        self.assertEqual(rt.banner_phase(origin + 4 * bar + 0.05), "LISTEN")    # 8 s of silence
        self.assertIsNone(rt.banner_phase(origin + 10 * bar + 0.05))            # past the grace

    def test_note_silence_does_not_end_a_young_session_on_a_placed_grid(self) -> None:
        # A whoosh on a tempo the song card gave places the grid at once; the notes of the
        # next rounds can still all be masked before a chart locks.
        rt = rar.RhythmAudioRuntime(bar=2.0)
        tracker = mock.Mock()
        tracker.tempo.return_value = 2.0
        tracker.grid.return_value = None              # no chart locked
        tracker.clock.return_value = (10.0, 2.0)      # the grid is placed
        rt.tracker = tracker
        rt.initial_ts = 10.13
        rt.detector.whooshes = [10.0]
        rt.detector.notes = [Note(10.5, "A", 0.9)]
        self.assertEqual(rt.banner_phase(10.3), "LISTEN")
        self.assertEqual(rt.banner_phase(10.0 + 4 * 2.0 + 0.05), "LISTEN")   # 8 s of silence
        self.assertIsNone(rt.banner_phase(10.0 + 11 * 2.0 + 0.05))           # past the grace

    def test_the_whoosh_of_the_banner_bar_starts_the_phase_before_it_is_valid(self) -> None:
        rt = rar.RhythmAudioRuntime(bar=2.181)
        rt.initial_ts = 10.13
        rt.detector.whooshes = [10.0]               # no note of its bar heard yet
        self.assertEqual(rt.banner_phase(10.3), "LISTEN")
        self.assertEqual(rt.phase_source, "whoosh")
        self.assertEqual(rt._phase_origin, 10.0)
        self.assertAlmostEqual(rt.banner_delay or 0.0, 0.13, delta=1e-9)

    def test_a_whoosh_after_the_banner_does_not_start_the_phase(self) -> None:
        # A cue-shaped sound 370 ms after the banner frame: the bar began before it.
        rt = rar.RhythmAudioRuntime(bar=2.181)
        rt.initial_ts = 10.13
        rt.detector.whooshes = [10.50]
        rt.detector.notes = [Note(10.5, "A", 0.9)]
        origin = 10.13 - rar.BANNER_LAG_SEC
        self.assertIsNone(rt.banner_phase(origin + rar.BANNER_START_WAIT_SEC - 0.05))
        self.assertEqual(rt.banner_phase(origin + rar.BANNER_START_WAIT_SEC), "LISTEN")
        self.assertEqual(rt.phase_source, "banner")
        self.assertAlmostEqual(rt._phase_origin or 0.0, origin, delta=1e-9)

    def test_a_play_banner_without_a_whoosh_starts_the_next_round_on_the_tracker(self) -> None:
        rt = rar.RhythmAudioRuntime(bar=2.181)
        tracker = mock.Mock()
        tracker.tempo.return_value = None
        tracker.snap_tempo.return_value = 2.1818
        tracker.grid.return_value = None
        tracker.clock.return_value = None
        rt.tracker = tracker
        rt.initial_ts = 12.13
        rt.initial_phase = "PLAY"
        rt.detector.whooshes = [12.0]               # at the PLAY banner: not this bar's LISTEN start
        play = 12.13 - rar.BANNER_LAG_SEC
        self.assertIsNone(rt.banner_phase(12.5))
        self.assertEqual(rt.banner_phase(play + rar.BANNER_START_WAIT_SEC), "PLAY")
        tracker.begin.assert_called_once()
        self.assertAlmostEqual(tracker.begin.call_args.args[0], play, delta=1e-9)
        self.assertEqual(tracker.begin.call_args.kwargs, {"play": True, "approximate": True})
        self.assertAlmostEqual(rt._phase_origin or 0.0, play - 2.1818, delta=1e-9)
        self.assertEqual(rt.banner_phase(play + 2.1818 + 0.01), "LISTEN")

    def test_the_tracker_grid_drives_the_phase_once_its_tempo_is_placed(self) -> None:
        rt = rar.RhythmAudioRuntime(bar=2.181)
        tracker = mock.Mock()
        tracker.tempo.return_value = 2.0339
        tracker.grid.return_value = None
        tracker.clock.return_value = (10.02, 2.0339)
        rt.tracker = tracker
        self._first_round(rt)
        self.assertEqual(rt.banner_phase(10.6), "LISTEN")
        self.assertEqual(rt._phase_origin, 10.02)
        self.assertEqual(rt.banner_phase(10.02 + 2.0339 - 0.01), "LISTEN")
        self.assertEqual(rt.banner_phase(10.02 + 2.0339 + 0.01), "PLAY")
        clock_args = tracker.clock.call_args.args
        self.assertEqual(clock_args[0], [10.0])
        self.assertEqual(clock_args[1], rt.detector.notes)

    def test_last_note_at_is_the_newest_note_heard(self) -> None:
        rt = rar.RhythmAudioRuntime(bar=2.0)
        self.assertIsNone(rt.last_note_at)
        rt.detector.notes = [Note(10.5, "A", 0.9), Note(11.2, "W", 0.9), Note(10.9, "D", 0.5)]
        self.assertEqual(rt.last_note_at, 11.2)


class TestRuntimeSongCard(unittest.TestCase):
    CARD = SongCard(numbers=(21,), song="走一起去派对", level="hard", seen_at=100.0, keep_until=400.0, text="")

    def _begin(self, initial_ts: float, phase: str = "LISTEN",
               card: SongCard | None = None) -> tuple[rar.RhythmAudioRuntime, mock.Mock]:
        rt, _ = _started_runtime()
        tracker = rt.tracker
        assert tracker is not None
        with mock.patch.object(tracker, "know", wraps=tracker.know) as know:
            try:
                self.assertTrue(rt.begin_session(initial_ts, phase, card or self.CARD))
            finally:
                rt.end_session()
        return rt, know

    def test_the_card_names_the_sessions_charts(self) -> None:
        rt, know = self._begin(130.0)
        know.assert_called_once_with((21,), from_start=True)
        self.assertEqual([c.number for c in rt.known_charts], [21])

    def test_only_the_cards_first_listen_start_can_be_the_first_round(self) -> None:
        for ts, phase, card in (
            (130.0, "PLAY", self.CARD),
            (100.0 + SONG_START_SEC + 1.0, "LISTEN", self.CARD),
            (99.0, "LISTEN", self.CARD),
            (130.0, "LISTEN", dataclasses.replace(self.CARD, opening=False)),
        ):
            with self.subTest(ts=ts, phase=phase, opening=card.opening):
                _, know = self._begin(ts, phase, card)
                know.assert_called_once_with((21,), from_start=False)

    def test_a_session_without_a_card_knows_no_chart(self) -> None:
        rt, _ = _started_runtime()
        try:
            self.assertTrue(rt.begin_session(130.0))
            self.assertEqual(rt.known_charts, ())
        finally:
            rt.end_session()

    def test_the_cards_sound_is_listened_for_between_sessions(self) -> None:
        rt, capture = _started_runtime()
        self.assertIsNotNone(rt._card_cue)   # the shipped template
        heard: list[float] = []

        class FakeCue:
            def feed(self, block: AudioBlock) -> float | None:
                heard.append(block.t)
                return block.t - 1.0 if block.t == 5.0 else None

        rt._card_cue = FakeCue()  # type: ignore[assignment]
        self.assertIsNone(rt.song_card_cue())   # nothing captured yet; never waits
        for t in (4.96, 4.98, 5.0, 5.02):
            capture.push(t)
        self.assertEqual(rt.song_card_cue(), 4.0)
        self.assertEqual(heard, [4.96, 4.98, 5.0, 5.02])
        self.assertIsNone(rt.song_card_cue())   # each block is heard once
        self.assertEqual(len(heard), 4)
        rt.stop()
        self.assertTrue(capture.readers[0].closed)
        self.assertIsNone(rt.song_card_cue())


if __name__ == "__main__":
    unittest.main()
