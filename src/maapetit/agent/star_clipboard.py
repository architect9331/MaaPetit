"""Borrow the Win32 clipboard for one in-game paste; never replace non-text data."""
from __future__ import annotations

import ctypes as ct
from ctypes import wintypes as wt
from contextlib import contextmanager
from collections.abc import Generator
import sys


class TextClipboard:
    """Adapted from Glen Shop's clipboard guard. The window owns EmptyClipboard."""

    def __init__(self) -> None:
        if sys.platform != "win32":
            raise OSError("Windows only")
        u = self.user = ct.WinDLL("user32", use_last_error=True)
        k = self.kernel = ct.WinDLL("kernel32", use_last_error=True)
        u.CreateWindowExW.argtypes = [wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD, ct.c_int, ct.c_int,
                                      ct.c_int, ct.c_int, wt.HWND, wt.HMENU, wt.HINSTANCE, ct.c_void_p]
        u.CreateWindowExW.restype = wt.HWND
        u.DestroyWindow.argtypes = [wt.HWND]
        u.OpenClipboard.argtypes = [wt.HWND]
        u.GetClipboardSequenceNumber.restype = wt.DWORD
        u.EnumClipboardFormats.argtypes = [wt.UINT]
        u.EnumClipboardFormats.restype = wt.UINT
        u.GetClipboardData.argtypes = [wt.UINT]
        u.GetClipboardData.restype = wt.HANDLE
        u.SetClipboardData.argtypes = [wt.UINT, wt.HANDLE]
        u.SetClipboardData.restype = wt.HANDLE
        k.GlobalAlloc.argtypes = [wt.UINT, ct.c_size_t]
        k.GlobalAlloc.restype = wt.HGLOBAL
        k.GlobalLock.argtypes = [wt.HGLOBAL]
        k.GlobalLock.restype = ct.c_void_p
        k.GlobalUnlock.argtypes = [wt.HGLOBAL]
        k.GlobalFree.argtypes = [wt.HGLOBAL]
        k.GlobalSize.argtypes = [wt.HGLOBAL]
        k.GlobalSize.restype = ct.c_size_t
        self.window = u.CreateWindowExW(0, "STATIC", "", 0, 0, 0, 0, 0, wt.HWND(-3), None, None, None)
        if not self.window:
            raise OSError("Clipboard owner unavailable")

    @contextmanager
    def opened(self) -> Generator[None]:
        if not self.user.OpenClipboard(self.window):
            raise OSError("Clipboard busy")
        try:
            yield
        finally:
            self.user.CloseClipboard()

    def snapshot(self) -> str | None:
        formats: set[int] = set()
        fmt = 0
        while True:
            ct.set_last_error(0)
            fmt = int(self.user.EnumClipboardFormats(fmt))
            if not fmt:
                if ct.get_last_error():
                    raise OSError("Clipboard enumeration failed")
                break
            formats.add(fmt)
        if not formats:
            return None
        if 13 not in formats or not formats <= {1, 7, 13, 16}:
            raise OSError("Non-text clipboard")
        handle = self.user.GetClipboardData(13)
        size = int(self.kernel.GlobalSize(handle))
        if not 2 <= size <= 1024 * 1024 or size % 2:
            raise OSError("Cannot safely back up clipboard")
        ptr = self.kernel.GlobalLock(handle)
        if not ptr:
            raise OSError("Clipboard read failed")
        try:
            return ct.wstring_at(ptr, size // 2).split("\0", 1)[0]
        finally:
            self.kernel.GlobalUnlock(handle)

    def replace(self, text: str | None) -> None:
        if text is None:
            if not self.user.EmptyClipboard():
                raise OSError("Clipboard clear failed")
            return
        data = (text + "\0").encode("utf-16-le")
        handle = self.kernel.GlobalAlloc(2, len(data))
        if not handle:
            raise OSError("Allocation failed")
        try:
            ptr = self.kernel.GlobalLock(handle)
            if not ptr:
                raise OSError("Clipboard buffer unavailable")
            ct.memmove(ptr, data, len(data))
            self.kernel.GlobalUnlock(handle)
            if not self.user.EmptyClipboard() or not self.user.SetClipboardData(13, handle):
                raise OSError("Clipboard write failed")
        except BaseException:
            self.kernel.GlobalFree(handle)
            raise

    def owned(self, sequence: int, text: str) -> bool:
        return int(self.user.GetClipboardSequenceNumber()) == sequence and self.snapshot() == text

    @contextmanager
    def borrow(self, text: str) -> Generator[int]:
        try:
            with self.opened():
                previous = self.snapshot()
                try:
                    self.replace(text)
                except OSError:
                    if previous is not None and not self.user.CountClipboardFormats():
                        self.replace(previous)
                    raise
                sequence = int(self.user.GetClipboardSequenceNumber())
            try:
                yield sequence
            finally:
                # A concurrent copy takes precedence, including on cancellation.
                with self.opened():
                    if self.owned(sequence, text):
                        self.replace(previous)
        finally:
            self.user.DestroyWindow(self.window)
