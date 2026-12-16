"""Clear the independent cast-aim calibration caches.

The normal coastal/pond fishing tasks do not calibrate automatically.  This
task is the single explicit way to remove both the coastal and pond caches so
the player can manually add and run the matching experimental calibration task
again.
"""
from __future__ import annotations

from pathlib import Path

from maa.custom_action import CustomAction

from maapetit.agent.cast_aim_calibration import cast_aim_cache_used_in_process
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.registration import agent_action
from maapetit.agent.runtime_paths import data_directory
from maapetit.paths import app_root


def cast_aim_cache_directory() -> Path:
    return data_directory(app_root()) / "config" / "cast_aim_v2"


def clear_cast_aim_cache_files() -> tuple[list[Path], list[Path]]:
    """Delete every new-entry calibration file (global and local).

    Returns ``(removed, failed)``.  The legacy ``flick_calibration`` directory
    is intentionally untouched.
    """
    root = cast_aim_cache_directory()
    if not root.is_dir():
        return [], []
    removed: list[Path] = []
    failed: list[Path] = []
    for path in sorted(root.glob("*.json")):
        if not path.is_file():
            continue
        try:
            path.unlink()
        except OSError:
            failed.append(path)
        else:
            removed.append(path)
    return removed, failed


@agent_action("maapetit.clear_cast_aim_cache")
class ClearCastAimCacheAction(CustomAction):
    """Remove coastal and pond cast-aim caches for manual recalibration."""

    def run(self, context, argv):
        runtime = Runtime(context)
        # Tasks in one queue share this agent process.  If calibration or
        # independent fishing already ran before this clear task, deleting
        # the cache here would remove the calibration this very run depends
        # on.  The clear task must run first (or alone).
        if cast_aim_cache_used_in_process():
            runtime.log(
                "本局已运行抛竿标定或独立标定钓鱼，已跳过清空标定缓存，"
                "避免删除本局刚生成或正在使用的标定；请将清空任务放在"
                "标定/钓鱼之前，或单独运行清空任务。"
            )
            return False
        removed, failed = clear_cast_aim_cache_files()
        if failed:
            runtime.log(
                f"清空抛竿标定缓存失败：未删除 {len(failed)} 个文件。",
                detail=True,
            )
            return False
        if removed:
            runtime.log(
                f"已清空抛竿标定缓存：共删除 {len(removed)} 个文件。",
                detail=True,
            )
        else:
            runtime.log("未找到抛竿标定缓存，无需清空。", detail=True)
        return True
