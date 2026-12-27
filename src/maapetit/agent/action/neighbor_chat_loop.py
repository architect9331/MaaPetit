"""刷友邻聊天: the chatting is a pipeline; while it runs, the count stands beside the game."""
from __future__ import annotations

from contextlib import suppress
from threading import Event, Thread
from types import SimpleNamespace
from typing import Any

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.progress_overlay import progress_overlay
from maapetit.agent.registration import agent_action

LOOP_NODE = "MaaPetit_NeighborChatLoop_Loop"
CHAT_NODE = "MaaPetit_NeighborChatLoop_Chat"  # Its hits are the chats, its `max_hit` ends the task.
# Left of the choices the pipeline reads: a screenshot of the desktop (the fallback when the game's window cannot be
# captured) shows this window too, and its 「聊」 would be clicked as a choice.
OSD_LEFT = 0.25


class ChatOsd:
    """「第 x / N 次聊天」 while the `with` block runs.

    The window has a thread of its own: the task's waits for the loop, and moving a window whose thread does not
    answer blocks.
    """

    running: ChatOsd | None = None

    def __init__(self, controller_info: Any, total: int) -> None:
        self.chats, self.total = 0, total
        self._game = SimpleNamespace(controller=SimpleNamespace(info=controller_info))
        self._over = Event()
        self._thread = Thread(target=self._show, name="neighbor-chat-osd", daemon=True)

    @property
    def text(self) -> str:
        return f"第 {self.chats} / {self.total} 次聊天"

    def _show(self) -> None:
        with progress_overlay(self._game, left=OSD_LEFT) as show:
            while not self._over.wait(0.2):
                with suppress(OSError, RuntimeError):  # Not drawn while the game's window changes: tried again.
                    show(self.text)

    def __enter__(self) -> ChatOsd:
        ChatOsd.running = self
        self._thread.start()
        return self

    def __exit__(self, *_error: object) -> None:
        ChatOsd.running = None
        self._over.set()
        self._thread.join(2.0)


@agent_action("maapetit.neighbor_chat_loop")
class NeighborChatLoopAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param, "刷友邻聊天参数")
        with ChatOsd(Runtime(context).controller.info, int(params.get("chat_count", 150))):
            detail = context.run_task(LOOP_NODE)
        return bool(detail and detail.status.succeeded)


@agent_action("maapetit.neighbor_chat_next")
class NeighborChatNextAction(CustomAction):
    """「聊」 has just been clicked: one more chat."""

    def run(self, context, argv):
        if ChatOsd.running is not None:
            ChatOsd.running.chats = context.get_hit_count(CHAT_NODE)
        return True
