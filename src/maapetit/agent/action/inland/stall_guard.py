"""Stall recovery for the inland patrol: walk away, then cast without approaching.

Observation from the 2026-12-22 03:22-03:45 runs: fish sitting just outside the
verified forward reach kept the patrol busy for five minutes with zero casts.
Turns, confirmations and approaches failed, but the loop only added short-lived
screen-space skip zones, so the patrol kept telling itself a fish candidate was
present and never walked.  The stop policy then ended the session after five
minutes without a catch.

The 04:57-05:04 run showed a second stall shape: a fish was confirmed, the
water-bank approach then reported ``no_target`` (the fish had disappeared from
the next detection), and the same confirm -> approach -> abort cycle repeated
until the five-minute no-catch stop, still without a single cast.  Repeated
failures therefore also arm a *direct cast* escape: the next confirmed target
skips the approach and is aimed at from the current stand point.  The escape is
cleared by any real cast/aim attempt, so it cannot permanently disable
approaching.  A long spell without any cast attempt arms the same escape, which
covers failures spaced farther apart than the failure window.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field


@dataclass
class PatrolStallGuard:
    """Count failed target attempts and grant a walking exploration window."""

    trigger_failures: int = 2
    fail_window_s: float = 20.0
    explore_s: float = 8.0
    no_cast_escape_s: float = 60.0
    _failures: deque[float] = field(default_factory=deque)
    _explore_until: float = 0.0
    _force_direct: bool = False
    _progress_at: float | None = None

    def note_failure(self, now: float) -> bool:
        """Record a failed target attempt; return True while exploration is active."""
        cutoff = now - max(0.0, self.fail_window_s)
        while self._failures and self._failures[0] < cutoff:
            self._failures.popleft()
        self._failures.append(now)
        if len(self._failures) >= max(1, self.trigger_failures):
            self._failures.clear()
            self._explore_until = max(self._explore_until, now + max(0.0, self.explore_s))
            self._force_direct = True
        return now < self._explore_until

    def note_progress(self, now: float) -> None:
        """Reset the stall record once a cast or aim attempt actually starts."""
        self._failures.clear()
        self._explore_until = 0.0
        self._force_direct = False
        self._progress_at = now

    def exploring(self, now: float) -> bool:
        return now < self._explore_until

    def skip_until(self, now: float) -> float:
        return self._explore_until if now < self._explore_until else 0.0

    def force_direct_cast(self, now: float | None = None) -> bool:
        """Whether the next confirmed target should skip approach and cast here."""
        if self._force_direct:
            return True
        if now is None or self._progress_at is None or self.no_cast_escape_s <= 0.0:
            return False
        return now - self._progress_at >= self.no_cast_escape_s
