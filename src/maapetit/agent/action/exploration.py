from __future__ import annotations

from maa.custom_action import CustomAction

from maapetit.agent.action.assist.hands import Hands
from maapetit.agent.action.assist.kinds import KINDS
from maapetit.agent.action.assist.loop import Loop
from maapetit.agent.registration import agent_action


@agent_action("maapetit.exploration")
class ExplorationAction(CustomAction):
    def run(self, context, argv):
        del argv
        return Loop(Hands(context), KINDS).run()
