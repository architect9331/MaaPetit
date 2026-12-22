import struct
from io import BytesIO

import numpy as np
import pytest

from maapetit.agent.frame_stream import ReadFrame


def test_newest_frame_after_input_is_owned(monkeypatch):
    send = BytesIO()
    pixels = np.zeros((4, 6, 3), dtype=np.uint8)
    read = ReadFrame(send, BytesIO(struct.pack("<qqq", 7, 19, 22)), pixels)
    first = read()
    pixels.fill(42)
    monkeypatch.setattr("time.perf_counter_ns", lambda: 1500)
    read.after_input()
    assert np.all(read() == 42)
    assert np.all(first == 0)
    assert np.all(read() == 42)
    assert struct.unpack("<qqq", send.getvalue()) == (0, 15, 19)


@pytest.mark.parametrize(
    "tail", [b"", b"short", struct.pack("<q", 4), struct.pack("<q", 5)]
)
def test_stalled_or_closed_reader_falls_back_permanently(tail):
    send = BytesIO()
    read = ReadFrame(
        send, BytesIO(struct.pack("<q", 5) + tail), np.zeros((1, 1, 3), dtype=np.uint8)
    )
    assert read() is not None
    assert read() is None
    assert read() is None
    assert len(send.getvalue()) == 16


def test_quiet_window_resumes_without_reusing_pixels_or_losing_watermark():
    send = BytesIO()
    pixels = np.zeros((1, 1, 3), dtype=np.uint8)
    read = ReadFrame(send, BytesIO(struct.pack("<qqq", 7, 0, 11)), pixels)
    assert np.all(read() == 0)
    assert read() is None
    pixels.fill(42)
    assert np.all(read() == 42)
    assert struct.unpack("<qqq", send.getvalue()) == (0, 7, 7)


def test_stuck_child_is_terminated_and_reader_stays_closed():
    from threading import Event, Thread
    from unittest.mock import Mock

    stopped = Event()

    class StuckPipe(BytesIO):
        def read(self, n):
            assert stopped.wait(2)
            return b""

    child = Mock()
    child.kill.side_effect = stopped.set
    reader = ReadFrame(BytesIO(), StuckPipe(), np.zeros((1, 1, 3), dtype=np.uint8))
    guard = Thread(target=reader.guard, args=(child, stopped, 0.01), daemon=True)
    guard.start()
    assert reader() is None
    guard.join(1)
    child.kill.assert_called_once()
    assert reader() is None
