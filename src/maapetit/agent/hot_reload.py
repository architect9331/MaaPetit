"""开发者模式热更新：agent 运行期间轮询"刷新标记"，触发即优雅收尾、由周期调度重启加载新代码。

双入口：
1. GUI 开发者模式任务「热更新重启（开发者）」（`MaaPetit_DevReload` → `maapetit.dev_reload`）
   写入 `app_root()/code_reload.marker`；
2. Windows 单实例启动器（`scripts/single-instance-launcher/launcher.cs`，可选部署）在程序已运行
   时双击 exe 也会写入同一标记并激活窗口，实现"双击更新"且不产生多开实例。

长时任务循环（海岸巡逻等）内轮询 `manual_reload_requested()`（建议每 4s）：发现标记即消费并
优雅收尾当前局（记录"代码热更新"），周期调度器（30s 轮询）自动重启任务 → 新 agent 进程
加载新代码，全程无需手动重启。
"""
from __future__ import annotations

import time
from pathlib import Path

import maapetit
from maapetit.paths import app_root

_PROCESS_START_NS = time.time_ns()  # 模块导入时刻 ≈ agent 进程启动时刻

_MARKER_NAME = "code_reload.marker"


def _marker_file() -> Path:
    return Path(app_root()) / _MARKER_NAME


def request_reload() -> None:
    """写入手动刷新标记（供开发者任务 / 单实例启动器调用）。"""
    try:
        _marker_file().write_text("reload\n", encoding="utf-8")
    except OSError:
        pass


def manual_reload_requested() -> bool:
    """刷新标记比 agent 进程启动时间新则消费并返回 True。"""
    m = _marker_file()
    try:
        st = m.stat()
    except OSError:
        return False
    if st.st_mtime_ns <= _PROCESS_START_NS:
        return False
    try:
        m.unlink()
    except OSError:
        pass
    return True
