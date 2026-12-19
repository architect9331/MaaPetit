from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.registration import agent_action
from maapetit.agent.rhythm_challenge import RhythmChallenge


@agent_action("maapetit.rhythm_challenge")
class RhythmChallengeAction(CustomAction):
    def run(self, context, argv: CustomAction.RunArg) -> bool:
        runtime = RhythmChallenge(context)
        params = parse_custom_param(argv.custom_action_param)
        try:
            rounds = int(str(params.get("rounds", 2)))
            interval = int(str(params.get("interval", 60)))
            if not (1 <= rounds <= 9999 and 1 <= interval <= 9999):
                raise ValueError
        except ValueError:
            runtime.log("场数与提前开始间隔必须为 1 至 9999 的整数。")
            return False
        return runtime.run_challenges(rounds, interval)
