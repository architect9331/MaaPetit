"""Registers ``maapetit.neighbor_scan``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.layers.l1 import runtime_adapter
from maapetit.agent.neighbors.gifts import gift_icons, neighbor_gifts
from maapetit.agent.neighbors.l2.neighbors import NeighborVision
from maapetit.agent.neighbors.l3.neighbors import NeighborMacros
from maapetit.agent.neighbors.l4.neighbor_scan import neighbor_scan_task
from maapetit.agent.registration import agent_action


def assemble(context) -> NeighborMacros:
    return NeighborMacros(NeighborVision(runtime_adapter.runtime_ops(context), gift_icons()), neighbor_gifts())


@agent_action("maapetit.neighbor_scan")
class NeighborScanAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param, "友邻喜好扫描参数")
        return neighbor_scan_task(assemble(context), params)
