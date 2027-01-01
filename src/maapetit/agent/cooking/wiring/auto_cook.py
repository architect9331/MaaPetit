"""Registers ``maapetit.next.auto_cook``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.cooking.groups import read_ingredient_groups
from maapetit.agent.cooking.plans.l4.auto_cook import auto_cook_task
from maapetit.agent.cooking.wiring import kitchen as cooking
from maapetit.agent.layers.l1 import runtime_adapter
from maapetit.agent.registration import agent_action


def assemble(context) -> cooking.Kitchen:
    return cooking.kitchen(runtime_adapter.runtime_ops(context))


@agent_action("maapetit.next.auto_cook")
class AutoCookNextAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param, "自动做菜参数")
        kitchen = assemble(context)
        return auto_cook_task(kitchen, params, read_ingredient_groups)
