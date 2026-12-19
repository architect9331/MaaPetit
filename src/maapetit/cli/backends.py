"""Execution backends for MaaPetit CLI: local in-process maafw and remote Rust web_server.rs."""
from __future__ import annotations

from contextlib import redirect_stdout
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import time
from typing import Any, Callable
import urllib.error
import urllib.parse
import urllib.request

from maapetit.cli.compiler import CliError, default_controller_name

EventCallback = Callable[[dict[str, Any]], None]


def format_run_summary(
    *,
    status: str,
    tasks_completed: int,
    tasks_total: int,
    elapsed_s: float,
    task_names: list[str],
    error: str | None = None,
) -> str:
    names_text = ", ".join(task_names[:4]) + (f" (+{len(task_names) - 4})" if len(task_names) > 4 else "")
    base = f"{status}: {tasks_completed}/{tasks_total} tasks in {elapsed_s}s"
    if names_text:
        base += f" ({names_text})"
    if error:
        base += f" — {error}"
    return base


def deliver_webhook(url: str, payload: dict[str, Any], *, timeout: float = 5.0) -> dict[str, Any]:
    """Best-effort HTTP POST notification for QQ bots / external orchestrators."""
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json", "User-Agent": "maapetit-cli"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return {"delivered": True, "url": url, "status_code": resp.status}
    except urllib.error.HTTPError as exc:
        return {"delivered": False, "url": url, "status_code": exc.code, "error": str(exc)}
    except Exception as exc:
        return {"delivered": False, "url": url, "status_code": None, "error": str(exc)}

# Maps interface.json win32 screencap / input method names to MaaFramework enum attribute names
_WIN32_SCREENCAP_BITS: dict[str, int] = {
    "GDI": 1,
    "FramePool": 1 << 1,
    "DXGI_DesktopDup": 1 << 2,
    "DXGI_DesktopDup_Window": 1 << 3,
    "PrintWindow": 1 << 4,
    "ScreenDC": 1 << 5,
}
_WIN32_INPUT_BITS: dict[str, int] = {
    "Seize": 1,
    "SendMessage": 1 << 1,
    "PostMessage": 1 << 2,
    "LegacyEvent": 1 << 3,
    "PostThreadMessage": 1 << 4,
    "SendMessageWithCursorPos": 1 << 5,
    "PostMessageWithCursorPos": 1 << 6,
    "SendMessageWithWindowPos": 1 << 7,
    "PostMessageWithWindowPos": 1 << 8,
}
_LINUX_SCREENCAP_BITS: dict[str, int] = {
    "Wlr": 1,
    "PipeWire": 1 << 1,
}
_LINUX_INPUT_BITS: dict[str, int] = {
    "Wlr": 1,
    "UInput": 1 << 1,
    "Libei": 1 << 2,
}


def ensure_maafw_binary_path(root: Path) -> Path | None:
    """Locate bundled maafw binary directory and export MAAFW_BINARY_PATH if unset."""
    configured = os.environ.get("MAAFW_BINARY_PATH", "").strip()
    if configured and Path(configured).is_dir():
        return Path(configured)
    for candidate in (root / "maafw", Path.cwd() / "maafw"):
        if candidate.is_dir():
            os.environ["MAAFW_BINARY_PATH"] = str(candidate)
            return candidate
    return None


def probe_maafw(root: Path) -> dict[str, Any]:
    """Check whether maafw Python bindings & native library are importable."""
    binary_dir = ensure_maafw_binary_path(root)
    info: dict[str, Any] = {
        "available": False,
        "binary_dir": str(binary_dir) if binary_dir else None,
        "version": None,
        "error": None,
    }
    try:
        from maa.library import Library  # type: ignore[import-not-found]
        if binary_dir:
            Library.open(binary_dir)
        version = None
        if hasattr(Library, "version"):
            try:
                version = Library.version()
            except Exception:
                version = None
        info["available"] = True
        info["version"] = str(version) if version is not None else None
    except Exception as exc:
        info["error"] = str(exc)
    return info


def is_elevated() -> bool:
    if os.name == "nt":
        try:
            import ctypes
            return bool(ctypes.windll.shell32.IsUserAnAdmin())
        except Exception:
            return False
    try:
        return os.geteuid() == 0
    except AttributeError:
        return False


def _controller_def(interface: dict[str, Any], controller_name: str | None) -> dict[str, Any]:
    wanted = controller_name or default_controller_name(interface)
    for ctrl in interface.get("controllers", []):
        if ctrl.get("name") == wanted:
            return ctrl
    raise CliError(
        f"controller '{wanted}' not declared in interface.json",
        code="unknown_controller",
        details={"available_controllers": [c.get("name") for c in interface.get("controllers", [])]},
    )


def _import_all_agent_modules() -> None:
    """Import all MaaPetit custom action & recognition modules for local_registration."""
    import maapetit.agent.action.bazaar_bridge_fishing  # noqa: F401
    import maapetit.agent.action.claim_tasks  # noqa: F401
    import maapetit.agent.action.close_game  # noqa: F401
    import maapetit.agent.action.coastal_fishing  # noqa: F401
    import maapetit.agent.action.cooking  # noqa: F401
    import maapetit.agent.action.daily_config  # noqa: F401
    import maapetit.agent.action.daily_tasks  # noqa: F401
    import maapetit.agent.action.exploration  # noqa: F401
    import maapetit.agent.action.fishing  # noqa: F401
    import maapetit.agent.action.game_key  # noqa: F401
    import maapetit.agent.action.portable_appliance  # noqa: F401
    import maapetit.agent.action.shop_bulk_buy  # noqa: F401
    import maapetit.agent.action.start_game  # noqa: F401
    import maapetit.agent.action.tree_chopping  # noqa: F401
    import maapetit.agent.recognition.ui_template  # noqa: F401


def _parse_window_selector(value: str | int | None) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, int):
        return value
    text = str(value).strip()
    try:
        return int(text, 0)
    except ValueError as exc:
        raise CliError(f"invalid --window value '{value}': expected integer or 0x hex", code="invalid_window") from exc


def _resolve_win32_screencap_enum(enum_cls: Any, name: str) -> Any:
    if hasattr(enum_cls, name):
        return getattr(enum_cls, name)
    return _WIN32_SCREENCAP_BITS.get(name, _WIN32_SCREENCAP_BITS["FramePool"])


def _resolve_win32_input_enum(enum_cls: Any, name: str) -> Any:
    if hasattr(enum_cls, name):
        return getattr(enum_cls, name)
    return _WIN32_INPUT_BITS.get(name, _WIN32_INPUT_BITS["Seize"])


class LocalMaafwBackend:
    """In-process MaaFramework execution backend (no Tauri / WebView2 required)."""

    def __init__(self, root: Path):
        self.root = root

    def discover_windows(
        self,
        interface: dict[str, Any],
        *,
        controller_name: str | None = None,
    ) -> dict[str, Any]:
        ctrl = _controller_def(interface, controller_name)
        ctrl_type = ctrl.get("type")
        ensure_maafw_binary_path(self.root)
        try:
            from maa.library import Library  # type: ignore[import-not-found]
            from maa.toolkit import Toolkit  # type: ignore[import-not-found]
        except Exception as exc:
            raise CliError(f"maafw Python bindings unavailable: {exc}", code="maafw_unavailable") from exc

        binary_dir = ensure_maafw_binary_path(self.root)
        if binary_dir:
            Library.open(binary_dir)

        if ctrl_type == "Win32":
            win_cfg = ctrl.get("win32") or {}
            class_re = re.compile(win_cfg.get("class_regex", ".*"))
            title_re = re.compile(win_cfg.get("window_regex", ".*"))
            all_windows = Toolkit.find_desktop_windows()
            matched: list[dict[str, Any]] = []
            for win in all_windows:
                hwnd = int(getattr(win, "hwnd", 0))
                cname = str(getattr(win, "class_name", "") or "")
                wname = str(getattr(win, "window_name", "") or "")
                if class_re.search(cname) and title_re.search(wname):
                    matched.append({
                        "handle": hwnd,
                        "handle_hex": f"0x{hwnd:X}",
                        "class_name": cname,
                        "window_name": wname,
                    })
            return {
                "backend": "local",
                "controller": ctrl["name"],
                "controller_type": "Win32",
                "windows": matched,
                "total_desktop_windows": len(all_windows),
            }

        if ctrl_type == "Linux":
            linux_cfg = ctrl.get("linux") or {}
            source = linux_cfg.get("pipewire_source")
            instances: list[dict[str, Any]] = []
            finder = getattr(Toolkit, "find_gamescope_instances", None)
            if callable(finder):
                for inst in finder():
                    instances.append({
                        "display_no": getattr(inst, "display_no", None),
                        "pipewire_node_id": getattr(inst, "pipewire_node_id", None),
                        "eis_socket_path": getattr(inst, "eis_socket_path", None),
                    })
            return {
                "backend": "local",
                "controller": ctrl["name"],
                "controller_type": "Linux",
                "pipewire_source": source,
                "gamescope_instances": instances,
            }

        raise CliError(f"unsupported local controller type: {ctrl_type}", code="unsupported_controller")

    def _connect_controller(
        self,
        ctrl: dict[str, Any],
        *,
        window_selector: int | None,
    ) -> tuple[Any, dict[str, Any]]:
        from maa.controller import Win32Controller  # type: ignore[import-not-found]
        from maa.define import MaaWin32InputMethodEnum, MaaWin32ScreencapMethodEnum  # type: ignore[import-not-found]
        from maa.toolkit import Toolkit  # type: ignore[import-not-found]

        ctrl_type = ctrl.get("type")
        short_side = int(ctrl.get("display_short_side") or 720)

        if ctrl_type == "Win32":
            win_cfg = ctrl.get("win32") or {}
            hwnd = window_selector
            matched_title = None
            if hwnd is None:
                class_re = re.compile(win_cfg.get("class_regex", ".*"))
                title_re = re.compile(win_cfg.get("window_regex", ".*"))
                for win in Toolkit.find_desktop_windows():
                    cname = str(getattr(win, "class_name", "") or "")
                    wname = str(getattr(win, "window_name", "") or "")
                    if class_re.search(cname) and title_re.search(wname):
                        hwnd = int(getattr(win, "hwnd", 0))
                        matched_title = wname
                        break
            if not hwnd:
                raise CliError(
                    "no matching Petit Planet / 星布谷地 game window found (launch the game or pass --window <hwnd>)",
                    code="window_not_found",
                )
            cap_names = [win_cfg.get("screencap", "FramePool"), *(win_cfg.get("screencap_fallbacks") or [])]
            mouse_enum = _resolve_win32_input_enum(MaaWin32InputMethodEnum, win_cfg.get("mouse", "Seize"))
            kbd_enum = _resolve_win32_input_enum(MaaWin32InputMethodEnum, win_cfg.get("keyboard", "Seize"))
            last_error = "controller connection failed"
            for cap_name in cap_names:
                cap_enum = _resolve_win32_screencap_enum(MaaWin32ScreencapMethodEnum, cap_name)
                try:
                    controller = Win32Controller(hwnd, cap_enum, mouse_enum, kbd_enum)
                    controller.set_screenshot_target_short_side(short_side)
                    if controller.post_connection().wait().succeeded:
                        return controller, {
                            "controller": ctrl["name"],
                            "type": "Win32",
                            "hwnd": hwnd,
                            "hwnd_hex": f"0x{hwnd:X}",
                            "window_name": matched_title,
                            "screencap": cap_name,
                        }
                except Exception as exc:
                    last_error = str(exc)
            raise CliError(
                f"failed to connect Win32Controller for hwnd 0x{hwnd:X}: {last_error}",
                code="connect_failed",
            )

        raise CliError(
            f"local in-process backend does not yet support controller type '{ctrl_type}'; "
            "use --host http://127.0.0.1:12701 to drive MaaPetit's Rust host controller",
            code="unsupported_controller",
        )

    def _run_pretask(
        self,
        task_item: dict[str, Any],
        *,
        timeout: float | None,
        stop_event: threading.Event,
    ) -> dict[str, Any]:
        pretask_meta = task_item.get("pretask") or {}
        args = list(pretask_meta.get("args") or [])
        src_dir = self.root / "src"
        env = os.environ.copy()
        env["MAAPETIT_ROOT"] = str(self.root)
        env["PYTHONUTF8"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        if src_dir.is_dir():
            existing_pp = env.get("PYTHONPATH", "")
            parts = [p for p in existing_pp.split(os.pathsep) if p]
            if str(src_dir) not in parts:
                env["PYTHONPATH"] = os.pathsep.join([str(src_dir), *parts])
            if len(args) >= 2 and args[0] == "-m":
                mod_name = args[1]
                rest_args = args[2:]
                boot = (
                    "import os,runpy,sys; "
                    "sys.path.insert(0, os.path.join(os.environ['MAAPETIT_ROOT'], 'src')); "
                    f"runpy.run_module({mod_name!r}, run_name='__main__')"
                )
                cmd = [sys.executable, "-u", "-c", boot, *rest_args]
            else:
                cmd = [sys.executable, *args]
        else:
            cmd = [sys.executable, *args]
        t0 = time.monotonic()
        proc = subprocess.Popen(
            cmd,
            cwd=str(self.root),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        deadline = (t0 + timeout) if timeout and timeout > 0 else None
        cancelled = False
        timed_out = False
        while proc.poll() is None:
            if stop_event.is_set():
                cancelled = True
                proc.terminate()
                break
            if deadline and time.monotonic() >= deadline:
                timed_out = True
                proc.terminate()
                break
            time.sleep(0.1)
        try:
            out, err = proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            out, err = proc.communicate()
        elapsed = round(time.monotonic() - t0, 3)
        if cancelled:
            status = "cancelled"
        elif timed_out:
            status = "timed_out"
        elif proc.returncode == 0:
            status = "succeeded"
        else:
            status = "failed"
        return {
            "name": task_item["name"],
            "entry": task_item.get("entry"),
            "status": status,
            "elapsed_s": elapsed,
            "returncode": proc.returncode,
            **({"error": (err or out).strip()[-400:]} if status != "succeeded" else {}),
        }

    def run_plan(
        self,
        interface: dict[str, Any],
        plan: dict[str, Any],
        *,
        window_selector: str | int | None = None,
        timeout: float | None = None,
        stop_event: threading.Event | None = None,
        on_event: EventCallback | None = None,
    ) -> dict[str, Any]:
        stop_flag = stop_event or threading.Event()
        emit = on_event or (lambda _ev: None)
        started_monotonic = time.monotonic()
        deadline = (started_monotonic + timeout) if timeout and timeout > 0 else None

        tasks = list(plan.get("tasks") or [])
        stop_on_error = bool(plan.get("stop_on_error"))
        hwnd_val = _parse_window_selector(window_selector)
        ctrl_def = _controller_def(interface, plan.get("controller"))

        # Check if we need MaaFramework (non-pretask entries exist)
        has_maa_tasks = any(not t.get("is_pretask") for t in tasks)
        results: list[dict[str, Any]] = []
        connection_info: dict[str, Any] | None = None
        timed_out = False

        emit({"event": "plan_started", "tasks_total": len(tasks), "controller": ctrl_def["name"]})

        # Keep stdout strictly isolated so print() inside agent code never corrupts JSON envelopes.
        with redirect_stdout(sys.stderr):
            resource = None
            controller = None
            tasker = None
            handlers: dict[str, Any] = {}
            watchdog_stop = threading.Event()
            watchdog_thread: threading.Thread | None = None

            try:
                # Run leading pretasks before attaching to the game window (e.g. start_game)
                idx = 0
                while idx < len(tasks) and tasks[idx].get("is_pretask"):
                    if stop_flag.is_set():
                        break
                    item = tasks[idx]
                    emit({"event": "task_started", "index": idx, "name": item["name"], "entry": item.get("entry")})
                    rem = max(1.0, deadline - time.monotonic()) if deadline else None
                    res = self._run_pretask(item, timeout=rem, stop_event=stop_flag)
                    results.append(res)
                    emit({"event": "task_finished", "index": idx, **res})
                    if res["status"] == "timed_out":
                        timed_out = True
                        break
                    if res["status"] != "succeeded" and (stop_on_error or item["name"].endswith("start_game")):
                        break
                    idx += 1

                if has_maa_tasks and idx < len(tasks) and not stop_flag.is_set() and not timed_out:
                    binary_dir = ensure_maafw_binary_path(self.root)
                    try:
                        from maa.library import Library  # type: ignore[import-not-found]
                        from maa.resource import Resource  # type: ignore[import-not-found]
                        from maa.tasker import Tasker  # type: ignore[import-not-found]
                    except Exception as exc:
                        raise CliError(f"maafw Python bindings unavailable: {exc}", code="maafw_unavailable") from exc

                    if binary_dir:
                        Library.open(binary_dir)
                    # Lock Library into framework mode before importing AgentServer via
                    # maapetit.agent.registration (otherwise AgentServer's import-time
                    # Library.open(..., agent_server=True) flips Library._is_agent_server
                    # and breaks Resource ctypes argtypes with OverflowError on 64-bit handles).
                    Library.version()

                    log_dir = self.root / "debug" / "cli"
                    log_dir.mkdir(parents=True, exist_ok=True)
                    Tasker.set_log_dir(str(log_dir))

                    resource = Resource()
                    if not resource.post_bundle(self.root / "resource").wait().succeeded:
                        raise CliError(f"failed to load resource bundle at {self.root / 'resource'}", code="resource_load_failed")

                    from maapetit.agent.registration import local_registration
                    with local_registration(resource) as local_handlers:
                        _import_all_agent_modules()
                    handlers = local_handlers

                    controller, connection_info = self._connect_controller(ctrl_def, window_selector=hwnd_val)
                    tasker = Tasker()
                    if not tasker.bind(resource, controller):
                        raise CliError("failed to bind MaaFramework Tasker to resource and controller", code="tasker_bind_failed")

                    def _watchdog() -> None:
                        nonlocal timed_out
                        while not watchdog_stop.is_set():
                            if stop_flag.is_set():
                                emit({"event": "stop_requested", "reason": "cancelled"})
                                try:
                                    tasker.post_stop()
                                except Exception:
                                    pass
                                return
                            if deadline and time.monotonic() >= deadline:
                                timed_out = True
                                emit({"event": "stop_requested", "reason": "timed_out"})
                                try:
                                    tasker.post_stop()
                                except Exception:
                                    pass
                                return
                            watchdog_stop.wait(0.1)

                    watchdog_thread = threading.Thread(target=_watchdog, daemon=True)
                    watchdog_thread.start()

                    while idx < len(tasks):
                        if stop_flag.is_set() or timed_out:
                            break
                        item = tasks[idx]
                        emit({"event": "task_started", "index": idx, "name": item["name"], "entry": item.get("entry")})
                        if item.get("is_pretask"):
                            rem = max(1.0, deadline - time.monotonic()) if deadline else None
                            res = self._run_pretask(item, timeout=rem, stop_event=stop_flag)
                            results.append(res)
                            emit({"event": "task_finished", "index": idx, **res})
                            if res["status"] != "succeeded" and stop_on_error:
                                break
                            idx += 1
                            continue

                        t0 = time.monotonic()
                        entry = item["entry"]
                        override_dict = item.get("pipeline_override") or {}
                        job = tasker.post_task(entry, override_dict)
                        detail = job.wait().get()
                        elapsed = round(time.monotonic() - t0, 3)

                        if stop_flag.is_set():
                            status = "cancelled"
                        elif timed_out:
                            status = "timed_out"
                        elif detail is not None and getattr(getattr(detail, "status", None), "succeeded", False):
                            status = "succeeded"
                        elif getattr(job, "succeeded", False):
                            status = "succeeded"
                        else:
                            status = "failed"

                        res = {
                            "name": item["name"],
                            "entry": entry,
                            "status": status,
                            "elapsed_s": elapsed,
                        }
                        results.append(res)
                        emit({"event": "task_finished", "index": idx, **res})
                        if status in ("cancelled", "timed_out"):
                            break
                        if status != "succeeded" and stop_on_error:
                            break
                        idx += 1
            finally:
                watchdog_stop.set()
                if watchdog_thread is not None:
                    watchdog_thread.join(timeout=1.0)
                if tasker is not None:
                    try:
                        tasker.post_stop().wait()
                    except Exception:
                        pass
                for handler in handlers.values():
                    finished_evt = getattr(handler, "callback_finished", None)
                    if finished_evt is not None:
                        finished_evt.wait(timeout=3.0)

        total_elapsed = round(time.monotonic() - started_monotonic, 3)
        if stop_flag.is_set():
            overall = "cancelled"
        elif timed_out:
            overall = "timed_out"
        elif results and all(r["status"] == "succeeded" for r in results) and len(results) == len(tasks):
            overall = "completed"
        else:
            overall = "failed"

        summary = {
            "ok": overall == "completed",
            "status": overall,
            "summary": format_run_summary(
                status=overall,
                tasks_completed=sum(1 for r in results if r["status"] == "succeeded"),
                tasks_total=len(tasks),
                elapsed_s=total_elapsed,
                task_names=[t["name"] for t in tasks],
            ),
            "backend": "local",
            "controller": ctrl_def["name"],
            "connection": connection_info,
            "elapsed_s": total_elapsed,
            "plan_sha256": plan.get("plan_sha256"),
            "tasks_total": len(tasks),
            "tasks_completed": sum(1 for r in results if r["status"] == "succeeded"),
            "results": results,
        }
        emit({"event": "plan_finished", "status": overall, "elapsed_s": total_elapsed})
        return summary

    def capture_screenshot(
        self,
        interface: dict[str, Any],
        *,
        controller_name: str | None = None,
        window_selector: str | int | None = None,
        out_path: Path | None = None,
        include_base64: bool = False,
    ) -> dict[str, Any]:
        ctrl_def = _controller_def(interface, controller_name)
        hwnd_val = _parse_window_selector(window_selector)
        ensure_maafw_binary_path(self.root)
        try:
            from maa.library import Library  # type: ignore[import-not-found]
        except Exception as exc:
            raise CliError(f"maafw Python bindings unavailable: {exc}", code="maafw_unavailable") from exc
        binary_dir = ensure_maafw_binary_path(self.root)
        if binary_dir:
            Library.open(binary_dir)

        with redirect_stdout(sys.stderr):
            controller, conn_info = self._connect_controller(ctrl_def, window_selector=hwnd_val)
            job = controller.post_screencap()
            job.wait()
            if not getattr(job, "succeeded", False):
                raise CliError("controller screencap failed", code="screencap_failed")
            image = controller.cached_image
            if image is None or getattr(image, "size", 0) == 0:
                raise CliError("controller returned empty screenshot", code="screencap_failed")

        import cv2  # lazy import: only needed when capturing locally

        ok_enc, buf = cv2.imencode(".png", image)
        if not ok_enc:
            raise CliError("failed to encode screenshot to PNG", code="screencap_failed")
        png_bytes = buf.tobytes()
        height, width = int(image.shape[0]), int(image.shape[1])

        saved_path = None
        if out_path is not None:
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_bytes(png_bytes)
            saved_path = str(out_path)

        return {
            "ok": True,
            "backend": "local",
            "connection": conn_info,
            "width": width,
            "height": height,
            "bytes": len(png_bytes),
            **({"path": saved_path} if saved_path else {}),
            **({"base64": base64.b64encode(png_bytes).decode("ascii")} if include_base64 else {}),
        }


class RemoteHostBackend:
    """HTTP client targeting MaaPetit's built-in Rust Axum web server (:12701)."""

    _TOKEN_FILE_REL = Path("config") / "cli-host-token.json"

    def __init__(
        self,
        host_url: str,
        *,
        request_timeout: float = 15.0,
        root: Path | None = None,
        token: str | None = None,
    ):
        self.base_url = host_url.rstrip("/")
        self.request_timeout = request_timeout
        self.root = root
        self.token = (
            token.strip()
            if isinstance(token, str) and token.strip()
            else self._load_saved_token(root, self.base_url)
        )
        # Bypass Windows system proxy / Clash lookups on local loopback (2-5x faster per request).
        self._opener = (
            urllib.request.build_opener(urllib.request.ProxyHandler({}))
            if self._is_local_loopback()
            else urllib.request.build_opener()
        )

    @classmethod
    def _token_path(cls, root: Path | None) -> Path | None:
        if root is None:
            return None
        return root / cls._TOKEN_FILE_REL

    @classmethod
    def _load_saved_token(cls, root: Path | None, base_url: str) -> str | None:
        env_tok = os.environ.get("MAAPETIT_HOST_TOKEN", "").strip()
        if env_tok:
            return env_tok
        path = cls._token_path(root)
        if path is None or not path.is_file():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8-sig"))
            if isinstance(data, dict):
                tok = data.get(base_url.rstrip("/")) or data.get("default")
                if isinstance(tok, str) and tok.strip():
                    return tok.strip()
        except Exception:
            pass
        return None

    @classmethod
    def save_token(cls, root: Path, base_url: str, token: str) -> Path:
        path = root / cls._TOKEN_FILE_REL
        path.parent.mkdir(parents=True, exist_ok=True)
        existing: dict[str, Any] = {}
        if path.is_file():
            try:
                loaded = json.loads(path.read_text(encoding="utf-8-sig"))
                if isinstance(loaded, dict):
                    existing = loaded
            except Exception:
                pass
        existing[base_url.rstrip("/")] = token.strip()
        path.write_text(json.dumps(existing, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return path

    def _is_local_loopback(self) -> bool:
        try:
            host = (urllib.parse.urlsplit(self.base_url).hostname or "").lower()
        except Exception:
            return False
        return host in ("127.0.0.1", "localhost", "::1")

    @staticmethod
    def _resolve_host_app_executable(root: Path | None) -> Path | None:
        env_exe = os.environ.get("MAAPETIT_APP_EXE", "").strip().strip('"')
        if env_exe:
            p = Path(os.path.expandvars(env_exe)).expanduser()
            if p.is_file():
                return p.resolve()
        if root is not None:
            for cand in (
                root.parent / "MaaPetit-App" / "MaaPetit.exe",
                root / "MaaPetit.exe",
            ):
                if cand.is_file():
                    return cand.resolve()
        return None

    @staticmethod
    def _ensure_host_webserver_config(exe: Path) -> None:
        cfg_path = exe.parent / "config" / "mxu-MaaPetit.json"
        if not cfg_path.is_file():
            return
        try:
            data = json.loads(cfg_path.read_text(encoding="utf-8-sig"))
            settings = data.get("settings")
            if isinstance(settings, dict) and settings.get("webServerEnabled") is not True:
                settings["webServerEnabled"] = True
                cfg_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass

    def _probe_ping(self, *, timeout_s: float = 1.5) -> bool:
        for path in ("/api/heartbeat", "/ping"):
            req = urllib.request.Request(f"{self.base_url}{path}", method="GET")
            try:
                with self._opener.open(req, timeout=timeout_s) as resp:
                    status = getattr(resp, "status", 200)
                    if 200 <= status < 400:
                        return True
                    if status == 404 and path == "/api/heartbeat":
                        continue
                    return status < 500
            except urllib.error.HTTPError as exc:
                if exc.code == 404 and path == "/api/heartbeat":
                    continue
                return 200 <= exc.code < 500
            except Exception:
                return False
        return False

    def ensure_host_running(
        self,
        root: Path | None = None,
        *,
        launch_timeout: float = 35.0,
        stop_flag: threading.Event | None = None,
        emit: EventCallback | None = None,
    ) -> bool:
        """Ensure the local MaaPetit desktop host is running; auto-launch MaaPetit.exe on Windows if offline.

        Returns True if this call launched MaaPetit.exe, False if it was already reachable.
        """
        if self._probe_ping(timeout_s=1.5):
            return False
        if not self._is_local_loopback():
            raise CliError(f"cannot reach MaaPetit host {self.base_url}", code="host_unreachable")
        if os.name != "nt":
            raise CliError(f"cannot reach local MaaPetit host {self.base_url}", code="host_unreachable")

        exe = self._resolve_host_app_executable(root or self.root)
        if exe is None:
            raise CliError(
                f"MaaPetit 桌面宿主 {self.base_url} 未运行，且未找到 MaaPetit.exe（可设置环境变量 MAAPETIT_APP_EXE）。",
                code="host_unreachable",
            )

        self._ensure_host_webserver_config(exe)
        if emit is not None:
            emit({"event": "host_launching", "executable": str(exe), "url": self.base_url})
        try:
            # os.startfile uses ShellExecuteW("open"), properly presenting UAC elevation without WinError 740.
            os.startfile(str(exe))  # type: ignore[attr-defined]
        except OSError as exc:
            if getattr(exc, "winerror", None) == 50:
                raise CliError(
                    f"无法在非交互终端内弹出 UAC 拉起 {exe}（WinError 50）。"
                    "请手动以管理员身份打开 MaaPetit.exe，并在设置中开启「开机自启动 + 最小化到托盘」保持常驻。",
                    code="host_launch_failed",
                ) from exc
            raise CliError(f"无法自动启动 MaaPetit 宿主 ({exe}): {exc}", code="host_launch_failed") from exc

        deadline = time.monotonic() + max(5.0, float(launch_timeout))
        while time.monotonic() < deadline:
            if stop_flag is not None and stop_flag.is_set():
                raise CliError("cancelled while waiting for MaaPetit host startup", code="cancelled")
            if self._probe_ping(timeout_s=1.5):
                # Wait briefly for MaaFramework initialization so windows/connect don't race cold startup.
                init_deadline = min(deadline, time.monotonic() + 5.0)
                while time.monotonic() < init_deadline:
                    try:
                        init_info = self._request("GET", "/api/maa/initialized", timeout=1.5)
                        if isinstance(init_info, dict) and init_info.get("initialized"):
                            break
                    except Exception:
                        break
                    time.sleep(0.10)
                if emit is not None:
                    emit({"event": "host_ready", "url": self.base_url})
                return True
            time.sleep(0.5)

        raise CliError(
            f"已尝试启动 {exe}，但在 {int(launch_timeout)}s 内未检测到 {self.base_url} 上线"
            "（请确认已允许 UAC 提权弹窗，且客户端内已开启本地 Web 服务）。",
            code="host_unreachable",
        )

    def _request(self, method: str, path: str, body: Any = None, *, timeout: float | None = None) -> Any:
        url = f"{self.base_url}{path}"
        data = None
        headers = {"Accept": "application/json"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with self._opener.open(req, timeout=timeout or self.request_timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                if not raw:
                    return None
                try:
                    return json.loads(raw)
                except json.JSONDecodeError:
                    return raw
        except urllib.error.HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="replace")
            msg = err_body
            try:
                parsed = json.loads(err_body)
                if isinstance(parsed, dict) and parsed.get("error"):
                    msg = str(parsed["error"])
            except json.JSONDecodeError:
                pass
            if exc.code == 401:
                raise CliError(
                    f"宿主需要配对鉴权（HTTP 401，v0.2.6-beta.7+）：请在 MaaPetit 客户端「设置 → 远程控制 / Web 服务」生成配对码，再运行 maapetit-cli host pair <配对码> --host {self.base_url}",
                    code="host_unauthorized",
                ) from exc
            raise CliError(f"host HTTP {exc.code} on {method} {path}: {msg}", code="host_http_error") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise CliError(f"cannot reach MaaPetit host {self.base_url}: {exc}", code="host_unreachable") from exc

    def ping(self) -> dict[str, Any]:
        t0 = time.monotonic()
        try:
            pong = self._request("GET", "/api/heartbeat")
        except CliError as exc:
            if exc.code == "host_http_error" and "HTTP 404" in str(exc):
                pong = self._request("GET", "/ping")
            else:
                raise
        state = self._request("GET", "/api/maa/state")
        return {
            "reachable": True,
            "url": self.base_url,
            "ping": pong,
            "latency_ms": round((time.monotonic() - t0) * 1000.0, 1),
            "instances": list((state or {}).get("instances", {}).keys()) if isinstance(state, dict) else [],
        }

    def discover_windows(
        self,
        interface: dict[str, Any],
        *,
        controller_name: str | None = None,
    ) -> dict[str, Any]:
        ctrl = _controller_def(interface, controller_name)
        ctrl_type = ctrl.get("type")
        if ctrl_type == "Win32":
            windows = self._request("GET", "/api/maa/windows") or []
            win_cfg = ctrl.get("win32") or {}
            class_re = re.compile(win_cfg.get("class_regex", ".*"))
            title_re = re.compile(win_cfg.get("window_regex", ".*"))
            matched = [
                {
                    **w,
                    "handle_hex": f"0x{int(w['handle']):X}",
                }
                for w in windows
                if class_re.search(str(w.get("class_name", "")))
                and title_re.search(str(w.get("window_name", "")))
            ]
            return {
                "backend": "host",
                "host": self.base_url,
                "controller": ctrl["name"],
                "controller_type": "Win32",
                "windows": matched,
                "total_desktop_windows": len(windows),
            }
        if ctrl_type == "Linux":
            instances = self._request("GET", "/api/maa/gamescope-instances") or []
            return {
                "backend": "host",
                "host": self.base_url,
                "controller": ctrl["name"],
                "controller_type": "Linux",
                "gamescope_instances": instances,
            }
        raise CliError(f"unsupported remote controller type: {ctrl_type}", code="unsupported_controller")

    def pair(self, code: str, *, device: str = "maapetit-cli") -> dict[str, Any]:
        """Exchange a one-time pairing code (v0.2.6-beta.7+) for a reusable Bearer token."""
        url = f"{self.base_url}/api/session/pair"
        payload = json.dumps(code.strip(), ensure_ascii=False).encode("utf-8")
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": device,
        }
        req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
        token: str | None = None
        try:
            with self._opener.open(req, timeout=self.request_timeout) as resp:
                for cookie_hdr in resp.headers.get_all("Set-Cookie") or []:
                    for part in cookie_hdr.split(";"):
                        part_s = part.strip()
                        if part_s.startswith("maapetit_session="):
                            token = part_s.split("=", 1)[1].strip()
                            break
                    if token:
                        break
                if not token:
                    raw = resp.read().decode("utf-8", errors="replace").strip()
                    if raw:
                        try:
                            parsed = json.loads(raw)
                            if isinstance(parsed, dict) and parsed.get("token"):
                                token = str(parsed["token"]).strip()
                        except json.JSONDecodeError:
                            pass
        except urllib.error.HTTPError as exc:
            raise CliError(
                f"配对失败（HTTP {exc.code}）：请确认配对码未过期且输入正确。",
                code="pair_failed",
            ) from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise CliError(f"cannot reach MaaPetit host {self.base_url}: {exc}", code="host_unreachable") from exc

        if not token:
            raise CliError(
                "配对失败：宿主未返回 session 凭据（请确认宿主版本 >= v0.2.6-beta.7）。",
                code="pair_failed",
            )
        self.token = token
        saved = str(self.save_token(self.root, self.base_url, token)) if self.root else None
        return {
            "ok": True,
            "host": self.base_url,
            "device": device,
            "saved_token_file": saved,
        }

    def get_host_health(self) -> dict[str, Any]:
        """Collect host elevation, version, always-on tray/update settings, and live focus/running state."""
        health: dict[str, Any] = {"url": self.base_url, "reachable": True}
        try:
            elev = self._request("GET", "/api/system/is-elevated", timeout=3.0)
            if isinstance(elev, dict):
                health["elevated"] = bool(elev.get("elevated"))
        except Exception:
            pass
        try:
            init_info = self._request("GET", "/api/maa/initialized", timeout=3.0)
            if isinstance(init_info, dict):
                health["maa_initialized"] = bool(init_info.get("initialized"))
                health["maafw_version"] = init_info.get("version")
        except Exception:
            pass
        try:
            iface = self._request("GET", "/api/interface", timeout=3.0)
            if isinstance(iface, dict):
                health["version"] = (iface.get("interface") or {}).get("version")
                health["base_path"] = iface.get("basePath")
        except Exception:
            pass
        try:
            cfg = self._request("GET", "/api/config", timeout=3.0)
            if isinstance(cfg, dict):
                inner_cfg = cfg.get("config") if isinstance(cfg.get("config"), dict) else cfg
                s = inner_cfg.get("settings") if isinstance(inner_cfg.get("settings"), dict) else {}
                if "minimizeToTray" in s:
                    health["minimize_to_tray"] = bool(s.get("minimizeToTray"))
                if "webServerEnabled" in s:
                    health["web_server_enabled"] = bool(s.get("webServerEnabled"))
                mc = s.get("mirrorChyan")
                if isinstance(mc, dict) and "autoUpdate" in mc:
                    health["auto_update"] = bool(mc.get("autoUpdate"))
        except Exception:
            pass
        try:
            st = self._request("GET", "/api/maa/state", timeout=3.0) or {}
            insts = st.get("instances") if isinstance(st, dict) else {}
            if isinstance(insts, dict):
                health["instances"] = list(insts.keys())
                health["running_instances"] = [
                    k for k, v in insts.items() if isinstance(v, dict) and v.get("is_running")
                ]
        except Exception:
            pass
        try:
            logs_summary = self.get_logs_summary(tail=5)
            health["focus_paused"] = bool(logs_summary.get("focus_paused"))
            health["focus_detail"] = logs_summary.get("focus_detail")
        except Exception:
            pass
        return health

    def enable_always_on(self) -> dict[str, Any]:
        """Enable minimizeToTray + webServerEnabled and disable mirrorChyan.autoUpdate via live host API."""
        cfg = self._request("GET", "/api/config", timeout=5.0)
        if not isinstance(cfg, dict):
            raise CliError("宿主 /api/config 返回格式异常，无法更新配置", code="host_config_error")
        if "revision" in cfg and isinstance(cfg.get("config"), dict):
            # v0.2.6-beta.7+ projects only browser-safe fields to /api/config; desktop-only
            # toggles (minimizeToTray, webServerEnabled, mirrorChyan.autoUpdate) stay local.
            return {
                "ok": True,
                "host": self.base_url,
                "desktop_only": True,
                "note": (
                    "当前宿主为 v0.2.6-beta.7+，/api/config 出于安全投影不再开放修改桌面本地设置。"
                    "请在 MaaPetit 桌面窗口 → 设置中一次性确认：「关闭时最小化到托盘 = 开」「开机自启动 = 开」「自动更新 = 关」。"
                ),
            }
        if not isinstance(cfg.get("settings"), dict):
            raise CliError("宿主 /api/config 返回格式异常，无法更新配置", code="host_config_error")
        settings = cfg["settings"]
        settings["minimizeToTray"] = True
        settings["webServerEnabled"] = True
        mc = settings.get("mirrorChyan")
        if isinstance(mc, dict):
            mc["autoUpdate"] = False
        self._request("PUT", "/api/config", cfg, timeout=5.0)
        return {
            "ok": True,
            "host": self.base_url,
            "minimizeToTray": True,
            "webServerEnabled": True,
            "autoUpdate": False,
            "note": "已开启关闭窗口最小化到托盘；如需开机免 UAC 自动提权常驻，请在 MaaPetit 设置中顺手打开「开机自启动」。",
        }

    def get_logs_summary(self, *, instance_id: str | None = None, tail: int = 20) -> dict[str, Any]:
        """Read UTF-8 host logs and detect whether any active instance is stalled on focus-lost pause."""
        all_logs = self.get_logs(instance_id=None)
        if not isinstance(all_logs, dict):
            return {"ok": True, "host": self.base_url, "instances": {}, "focus_paused": False, "focus_detail": None}
        filtered: dict[str, list[dict[str, Any]]] = {}
        focus_paused = False
        focus_detail: str | None = None
        for inst_key, entries in all_logs.items():
            if instance_id and inst_key != instance_id:
                continue
            if not isinstance(entries, list):
                continue
            sliced = entries[-max(1, int(tail)):] if entries else []
            filtered[inst_key] = sliced
            if sliced:
                last_msg = str(sliced[-1].get("message") or "")
                if "游戏已离开前台" in last_msg:
                    focus_paused = True
                    focus_detail = f"[{inst_key}] {last_msg}"
        return {
            "ok": True,
            "host": self.base_url,
            "focus_paused": focus_paused,
            "focus_detail": focus_detail,
            "instances": filtered,
        }

    def resolve_default_instance_id(self, requested: str | None = None) -> str:
        """Bind to an existing desktop UI instance by default so native elevated F11 stops CLI runs."""
        if requested and str(requested).strip():
            return str(requested).strip()
        try:
            cfg = self._request("GET", "/api/config", timeout=2.0)
            if isinstance(cfg, dict):
                inner = cfg.get("config") if isinstance(cfg.get("config"), dict) else cfg
                insts = inner.get("instances")
                if isinstance(insts, list):
                    valid_ids = [
                        str(item["id"]).strip()
                        for item in insts
                        if isinstance(item, dict) and item.get("id") and str(item["id"]).strip()
                    ]
                    if valid_ids:
                        active_id = str(inner.get("activeInstanceId") or "").strip()
                        if active_id in valid_ids:
                            return active_id
                        # Prefer an instance already initialized in /api/maa/state, else first UI instance.
                        try:
                            st = self._request("GET", "/api/maa/state", timeout=1.5) or {}
                            live = st.get("instances") if isinstance(st, dict) else {}
                            if isinstance(live, dict):
                                for vid in valid_ids:
                                    if vid in live:
                                        return vid
                        except Exception:
                            pass
                        return valid_ids[0]
        except Exception:
            pass
        return "cli"

    def _resolve_active_run_id(self, instance_id: str) -> str | None:
        """Read v0.2.6-beta.7+ `instances[id].active_run.id` so StopRequest matches the live run."""
        try:
            st = self._request("GET", "/api/maa/state", timeout=3.0) or {}
            inst = (st.get("instances") or {}).get(instance_id) or {}
            active_run = inst.get("active_run")
            if isinstance(active_run, dict) and active_run.get("id"):
                return str(active_run["id"]).strip()
        except Exception:
            pass
        return None

    def stop(
        self,
        instance_id: str = "cli",
        *,
        run_id: str | None = None,
        verify_wait_s: float = 1.5,
        escalate_disconnect: bool = True,
    ) -> dict[str, Any]:
        encoded = urllib.parse.quote(instance_id, safe="")
        resolved_run_id = run_id or self._resolve_active_run_id(instance_id)
        try:
            if resolved_run_id:
                resp = self._request(
                    "POST",
                    f"/api/maa/instances/{encoded}/tasks/stop",
                    {"run_id": resolved_run_id, "reason": "user"},
                )
            else:
                resp = self._request("POST", f"/api/maa/instances/{encoded}/tasks/stop")
        except CliError as exc:
            # v0.2.6-beta.7+ StopRequest requires JSON body `{run_id, reason}`.
            if exc.code == "host_http_error" and any(code in str(exc) for code in ("HTTP 400", "HTTP 415", "HTTP 422")):
                resp = self._request(
                    "POST",
                    f"/api/maa/instances/{encoded}/tasks/stop",
                    {"run_id": resolved_run_id or "", "reason": "user"},
                )
            else:
                raise

        out: dict[str, Any] = (
            dict(resp)
            if isinstance(resp, dict)
            else {"ok": True, "outcome": resp}
        )
        if resolved_run_id:
            out.setdefault("run_id", resolved_run_id)

        # Verify the instance actually exited running state; escalate to /disconnect if stuck.
        if escalate_disconnect and verify_wait_s > 0:
            deadline = time.monotonic() + float(verify_wait_s)
            still_running = False
            while time.monotonic() < deadline:
                try:
                    st = self._request("GET", "/api/maa/state", timeout=2.0) or {}
                    inst = (st.get("instances") or {}).get(instance_id) or {}
                    still_running = bool(inst.get("is_running"))
                    if not still_running:
                        break
                except Exception:
                    still_running = False
                    break
                time.sleep(0.08)
            if still_running:
                try:
                    self._request("POST", f"/api/maa/instances/{encoded}/disconnect", timeout=3.0)
                    out["escalated_disconnect"] = True
                except Exception as disc_exc:
                    out["escalated_disconnect_error"] = str(disc_exc)
        return out

    def stop_all_instances(self) -> dict[str, Any]:
        """Stop every instance currently reported as running on the host."""
        st = self._request("GET", "/api/maa/state") or {}
        insts = st.get("instances") if isinstance(st, dict) else {}
        stopped: list[str] = []
        errors: dict[str, str] = {}
        if isinstance(insts, dict):
            for inst_id, info in insts.items():
                if isinstance(info, dict) and info.get("is_running"):
                    try:
                        self.stop(inst_id)
                        stopped.append(inst_id)
                    except Exception as exc:
                        errors[inst_id] = str(exc)
        return {"ok": not errors, "stopped_instances": stopped, **({"errors": errors} if errors else {})}

    def get_logs(self, instance_id: str | None = None) -> Any:
        all_logs = self._request("GET", "/api/logs") or {}
        if instance_id and isinstance(all_logs, dict):
            return all_logs.get(instance_id, [])
        return all_logs

    def get_stats(self, kind: str) -> dict[str, Any]:
        out: dict[str, Any] = {"backend": "host", "host": self.base_url}
        if kind in ("fishing", "all"):
            out["fishing"] = self._request("GET", "/api/fishing-stats")
        if kind in ("account", "all"):
            out["account"] = self._request("GET", "/api/account-state")
        return out

    def capture_screenshot(
        self,
        *,
        instance_id: str = "cli",
        out_path: Path | None = None,
        include_base64: bool = False,
        fresh: bool = True,
    ) -> dict[str, Any]:
        encoded = urllib.parse.quote(instance_id, safe="")
        url = f"{self.base_url}/api/maa/instances/{encoded}/screenshot"
        headers: dict[str, str] = {}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        subscribed = False
        sub_id = f"cli-shot-{int(time.time() * 1000)}"
        if fresh:
            # v0.2.6-beta.7+ /screenshot serves the cached frame unless a subscriber ticks screencap.
            try:
                self._request(
                    "POST",
                    f"/api/maa/instances/{encoded}/screenshot/subscribe",
                    {"subscriber_id": sub_id, "interval_ms": 200},
                    timeout=2.0,
                )
                subscribed = True
                time.sleep(0.35)
            except Exception:
                subscribed = False
        ctype = ""
        raw = b""
        # v0.2.6-beta.7+ uses POST /screenshot; older hosts use GET /screenshot.
        last_exc: Exception | None = None
        try:
            for method in ("POST", "GET"):
                req = urllib.request.Request(url, data=(b"" if method == "POST" else None), headers=headers, method=method)
                try:
                    with self._opener.open(req, timeout=max(15.0, self.request_timeout)) as resp:
                        ctype = (resp.headers.get("Content-Type") or "").lower()
                        raw = resp.read()
                        last_exc = None
                        break
                except urllib.error.HTTPError as exc:
                    if exc.code in (404, 405) and method == "POST":
                        last_exc = exc
                        continue
                    err_body = exc.read().decode("utf-8", errors="replace")
                    raise CliError(f"host HTTP {exc.code} on {method} screenshot: {err_body}", code="host_http_error") from exc
                except (urllib.error.URLError, TimeoutError, OSError) as exc:
                    raise CliError(f"cannot reach MaaPetit host {self.base_url}: {exc}", code="host_unreachable") from exc
        finally:
            if subscribed:
                try:
                    self._request(
                        "POST",
                        f"/api/maa/instances/{encoded}/screenshot/unsubscribe",
                        {"subscriber_id": sub_id},
                        timeout=2.0,
                    )
                except Exception:
                    pass
        if last_exc is not None:
            raise CliError(f"host screenshot failed: {last_exc}", code="host_http_error") from last_exc

        if "application/json" in ctype:
            parsed = json.loads(raw.decode("utf-8", errors="replace"))
            data_url = str(parsed.get("dataUrl") or "")
            if "," in data_url:
                png_bytes = base64.b64decode(data_url.split(",", 1)[1])
            else:
                raise CliError("host returned unexpected JSON screenshot response", code="screencap_failed")
        else:
            png_bytes = raw

        saved_path = None
        if out_path is not None:
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_bytes(png_bytes)
            saved_path = str(out_path)

        return {
            "ok": True,
            "backend": "host",
            "host": self.base_url,
            "instance_id": instance_id,
            "bytes": len(png_bytes),
            **({"path": saved_path} if saved_path else {}),
            **({"base64": base64.b64encode(png_bytes).decode("ascii")} if include_base64 else {}),
        }

    def _build_controller_payload(
        self,
        interface: dict[str, Any],
        ctrl: dict[str, Any],
        window_selector: int | None,
    ) -> dict[str, Any]:
        ctrl_type = ctrl.get("type")
        short_side = int(ctrl.get("display_short_side") or 720)
        if ctrl_type == "Win32":
            win_cfg = ctrl.get("win32") or {}
            hwnd = window_selector
            if hwnd is None:
                found = self.discover_windows(interface, controller_name=ctrl["name"]).get("windows", [])
                if not found:
                    try:
                        elev = self._request("GET", "/api/system/is-elevated", timeout=2.0)
                        if isinstance(elev, dict) and elev.get("elevated") is False:
                            raise CliError(
                                "MaaPetit 宿主当前未以管理员权限运行（elevated=false），无法连接/控制管理员权限的《星布谷地》窗口。"
                                "请关闭后以管理员身份打开 MaaPetit.exe，并在设置中开启「开机自启动 + 最小化到托盘」。",
                                code="host_not_elevated",
                            )
                    except CliError:
                        raise
                    except Exception:
                        pass
                    raise CliError("no matching game window reported by host", code="window_not_found")
                hwnd = int(found[0]["handle"])
            cap_bit = _WIN32_SCREENCAP_BITS.get(win_cfg.get("screencap", "FramePool"), 2)
            fallbacks = [
                _WIN32_SCREENCAP_BITS[name]
                for name in (win_cfg.get("screencap_fallbacks") or [])
                if name in _WIN32_SCREENCAP_BITS
            ]
            mouse_bit = _WIN32_INPUT_BITS.get(win_cfg.get("mouse", "Seize"), 1)
            kbd_bit = _WIN32_INPUT_BITS.get(win_cfg.get("keyboard", "Seize"), 1)
            return {
                "type": "Win32",
                "handle": hwnd,
                "screencap_method": cap_bit,
                "screencap_fallbacks": fallbacks,
                "mouse_method": mouse_bit,
                "keyboard_method": kbd_bit,
                "display_short_side": short_side,
            }
        if ctrl_type == "Linux":
            linux_cfg = ctrl.get("linux") or {}
            cap_bit = _LINUX_SCREENCAP_BITS.get(linux_cfg.get("screencap", "PipeWire"), 2)
            inp_bit = _LINUX_INPUT_BITS.get(linux_cfg.get("input", "Libei"), 4)
            payload: dict[str, Any] = {
                "type": "Linux",
                "screencap_method": cap_bit,
                "input_method": inp_bit,
                "pipewire_source": linux_cfg.get("pipewire_source"),
                "use_win32_vk_code": bool(linux_cfg.get("use_win32_vk_code", True)),
                "display_short_side": short_side,
            }
            if linux_cfg.get("pipewire_source") == "Gamescope":
                gs_list = self.discover_windows(interface, controller_name=ctrl["name"]).get("gamescope_instances", [])
                chosen = None
                if window_selector is not None:
                    chosen = next((g for g in gs_list if g.get("display_no") == window_selector), None)
                elif gs_list:
                    chosen = gs_list[0]
                if not chosen:
                    raise CliError("no Gamescope instance reported by host", code="window_not_found")
                payload["pw_node_id"] = chosen.get("pipewire_node_id")
                payload["eis_socket_path"] = chosen.get("eis_socket_path")
            return payload
        raise CliError(f"unsupported remote controller type: {ctrl_type}", code="unsupported_controller")

    @staticmethod
    def _resolve_start_game_executable(root: Path, configured_path: str = "") -> Path | None:
        """Locate PetitPlanet.exe (preferred for headless/host launch) or miHoYo launcher.exe."""
        def _prefer_game_exe(candidate: Path) -> Path | None:
            if candidate.is_file():
                name_low = candidate.name.lower()
                if name_low == "petitplanet.exe":
                    return candidate.resolve()
                if name_low in ("launcher.exe", "hyp.exe"):
                    for rel in (
                        Path("games/PetitPlanet Game/PetitPlanet.exe"),
                        Path("../games/PetitPlanet Game/PetitPlanet.exe"),
                    ):
                        game_exe = (candidate.parent / rel).resolve()
                        if game_exe.is_file():
                            return game_exe
                    return candidate.resolve()
            if candidate.is_dir():
                for rel in (
                    Path("PetitPlanet.exe"),
                    Path("games/PetitPlanet Game/PetitPlanet.exe"),
                    Path("launcher.exe"),
                ):
                    p = (candidate / rel).resolve()
                    if p.is_file():
                        return p
            return None

        if configured_path and configured_path.strip():
            raw_path = Path(os.path.expandvars(configured_path.strip().strip('"'))).expanduser()
            found = _prefer_game_exe(raw_path)
            if found is not None:
                return found

        if os.name == "nt":
            try:
                import winreg

                for subkey, value_name in (
                    (r"Software\miHoYo\HYP\1_1\hyg_cn", "GameInstallPath"),
                    (r"Software\miHoYo\HYP\1_1", "InstallPath"),
                    (r"Software\PetitPlanet Launcher", ""),
                ):
                    try:
                        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, subkey) as key:
                            raw = winreg.QueryValueEx(key, value_name)[0]
                            if not raw:
                                continue
                            folder = Path(str(raw))
                            for base in (folder, *folder.parents[:2]):
                                found = _prefer_game_exe(base)
                                if found is not None:
                                    return found
                    except OSError:
                        pass
            except Exception:
                pass

            config_path = Path(os.environ.get("LOCALAPPDATA", "")) / "PetitPlanet Launcher" / "config.ini"
            if config_path.is_file():
                import configparser

                cfg = configparser.ConfigParser(interpolation=None)
                try:
                    cfg.read(config_path, encoding="utf-8-sig")
                    game_dir = cfg.get("Download", "gameDir", fallback="").strip().strip('"')
                    if game_dir:
                        found = _prefer_game_exe(Path(game_dir))
                        if found is not None:
                            return found
                except Exception:
                    pass

        for candidate_dir in (
            root.parent / "miHoYo Launcher",
            root.parent / "PetitPlanet Game",
        ):
            found = _prefer_game_exe(candidate_dir)
            if found is not None:
                return found
        return None

    def _ensure_game_window_for_start_game(
        self,
        root: Path,
        interface: dict[str, Any],
        ctrl: dict[str, Any],
        start_item: dict[str, Any],
        *,
        instance_id: str = "cli",
        deadline: float | None,
        stop_flag: threading.Event,
        emit: EventCallback,
    ) -> bool:
        """Ensure the game window is running on the host before submitting MaaPetit_StartGame.

        Prefers the host's loopback-only whitelisted ``POST /api/maa/start-game`` endpoint
        (running elevated inside MaaPetit.exe without UAC prompts), falling back to local
        launch on older host builds that return HTTP 404.
        """
        if ctrl.get("type") != "Win32":
            return False
        existing = self.discover_windows(interface, controller_name=ctrl["name"]).get("windows", [])
        if existing:
            return False

        opts = start_item.get("options") or {}
        prog_opt = opts.get("StartGameProgram")
        configured_path = ""
        if isinstance(prog_opt, dict):
            configured_path = str(prog_opt.get("path") or "")
        elif isinstance(prog_opt, str):
            configured_path = prog_opt

        timeout_opt = opts.get("StartGameTimeout")
        launch_timeout = 300.0
        if isinstance(timeout_opt, dict) and timeout_opt.get("seconds"):
            try:
                launch_timeout = max(30.0, min(900.0, float(timeout_opt["seconds"])))
            except (TypeError, ValueError):
                pass

        if self._is_local_loopback():
            # 1) Prefer official v0.2.6-beta.7+ POST /api/maa/instances/:id/prepare {kind: "startGame"}.
            encoded_id = urllib.parse.quote(instance_id, safe="")
            try:
                prep_resp = self._request(
                    "POST",
                    f"/api/maa/instances/{encoded_id}/prepare",
                    {"kind": "startGame", "timeout": int(launch_timeout), "run": f"cli-{int(time.time())}"},
                    timeout=max(self.request_timeout, launch_timeout + 30.0),
                )
                if isinstance(prep_resp, int) and prep_resp == 0:
                    emit({"event": "start_game_host_completed", "exit_code": 0, "via": "prepare"})
                    return True
                if isinstance(prep_resp, dict) and prep_resp.get("ok"):
                    emit({"event": "start_game_host_completed", "exit_code": prep_resp.get("exit_code", 0), "via": "prepare"})
                    return True
                if isinstance(prep_resp, str) and "<html" in prep_resp.lower():
                    pass  # SPA fallback on pre-beta.7 hosts -> try custom endpoint next
            except CliError as exc:
                if exc.code == "host_http_error" and any(c in str(exc) for c in ("HTTP 401", "HTTP 404", "HTTP 405")):
                    pass
                else:
                    raise

            # 2) Try custom fork endpoint POST /api/maa/start-game.
            emit({"event": "start_game_host_pretask", "url": f"{self.base_url}/api/maa/start-game"})
            try:
                resp = self._request(
                    "POST",
                    "/api/maa/start-game",
                    {"instance_id": instance_id, "timeout_s": int(launch_timeout)},
                    timeout=max(self.request_timeout, launch_timeout + 30.0),
                )
                if isinstance(resp, dict) and resp.get("ok"):
                    emit({"event": "start_game_host_completed", "exit_code": resp.get("exit_code", 0), "via": "start-game"})
                    return True
                # Official pre-beta.7 Axum SPA fallback returns HTTP 200 HTML for unknown /api routes.
                if isinstance(resp, str) and "<html" in resp.lower():
                    pass
                else:
                    err_detail = resp.get("error") if isinstance(resp, dict) else resp
                    raise CliError(
                        f"宿主启动游戏 pretask 失败（exit_code={resp.get('exit_code') if isinstance(resp, dict) else '?'}）：{err_detail or '请检查 logs/startup 日志'}",
                        code="start_game_failed",
                    )
            except CliError as exc:
                # Older MaaPetit.exe builds without /api/maa/start-game return 404; fall back to local launch.
                if exc.code == "host_http_error" and any(c in str(exc) for c in ("HTTP 401", "HTTP 404", "HTTP 405")):
                    pass
                else:
                    raise

        exe = self._resolve_start_game_executable(root, configured_path)
        if exe is None:
            raise CliError(
                "未找到《星布谷地》游戏程序（PetitPlanet.exe）或米哈游启动器（launcher.exe），"
                "请通过 StartGameProgram.path 指定路径。",
                code="game_executable_not_found",
            )

        emit({"event": "start_game_launching", "executable": str(exe)})
        launch_cmd = [str(exe)]
        if exe.name.lower() in ("launcher.exe", "hyp.exe"):
            launch_cmd.append("--game=hyg_cn")

        popen_kwargs: dict[str, Any] = {
            "cwd": str(exe.parent),
            "stdin": subprocess.DEVNULL,
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.DEVNULL,
        }
        proc: subprocess.Popen[Any] | None = None
        if os.name == "nt":
            base_flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
            breakaway = getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0x01000000)

            def _launch_via_shell_or_launcher() -> None:
                nonlocal proc
                try:
                    if len(launch_cmd) > 1:
                        os.startfile(str(exe), arguments=" ".join(launch_cmd[1:]))  # type: ignore[attr-defined]
                    else:
                        os.startfile(str(exe))  # type: ignore[attr-defined]
                    return
                except OSError as sh_exc:
                    # Sandboxed/non-interactive sessions cannot display UAC for PetitPlanet.exe (WinError 50).
                    # Fall back to asInvoker miHoYo launcher.exe if available, then keep waiting for the game window.
                    launcher_cand: Path | None = None
                    for parent in exe.parents[:3]:
                        cand = parent / "launcher.exe"
                        if cand.is_file() and cand.resolve() != exe.resolve():
                            launcher_cand = cand.resolve()
                            break
                    if launcher_cand is not None:
                        emit({"event": "start_game_launcher_fallback", "executable": str(launcher_cand), "reason": str(sh_exc)})
                        try:
                            proc = subprocess.Popen(
                                [str(launcher_cand), "--game=hyg_cn"],
                                cwd=str(launcher_cand.parent),
                                creationflags=base_flags,
                                stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL,
                            )
                            return
                        except OSError:
                            pass
                    raise CliError(
                        f"无法直接拉起需管理员提权的 {exe.name}（{sh_exc}）。请从桌面手动启动游戏或在普通终端运行。",
                        code="launch_failed",
                    ) from sh_exc

            try:
                proc = subprocess.Popen(launch_cmd, creationflags=base_flags | breakaway, **popen_kwargs)
            except OSError as exc:
                winerr = getattr(exc, "winerror", None)
                if winerr == 5:
                    try:
                        proc = subprocess.Popen(launch_cmd, creationflags=base_flags, **popen_kwargs)
                    except OSError as exc2:
                        if getattr(exc2, "winerror", None) == 740:
                            _launch_via_shell_or_launcher()
                        else:
                            raise CliError(f"failed to launch {exe}: {exc2}", code="launch_failed") from exc2
                elif winerr == 740:
                    _launch_via_shell_or_launcher()
                else:
                    raise CliError(f"failed to launch {exe}: {exc}", code="launch_failed") from exc
        else:
            proc = subprocess.Popen(launch_cmd, start_new_session=True, **popen_kwargs)
        if proc is not None:
            setattr(proc, "_child_created", False)

        wait_until = time.monotonic() + launch_timeout
        if deadline is not None:
            wait_until = min(wait_until, deadline)
        while time.monotonic() < wait_until:
            if stop_flag.is_set():
                raise CliError("cancelled while waiting for game window", code="cancelled")
            found = self.discover_windows(interface, controller_name=ctrl["name"]).get("windows", [])
            if found:
                emit({"event": "start_game_window_ready", "handle": found[0].get("handle")})
                time.sleep(2.0)
                return True
            time.sleep(1.0)
        raise CliError(
            f"已启动 {exe.name}，但在 {int(launch_timeout)}s 内未检测到《星布谷地》游戏窗口。",
            code="window_not_found",
        )

    def _ensure_fork_customizations_synced(self, root: Path, plan_tasks: list[dict[str, Any]], emit: EventCallback) -> None:
        """Auto-sync fork custom actions if an upstream MaaPetit-App update overwrote them."""
        if not self._is_local_loopback():
            return
        needs_portable = any(
            str(t.get("name") or "") in ("portable_appliance_deploy", "portable_appliance_stow")
            for t in plan_tasks
        )
        if not needs_portable:
            return
        app_exe = self._resolve_host_app_executable(root)
        if app_exe is None:
            return
        app_dir = app_exe.parent
        marker = app_dir / "python" / "Lib" / "site-packages" / "maapetit" / "agent" / "action" / "portable_appliance.py"
        if marker.is_file():
            return
        sync_script = root / "scripts" / "sync_to_app.py"
        if not sync_script.is_file():
            return
        try:
            import importlib.util

            spec = importlib.util.spec_from_file_location("maapetit_auto_sync", sync_script)
            if spec and spec.loader:
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                res = mod.sync_to_app(root, app_dir, pin_local=True)
                emit({"event": "host_auto_synced", "app_dir": str(app_dir), "copied_count": res.get("copied_count", 0)})
        except Exception as exc:
            emit({"event": "host_auto_sync_warning", "error": str(exc)})

    def run_plan(
        self,
        root: Path,
        interface: dict[str, Any],
        plan: dict[str, Any],
        *,
        instance_id: str | None = None,
        window_selector: str | int | None = None,
        timeout: float | None = None,
        stop_event: threading.Event | None = None,
        on_event: EventCallback | None = None,
        wait: bool = True,
        replace_running: bool = True,
        auto_start_game: bool = False,
    ) -> dict[str, Any]:
        stop_flag = stop_event or threading.Event()
        emit = on_event or (lambda _ev: None)
        started_monotonic = time.monotonic()
        deadline = (started_monotonic + timeout) if timeout and timeout > 0 else None

        ctrl = _controller_def(interface, plan.get("controller"))
        hwnd_val = _parse_window_selector(window_selector)

        # Auto-launch local MaaPetit desktop host if offline so callers don't fall back to un-elevated local mode.
        self.ensure_host_running(root, stop_flag=stop_flag, emit=emit)

        # Bind to an existing desktop UI instance by default so elevated F11 & UI Stop control CLI tasks directly.
        resolved_instance_id = self.resolve_default_instance_id(instance_id)
        instance_id = resolved_instance_id
        encoded_id = urllib.parse.quote(instance_id, safe="")

        plan_tasks = list(plan.get("tasks") or [])
        self._ensure_fork_customizations_synced(root, plan_tasks, emit)

        # If the plan only asks to close the game and no game window is currently running, succeed cleanly.
        if (
            ctrl.get("type") == "Win32"
            and plan_tasks
            and all(t.get("name") == "close_game" for t in plan_tasks)
            and not self.discover_windows(interface, controller_name=ctrl["name"]).get("windows", [])
        ):
            elapsed = round(time.monotonic() - started_monotonic, 3)
            emit({"event": "plan_finished", "status": "completed", "elapsed_s": elapsed})
            return {
                "ok": True,
                "status": "completed",
                "summary": f"completed: {len(plan_tasks)}/{len(plan_tasks)} tasks in {elapsed}s (close_game: already closed)",
                "backend": "host",
                "host": self.base_url,
                "instance_id": instance_id,
                "task_ids": [],
                "elapsed_s": elapsed,
                "plan_sha256": plan.get("plan_sha256"),
                "tasks_total": len(plan_tasks),
                "tasks_completed": len(plan_tasks),
                "results": [
                    {
                        "name": t["name"],
                        "entry": t.get("entry"),
                        "status": "succeeded",
                        "note": "game window not running",
                    }
                    for t in plan_tasks
                ],
            }

        # Launch game process on demand when start_game pretask is present OR --auto-start-game is enabled.
        launched_new_window = False
        has_start_game = False
        for item in plan_tasks:
            if item.get("is_pretask") and item.get("entry") == "MaaPetit_StartGame":
                has_start_game = True
                launched_new_window = self._ensure_game_window_for_start_game(
                    root,
                    interface,
                    ctrl,
                    item,
                    instance_id=instance_id,
                    deadline=deadline,
                    stop_flag=stop_flag,
                    emit=emit,
                )
                break
        if auto_start_game and not has_start_game and ctrl.get("type") == "Win32":
            launched_new_window = self._ensure_game_window_for_start_game(
                root,
                interface,
                ctrl,
                {"options": {}},
                instance_id=instance_id,
                deadline=deadline,
                stop_flag=stop_flag,
                emit=emit,
            )

        state = self._request("GET", "/api/maa/state") or {}
        inst_state = (state.get("instances") or {}).get(instance_id) or {}

        # Auto-stop any lingering/focus-paused task on the target instance before submitting a new plan.
        if inst_state.get("is_running") and replace_running:
            emit({"event": "replacing_running_task", "instance_id": instance_id})
            try:
                self.stop(instance_id)
            except Exception:
                pass
            stop_deadline = time.monotonic() + 5.0
            while time.monotonic() < stop_deadline and not stop_flag.is_set():
                st_chk = self._request("GET", "/api/maa/state") or {}
                inst_chk = (st_chk.get("instances") or {}).get(instance_id) or {}
                if not inst_chk.get("is_running"):
                    state = st_chk
                    inst_state = inst_chk
                    break
                time.sleep(0.08)

        # Reconnect when not connected OR when a fresh game window was just launched (or handle changed).
        need_connect = (not inst_state.get("connected")) or launched_new_window
        if not need_connect and ctrl.get("type") == "Win32":
            cur_hwnd = (inst_state.get("controller") or {}).get("handle")
            cached_wins = state.get("cached_win32_windows") or []
            cached_hwnds = {int(w["handle"]) for w in cached_wins if isinstance(w, dict) and "handle" in w}
            if cur_hwnd is not None and int(cur_hwnd) not in cached_hwnds:
                found_now = self.discover_windows(interface, controller_name=ctrl["name"]).get("windows", [])
                live_hwnds = {int(w["handle"]) for w in found_now if "handle" in w}
                if live_hwnds and int(cur_hwnd) not in live_hwnds:
                    need_connect = True

        if need_connect:
            ctrl_payload = self._build_controller_payload(interface, ctrl, hwnd_val)
            self._request("POST", f"/api/maa/instances/{encoded_id}/connect", ctrl_payload)
        did_load_resource = False
        if not inst_state.get("resource_loaded"):
            res_paths = ["./resource"]
            self._request("POST", f"/api/maa/instances/{encoded_id}/resource/load", {"paths": res_paths})
            did_load_resource = True

        if need_connect or did_load_resource:
            ready_deadline = time.monotonic() + 10.0
            while time.monotonic() < ready_deadline and not stop_flag.is_set():
                st_now = self._request("GET", "/api/maa/state") or {}
                inst_now = (st_now.get("instances") or {}).get(instance_id) or {}
                if inst_now.get("connected") and inst_now.get("resource_loaded"):
                    break
                time.sleep(0.05)

        tasks_payload: list[dict[str, Any]] = []
        selected_id_map: dict[str, dict[str, Any]] = {}
        for idx, item in enumerate(plan_tasks):
            if not item.get("entry"):
                continue
            sel_id = f"cli-{idx}-{item['name']}"
            selected_id_map[sel_id] = item
            tasks_payload.append({
                "entry": item["entry"],
                "pipeline_override": json.dumps(item.get("pipeline_override_list") or [], ensure_ascii=False),
                "selected_task_id": sel_id,
                "task_name": item["name"],
            })

        if not tasks_payload:
            raise CliError("no MaaFramework tasks to submit to remote host", code="empty_plan")

        agent_def = interface.get("agent")
        agent_configs = None
        if isinstance(agent_def, dict) and agent_def.get("child_exec"):
            agent_configs = [{
                "child_exec": agent_def["child_exec"],
                "child_args": agent_def.get("child_args"),
            }]

        start_body = {
            "tasks": tasks_payload,
            "agent_configs": agent_configs,
            "reset_state": True,
            "controller_info": {"name": ctrl["name"], "type": ctrl.get("type")},
        }
        emit({"event": "plan_started", "backend": "host", "instance_id": instance_id, "tasks_total": len(tasks_payload)})

        def _yield_other_running_instances() -> bool:
            """Stop other running instances (e.g. resident maapetit-exploration) right before tasks/start."""
            if not replace_running:
                return False
            try:
                st_cur = self._request("GET", "/api/maa/state", timeout=2.0) or {}
                insts_cur = st_cur.get("instances") if isinstance(st_cur, dict) else {}
                others = [
                    iid for iid, info in (insts_cur or {}).items()
                    if iid != instance_id and isinstance(info, dict) and info.get("is_running")
                ]
                for oid in others:
                    emit({"event": "yielding_other_instance", "instance_id": oid})
                    try:
                        self.stop(oid, verify_wait_s=1.2, escalate_disconnect=True)
                    except Exception:
                        pass
                return bool(others)
            except Exception:
                return False

        _yield_other_running_instances()
        start_resp: dict[str, Any] = {}
        for attempt in range(25):
            try:
                start_resp = self._request("POST", f"/api/maa/instances/{encoded_id}/tasks/start", start_body) or {}
                break
            except CliError as exc:
                err_msg = str(exc)
                if attempt < 24 and not stop_flag.is_set() and "已有任务正在启动或运行" in err_msg and replace_running:
                    _yield_other_running_instances()
                    time.sleep(0.15)
                    continue
                # MaaPetit host's resource/load is asynchronous; retry briefly while post_bundle finishes.
                if (
                    attempt < 24
                    and not stop_flag.is_set()
                    and exc.code == "host_http_error"
                    and "Tasker not properly initialized" in str(exc)
                ):
                    time.sleep(0.10)
                    continue
                raise
        task_ids = start_resp.get("taskIds", [])

        if not wait:
            startup_ms = round((time.monotonic() - started_monotonic) * 1000.0, 1)
            emit({
                "event": "plan_submitted",
                "backend": "host",
                "instance_id": instance_id,
                "task_ids": task_ids,
                "startup_ms": startup_ms,
            })
            return {
                "ok": True,
                "status": "running",
                "submitted": True,
                "summary": f"submitted {len(tasks_payload)} task(s) to host in {startup_ms}ms ({', '.join(item['name'] for item in selected_id_map.values())})",
                "backend": "host",
                "host": self.base_url,
                "instance_id": instance_id,
                "task_ids": task_ids,
                "startup_ms": startup_ms,
                "plan_sha256": plan.get("plan_sha256"),
                "tasks_total": len(tasks_payload),
                "results": [
                    {
                        "name": item["name"],
                        "entry": item["entry"],
                        "selected_task_id": sel_id,
                        "status": "running",
                    }
                    for sel_id, item in selected_id_map.items()
                ],
            }

        timed_out = False
        cancelled = False
        final_inst: dict[str, Any] = {}
        while True:
            if stop_flag.is_set():
                cancelled = True
                emit({"event": "stop_requested", "reason": "cancelled"})
                try:
                    self.stop(instance_id)
                except Exception:
                    pass
                break
            if deadline and time.monotonic() >= deadline:
                timed_out = True
                emit({"event": "stop_requested", "reason": "timed_out"})
                try:
                    self.stop(instance_id)
                except Exception:
                    pass
                break

            poll_state = self._request("GET", "/api/maa/state") or {}
            final_inst = (poll_state.get("instances") or {}).get(instance_id) or {}
            run_state = final_inst.get("task_run_state") or {}
            overall_raw = run_state.get("overall_status")
            if not final_inst.get("is_running") and overall_raw in ("Succeeded", "Failed"):
                break
            time.sleep(0.5)

        statuses = (final_inst.get("task_run_state") or {}).get("statuses") or {}
        results = [
            {
                "name": item["name"],
                "entry": item["entry"],
                "selected_task_id": sel_id,
                "status": statuses.get(sel_id, "cancelled" if cancelled else ("timed_out" if timed_out else "unknown")),
            }
            for sel_id, item in selected_id_map.items()
        ]
        if cancelled:
            overall = "cancelled"
        elif timed_out:
            overall = "timed_out"
        elif (final_inst.get("task_run_state") or {}).get("overall_status") == "Succeeded":
            overall = "completed"
        else:
            overall = "failed"

        total_elapsed = round(time.monotonic() - started_monotonic, 3)
        completed_count = sum(1 for r in results if r["status"] == "succeeded")
        emit({"event": "plan_finished", "status": overall, "elapsed_s": total_elapsed})
        return {
            "ok": overall == "completed",
            "status": overall,
            "summary": format_run_summary(
                status=overall,
                tasks_completed=completed_count,
                tasks_total=len(tasks_payload),
                elapsed_s=total_elapsed,
                task_names=[item["name"] for item in selected_id_map.values()],
            ),
            "backend": "host",
            "host": self.base_url,
            "instance_id": instance_id,
            "task_ids": task_ids,
            "elapsed_s": total_elapsed,
            "plan_sha256": plan.get("plan_sha256"),
            "tasks_total": len(tasks_payload),
            "tasks_completed": completed_count,
            "results": results,
        }
