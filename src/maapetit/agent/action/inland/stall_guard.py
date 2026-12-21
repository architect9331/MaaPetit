"""Stall recovery for the inland patrol: walk to a new view after repeated failed attempts.

Observation from the 2026-12-22 03:22-03:45 runs: fish sitting just outside the
verified forward reach kept the patrol busy for five minutes with zero casts.
Turns, confirmations and approaches failed, but the loop only added short-lived
screen-space skip zones, so the patrol kept telling itself a fish candidate was
present and never walked.  The stop policy then ended the session after five
minutes without a catch.

This guard counts failed target attempts and, after a couple of them, opens a
short exploration window.  During the window the patrol walks (no fish candidate
is advertised) and fish scanning is suppressed, so the camera sees a new area.
Any real cast/aim attempt resets the guard.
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
    _failures: deque[float] = field(default_factory=deque)
    _explore_until: float = 0.0

    def note_failure(self, now: float) -> bool:
        """Record a failed target attempt; return True while exploration is active."""
        cutoff = now - max(0.0, self.fail_window_s)
        while self._failures and self._failures[0] < cutoff:
            self._failures.popleft()
        self._failures.append(now)
        if len(self._failures) >= max(1, self.trigger_failures):
            self._failures.clear()
            self._explore_until = max(self._explore_until, now + max(0.0, self.explore_s))
        return now < self._explore_until

    def note_progress(self, now: float) -> None:
        """Reset the stall record once a cast or aim attempt actually starts."""
        self._failures.clear()
        self._explore_until = 0.0

    def exploring(self, now: float) -> bool:
        return now < self._explore_until

    def skip_until(self, now: float) -> float:
        return self._explore_until if now < self._explore_until else 0.0
