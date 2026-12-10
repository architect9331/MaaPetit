from __future__ import annotations

from maa.custom_action import CustomAction

from daily.exploration import Exploration
from registration import agent_action


@agent_action("maapetit.exploration")
class ExplorationAction(CustomAction):
    def run(self, context, argv):
        del argv
        return Exploration(context).run_assist()
