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
