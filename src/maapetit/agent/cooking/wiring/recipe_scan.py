"""Registers ``maapetit.next.cooking_recipe_scan``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from maapetit.agent.cooking.l4.recipe_scan import recipe_scan_task
from maapetit.agent.cooking.wiring import kitchen as cooking
from maapetit.agent.next.l1 import runtime_adapter
from maapetit.agent.registration import agent_action


def assemble(context):
    return cooking.catalog_macros(runtime_adapter.runtime_ops(context))


@agent_action("maapetit.next.cooking_recipe_scan")
class CookingRecipeScanAction(CustomAction):
    def run(self, context, argv):
        return recipe_scan_task(assemble(context))
