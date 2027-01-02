"""家具染色: dye one furniture over and over to run up its dye count.

The player opens the backpack's furniture tab, chooses a furniture (a lit 染色 button shows below it)
and starts the task with the count wanted. The task clicks 染色, and on the dye screen each round picks a
colour other than the one chosen now, clicks 确认 and then 应用 in the confirmation card, skips the
cutscene, clicks 收下 on the success page, and chooses the same furniture again for the next round: the
grid cell that carried the bright ring when the task started. Colour and furniture do not matter to the
count, so the colour simply rotates through the colour blocks the furniture has. A backpack without a
chosen furniture (no lit 染色 button) is reported before anything is clicked, never clicked by guess.

What counts is what the success page confirmed: the count goes up by one only after 收下 was clicked on
the success page. A screen that cannot be confirmed stops the run with what showed at that moment (a
toast instead of the confirmation card, such as 当前色彩罐头数量不足 when the dye coins ran out, stops it
right there without clicking 确认 again); the log says how many rounds were seen through.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from maapetit.agent.dyeing.l3.dye import DyeMacros
from maapetit.agent.layers.l3.failure import MacroFailed
from maapetit.agent.layers.l4.task_params import refuse_unknown

LABEL = "家具染色"
MAX_COUNT = 999
DEFAULT_COUNT = 1


@dataclass(frozen=True)
class DyePlan:
    """How many times to dye. Raises ``ValueError`` from ``parse`` when the parameters make no sense."""

    count: int

    @classmethod
    def parse(cls, params: Mapping[str, Any]) -> "DyePlan":
        refuse_unknown(params, ("count",))
        count = params.get("count", DEFAULT_COUNT)
        if type(count) is not int or not 1 <= count <= MAX_COUNT:
            raise ValueError(f"染色次数要是 1 到 {MAX_COUNT} 的整数。")
        return cls(count)


def dye_furniture(macros: DyeMacros, plan: DyePlan) -> str:
    """Dye ``plan.count`` times; returns the last line of a run that worked."""
    with macros.task.overlay() as show:
        show(f"{LABEL} 0/{plan.count}")
        macros.start()
        while macros.done < plan.count:
            macros.dye_once()
            macros.done += 1
            said = f"{LABEL} {macros.done}/{plan.count}"
            macros.task.log(f"{LABEL}：已完成 {macros.done}/{plan.count} 次")
            show(said)
            if macros.done < plan.count:
                macros.reopen()
    return f"{LABEL}完成：共染色 {macros.done} 次。"


def dye_furniture_task(macros: DyeMacros, params: Mapping[str, Any]) -> bool:
    """The task ``maapetit.dye_furniture`` (registered in ``dyeing.wiring``)."""
    try:
        plan = DyePlan.parse(params)
    except ValueError as error:
        macros.task.log(f"{LABEL}未开始：{error}")
        return False
    try:
        said = dye_furniture(macros, plan)
    except MacroFailed as error:
        macros.diagnose(str(error))
        macros.task.log(f"{LABEL}失败（已完成 {macros.done} 次）：{error}")
        return False
    macros.task.log(said)
    return True


__all__ = ["DyePlan", "dye_furniture", "dye_furniture_task"]
