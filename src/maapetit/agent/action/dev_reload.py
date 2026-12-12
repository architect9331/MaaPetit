from __future__ import annotations

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.hot_reload import request_reload
from maapetit.agent.message_log import write_message
from maapetit.agent.registration import agent_action


@agent_action("maapetit.dev_reload")
class DevReloadAction(CustomAction):
    """开发者模式一键热更新：写刷新标记，运行中的巡逻任务自动收尾、周期调度重启加载新代码。"""

    def run(self, context, argv):
        del context
        parse_custom_param(argv.custom_action_param)
        request_reload()
        msg = (
            "已触发热更新：运行中的海岸巡逻任务将在数秒内自动收尾，"
            "周期调度会在 30 秒内重启任务并加载新代码。"
        )
        write_message(msg, msg)
        return CustomAction.RunResult(success=True)
