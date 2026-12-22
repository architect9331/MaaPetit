from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest
from maa.define import MaaWin32ScreencapMethodEnum

from maapetit.agent import frame_stream as stream


@pytest.fixture
def capture(monkeypatch):
    # Drive callback delivery at the exact point where the consumer starts waiting.
    callbacks = {}
    capture = Mock()
    capture.event.side_effect = lambda fn: callbacks.setdefault(fn.__name__, fn)
    monkeypatch.setitem(stream.sys.modules, "windows_capture", SimpleNamespace(WindowsCapture=lambda **kw: capture))
    monkeypatch.setattr(stream, "sys", SimpleNamespace(platform="win32"))
    event = stream.Event()
    monkeypatch.setattr(stream, "Event", lambda: event)
    controller = Mock(
        info={"hwnd": 1, "type": "win32", "screencap_method": int(MaaWin32ScreencapMethodEnum.FramePool)},
        resolution=(6, 4),
    )
    with stream.frame_stream(controller, (3, 2)) as read:
        yield read, callbacks, event
    capture.start_free_threaded.return_value.stop.assert_called_once()


def test_only_new_frames_are_delivered_and_mapping_is_not_retained(capture):
    read, callbacks, event = capture
    pixels = np.full((4, 6, 4), 21, np.uint8)
    frame = SimpleNamespace(frame_buffer=pixels, width=6, height=4)
    arrived = callbacks["on_frame_arrived"]
    arrived(frame, None)
    pixels.fill(42)
    event.wait = lambda timeout: (arrived(frame, None), event.is_set())[1]
    image = read()
    pixels.fill(0)
    assert image.shape == (2, 3, 3)
    assert np.all(image == 42)
    assert np.all(read() == 0)


@pytest.mark.parametrize("cause", ["resize", "timeout", "closed"])
def test_stream_failure_switches_permanently_to_controller(capture, cause):
    read, callbacks, event = capture

    def deliver(timeout):
        if cause == "resize":
            callbacks["on_frame_arrived"](SimpleNamespace(width=7, height=4), None)
        if cause == "closed":
            callbacks["on_closed"]()
        return event.is_set()

    event.wait = Mock(side_effect=deliver)
    assert read() is None
    assert read() is None
    event.wait.assert_called_once()
