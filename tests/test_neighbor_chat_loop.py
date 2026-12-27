"""刷友邻聊天: the count beside the game while the pipeline chats."""
from __future__ import annotations

from contextlib import contextmanager
import json
from pathlib import Path
from threading import Event, current_thread
from types import SimpleNamespace

import pytest

from maapetit.agent.action import neighbor_chat_loop as chat
from maapetit.agent.registration import _ACTION_TYPES, _TELEMETRY_SILENT_ACTIONS

ROOT = Path(__file__).resolve().parents[1]
PIPELINE = json.loads((ROOT / "resource/pipeline/neighbor_chat_loop.json").read_text(encoding="utf-8"))
ENTRY = "MaaPetit_NeighborChatLoop"


class _Screen:
    """Stands in for the OSD's window: what it showed, one entry per change."""

    def __init__(self) -> None:
        self.shown: list[str] = []
        self.threads: set[str] = set()
        self.changed, self.closed = Event(), Event()

    @contextmanager
    def overlay(self, game, *, left):
        assert (game.controller.info, left) == ({"hwnd": 42}, chat.OSD_LEFT)

        def show(text: str) -> None:
            self.threads.add(current_thread().name)
            if self.shown[-1:] != [text]:
                self.shown.append(text)
                self.changed.set()

        try:
            yield show
        finally:
            self.closed.set()

    def wait(self) -> None:
        assert self.changed.wait(5.0)
        self.changed.clear()


class _Context:
    """The framework's side: `chats` times 「聊」, each followed by the node that counts on."""

    def __init__(self, screen: _Screen, chats: int, *, succeeded: bool = True, error: Exception | None = None) -> None:
        self.tasker = None
        self.screen, self.chats, self.error = screen, chats, error
        self.detail = SimpleNamespace(status=SimpleNamespace(succeeded=succeeded))
        self.hits = 0

    def get_hit_count(self, node: str) -> int:
        assert node == chat.CHAT_NODE
        return self.hits

    def run_task(self, entry: str):
        assert entry == chat.LOOP_NODE
        self.screen.wait()
        for self.hits in range(1, self.chats + 1):
            assert chat.NeighborChatNextAction().run(self, _argv())
            self.screen.wait()
        if self.error is not None:
            raise self.error
        return self.detail


def _argv(**params) -> SimpleNamespace:
    return SimpleNamespace(node_name=ENTRY, custom_action_param=json.dumps(params), task_detail=None)


@pytest.fixture
def screen(monkeypatch) -> _Screen:
    screen = _Screen()
    monkeypatch.setattr(chat, "progress_overlay", screen.overlay)
    monkeypatch.setattr(chat, "Runtime", lambda context: SimpleNamespace(controller=SimpleNamespace(info={"hwnd": 42})))
    return screen


def test_the_number_starts_at_zero_and_goes_up_with_each_chat(screen):
    assert chat.NeighborChatLoopAction().run(_Context(screen, chats=3), _argv(chat_count=3))
    assert screen.shown == ["第 0 / 3 次聊天", "第 1 / 3 次聊天", "第 2 / 3 次聊天", "第 3 / 3 次聊天"]
    assert screen.threads == {"neighbor-chat-osd"}  # Never the task's own: that one waits in the loop.
    assert screen.closed.is_set() and chat.ChatOsd.running is None


@pytest.mark.parametrize("ending", [{"succeeded": False}, {"error": RuntimeError("the client is gone")}])
def test_the_number_is_gone_however_the_loop_ends(screen, ending):
    assert not chat.NeighborChatLoopAction().run(_Context(screen, chats=1, **ending), _argv(chat_count=150))
    assert screen.shown == ["第 0 / 150 次聊天", "第 1 / 150 次聊天"]
    assert screen.closed.is_set() and chat.ChatOsd.running is None
    assert chat.NeighborChatNextAction().run(_Context(screen, chats=0), _argv())  # A late one does no harm.


def test_a_window_that_cannot_be_drawn_is_tried_again(monkeypatch):
    tries, drawn = [], Event()

    @contextmanager
    def overlay(game, *, left):
        def show(text: str) -> None:
            tries.append(text)
            if len(tries) < 3:
                raise RuntimeError("the game's window is changing")
            drawn.set()
        yield show

    monkeypatch.setattr(chat, "progress_overlay", overlay)
    with chat.ChatOsd({"hwnd": 42}, 5):
        assert drawn.wait(5.0)


def test_the_pipeline_counts_right_after_the_click_and_knows_the_number_set():
    assert (PIPELINE[ENTRY]["custom_action"], PIPELINE[chat.CHAT_NODE]["next"]) == (
        "maapetit.neighbor_chat_loop", [f"{ENTRY}_Next"])
    assert PIPELINE[f"{ENTRY}_Next"]["custom_action"] == "maapetit.neighbor_chat_next"
    assert {"maapetit.neighbor_chat_loop", "maapetit.neighbor_chat_next"} <= set(_ACTION_TYPES)
    assert "maapetit.neighbor_chat_next" in _TELEMETRY_SILENT_ACTIONS
    assert "next" not in PIPELINE[ENTRY] and PIPELINE[chat.LOOP_NODE]["next"]
    task = json.loads((ROOT / "tasks/NeighborChatLoop.json").read_text(encoding="utf-8"))
    override = task["option"]["NeighborChatLoop_ChatCount"]["pipeline_override"]
    assert override[ENTRY] == {"custom_action_param": {"chat_count": "{chat_count}"}}
    assert override[chat.CHAT_NODE] == {"max_hit": "{chat_count}"}


def test_the_osd_stays_clear_of_everything_the_pipeline_reads():
    # A screenshot of the desktop shows the OSD as well, and it says 「聊」.
    read_from = min(node["roi"][0] for node in PIPELINE.values() if "roi" in node)
    assert (chat.OSD_LEFT + 0.31) * 1280 < read_from  # `Overlay.display`: at most 31 % of the game's width.
