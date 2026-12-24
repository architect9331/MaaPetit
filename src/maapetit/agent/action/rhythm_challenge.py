from maa.custom_action import CustomAction

from maapetit.agent.registration import agent_action
from maapetit.agent.rhythm_challenge import RhythmChallenge, parse_settings


@agent_action("maapetit.rhythm_challenge")
class RhythmChallengeAction(CustomAction):
    def run(self, context, argv: CustomAction.RunArg) -> bool:
        runtime = RhythmChallenge(context)
        try:
            rounds, interval = parse_settings(argv.custom_action_param)
        except ValueError:
            runtime.log("场数与提前开始间隔必须为 1 至 9999 的整数。")
            return False
        return runtime.run_challenges(rounds, interval)
