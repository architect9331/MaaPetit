"""One-shot cold-start marker shared by managed inference sessions."""
from __future__ import annotations

import threading


class ColdOnce:
    """A thread-safe marker that is true exactly once, then stays false."""

    __slots__ = ("_lock", "_cold")

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._cold = True

    def consume(self) -> bool:
        with self._lock:
            cold = self._cold
            self._cold = False
            return cold

    def reset(self) -> None:
        with self._lock:
            self._cold = True
