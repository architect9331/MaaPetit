"""Resumable one-cell executor. No live adapter is registered until calibration is verified."""
from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
from typing import Protocol, TypedDict

from maapetit.agent.file_io import process_file_lock, write_json
from .terrain import ground, inspect_design


@dataclass(frozen=True)
class Approval:
    island: str
    version: str
    revision: str
    region: tuple[int, ...]


@dataclass(frozen=True)
class Observation:
    island: str
    cell: int
    level: int
    surface: str
    tool: str
    anchored: bool
    clear: bool
    # Changes whenever the camera, input target or brush changes.
    frame_id: str


class Journal(TypedDict):
    key: list[str | list[int]]
    next: int
    pending: list[object] | None
    history: list[list[object]]


class Driver(Protocol):
    def observe(self, cell: int, tool: str) -> Observation | None: ...
    def apply_if_current(self, observation: Observation) -> bool:
        """Recheck focus, brush, pose and one-cell target before one Runtime click."""
        ...
    def stopped(self) -> bool: ...
    def release(self) -> None: ...


def expected(doc, i, phase, tool):
    z, kind, *_ = ground(doc, i)
    if tool == "raise":
        return [phase-11, "land"], [phase-10, "land"]
    if tool == "lower":
        return [10-phase, "land"], [9-phase, "land"]
    if tool in ("unroad", "fill"):
        return [z, kind], [z, "land"]
    target = doc["cells"][str(i)]
    return [target[0], "land"], target[:2]


def matches(obs, approval, i, tool):
    return (obs is not None and obs.anchored and obs.clear and obs.island == approval.island
            and obs.cell == i and obs.tool == tool and bool(obs.frame_id))


def advance(doc, approval: Approval, driver: Driver, journal: Path, limit=1):
    """Only a separately confirmed preflight can provide observed ground and a driver."""
    try:
        if (doc["source"] == "sample" or approval != Approval(doc["source"], doc["version"],
                doc["revision"], tuple(doc["region"]))):
            raise ValueError("wrong_approval")
        plan = inspect_design(doc)
        if plan["errors"] or any(str(i) not in doc["observed"] for _, i, _ in plan["steps"]):
            raise ValueError("unverified")
        key: list[str | list[int]] = [approval.island, approval.version, approval.revision, list(approval.region)]
        with process_file_lock(journal.with_suffix(".lock")):
            log = Journal(key=key, next=0, pending=None, history=[])
            if journal.exists():
                saved = json.loads(journal.read_text(encoding="utf-8"))
                if (not isinstance(saved, dict) or saved.get("key") != key
                        or type(saved.get("next")) is not int or not isinstance(saved.get("history"), list)
                        or len(saved["history"]) != saved["next"] or "pending" not in saved):
                    raise ValueError("invalid_journal")
                log.update(next=saved["next"], pending=saved["pending"], history=saved["history"])
            if log["key"] != key or not 0 <= log["next"] <= len(plan["steps"]):
                raise ValueError("wrong_approval")
            for _ in range(limit):
                pos = log["next"]
                if pos == len(plan["steps"]):
                    return "done"
                if driver.stopped():
                    return "stopped"
                phase, i, tool = plan["steps"][pos]
                before, after = expected(doc, i, phase, tool)
                obs = driver.observe(i, tool)
                if obs is None or not matches(obs, approval, i, tool):
                    return "lost_anchor"
                actual = [obs.level, obs.surface]
                if log["pending"] is not None:
                    if log["pending"] != [pos, i, tool, before, after] or actual != after:
                        return "needs_review"
                else:
                    if actual != before:
                        return "conflict"
                    if driver.stopped():
                        return "stopped"
                    log["pending"] = [pos, i, tool, before, after]
                    write_json(journal, log)
                    if not driver.apply_if_current(obs):
                        return "needs_review"
                    result = driver.observe(i, tool)
                    if (result is None or not matches(result, approval, i, tool)
                            or [result.level, result.surface] != after):
                        return "needs_review"
                log["history"].append(log["pending"])
                log["pending"] = None
                log["next"] += 1
                write_json(journal, log)
            return "done" if log["next"] == len(plan["steps"]) else "paused"
    finally:
        driver.release()
