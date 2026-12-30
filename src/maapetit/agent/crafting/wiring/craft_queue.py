"""Registers ``maapetit.craft_queue``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.crafting.l2.crafting import CraftTableVision
from maapetit.agent.crafting.l3.crafting import CraftMacros
from maapetit.agent.crafting.l4.craft_queue import craft_queue_task
from maapetit.agent.layers.l1 import runtime_adapter
from maapetit.agent.registration import agent_action
from maapetit.agent.shared.item_lists import backpack_goods, living_items


def assemble(context) -> CraftMacros:
    return CraftMacros(CraftTableVision(runtime_adapter.runtime_ops(context), living_items()["furniture"].names,
                                      backpack_goods()["planting"].names))


@agent_action("maapetit.craft_queue")
class CraftQueueAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param, "家具制作参数")
        return craft_queue_task(assemble(context), params)
