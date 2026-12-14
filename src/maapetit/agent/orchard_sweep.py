"""巡收只续跑同一游戏日、账号和地图上的拾取。挥斧次数始终由独立的当日记录限制。"""
from __future__ import annotations

from dataclasses import asdict, dataclass, replace
import hashlib
import json
import math
from pathlib import Path
from statistics import median

from .file_io import read_json, write_json
from .orchard import OrchardError, Point, Tree
from .orchard_harvest import Attempt, HarvestLog


@dataclass(frozen=True)
class TreeResult:
    x: int
    y: int
    side: int
    status: str
    spent: int | None
    wood: int
    checked: bool = False

    @property
    def pending(self) -> bool:
        return not self.checked and self.spent is not None and self.spent > self.wood


def _key(tree: Tree) -> tuple[int, int]:
    return round(tree.center.x), round(tree.center.y)


class AimCalibration:
    """按树干相对角色的方向拟合纵向站位偏差。仅保留少量独立的成功观测。"""

    def __init__(self, folder: Path, account: str, version: str, heading: int):
        tag = hashlib.sha256(f"{account}|{version}|{heading}".encode()).hexdigest()[:20]
        self.file = folder / f"aim-{tag}.json"
        self.samples: dict[str, tuple[int, float]] = {}
        saved = read_json(self.file, {})
        if isinstance(saved, dict):
            for key, pair in list(saved.items())[-64:]:
                if not isinstance(pair, list) or len(pair) != 2:
                    continue
                side, dy = pair
                if (type(side) is int and side in (-1, 1) and isinstance(dy, (int, float))
                        and not isinstance(dy, bool) and abs(dy) <= 7):
                    self.samples[str(key)] = side, float(dy)

    def observe(self, attempt: Attempt) -> None:
        tree = attempt.tree
        dx = tree.side * (tree.center.x - attempt.at.x)
        dy = attempt.at.y - tree.foot().y
        if attempt.status != "verified" or not 6 <= dx <= 17 or not math.isfinite(dy) or abs(dy) > 7:
            return
        key = f"{round(tree.center.x)},{round(tree.center.y)}"
        self.samples.pop(key, None)
        self.samples[key] = tree.side, round(dy, 2)
        if len(self.samples) > 64:
            del self.samples[next(iter(self.samples))]

    def offset(self, side: int) -> float | None:
        values = [dy for sign, dy in self.samples.values() if sign == side][-16:]
        if len(values) < 4:
            return None
        mid = median(values)
        if median(abs(v - mid) for v in values) > 3:
            return None
        return min(3., max(-3., mid))

    def save(self) -> None:
        if self.samples:
            write_json(self.file, self.samples)


class SweepJournal:
    """木材到账、未确认命中、待折返分别保存。原地中断也不授权再次挥斧。"""

    def __init__(self, folder: Path, account: str, day: str, version: str):
        self.day, self.version = day, version
        token = hashlib.sha256(f"{account}|{version}".encode()).hexdigest()[:20]
        self.file = folder / f"sweep-{token}.json"
        self.records: dict[tuple[int, int], TreeResult] = {}
        self.blocked: set[tuple[int, int]] = set()
        if self.file.exists():
            try:
                state = json.loads(self.file.read_text(encoding="utf8"))
                if state["day"] == day and state["map"] == version:
                    for row in state["records"]:
                        result = TreeResult(**row)
                        if (result.side not in (-1, 1) or type(result.x) is not int or type(result.y) is not int
                                or result.spent not in (1, 2, 3, None) or type(result.wood) is not int
                                or result.wood < 0 or type(result.checked) is not bool
                                or result.status not in ("partial", "verified", "unconfirmed", "no_receipt")):
                            raise ValueError("树位记录无效")
                        self.records[(result.x, result.y)] = result
            except (KeyError, TypeError, ValueError) as error:
                raise OrchardError("巡收记录无法读取，已停止") from error

    def sync(self, book: HarvestLog) -> None:
        for attempt in book.attempts:
            if not attempt.reserved:
                continue
            key = _key(attempt.tree)
            prev = self.records.get(key)
            self.records[key] = TreeResult(*key, attempt.tree.side, attempt.status, attempt.observed_cost,
                                           attempt.direct.total() + attempt.recovered.total(),
                                           bool(prev and prev.checked))
        write_json(self.file, {"day": self.day, "map": self.version,
                               "records": [asdict(item) for item in self.records.values()]})

    def checked(self, tree: Tree) -> None:
        key = _key(tree)
        if key in self.records:
            self.records[key] = replace(self.records[key], checked=True)

    def defer(self, tree: Tree) -> None:
        self.blocked.add(_key(tree))

    def returns(self, trees: list[Tree], remaining: dict[str, Point]) -> list[Tree]:
        """复用本次选择的坐标和路障。任意旧记录都不能引入本轮未选中的目标。"""
        selected = {_key(t): t for t in trees if t.name not in remaining}
        result = []
        for key, row in reversed(self.records.items()):
            if row.pending and key in selected and key not in self.blocked:
                t = selected[key]
                result.append(Tree(t.name, t.center, row.side, t.spacing))
        return result
