"""Demand-driven frames from the current controller's capture service."""

from __future__ import annotations

import ctypes
import logging
import mmap
import re
import secrets
import struct
import sys
import time
from collections.abc import Callable, Generator
from contextlib import ExitStack, contextmanager
from ctypes import wintypes
from dataclasses import dataclass
from enum import Enum, auto
from typing import TYPE_CHECKING
from weakref import ReferenceType, ref

import numpy as np
from maa.define import MaaWin32ScreencapMethodEnum

from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.controller import is_win32_controller_info

if TYPE_CHECKING:
    from maa.controller import Controller


_log = logging.getLogger(__name__)
# stream.rs: source width/height, target width/height, QPC threshold, reply, mapping id, slot.
_HEADER = struct.Struct("<IIIIqqQQ")
_SLOTS = 4
_EVENT_MODIFY_STATE = 0x0002
_ERROR_ALREADY_EXISTS = 183


class StreamStatus(Enum):
    QUIET = auto()
    DISCONNECTED = auto()


class _ImageMapping(mmap.mmap):
    name: str


@dataclass(frozen=True)
class WorkerFrame:
    """Keep a frame leased in a process pool job until its result returns.

    Only use for scoped, read-only jobs. The worker must not retain the
    array after returning. Ordinary arrays travel by value.
    """

    image: Frame

    def __reduce__(self):
        root = self.image.base
        if isinstance(root, np.ndarray) and isinstance(root.base, memoryview):
            mapping = root.base.obj
            if isinstance(mapping, _ImageMapping) and self.image.flags.c_contiguous and self.image.dtype == np.uint8:
                offset = self.image.ctypes.data - ctypes.addressof(ctypes.c_char.from_buffer(mapping))
                return _attach_frame, (mapping.name, len(mapping), offset, self.image.shape)
        return WorkerFrame, (self.image,)


def _attach_frame(name: str, length: int, offset: int, shape: tuple[int, ...]) -> WorkerFrame:
    memory = mmap.mmap(-1, length, tagname=name, access=mmap.ACCESS_READ)
    return WorkerFrame(np.ndarray(shape, dtype=np.uint8, buffer=memory, offset=offset))


class ReadFrame:
    """One consumer. A returned image remains valid after the next request."""

    def __init__(self, exchange: Callable[[int], int], take: Callable[[], Frame]):
        self._exchange: Callable[[int], int] | None = exchange
        self._take: Callable[[], Frame] | None = take
        self._after = 0

    def close(self) -> None:
        self._exchange = self._take = None

    def after_input(self) -> None:
        # WGC SystemRelativeTime uses 100 ns QPC ticks.
        self._after = max(self._after, time.perf_counter_ns() // 100)

    def read_new(self) -> Frame | StreamStatus:
        if self._exchange is None or self._take is None:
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
        return self._take()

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
    kernel.CreateMutexW.argtypes = (wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.CreateMutexW.restype = wintypes.HANDLE
    kernel.ReleaseMutex.argtypes = (wintypes.HANDLE,)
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

    # The entering thread owns the mutex until context exit. Windows also
    # wakes the host on abandonment if the thread or process dies.
    owner = kernel.CreateMutexW(None, True, name + "-owner")
    error = ctypes.get_last_error()
    if not owner:
        raise ctypes.WinError(error)
    stack.callback(kernel.CloseHandle, owner)
    if error == _ERROR_ALREADY_EXISTS:
        raise OSError("previous frame subscription is still closing")
    attached = False

    def release() -> None:
        if not kernel.ReleaseMutex(owner):
            _log.warning("Failed to release frame subscription")
        elif attached and kernel.WaitForSingleObject(ready, 2000) != 0:
            _log.warning("Frame host did not acknowledge unsubscribe")

    stack.callback(release)
    width, height = target
    memory = stack.enter_context(mmap.mmap(-1, _HEADER.size, tagname=name + "-image"))
    mapping_id = secrets.randbits(64)
    size = width * height * 3
    # A retained array (including an ROI) owns its mapping through the
    # frombuffer base. Closing the control channel cannot invalidate it.
    image_name = f"{name}-image-{mapping_id:016x}"
    images = _ImageMapping(-1, size * _SLOTS, tagname=image_name)
    images.name = image_name
    _HEADER.pack_into(memory, 0, *source, *target, 0, -2, mapping_id, 0)
    leases: list[ReferenceType[object] | None] = [None] * (_SLOTS - 1)
    slot = 0

    def take() -> Frame:
        pixels = np.frombuffer(images, dtype=np.uint8, count=size, offset=slot * size)
        if slot == len(leases):
            # A consumer may retain any number of frames. Keep one scratch
            # slot for owned copies instead of blocking the capture thread.
            pixels = pixels.copy()
        else:
            leases[slot] = ref(pixels)
        return pixels.reshape(height, width, 3)

    def exchange(after: int) -> int:
        nonlocal attached, slot
        slot = next((i for i, lease in enumerate(leases) if lease is None or lease() is None), len(leases))
        struct.pack_into("<qq", memory, 16, after, -2)
        struct.pack_into("<Q", memory, 40, slot)
        if not kernel.SetEvent(request):
            raise ctypes.WinError(ctypes.get_last_error())
        # Bound a dead host, not the time between reads. SetEvent wakes us immediately.
        if kernel.WaitForSingleObject(ready, 2000) != 0:
            attached = False
            raise OSError("frame host did not respond")
        stamp = int(_HEADER.unpack_from(memory)[5])
        attached = stamp != -2  # untouched if the host could not map the image
        return stamp

    reader = ReadFrame(exchange, take)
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
                    r"Local\\MaaPetitFrames-v3-[0-9a-f]{32}", name
                ):
                    raise OSError("controller advertised no compatible frame stream")
                reader = _subscribe(stack, name, controller.resolution, target)
                _log.info("Using host WGC frame stream at %s", target)
        except (AttributeError, OSError, RuntimeError, ValueError) as error:
            stack.close()
            _log.warning("WGC subscription unavailable, using controller: %s", error)
        yield reader
