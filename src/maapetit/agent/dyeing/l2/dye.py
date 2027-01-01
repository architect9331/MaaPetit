"""L2 for 家具染色 (furniture dyeing): what one picture shows, and single clicks aimed at it.

The screens are told apart by what the picture holds (``dyeing.vision``): the cream confirmation card, the
dark colour panel of the dye screen, the backpack's teal grid, the all-gold result page, and the skip
badge of a cutscene. Every place is found on the picture the click is aimed from (``Observation.uniform``),
and L1 refuses the click as stale when a newer picture no longer agrees; the click is then aimed again from
a fresh one (``aim``), never resent at the old coordinates.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from maapetit.agent.dyeing.vision import (
    Box,
    Button,
    Modal,
    Panel,
    find_cards,
    find_confirm,
    find_dye_button,
    find_modal,
    find_panel,
    find_result_button,
    find_toast,
    selected_block,
)
from maapetit.agent.layers.l1 import BasicOps, Command, Observation
from maapetit.agent.layers.l2.closed_loop import DetectionFailed, aim
from maapetit.agent.layers.task import Task
from maapetit.agent.shared.cutscene import SkipBadge
from maapetit.agent.task_control import TaskStopped

Kind = Literal["dye", "modal", "result", "backpack", "cutscene", "unknown"]


@dataclass(frozen=True)
class Screen:
    """What one picture shows, with every place found on it in the coordinates of ``Observation.uniform``."""

    kind: Kind
    panel: Panel | None = None  # dye screen
    selected: int | None = None  # dye screen: the block outlined in gold now
    confirm: Button | None = None  # dye screen: 确认 below the panel
    toast: str | None = None  # dye screen: a toast pill shows; its words, or "" when they could not be read
    modal: Modal | None = None  # confirmation modal: its card and 应用
    cards: tuple[tuple[int, int], ...] = ()  # backpack: furniture card centres, top row first
    dye_button: Button | None = None  # backpack: the lit 染色 capsule of the chosen furniture
    result: Button | None = None  # result page: 收下


class DyeVision:
    """L2 for furniture dyeing. Holds one L1 ``BasicOps`` and reads every picture through it."""

    def __init__(self, ops: BasicOps):
        self._ops = ops
        self.task: Task = ops
        self._scales = (1.0, 1.0)
        self._skip_badge = SkipBadge(horizontal_scale_fn=lambda: self._scales[0],
                                     vertical_scale_fn=lambda: self._scales[1])

    def observe(self) -> Observation:
        self.check()
        observation = self._ops.observe()
        self._scales = observation.scales
        return observation

    def check(self) -> None:
        if self._ops.stopped:
            raise TaskStopped("家具染色已停止。")

    def skip_showing(self, observation: Observation) -> bool:
        """Whether the [Esc] 跳过 badge of a cutscene shows on this picture."""
        return self._skip_badge.detect_skip(observation.frame) is not None

    def screen(self, observation: Observation) -> Screen:
        """What ``observation`` shows. The modal comes first: its dimmed backdrop hides the dye screen behind it."""
        picture = observation.uniform()
        modal = find_modal(picture)
        if modal is not None:
            return Screen("modal", modal=modal)
        panel = find_panel(picture)
        if panel is not None:
            pill = find_toast(picture)
            return Screen("dye", panel=panel, selected=selected_block(picture, panel),
                          confirm=find_confirm(picture, panel),
                          toast=None if pill is None else self._toast_words(observation, pill))
        cards = find_cards(picture)
        if len(cards) >= 4:
            return Screen("backpack", cards=cards, dye_button=find_dye_button(picture))
        result = find_result_button(picture)
        if result is not None:
            return Screen("result", result=result)
        if self.skip_showing(observation):
            return Screen("cutscene")
        return Screen("unknown")

    def _toast_words(self, observation: Observation, pill: Box) -> str:
        """Words of the toast pill, read through L1's OCR; '' when it read nothing."""
        sx, sy = observation.scales
        x, y = observation.uniform_point(pill.x, pill.y)
        roi = (x, y, max(1, round(pill.w * sx)), max(1, round(pill.h * sy)))
        try:
            hits = self._ops.read(observation.frame, roi)
        except TaskStopped:
            raise
        except (RuntimeError, OSError, ValueError):
            return ""
        return " ".join(" ".join(hit.text.split()) for hit in hits if hit.text).strip()

    def click(self, observation: Observation, place: tuple[float, float], *, action: str, delay: float = 0.45) -> Command:
        """Click ``place`` on the uniform picture of ``observation``; aimed again from a fresh picture when refused as stale."""
        command, _ = aim(self._ops, observation, lambda fresh: fresh.uniform_point(*place), delay=delay, action=action)
        if command.not_sent:
            raise DetectionFailed(f"{action}时没有点下去（游戏窗口可能不在前台），请把游戏切回前台后重试。")
        return command

    def skip(self) -> None:
        """Press the skip key once while the cutscene's badge is showing."""
        command = self._ops.press("skip_cutscene", post_delay=0.4)
        if command.not_sent:
            raise DetectionFailed("按下跳过过场的按键时没有发出去（游戏窗口可能不在前台），请把游戏切回前台后重试。")


__all__ = ["DyeVision", "Screen"]
