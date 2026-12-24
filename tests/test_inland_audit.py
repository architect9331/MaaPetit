from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from maapetit.agent.action.inland.audit import (
    _FishAudit,
    activate_audit,
    current_audit,
    deactivate_audit,
    inland_audit_enabled,
)
from maapetit.agent.action.inland.state import InlandLakeFishingResult, _SessionCounters
from maapetit.agent.task_control import TaskStopped


class _FakeRuntime:
    def __init__(self, *, fail_with: BaseException | None = None) -> None:
        self.logs: list[tuple[str, bool]] = []
        self._fail_with = fail_with

    def log(self, text: str, *, detail: bool = False, **_kwargs: object) -> None:
        if self._fail_with is not None:
            raise self._fail_with
        self.logs.append((text, detail))


def _audit(runtime: _FakeRuntime) -> _FishAudit:
    return _FishAudit(
        runtime,
        strategy="adaptive_flick",
        target_quality="all",
        route="白线",
        patrol_mode="white_line",
        water_edge=False,
        approach_shore=True,
        motion_lead=False,
    )


def _payload(text: str) -> dict[str, object]:
    prefix = "[audit][fish] "
    assert text.startswith(prefix)
    return json.loads(text[len(prefix):])


def test_switch_only_accepts_literal_true() -> None:
    assert inland_audit_enabled(True) is True
    assert inland_audit_enabled(False) is False
    assert inland_audit_enabled("true") is False
    assert inland_audit_enabled(1) is False
    assert inland_audit_enabled(None) is False


def test_emit_is_structured_and_redacts_sensitive_fields() -> None:
    runtime = _FakeRuntime()
    audit = _audit(runtime)
    audit.emit(
        "test",
        uid="12345",
        image_path=r"C:\Users\k\secret\frame.png",
        token="abc",
        summary=r"C:\Users\k\secret\shot.png token=xyz",
        nested={"source_path": "/home/k/a.png", "keep": 1},
        path_obj=Path(r"C:\Users\k\secret\frame.png"),
        source_obj=Path(r"C:\Users\k\secret\frame.png"),
    )

    text, detail = runtime.logs[0]
    assert detail is True
    payload = _payload(text)
    assert payload["ev"] == "test"
    assert payload["uid"] == "<redacted>"
    assert payload["image_path"] == "<redacted>"
    assert payload["token"] == "<redacted>"
    assert payload["summary"] == "<path> token=<redacted>"
    assert payload["nested"] == {"source_path": "<redacted>", "keep": 1}
    assert payload["path_obj"] == "<redacted>"
    assert payload["source_obj"] == "<path>"
    assert "C:\\Users" not in text
    assert "12345" not in text


def test_emit_disables_after_ordinary_failure() -> None:
    runtime = _FakeRuntime(fail_with=RuntimeError("boom"))
    audit = _audit(runtime)
    audit.emit("test")
    assert audit.enabled is False
    audit.emit("test")
    assert runtime.logs == []


def test_emit_propagates_task_stopped() -> None:
    runtime = _FakeRuntime(fail_with=TaskStopped("stop"))
    audit = _audit(runtime)
    with pytest.raises(TaskStopped):
        audit.emit("test")
    assert audit.enabled is True


def test_scan_and_confirm_logs_are_rate_limited() -> None:
    runtime = _FakeRuntime()
    audit = _audit(runtime)

    audit.note_scan(now=100.0, signature=(1,), detected_count=1, castable_count=1, ready_count=1)
    audit.note_scan(now=101.0, signature=(2,), detected_count=1, castable_count=1, ready_count=1)
    assert len(runtime.logs) == 1
    audit.note_scan(now=109.0, signature=(3,), detected_count=1, castable_count=1, ready_count=1)
    assert len(runtime.logs) == 2

    with patch("maapetit.agent.action.inland.audit.task_time.monotonic", return_value=100.0):
        audit.note_confirm(ok=False, stage="cast")
        audit.note_confirm(ok=False, stage="cast")
    assert len(runtime.logs) == 3
    with patch("maapetit.agent.action.inland.audit.task_time.monotonic", return_value=106.0):
        audit.note_confirm(ok=False, stage="cast")
    assert len(runtime.logs) == 4


def test_contextvar_round_trip_and_isolation() -> None:
    audit = _audit(_FakeRuntime())
    token = activate_audit(audit)
    try:
        assert current_audit() is audit
    finally:
        deactivate_audit(token)
    assert current_audit() is None


def test_finish_result_uses_result_counters() -> None:
    runtime = _FakeRuntime()
    audit = _audit(runtime)
    result = InlandLakeFishingResult(True, 3, 5, 2, 7, "limit")
    audit.finish_result(ending="已完成", stop_reason="limit", result=result, runtime_stopped=False)

    payload = _payload(runtime.logs[0][0])
    assert payload["ev"] == "summary"
    assert payload["ending"] == "已完成"
    assert payload["stop"] == "limit"
    assert payload["counters"]["casts"] == 5
    assert payload["counters"]["catches"] == 3
    assert payload["counters"]["eats"] == 2
    assert payload["grid_steps"] == 7
    assert "沿白线走 7 步" in payload["summary"]
    assert "共抛竿 5 次" in payload["summary"]


def test_finish_result_prefers_bound_counters() -> None:
    runtime = _FakeRuntime()
    audit = _audit(runtime)
    audit.bind_counters(_SessionCounters(casts=9, catches=4, eats=1, stop_reason="limit"))
    audit.finish_result(ending="已停止", stop_reason="limit", result=None, runtime_stopped=True)

    payload = _payload(runtime.logs[0][0])
    assert payload["counters"]["casts"] == 9
    assert payload["counters"]["catches"] == 4
    assert payload["stopped"] is True
    assert payload["grid_steps"] is None


def test_finish_result_propagates_task_stopped() -> None:
    runtime = _FakeRuntime(fail_with=TaskStopped("stop"))
    audit = _audit(runtime)
    result = InlandLakeFishingResult(False, 0, 0, 0, 0, "manual")
    with pytest.raises(TaskStopped):
        audit.finish_result(ending="已停止", stop_reason="manual", result=result, runtime_stopped=True)
