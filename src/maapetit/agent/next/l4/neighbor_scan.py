"""扫描友邻喜好: which gift preferences of the neighbors the player has found out, for the client to show.

Plan: see whose account it is → open 星湾 and there 资料 → from the first neighbor to the last, read
喜爱, 好感 and 反感. Nothing is changed in the game and nothing is guessed: what could not be told is
left out, so the client keeps what it knew about it.

The result goes to ``cache/neighbor-scan.json`` (``scan_report``).
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
import re
from typing import Any

from maapetit.agent.next.l3 import MacroFailed, NeighborMacros, NeighborReading

from .scan_report import ScanReport, cache_path, run_scan, scan_account

LABEL = "友邻喜好扫描"


def report_path() -> Path:
    return cache_path("neighbor-scan.json")


class NeighborReport(ScanReport):
    """What this scan reports: the ``account`` it belongs to, and per neighbor (by the id of the handbook)
    and kind (``love``, ``like``, ``dislike``) whether each thing or tag was found out. ``settled`` says who
    moved in, as far as that is certain."""

    def __init__(self, session: str, path: Path | None = None):
        super().__init__(LABEL, session, path or report_path())
        self.account: str | None = None
        self._results: dict[str, Mapping[str, Mapping[str, bool]]] = {}
        self._settled: dict[str, bool] = {}

    def found(self) -> dict[str, Any]:
        return {"account": self.account, "results": self._results, "settled": self._settled}

    def read(self, reading: NeighborReading) -> None:
        if reading.id is not None:
            self._results[reading.id] = reading.found
            if reading.settled is not None:
                self._settled[reading.id] = reading.settled
        self.publish(_summary(reading), required=True)


def _summary(reading: NeighborReading) -> str:
    if reading.id is None:
        return f"{reading.name} · 程序的资料里还没有这位友邻，没有记下"
    known = [found for kind in reading.found.values() for found in kind.values()]
    text = f"{reading.name} · 已解锁 {sum(known)} 条，未解锁 {len(known) - sum(known)} 条"
    if reading.settled is False:
        text += "，还没入住"
    names = [f"「{name}」" for name in reading.odd if name]
    if names:
        text += f"，{'、'.join(names)}不在程序的资料里"
    pictures = len(reading.odd) - len(names)
    return text + (f"，{pictures} 个没认准" if pictures else "")


def scan_neighbors(macros: NeighborMacros, report: NeighborReport) -> int:
    """Read every neighbor and return how many there were. Raises ``MacroFailed``; what was read before
    stays reported."""
    report.account = scan_account(macros)
    report.note("正在打开星湾")
    reading: NeighborReading | None = macros.first()
    count = 0
    while reading is not None:
        report.read(reading)
        count += 1
        reading = macros.next()
    return count


def neighbor_scan_task(macros: NeighborMacros, params: Mapping[str, Any]) -> bool:
    """The task ``maapetit.next.neighbor_scan`` (registered in ``next.wiring``)."""
    session = str(params.get("session", ""))
    if not re.fullmatch(r"[a-f0-9]{32}", session):
        macros.log(f"{LABEL}未开始：缺少有效的会话编号。")
        return False
    report = NeighborReport(session)
    return run_scan(macros, report, lambda: f"友邻喜好扫描完成，读了 {scan_neighbors(macros, report)} 位友邻。")


__all__ = ["MacroFailed", "NeighborReport", "neighbor_scan_task", "report_path", "scan_neighbors"]
