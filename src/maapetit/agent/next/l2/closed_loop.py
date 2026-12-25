"""What every closed-loop action shares: how it fails, and the fresh looks it may take."""

from __future__ import annotations

from maapetit.agent.next.l1 import BasicOps, Observation

# Fresh pictures one action may take after L1 refused its input as stale (``Command.stale``).
STALE_LOOKS = 2


class DetectionFailed(RuntimeError):
    """A closed-loop action could not confirm its result. The message is user-facing."""


class StaleBudget:
    """The fresh looks one closed-loop action may take after L1 refuses its input as stale.

    A stale refusal sent nothing: the picture the input was aimed from no longer holds (focus
    came back, another component sent an input). The action looks again and decides again from
    the new picture, never from the old coordinates; past the limit it fails like any action
    that could not confirm its result (``DetectionFailed``)."""

    def __init__(self, ops: BasicOps, action: str, limit: int = STALE_LOOKS):
        self._ops = ops
        self._action = action
        self._left = limit

    def look_again(self) -> Observation:
        """A fresh observation to decide from, or ``DetectionFailed`` once the looks are spent."""
        if self._left <= 0:
            raise DetectionFailed(f"{self._action}时画面一再过期（游戏窗口失焦后恢复，或有别的操作），"
                                  "没有按旧画面继续操作。请保持游戏在前台后重试。")
        self._left -= 1
        return self._ops.observe()
