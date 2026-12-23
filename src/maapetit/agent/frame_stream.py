"""Demand-driven frames from the current controller's capture service."""

from __future__ import annotations

import ctypes
import logging
import mmap
import re
import struct
import sys
import time
from collections.abc import Callable, Generator
from contextlib import ExitStack, contextmanager
from ctypes import wintypes
from enum import Enum, auto
from typing import TYPE_CHECKING

import numpy as np
from maa.define import MaaWin32ScreencapMethodEnum

from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.controller import is_win32_controller_info

if TYPE_CHECKING:
    from maa.controller import Controller


_log = logging.getLogger(__name__)
# stream.rs: source width/height, target width/height, QPC threshold, reply.
_HEADER = struct.Struct("<IIIIqq")
_EVENT_MODIFY_STATE = 0x0002
_ERROR_ALREADY_EXISTS = 183


class StreamStatus(Enum):
    QUIET = auto()
    DISCONNECTED = auto()


class ReadFrame:
    """One consumer. A returned image remains valid after the next request."""

    def __init__(self, exchange: Callable[[int], int], pixels: Frame):
        self._exchange = exchange
        self._pixels = pixels
        self._after = 0
        self._closed = False

    def close(self) -> None:
        self._closed = True

    def after_input(self) -> None:
        # WGC SystemRelativeTime uses 100 ns QPC ticks.
        self._after = max(self._after, time.perf_counter_ns() // 100)

    def read_new(self) -> Frame | StreamStatus:
        if self._closed:
            return StreamStatus.DISCONNECTED
        try:
            stamp = self._exchange(self._after)
            if stamp == 0:
                return StreamStatus.QUIET
            if stamp <= self._after:
                raise OSError(f"invalid or disconnected frame stream (stamp={stamp})")
        except OSError as error:
            self.close()
            _log.warning("WGC subscription ended, reverting to controller: %s", error)
            return StreamStatus.DISCONNECTED
        self._after = stamp
        return self._pixels.copy()

    def __call__(self) -> Frame | None:
        # Runtime.capture requires a snapshot even for a static window.
        # A quiet stream remains subscribed for the next request.
        result = self.read_new()
        return None if isinstance(result, StreamStatus) else result


def _subscribe(
    stack: ExitStack, name: str, source: tuple[int, int], target: tuple[int, int]
) -> ReadFrame:
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenEventW.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.OpenEventW.restype = wintypes.HANDLE
    kernel.CreateEventW.argtypes = (
        wintypes.LPVOID,
        wintypes.BOOL,
        wintypes.BOOL,
        wintypes.LPCWSTR,
    )
    kernel.CreateEventW.restype = wintypes.HANDLE
    kernel.SetEvent.argtypes = (wintypes.HANDLE,)
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.WaitForSingleObject.restype = wintypes.DWORD

    request = kernel.OpenEventW(_EVENT_MODIFY_STATE, False, name)
    if not request:
        raise ctypes.WinError(ctypes.get_last_error())
    stack.callback(kernel.CloseHandle, request)
    ctypes.set_last_error(0)
    ready = kernel.CreateEventW(None, False, False, name + "-ready")
    error = ctypes.get_last_error()
    if not ready:
        raise ctypes.WinError(error)
    stack.callback(kernel.CloseHandle, ready)
    if error == _ERROR_ALREADY_EXISTS:
        raise OSError("controller already has a frame subscriber")

    width, height = target
    memory = stack.enter_context(
        mmap.mmap(-1, _HEADER.size + width * height * 3, tagname=name + "-image")
    )
    pixels = np.ndarray(
        (height, width, 3), dtype=np.uint8, buffer=memory, offset=_HEADER.size
    )

    def exchange(after: int) -> int:
        _HEADER.pack_into(memory, 0, *source, *target, after, -1)
        if not kernel.SetEvent(request):
            raise ctypes.WinError(ctypes.get_last_error())
        # Bound a dead host, not the time between reads. SetEvent wakes us immediately.
        if kernel.WaitForSingleObject(ready, 2000) != 0:
            raise OSError("frame host did not respond")
        return int(_HEADER.unpack_from(memory)[-1])

    reader = ReadFrame(exchange, pixels)
    stack.callback(reader.close)
    return reader


@contextmanager
def frame_stream(
    controller: Controller, target: tuple[int, int]
) -> Generator[ReadFrame | None]:
    """Subscribe to a host capability. Other backends retain their controller API."""
    with ExitStack() as stack:
        reader = None
        try:
            info = controller.info if sys.platform == "win32" else None
            if (
                isinstance(info, dict)
                and is_win32_controller_info(info)
                and info.get("screencap_method")
                == MaaWin32ScreencapMethodEnum.FramePool
            ):
                name = info.get("frame_stream")
                if not isinstance(name, str) or not re.fullmatch(
                    r"Local\\MaaPetitFrames-[0-9a-f]{32}", name
                ):
                    raise OSError("controller advertised no compatible frame stream")
                reader = _subscribe(stack, name, controller.resolution, target)
                _log.info("Using host WGC frame stream at %s", target)
        except (AttributeError, OSError, RuntimeError, ValueError) as error:
            stack.close()
            _log.warning("WGC subscription unavailable, using controller: %s", error)
        yield reader
