"""Registers ``maapetit.next.cooking_inventory_scan``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.cooking.ingredients.l4.inventory_scan import inventory_scan_task
from maapetit.agent.cooking.wiring import kitchen as cooking
from maapetit.agent.layers.l1 import runtime_adapter
from maapetit.agent.registration import agent_action


def assemble(context):
    return cooking.ingredient_list_macros(runtime_adapter.runtime_ops(context))


@agent_action("maapetit.next.cooking_inventory_scan")
class CookingInventoryScanAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param, "库存扫描参数")
        return inventory_scan_task(assemble(context), params)
