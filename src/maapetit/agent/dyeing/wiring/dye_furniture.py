"""Registers ``maapetit.dye_furniture``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.dyeing.l2.dye import DyeVision
from maapetit.agent.dyeing.l3.dye import DyeMacros
from maapetit.agent.dyeing.l4.dye_furniture import dye_furniture_task
from maapetit.agent.layers.l1 import runtime_adapter
from maapetit.agent.registration import agent_action


def assemble(context) -> DyeMacros:
    return DyeMacros(DyeVision(runtime_adapter.runtime_ops(context)))


@agent_action("maapetit.dye_furniture")
class DyeFurnitureAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param, "家具染色参数")
        return dye_furniture_task(assemble(context), params)
