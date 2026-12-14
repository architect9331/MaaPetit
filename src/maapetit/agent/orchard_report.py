"""本机林区 A/B 对照记录。两种节奏使用相同的计时和木材归属口径。"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from html import escape
import os
from pathlib import Path
from statistics import median
from uuid import uuid4

from .file_io import read_json, write_json
from .orchard_harvest import HarvestLog


@dataclass
class RunTiming:
    start: float
    date: str = field(default_factory=lambda: datetime.now().astimezone().isoformat(timespec="seconds"))
    map_reads: int = 0
    swing_at: dict[str, float] = field(default_factory=dict)
    early_moves: int = 0
    fallbacks: int = 0
    look_moves: int = 0
    short_holds: int = 0
    canopy_checks: int = 0
    landing_waits: int = 0
    return_checks: int = 0
    return_wood: int = 0
    return_blocked: int = 0
    aim_adjustments: int = 0

    def summary(self, book: HarvestLog, goal: int, end: float, finished: bool) -> dict[str, object]:
        elapsed = max(0., end - self.start)
        count = len(book.confirmed)
        attempts = book.attempts
        intervals = [
            self.swing_at[b.tree.name] - self.swing_at[a.tree.name]
            for a, b in zip(attempts, attempts[1:])
            if a.confirmed and b.confirmed and a.tree.name in self.swing_at and b.tree.name in self.swing_at
        ]
        return {
            "started": self.date, "completed": finished and count == goal, "goal": goal,
            "confirmed_count": count, "attempted": len(attempts), "elapsed_s": round(elapsed, 3),
            "seconds_per_confirmed": round(elapsed / count, 2) if count else None,
            "median_swing_gap_s": round(median(intervals), 2) if intervals else None,
            "swing_gaps": len(intervals),
            "swing_at_s": {k: round(v - self.start, 3) for k, v in self.swing_at.items()},
            "attributed_wood": book.attributed.total(),
            "recovered_wood": sum(a.recovered.total() for a in attempts if a.confirmed),
            "map_reads": self.map_reads, "early_moves": self.early_moves, "fallbacks": self.fallbacks,
            "look_moves": self.look_moves, "short_holds": self.short_holds,
            "canopy_checks": self.canopy_checks, "landing_waits": self.landing_waits,
            "return_checks": self.return_checks, "return_wood": self.return_wood,
            "return_blocked": self.return_blocked,
            "aim_adjustments": self.aim_adjustments,
        }


def save_trial(folder: Path, pace: str, run: dict[str, object]) -> None:
    """历史按次保存，最近两次结果单独列出，避免一次失败覆盖所有证据。"""
    write_json(folder / "runs" / f"{datetime.now():%Y%m%d-%H%M%S}-{pace}-{uuid4().hex[:8]}.json", run)
    write_json(folder / f"last_{pace}.json", run)
    rows = []
    names = (("steady", "A · 原地核验"), ("flow", "B · 边走边核验"), ("sweep", "C · 整排巡收"))
    for mode, title in names:
        data = read_json(folder / f"last_{mode}.json", {})
        metrics = data.get("timing") if isinstance(data, dict) else None
        if not isinstance(metrics, dict):
            rows.append(f'<tr><th>{title}</th><td colspan="18">尚无记录</td></tr>')
            continue
        values = [metrics.get("started"), "完成" if metrics.get("completed") else "中断",
                  f"{metrics.get('confirmed_count')} / {metrics.get('goal')}", metrics.get("elapsed_s"),
                  metrics.get("seconds_per_confirmed"), metrics.get("median_swing_gap_s"),
                  metrics.get("attributed_wood"), data.get("total_wood"), metrics.get("recovered_wood"),
                  metrics.get("map_reads"), metrics.get("early_moves"), metrics.get("fallbacks"),
                  metrics.get("look_moves"), metrics.get("short_holds"),
                  metrics.get("canopy_checks"), metrics.get("landing_waits"),
                  metrics.get("return_checks"), metrics.get("return_wood")]
        cells = "".join(f"<td>{escape(str(v)) if v is not None else '—'}</td>" for v in values)
        rows.append(f'<tr><th><a href="last_{mode}.json">{title}</a></th>{cells}</tr>')
    page = """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>林区实测对比</title>
<style>
body{font:15px/1.7 system-ui,sans-serif;background:#f5f7f3;color:#173c34;margin:5%}
main{max-width:1380px;margin:auto}div{overflow:auto}p{max-width:85ch}a{color:#17644e}
table{min-width:100%;text-align:right;background:white;border-collapse:collapse}
td,th{padding:12px 10px;white-space:nowrap;border-bottom:1px solid #dfe9e2}
thead{color:#fff;background:#19473b}th:first-child{text-align:left}
</style><main><small>MAAPETIT　/　自动砍树</small><h1>林区实测对比</h1>
<p>每行展示对应版本最近一次有挥斧或折返记录的任务。点击版本名可查看逐棵记录。中断的任务会保留已确认的收获。</p>
<div><table><thead><tr><th>节奏</th><th>开始时间</th><th>状态</th><th>确认 / 目标</th>
<th>总秒数</th><th>秒 / 确认树位</th><th>起斧间隔中位数（秒）</th><th>关联木材</th><th>全部木材</th>
<th>其中补捡</th><th>读图</th><th>提前走位</th><th>跟踪中止</th><th>移动调镜</th><th>提前松开</th>
<th>遮挡检查</th><th>等待落点</th><th>折返树位</th><th>折返单列木材</th></tr></thead><tbody>"""
    page += "".join(rows) + """</tbody></table></div>
<p>计时从执行开始到任务结束，包含定位、补给和补捡。起斧间隔只比较相邻两棵均有到账记录的树位。当棵补捡已包含在关联木材中。跨树折返的木材单列，仅计入全部木材。</p>
<p>建议使用同一片平地上数量相同、间距相近的未砍树。各版本共用当天的树位记录。优先比较确认数和漏捡情况，再比较速度。</p></main></html>"""
    target = folder / "comparison.html"
    temp = folder / f".comparison-{uuid4().hex}.tmp"
    try:
        temp.write_text(page, encoding="utf8")
        os.replace(temp, target)
    finally:
        temp.unlink(missing_ok=True)
