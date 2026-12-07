"""Shared atomic JSON snapshots; task owners decide how write failures surface."""
from __future__ import annotations

import copy
import json
import os
from pathlib import Path
import tempfile
import time


_TRANSIENT_WINERRORS = frozenset({5, 32, 33})


def _is_transient_windows_lock(error: PermissionError) -> bool:
    return os.name == "nt" and getattr(error, "winerror", None) in _TRANSIENT_WINERRORS


def _read_text_with_retry(target: Path, *, max_attempts: int = 5) -> str:
    for attempt in range(max_attempts):
        try:
            return target.read_text(encoding="utf-8-sig")
        except PermissionError as error:
            if (
                not _is_transient_windows_lock(error)
                or target.is_dir()
                or attempt == max_attempts - 1
            ):
                raise
            time.sleep(0.05 * (2 ** attempt))
    raise AssertionError("unreachable")  # pragma: no cover


def read_json(path, default=None, *, raise_on_error: bool = False):
    """Read a UTF-8 JSON file, retrying transient Windows sharing locks.

    When ``raise_on_error`` is False (default), missing or unreadable files
    return a fresh copy of ``default``. When True, only ``FileNotFoundError``
    returns ``default``; persistent ``OSError`` or JSON ``ValueError`` are
    re-raised so read-modify-write callers never clobber intact data.
    """
    target = Path(path)
    try:
        raw = _read_text_with_retry(target)
        return json.loads(raw)
    except FileNotFoundError:
        return copy.deepcopy(default)
    except (OSError, ValueError):
        if raise_on_error:
            raise
        return copy.deepcopy(default)


def read_json_strict(path, default=None):
    """Read a UTF-8 JSON file; return default only if absent, raising on persistent errors."""
    return read_json(path, default=default, raise_on_error=True)


def write_json(path, data):
    """Publish a complete UTF-8 snapshot, leaving the old file intact on failure."""
    path = Path(path)
    content = json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False)+"\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, filename = tempfile.mkstemp(prefix=path.name+".", suffix=".tmp", dir=path.parent)
    temporary = Path(filename)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        # Windows readers/scanners may briefly deny deletion of either file.
        # Retry only the atomic publish, keeping the fsynced snapshot and old
        # destination intact. Persistent access failures still reach callers
        # after at most 0.75 seconds of backoff; successful writes never wait.
        for attempt in range(5):
            try:
                temporary.replace(path)
                break
            except PermissionError as error:
                if not _is_transient_windows_lock(error) or attempt == 4:
                    raise
                time.sleep(.05 * (2 ** attempt))
    finally:
        temporary.unlink(missing_ok=True)
