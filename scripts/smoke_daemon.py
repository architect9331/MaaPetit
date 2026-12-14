"""Windows desktop smoke test for a locally built portable release.

uv run --no-project --with psutil python scripts/smoke_daemon.py path/to/package.zip
"""

from __future__ import annotations

import argparse
import ctypes
import http.cookiejar
import json
import os
import signal
import socket
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
import zipfile
from ctypes import wintypes
from datetime import datetime
from pathlib import Path

import psutil


def window(title: str) -> None:
    """Own a unique capture target until this test process exits."""
    user = ctypes.windll.user32
    user.CreateWindowExW.restype = wintypes.HWND
    handle = user.CreateWindowExW(
        0,
        "STATIC",
        title,
        0x10CF0000,
        60,
        60,
        820,
        480,
        None,
        None,
        None,
        None,
    )
    if not handle:
        raise ctypes.WinError()
    msg = wintypes.MSG()
    while user.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
        user.DispatchMessageW(ctypes.byref(msg))


def fixture(base: Path) -> dict[str, object]:
    """Run only a no-op pipeline, without the project agent or game."""
    title = f"MaaPetit verification {os.getpid()}"
    threading.Thread(target=window, args=(title,), daemon=True).start()
    project = json.loads((base / "interface.json").read_text(encoding="utf8"))
    for key in ("telemetry", "agent", "import", "languages"):
        project.pop(key, None)
    project["controller"][0].update(
        permission_required=False,
        win32={
            "class_regex": "^Static$",
            "window_regex": f"^{title}$",
            "screencap": "FramePool",
            "mouse": "SendMessage",
            "keyboard": "SendMessage",
        },
    )
    project["task"] = [{"name": "Probe", "entry": "Probe"}]
    (base / "interface.json").write_text(json.dumps(project), encoding="utf8")
    (base / "resource").rename(base / "original-resource")
    pipeline = base / "resource/pipeline"
    pipeline.mkdir(parents=True)
    probe = {"recognition": "DirectHit", "action": "DoNothing", "post_delay": 2000}
    (pipeline / "test.json").write_text(json.dumps({"Probe": probe}), encoding="utf8")
    instance = {
        "id": "smoke",
        "name": "Smoke",
        "controllerName": "petit_windows",
        "resourceName": "default",
        "tasks": [
            {"id": "task", "taskName": "Probe", "enabled": True, "optionValues": {}}
        ],
    }
    return instance


def exercise(base: Path) -> None:
    instance = fixture(base)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    args = [str(base / "maapetitd.exe"), "--base-dir", str(base), "--port", str(port)]
    log = base / "console"
    client = urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
    )

    def request(path: str, body=None, expected=200, method=None, session=client) -> bytes:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}{path}",
            json.dumps(body).encode() if body is not None else None,
            {"Content-Type": "application/json"},
            method=method,
        )
        try:
            response = session.open(req, timeout=15)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            if response.status != expected:
                raise RuntimeError(
                    f"{path} returned {response.status}, expected {expected}"
                )
            return bytes(response.read())

    def wait_for(message: str, count=1) -> str:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline and daemon.poll() is None:
            output = log.read_text(encoding="utf8", errors="replace")
            if output.count(message) >= count:
                return output
            time.sleep(0.1)
        raise RuntimeError(f"Did not observe {message!r} (exit {daemon.poll()})")

    with log.open("wb") as out:
        daemon = subprocess.Popen(
            args,
            cwd=base,
            stdout=out,
            stderr=out,
            creationflags=subprocess.CREATE_NEW_PROCESS_GROUP,
        )
        try:
            completed = "Finished smoke: sendWhenComplete"
            output = wait_for("pairing code")
            code = next(
                line.split()[-1]
                for line in output.splitlines()
                if "pairing code" in line
            )
            assert b"<html" in request("/")
            request("/api/config", expected=401)
            request("/api/session/pair", code, 204)
            request("/api/session/pair", code, 401)
            request("/api/local-file?path=interface.json", expected=404)
            assert json.loads(request("/api/maa/initialized"))["initialized"]
            for path in ("runs", "sessions", "credentials", "config/backups"):
                request("/api/" + path, expected=401, session=urllib.request.build_opener(urllib.request.ProxyHandler({})))
            other = urllib.request.build_opener(
                urllib.request.ProxyHandler({}),
                urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
            )
            codes = [line.split()[-1] for line in wait_for("pairing code", 2).splitlines() if "pairing code" in line]
            request("/api/session/pair", codes[-1], 204, session=other)
            snapshot = json.loads(request("/api/config"))
            assert not snapshot["config"]["instances"]
            now = datetime.now()
            if now.second >= 55:
                time.sleep(61 - now.second)
            instance["schedulePolicies"] = [
                {
                    "id": "daily",
                    "name": "clock",
                    "enabled": True,
                    "times": [datetime.now().strftime("%H:%M")],
                    "weekdays": list(range(7)),
                }
            ]
            snapshot["config"]["instances"] = [instance]
            request("/api/config", snapshot, method="PUT")
            request("/api/config", snapshot, 409, "PUT", other)
            assert json.loads(request("/api/config", session=other))["config"]["instances"][0]["id"] == "smoke"
            backup = json.loads(request("/api/config/backups", {}))
            assert backup in json.loads(request("/api/config/backups"))
            exported = json.loads(request("/api/config/export", {"backup": backup}))
            assert exported["instances"][0]["tasks"][0]["taskName"] == "Probe"
            request("/api/config/export", {"backup": "../interface.json"}, 404)
            assert "logsBytes" in json.loads(request("/api/storage/usage", {}))
            request("/api/storage/logs", {"confirmed": False}, 400)
            devices = json.loads(request("/api/sessions"))
            target = next(device for device in devices if not device["current"])
            wait_for(completed)
            history = json.loads(request("/api/runs"))
            assert history[0]["trigger"] == "schedule" and history[0]["outcome"] == "completed"
            prefix = "/api/maa/instances/smoke"
            assert request(prefix + "/screenshot", {}).startswith(b"\x89PNG")
            task = {
                "entry": "Probe",
                "pipeline_override": "{}",
                "selected_task_id": "probe",
            }
            orphan = json.loads(request(prefix + "/tasks/begin", {}, session=other))
            request(prefix + "/tasks/renew", {"run_id": orphan}, 204, session=other)
            request("/api/sessions/revoke", {"id": target["id"]}, 204)
            request("/api/config", expected=401, session=other)
            wait_for("Finished smoke: sendWhenError")
            expired = json.loads(request("/api/runs"))[0]
            assert expired["id"] == orphan and expired["outcome"] == "rejected"
            aborted = json.loads(request(prefix + "/tasks/begin", {}))
            request(prefix + "/tasks/begin", {}, 409)
            assert json.loads(request(prefix + "/tasks/stop", {"run_id": aborted})) == "requested"
            wait_for("Finished smoke: sendWhenStopped", 1)
            run = json.loads(request(prefix + "/tasks/begin", {}))
            assert json.loads(request(prefix + "/tasks/stop", {"run_id": aborted})) == "noLongerActive"
            request(prefix + "/tasks/start", {"tasks": [task], "cwd": ".", "run_id": aborted}, 409)
            state = json.loads(request("/api/maa/state"))["instances"]["smoke"]
            assert state["active_run"]["id"] == run and state["phase"] == "preparing"
            revision = json.loads(request("/api/config"))["revision"]
            prepare = {"kind": "saved", "run": run, "revision": revision, "selected": ["task"]}
            request(prefix + "/prepare", {**prepare, "revision": revision + 1}, 422)
            request(prefix + "/prepare", {**prepare, "run": aborted}, 422)
            request(prefix + "/prepare", prepare)
            saved = {
                "tasks": [{**task, "selected_task_id": "task", "pipeline_override": "[]"}],
                "cwd": ".",
                "run_id": run,
                "saved_revision": revision,
            }
            request(prefix + "/tasks/start", {**saved, "saved_revision": revision + 1}, 403)
            request(prefix + "/tasks/start", saved)
            state = json.loads(request("/api/maa/state"))["instances"]["smoke"]
            assert state["active_run"]["trigger"] == "manual" and state["is_running"]
            for owner in ({}, {"run_id": aborted}, {"run_id": run}):
                request(prefix + "/resource/load", {"paths": ["resource"], **owner}, 409)
            request(prefix + "/resource", expected=409, method="DELETE")
            assert state["active_run"]["id"] == run
            assert json.loads(request(prefix + "/tasks/stop", {"run_id": run})) == "requested"
            wait_for("Finished smoke: sendWhenStopped", 2)
            history = json.loads(request("/api/runs"))
            assert history[0]["trigger"] == "manual" and history[0]["outcome"] == "stopped"
            assert history[0]["id"] == state["active_run"]["id"]
            assert history[0]["id"] != history[1]["id"]
            assert isinstance(json.loads(request("/api/system/locked")), bool)
            self_stop = json.loads(request(prefix + "/tasks/begin", {}))
            action = {
                "action": "Custom",
                "custom_action": "MXU_KILLPROC_ACTION",
                "custom_action_param": {"kill_self": True},
            }
            stop_task = {**task, "pipeline_override": json.dumps({"Probe": action})}
            request(prefix + "/tasks/start", {"tasks": [stop_task], "cwd": ".", "run_id": self_stop})
            wait_for("Finished smoke: sendWhenStopped", 3)
            stopped = json.loads(request("/api/runs"))[0]
            assert stopped["id"] == self_stop and stopped["outcome"] == "stopped"
            successor = json.loads(request(prefix + "/tasks/begin", {}))
            assert successor != run
            assert json.loads(request(prefix + "/tasks/stop", {"run_id": run})) == "noLongerActive"
            request(prefix + "/tasks/start", {"tasks": [task], "cwd": ".", "run_id": successor})
            request(prefix + "/tasks/run", {"run_id": run, "tasks": [task]}, 409)
            added = {**task, "selected_task_id": "appended"}
            extra = json.loads(request(prefix + "/tasks/run", {"run_id": successor, "tasks": [added]}))
            request("/api/session", expected=204, method="DELETE")
            request("/api/config", expected=401)
            wait_for(completed, 2)
            final = json.loads((base / "config/runs.json").read_text(encoding="utf8"))[0]
            assert final["expected"] == len(final["tasks"]) == 2
            assert final["tasks"][1] == [extra["taskIds"][0], "Succeeded"]
            children = psutil.Process(daemon.pid).children(recursive=True)
            assert not any("webview" in child.name().lower() for child in children)
        finally:
            if daemon.poll() is None:
                daemon.send_signal(signal.CTRL_BREAK_EVENT)
                try:
                    daemon.wait(10)
                except subprocess.TimeoutExpired:
                    daemon.kill()
                    daemon.wait()
                    raise
        assert daemon.returncode == 0
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", port))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    with tempfile.TemporaryDirectory(prefix="maapetit-smoke-") as tmp:
        with zipfile.ZipFile(parser.parse_args().archive) as package:
            package.extractall(tmp)
        exercise(Path(tmp))
    print("Fresh Web setup, conflict, backup, revocation, schedule, capture, stop, logout and shutdown passed.")
