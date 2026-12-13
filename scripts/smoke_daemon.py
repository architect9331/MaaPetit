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


def fixture(base: Path) -> None:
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
    (base / "config").mkdir(exist_ok=True)
    now = datetime.now()
    if now.second >= 50:
        time.sleep(61 - now.second)
    times = [datetime.now().strftime("%H:%M")]
    instance = {
        "id": "smoke",
        "name": "Smoke",
        "controllerName": "petit_windows",
        "resourceName": "default",
        "tasks": [
            {"id": "task", "taskName": "Probe", "enabled": True, "optionValues": {}}
        ],
        "schedulePolicies": [
            {
                "name": "clock",
                "enabled": True,
                "times": times,
                "weekdays": list(range(7)),
            }
        ],
    }
    config = {"version": "1.0", "settings": {}, "instances": [instance]}
    (base / "config/mxu-MaaPetit.json").write_text(json.dumps(config), encoding="utf8")


def exercise(base: Path) -> None:
    fixture(base)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    args = [str(base / "maapetitd.exe"), "--base-dir", str(base), "--port", str(port)]
    log = base / "console"
    client = urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
    )

    def request(path: str, body=None, expected=200, method=None) -> bytes:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}{path}",
            json.dumps(body).encode() if body is not None else None,
            {"Content-Type": "application/json"},
            method=method,
        )
        try:
            response = client.open(req, timeout=15)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            if response.status != expected:
                raise RuntimeError(
                    f"{path} returned {response.status}, expected {expected}"
                )
            return response.read()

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
            output = wait_for(completed)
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
            prefix = "/api/maa/instances/smoke"
            assert request(prefix + "/screenshot", {}).startswith(b"\x89PNG")
            task = {
                "entry": "Probe",
                "pipeline_override": "{}",
                "selected_task_id": "probe",
            }
            request(prefix + "/tasks/start", {"tasks": [task], "cwd": "."})
            request("/api/session", expected=204, method="DELETE")
            request("/api/config", expected=401)
            wait_for(completed, 2)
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
    print("Daemon schedule, capture, pairing, logout, completion and shutdown passed.")
