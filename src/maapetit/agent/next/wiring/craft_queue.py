"""Registers ``maapetit.next.craft_queue``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.next.l1 import runtime_adapter
from maapetit.agent.next.l2.cooking_resources import bag_goods, living_items
from maapetit.agent.next.l2.crafting import CraftingVision
from maapetit.agent.next.l3.crafting import CraftMacros
from maapetit.agent.next.l4.craft_queue import craft_queue_task
from maapetit.agent.registration import agent_action


def assemble(context) -> CraftMacros:
    return CraftMacros(CraftingVision(runtime_adapter.runtime_ops(context), living_items()["furniture"].names,
                                      bag_goods()["planting"].names))


@agent_action("maapetit.next.craft_queue")
class CraftQueueAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param, "家具制作参数")
        return craft_queue_task(assemble(context), params)
