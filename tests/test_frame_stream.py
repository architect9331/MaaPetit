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


@pytest.mark.parametrize(
    "metadata,expected_mode",
    [
        ({"type": "win32"}, "off"),
        ({"type": "custom", "hdr_mode": "auto"}, "auto"),
        ({"type": "custom", "hdr_mode": "off"}, "off"),
        ({"type": "custom", "hdr_mode": "force"}, "force"),
    ],
)
def test_native_and_hdr_controllers_share_the_frame_reader(
    monkeypatch, tmp_path, metadata, expected_mode
):
    import json
    import mmap
    from types import SimpleNamespace
    from unittest.mock import MagicMock

    from maapetit.agent import frame_stream as stream

    client = tmp_path / "mxu.exe"
    client.touch()
    monkeypatch.setattr(stream, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(stream, "_client", lambda: client)
    # Model the Windows mapping and pipe handoff on all CI hosts.
    shared = mmap.mmap(-1, 18)
    monkeypatch.setattr(stream, "mmap", SimpleNamespace(mmap=lambda *a, **kw: shared))
    process = MagicMock(stdin=BytesIO(), stdout=BytesIO(struct.pack("<q", 17)))
    launch = MagicMock(return_value=process)
    monkeypatch.setattr(
        stream, "subprocess", SimpleNamespace(Popen=launch, PIPE=-1, CREATE_NO_WINDOW=0)
    )
    controller = SimpleNamespace(
        info={
            **metadata,
            "hwnd": 123,
            "hdr_brightness": 125,
            "screencap_method": stream.MaaWin32ScreencapMethodEnum.FramePool,
        },
        resolution=(3840, 2160),
    )
    with stream.frame_stream(controller, (3, 2)) as read:
        assert read is not None
        (size,) = struct.unpack_from("<H", process.stdin.getvalue())
        header = json.loads(process.stdin.getvalue()[2 : 2 + size])
        assert header["source"] == [3840, 2160]
        assert header["target"] == [3, 2]
        assert header["mode"] == expected_mode
        assert header["brightness"] == 125
        shared[0:3] = bytes([1, 2, 3])
        image = read()
        assert image.shape == (2, 3, 3)
        assert image[0, 0].tolist() == [1, 2, 3]
    assert launch.call_args.args[0] == [str(client), "--frame-reader"]
