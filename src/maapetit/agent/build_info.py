"""Which build of the agent is running, for the first line of a task's log.

Tester packages all carry the release version they were cut from (`interface.json`), so the packaging step
also writes `build_info.json` next to this module: a test build tag, the source commit and the build time.
A package or source checkout without that file reports the version only.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

BUILD_INFO_FILE = Path(__file__).with_name("build_info.json")


def read_build_info(path: Path = BUILD_INFO_FILE) -> dict[str, str]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {str(k): str(v)[:64] for k, v in data.items() if isinstance(v, (str, int, float))}


def build_label(path: Path = BUILD_INFO_FILE) -> str:
    """E.g. `版本 0.2.6-beta.1，测试包 tree-chopping-20261211d（提交 1a2b3c4，构建于 2026-12-11 22:10）`."""
    version = os.environ.get("PI_MAAPETIT_APP_VERSION", "").strip()[:32] or "未知"
    info = read_build_info(path)
    tag = info.get("tag", "")
    if not tag:
        return f"版本 {version}（未标记测试包）"
    extra = "，".join(
        part for part in (
            f"提交 {info['commit']}" if info.get("commit") else "",
            f"构建于 {info['built']}" if info.get("built") else "",
        ) if part
    )
    return f"版本 {version}，测试包 {tag}" + (f"（{extra}）" if extra else "")
