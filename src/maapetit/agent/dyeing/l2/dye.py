"""L2 for 家具染色 (furniture dyeing): what one picture shows, and single clicks aimed at it.

The screens are told apart by what the picture holds (``dyeing.vision`` and the shared
``shared.backpack_grid`` / ``shared.l2.backpack_panel``): the cream confirmation card, the dark colour
panel of the dye screen, the backpack's grid of discs (of any quality), the all-gold result page, and
the skip badge of a cutscene. Every place is found on the picture the click is aimed from
(``Observation.uniform``), and L1 refuses the click as stale when a newer picture no longer agrees; the
click is then located again on a fresh picture (``aim``) by what it aims at (``Target``), never resent
at the old coordinates. When the target is gone from the fresh picture the click says so instead.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from maapetit.agent.dyeing.vision import (
    Box,
    Button,
    Modal,
    Panel,
    find_confirm,
    find_dye_button,
    find_modal,
    find_panel,
    find_result_button,
    find_toast,
    present_blocks,
    selected_block,
)
from maapetit.agent.layers.l1 import BasicOps, Command, Observation
from maapetit.agent.layers.l2.closed_loop import DetectionFailed, aim
from maapetit.agent.layers.task import Task
from maapetit.agent.shared.backpack_grid import backpack_rows
from maapetit.agent.shared.cutscene import SkipBadge
from maapetit.agent.shared.l2.backpack_panel import BackpackPanel
from maapetit.agent.task_control import TaskStopped

Kind = Literal["dye", "modal", "result", "backpack", "cutscene", "unknown"]
Where = Literal["block", "confirm", "apply", "result", "dye_button", "card"]


@dataclass(frozen=True)
class Card:
    """One furniture card of the backpack grid: its row and column in the grid as it shows, and its centre."""

    row: int
    column: int
    centre: tuple[int, int]


@dataclass(frozen=True)
class Target:
    """What a click aims at, so that a stale click can find it again on the fresh picture.

    ``block``: colour block ``index``; ``card``: the backpack card at ``where`` (uniform picture); the
    rest are the single capsules of their screens.
    """

    where: Where
    index: int = 0
    place: tuple[int, int] | None = None


@dataclass(frozen=True)
class Screen:
    """What one picture shows, with every place found on it in the coordinates of ``Observation.uniform``."""

    kind: Kind
    panel: Panel | None = None  # dye screen
    selected: int | None = None  # dye screen: the block outlined in gold now
    blocks: tuple[int, ...] = ()  # dye screen: which colour blocks are there
    confirm: Button | None = None  # dye screen: 确认 below the panel
    toast: str | None = None  # dye screen: a toast pill shows; its words, or "" when they could not be read
    modal: Modal | None = None  # confirmation modal: its card and 应用
    cards: tuple[Card, ...] = ()  # backpack: furniture cards, top row first, left to right
    chosen: Card | None = None  # backpack: the card with the bright ring round it (the chosen furniture)
    dye_button: Button | None = None  # backpack: the lit 染色 capsule of the chosen furniture
    result: Button | None = None  # result page: 收下


class DyeVision:
    """L2 for furniture dyeing. Holds one L1 ``BasicOps`` and reads every picture through it."""

    def __init__(self, ops: BasicOps):
        self._ops = ops
        self.task: Task = ops
        self._scales = (1.0, 1.0)
        self._backpack = BackpackPanel(ops)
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
                          blocks=present_blocks(picture, panel),
                          confirm=find_confirm(picture, panel),
                          toast=None if pill is None else self._toast_words(observation, pill))
        rows = backpack_rows(picture)
        if rows:
            cards = tuple(Card(index, column, centre) for index, row in enumerate(rows)
                          for column, centre in sorted(row.centres.items()))
            chosen = next((card for card in cards if self._backpack.is_selected(observation, card.centre)), None)
            return Screen("backpack", cards=cards, chosen=chosen, dye_button=find_dye_button(picture))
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

    def locate(self, observation: Observation, target: Target) -> tuple[int, int] | None:
        """Where ``target`` is on ``observation`` (frame coordinates), or None when it is not on it now."""
        picture = observation.uniform()
        if target.where == "card":
            rows = backpack_rows(picture)
            place = target.place
            centres = [centre for row in rows for _, centre in sorted(row.centres.items())]
            if not centres or place is None:
                return None
            near = min(centres, key=lambda centre: (centre[0] - place[0]) ** 2 + (centre[1] - place[1]) ** 2)
            if abs(near[0] - place[0]) > 24 or abs(near[1] - place[1]) > 24:
                return None
            return observation.uniform_point(*near)
        if target.where == "dye_button":
            button = find_dye_button(picture)
            return None if button is None else observation.uniform_point(*button.center)
        if target.where == "result":
            button = find_result_button(picture)
            return None if button is None else observation.uniform_point(*button.center)
        if target.where == "apply":
            modal = find_modal(picture)
            return None if modal is None else observation.uniform_point(*modal.apply)
        panel = find_panel(picture)
        if panel is None:
            return None
        if target.where == "block":
            return observation.uniform_point(*panel.block(target.index))
        button = find_confirm(picture, panel)
        return None if button is None else observation.uniform_point(*button.center)

    def click(self, observation: Observation, target: Target, *, action: str, delay: float = 0.45) -> bool:
        """Click ``target``, located on ``observation``; when refused as stale, located again on a fresh picture.

        False when the target is no longer on the fresh picture; nothing was sent then and the caller looks again.
        Raises ``DetectionFailed`` when the input could not be sent at all (the game window may not be in front)."""
        command, point = aim(self._ops, observation, lambda fresh: self.locate(fresh, target), delay=delay, action=action)
        if point is None:
            return False
        if command.not_sent:
            raise DetectionFailed(f"{action}时没有点下去（游戏窗口可能不在前台），请把游戏切回前台后重试。")
        return True

    def diagnostic(self, reason: str, observation: Observation, details: dict[str, Any]) -> None:
        """Keep a UID-masked failure picture with its details (L1's ``diagnostic``)."""
        self._ops.diagnostic("dye_furniture", reason, observation, dict(details))

    def skip(self) -> None:
        """Press the skip key once while the cutscene's badge is showing."""
        command = self._ops.press("skip_cutscene", post_delay=0.4)
        if command.not_sent:
            raise DetectionFailed("按下跳过过场的按键时没有发出去（游戏窗口可能不在前台），请把游戏切回前台后重试。")


__all__ = ["Card", "DyeVision", "Screen", "Target"]
