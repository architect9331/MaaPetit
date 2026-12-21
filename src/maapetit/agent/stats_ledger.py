"""Shared file layout, migration identity and interprocess locking for statistics."""
from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager
import os
from pathlib import Path

from maapetit.agent.stats_accounts import normalize_account_key


def ledger_path(base: Path, account_key: str) -> Path:
    normalized = normalize_account_key(account_key)
    if normalized.startswith("CN:"):
        return base / "CN" / f"{normalized[3:]}.json"
    return base / "default.json"


def has_legacy_default_marker(doc: object) -> bool:
    if not isinstance(doc, dict):
        return False
    sources = doc.get("legacy_sources")
    return isinstance(sources, list) and "default" in sources


@contextmanager
def ledger_lock(directory: Path) -> Generator[None]:
    lock_path = directory / "store.lock"
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a+b") as handle:
        handle.seek(0, 2)
        if handle.tell() == 0:
            handle.write(b"0")
            handle.flush()
        handle.seek(0)
        if os.name == "nt":
            import msvcrt

            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl

            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            handle.seek(0)
            if os.name == "nt":
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
