"""Registers ``maapetit.next.bag_scan``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from maapetit.agent.backpack.l2.backpack import BackpackVision
from maapetit.agent.backpack.l3.backpack import BackpackMacros
from maapetit.agent.backpack.l4.backpack_scan import backpack_scan_task
from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.layers.l1 import runtime_adapter
from maapetit.agent.registration import agent_action
from maapetit.agent.shared.item_lists import backpack_goods, living_items


def assemble(context) -> BackpackMacros:
    return BackpackMacros(BackpackVision(runtime_adapter.runtime_ops(context)), {**backpack_goods(), **living_items()})


@agent_action("maapetit.next.bag_scan")
class BackpackScanAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param, "背包扫描参数")
        return backpack_scan_task(assemble(context), params)
