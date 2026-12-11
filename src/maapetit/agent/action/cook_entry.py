"""Small utility task: enter the cooking screen from the open world.

The world HUD shows a fixed `烹饪 [F]` prompt near the character when standing
next to a cooking station.  This task only recognizes that prompt and presses
the configured game key; it never guesses coordinates in the open world.
"""
from __future__ import annotations

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.registration import agent_action

# The prompt sits right of the character in the 1280x720 reference frame.  A
# narrow ROI avoids matching the cooking menu title or quest text elsewhere.
COOK_PROMPT_ROI = (760, 350, 380, 230)


@agent_action("maapetit.cook_entry")
class CookEntryAction(CustomAction):
    """Press F when the world `烹饪` prompt is present."""

    def run(self, context, argv):
        parse_custom_param(getattr(argv, "custom_action_param", None), "进入烹饪界面参数")
        runtime = Runtime(context)
        frame = runtime.capture()
        hit = runtime.find_text("烹饪", roi=COOK_PROMPT_ROI, frame=frame)
        if hit is None:
            runtime.log("未检测到世界界面的「烹饪」按钮，已跳过本次进入动作。")
            return True
        runtime.press_key("f", post_delay=1.2)
        runtime.log("已按下 F 进入烹饪页面。")
        return True
