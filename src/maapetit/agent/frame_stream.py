"""Event-driven frames from the desktop client's WGC reader."""

from __future__ import annotations

import json
import logging
import mmap
import struct
import subprocess
import sys
import time
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path
from threading import Event, Thread
from typing import TYPE_CHECKING, BinaryIO
from uuid import uuid4

import numpy as np
from maa.define import MaaWin32ScreencapMethodEnum

from maapetit.agent.img_types import Frame
from maapetit.paths import app_root

if TYPE_CHECKING:
    from maa.controller import Controller


class ReadFrame:
    """One consumer. The producer only writes after receiving our next request."""

    def __init__(self, send: BinaryIO, receive: BinaryIO, pixels: Frame):
        self._send = send
        self._receive = receive
        self._pixels = pixels
        self._after = 0
        self._closed = False
        self._request_since: float | None = None

    def guard(
        self, process: subprocess.Popen, done: Event, timeout: float = 2.0
    ) -> None:
        # Only guard a blocked pipe round trip. A slow OCR or idle controller
        # can legitimately go a long time without asking for a frame.
        while not done.wait(timeout):
            since = self._request_since
            if (
                since is not None
                and time.monotonic() - since >= timeout
                and self._request_since == since
            ):
                process.kill()
                return

    def close(self) -> None:
        self._closed = True

    def after_input(self) -> None:
        # WGC SystemRelativeTime uses 100 ns QPC ticks.
        self._after = max(self._after, time.perf_counter_ns() // 100)

    def __call__(self) -> Frame | None:
        if self._closed:
            return None
        try:
            self._request_since = time.monotonic()
            self._send.write(struct.pack("<q", self._after))
            self._send.flush()
            reply = self._receive.read(8)
            if len(reply) == 8:
                (stamp,) = struct.unpack("<q", reply)
                if stamp == 0:
                    # No new WGC frame. Use Maa for this request only.
                    return None
                if stamp > self._after:
                    self._after = stamp
                    # OCR may keep the pixels after the next capture.
                    return self._pixels.copy()
        except OSError:
            logging.getLogger(__name__).debug("Frame transport closed", exc_info=True)
        finally:
            self._request_since = None
        self._closed = True
        logging.getLogger(__name__).warning(
            "Frame stream ended, reverting to controller"
        )
        return None


def _client() -> Path:
    root = app_root()
    exe = root / "mxu.exe"
    if not exe.is_file() and (root / "client/src-tauri/Cargo.toml").is_file():
        return root / "client/src-tauri/target/debug/mxu.exe"
    return exe


@contextmanager
def frame_stream(
    controller: Controller, target: tuple[int, int]
) -> Generator[ReadFrame | None]:
    """Use the controller's geometry and HDR policy. Unsupported controllers stay on Maa."""
    try:
        info = controller.info if sys.platform == "win32" else None
    except (AttributeError, OSError, RuntimeError):
        info = None
    if (
        not isinstance(info, dict)
        or info.get("type") not in ("win32", "custom")
        or info.get("screencap_method") != MaaWin32ScreencapMethodEnum.FramePool
        or type(info.get("hwnd")) is not int
        or not info["hwnd"]
        or not _client().is_file()
    ):
        yield None
        return

    mode = "off" if info["type"] == "win32" else info.get("hdr_mode")
    if mode not in ("auto", "force", "off"):
        yield None
        return
    key = uuid4().hex
    width, height = target
    try:
        header = json.dumps(
            {
                "id": key,
                "source": controller.resolution,
                "target": target,
                "hwnd": info["hwnd"],
                "mode": mode,
                "brightness": info.get("hdr_brightness", 100),
            }
        ).encode()
        memory = mmap.mmap(
            -1, width * height * 3, tagname=f"Local\\MaaPetitFrames-{key}"
        )
    except (OSError, RuntimeError, ValueError):
        yield None
        return

    with memory:
        try:
            process = subprocess.Popen(
                [str(_client()), "--frame-reader"],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except OSError:
            yield None
            return
        with process:
            assert process.stdin and process.stdout
            try:
                process.stdin.write(struct.pack("<H", len(header)) + header)
                process.stdin.flush()
            except OSError:
                process.kill()
                yield None
                return
            pixels = np.ndarray((height, width, 3), dtype=np.uint8, buffer=memory)
            reader = ReadFrame(process.stdin, process.stdout, pixels)
            done = Event()
            guard = Thread(target=reader.guard, args=(process, done), daemon=True)
            guard.start()
            try:
                yield reader
            finally:
                reader.close()
                done.set()
                guard.join()
                process.stdin.close()
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    process.kill()
