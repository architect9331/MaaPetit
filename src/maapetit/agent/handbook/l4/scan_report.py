"""The file a scan reports to, which the client reads while the task runs.

``session`` tells the runs apart, ``status`` is ``running`` until one of ``succeeded``, ``failed``
and ``stopped``, ``lines`` is the progress shown to the player. What was found depends on the scan.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol

from maapetit.agent.file_io import write_json
from maapetit.agent.message_log import write_message
from maapetit.agent.navigation.models import GameWindowClosed
from maapetit.agent.next.l3.failure import MacroFailed
from maapetit.agent.runtime_paths import data_directory
from maapetit.agent.task_control import TaskStopped
from maapetit.paths import app_root

MAX_LINES = 120


def cache_path(*parts: str) -> Path:
    return data_directory(app_root()).joinpath("cache", *parts)


class ScanReport:
    """Every note rewrites the file, so the client can show progress."""

    def __init__(self, label: str, session: str, path: Path):
        self.label = label
        self._session = session
        self._path = path
        self._status = "running"
        self._lines: list[str] = []

    def found(self) -> dict[str, Any]:
        """What this scan has found so far."""
        return {}

    def note(self, text: str) -> None:
        self.publish(text, required=False)

    def finish(self, status: str, text: str) -> None:
        self._status = status
        self.publish(text, required=True)

    def publish(self, text: str, *, required: bool) -> None:
        self._lines.append(text)
        write_message(f"{self.label} · {text}", None)  # kept for the log export even if the client goes away
        try:
            write_json(self._path, {"session": self._session, "status": self._status,
                                    "lines": self._lines[-MAX_LINES:], **self.found()})
        except PermissionError:
            # The client had the file open the whole time: the next note writes it again.
            if required:
                raise


class Macros(Protocol):
    @property
    def stopped(self) -> bool: ...

    def log(self, text: str) -> None: ...


def run_scan(macros: Macros, report: ScanReport, scan: Callable[[], str]) -> bool:
    """Run ``scan``, which returns the last line of a run that worked, and leave a final state
    whatever happens: the client waits for one."""
    label = report.label

    def finish(status: str, text: str) -> None:
        try:
            report.finish(status, text)
        except OSError as error:
            write_message(f"{label}终态写入失败：{error}", None)

    try:
        report.finish("succeeded", scan())
        return True
    except TaskStopped as error:
        finish("stopped", str(error).strip() or f"{label}已停止。")
        raise
    except Exception as error:
        # A closed window and a lost connection end here too.
        if not isinstance(error, (GameWindowClosed, MacroFailed)) and _stopped(macros):
            finish("stopped", f"{label}已停止。")
            raise TaskStopped(f"{label}已停止。") from error
        finish("failed", str(error))
        macros.log(f"{label}失败：{error}")
        return False


def _stopped(macros: Macros) -> bool:
    try:
        return macros.stopped
    except Exception:  # the connection that would tell is the one that broke
        return False
