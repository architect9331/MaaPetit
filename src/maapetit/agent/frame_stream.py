"""Demand-driven WGC frames for rapid foreground feedback on Win32 FramePool."""

from __future__ import annotations

import logging
import sys
from collections.abc import Callable, Generator
from contextlib import contextmanager
from threading import Event
from typing import TYPE_CHECKING

import cv2
from maa.define import MaaWin32ScreencapMethodEnum

from maapetit.agent.img_types import Frame

if TYPE_CHECKING:
    from maa.controller import Controller
    from windows_capture import Frame as CaptureFrame
    from windows_capture import InternalCaptureControl

type ReadFrame = Callable[[], Frame | None]


def _uses_raw_frames(info: dict[str, object]) -> bool:
    # The desktop HDR proxy reports "custom" even when forwarding unmodified
    # FramePool pixels. A failed HDR capture can also report tonemap=False,
    # so check the requested mode and monitor before bypassing the proxy.
    match info:
        case {"type": "win32"}:
            return True
        case {"type": "custom", "hdr_tonemap": False, "hdr_mode": "off"}:
            return True
        case {"type": "custom", "hdr_tonemap": False, "hdr_mode": "auto", "hdr_monitor_active": False}:
            return True
        case _:
            return False


@contextmanager
def frame_stream(controller: Controller, target: tuple[int, int]) -> Generator[ReadFrame | None]:
    """Use the already measured Maa geometry. Fall back permanently on a stall or resize."""
    try:
        info = controller.info if sys.platform == "win32" else None
    except (AttributeError, OSError, RuntimeError):
        info = None
    if (
        not isinstance(info, dict)
        or not _uses_raw_frames(info)
        or info.get("screencap_method") != MaaWin32ScreencapMethodEnum.FramePool
        or type(info.get("hwnd")) is not int
        or not info["hwnd"]
    ):
        yield None
        return

    ready = Event()
    ready.set()
    image: Frame | None = None
    closed = False
    try:
        from windows_capture import WindowsCapture

        size = controller.resolution
        capture = WindowsCapture(
            window_hwnd=info["hwnd"], cursor_capture=False, draw_border=False, minimum_update_interval=1
        )

        @capture.event
        def on_frame_arrived(frame: CaptureFrame, control: InternalCaptureControl) -> None:
            nonlocal image
            if ready.is_set():
                return
            if (frame.width, frame.height) == size:
                # The mapped BGRA buffer is borrowed until the callback returns.
                # Downsample four-channel pixels before allocating an owned BGR copy.
                pixels = frame.frame_buffer
                if size != target:
                    pixels = cv2.resize(pixels, target, interpolation=cv2.INTER_AREA)
                image = cv2.cvtColor(pixels, cv2.COLOR_BGRA2BGR)
            ready.set()

        @capture.event
        def on_closed() -> None:
            nonlocal closed
            closed = True
            ready.set()

        handle = capture.start_free_threaded()
    except (ImportError, OSError, RuntimeError, ValueError):
        logging.getLogger(__name__).debug("WGC unavailable", exc_info=True)
        yield None
        return

    def read() -> Frame | None:
        nonlocal image, closed
        if closed:
            return None
        image = None
        ready.clear()
        if closed or not ready.wait(0.2) or image is None:
            closed = True
            ready.set()
            return None
        return image

    try:
        yield read
    finally:
        try:
            handle.stop()
        except (OSError, RuntimeError):
            logging.getLogger(__name__).warning("WGC shutdown failed", exc_info=True)
