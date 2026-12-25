"""Ultra-fast standalone emergency stop for MaaPetit HTTP host (~150ms, no AI needed).

Stops EVERY running instance on the host using v0.2.6-beta.7+ `active_run.id`,
verifies `is_running == False`, and escalates to `/disconnect` if an instance
refuses to stop so keyboard/mouse control is always returned immediately.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


def _load_token(root: Path, base_url: str) -> str | None:
    env_tok = os.environ.get("MAAPETIT_HOST_TOKEN", "").strip()
    if env_tok:
        return env_tok
    tok_path = root / "config" / "cli-host-token.json"
    if not tok_path.is_file():
        return None
    try:
        data = json.loads(tok_path.read_text(encoding="utf-8-sig"))
        if isinstance(data, dict):
            tok = data.get(base_url.rstrip("/")) or data.get("default")
            if isinstance(tok, str) and tok.strip():
                return tok.strip()
    except Exception:
        pass
    return None


def _req(opener, base_url: str, token: str | None, method: str, path: str, body=None, timeout: float = 2.0):
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{base_url}{path}", data=data, headers=headers, method=method)
    with opener.open(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace").strip()
        if not raw:
            return None
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return raw


def emergency_stop(base_url: str = "http://127.0.0.1:12701", *, root: Path | None = None) -> dict:
    t0 = time.monotonic()
    base_url = base_url.rstrip("/")
    repo_root = root or Path(__file__).resolve().parents[1]
    token = _load_token(repo_root, base_url)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    try:
        state = _req(opener, base_url, token, "GET", "/api/maa/state", timeout=2.0) or {}
    except Exception as exc:
        return {"ok": False, "error": f"cannot reach host {base_url}: {exc}", "elapsed_ms": round((time.monotonic() - t0) * 1000, 1)}

    instances = state.get("instances") if isinstance(state, dict) else {}
    running: list[tuple[str, str | None]] = []
    if isinstance(instances, dict):
        for inst_id, info in instances.items():
            if not isinstance(info, dict):
                continue
            active_run = info.get("active_run")
            run_id = str(active_run.get("id")).strip() if isinstance(active_run, dict) and active_run.get("id") else None
            if info.get("is_running") or run_id:
                running.append((inst_id, run_id))

    stopped: list[str] = []
    escalated: list[str] = []
    errors: dict[str, str] = {}

    for inst_id, run_id in running:
        enc = urllib.parse.quote(inst_id, safe="")
        try:
            if run_id:
                _req(opener, base_url, token, "POST", f"/api/maa/instances/{enc}/tasks/stop", {"run_id": run_id, "reason": "user"})
            else:
                try:
                    _req(opener, base_url, token, "POST", f"/api/maa/instances/{enc}/tasks/stop")
                except urllib.error.HTTPError as he:
                    if he.code in (400, 415, 422):
                        _req(opener, base_url, token, "POST", f"/api/maa/instances/{enc}/tasks/stop", {"run_id": "", "reason": "user"})
                    else:
                        raise
            stopped.append(inst_id)
        except Exception as exc:
            errors[inst_id] = str(exc)

    # Verify stop took effect within 1.2s; escalate to /disconnect if still running to release mouse/keyboard immediately.
    if running:
        deadline = time.monotonic() + 1.2
        still_running: list[str] = []
        while time.monotonic() < deadline:
            time.sleep(0.10)
            try:
                st2 = _req(opener, base_url, token, "GET", "/api/maa/state", timeout=1.5) or {}
                insts2 = st2.get("instances") if isinstance(st2, dict) else {}
                still_running = [
                    iid for iid, _ in running
                    if isinstance(insts2.get(iid), dict) and insts2[iid].get("is_running")
                ]
                if not still_running:
                    break
            except Exception:
                break
        for inst_id in still_running:
            enc = urllib.parse.quote(inst_id, safe="")
            try:
                _req(opener, base_url, token, "POST", f"/api/maa/instances/{enc}/disconnect", timeout=2.0)
                escalated.append(inst_id)
            except Exception as exc:
                errors[f"{inst_id}:disconnect"] = str(exc)

    return {
        "ok": not errors,
        "host": base_url,
        "stopped": stopped,
        "escalated_disconnect": escalated,
        "elapsed_ms": round((time.monotonic() - t0) * 1000, 1),
        **({"errors": errors} if errors else {}),
    }


if __name__ == "__main__":
    host = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("MAAPETIT_CLI_HOST", "http://127.0.0.1:12701")
    result = emergency_stop(host)
    print(json.dumps(result, ensure_ascii=False))
    raise SystemExit(0 if result.get("ok") else 1)
