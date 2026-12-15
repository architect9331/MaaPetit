"""同一账号与游戏日共用树位记录。"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any

from .account_state import account_state_lock, account_state_path, load_account_state
from .daily.clock import server_day_key
from .file_io import write_json
from .orchard import OrchardError, Point, Tree
from .orchard_harvest import HarvestLog
from .orchard_map import update_progress


def orchard_dir() -> Path:
    """默认跟随当前配置目录。便携测试包仍可把地图和记录放在独立的数据目录。"""
    value = os.environ.get("MAAPETIT_ORCHARD_DIR", "").strip()
    return Path(value).resolve() if value else account_state_path().parent / "orchard"


class Ledger:
    """输入前持久化预留次数。每日按当前账号和参考地图坐标合并相邻树位。"""
    def __init__(self, folder: Path):
        self.day = server_day_key()
        self.blocked: set[str] = set()
        self.folder = folder
        self.account = self._account()
        self.file = folder / f"daily-{self.account}.json"

    @staticmethod
    def _account() -> str:
        return hashlib.sha256(str(load_account_state().get("current_uid") or "default").encode()).hexdigest()[:16]

    def _read(self) -> dict[str, Any]:
        if self.day != server_day_key() or self._account() != self.account:
            raise OrchardError("账号或游戏日发生变化，请重新启动任务")
        try:
            if self.file.exists():
                data = json.loads(self.file.read_text(encoding="utf8"))
                if data["day"] == self.day:
                    rows = data["trees"]
                    for key, n in rows.items():
                        x, y = map(int, key.split(","))
                        if key != f"{x},{y}" or type(n) is not int or not 1 <= n <= 3:
                            raise ValueError("无效的树位或次数")
                    for key, (origin, side) in data.get("returns", {}).items():
                        if key not in rows or not isinstance(origin, str) or type(side) is not int or side not in (-1, 0, 1):
                            raise ValueError("无效的待捡记录")
                    for key, (origin, status, wood) in data.get("results", {}).items():
                        if (key not in rows or not isinstance(origin, str) or type(wood) is not int or wood < 0
                                or status not in ("verified", "partial", "unconfirmed", "no_receipt")):
                            raise ValueError("无效的木材记录")
                    return data
        except (AttributeError, KeyError, TypeError, ValueError) as error:
            raise OrchardError("当日树位记录损坏，停止输入以免重复挥斧") from error
        return {"day": self.day, "trees": {}}

    @staticmethod
    def _tree_key(rows: dict[str, int], center: Point) -> str:
        """重扫和补标共用与选树页一致的开区间半径，优先最近的已登记树位。"""
        nearest = f"{round(center.x)},{round(center.y)}"
        radius = 12.
        for key in rows:
            x, y = map(int, key.split(","))
            distance = center.distance(Point(x, y))
            if distance < radius:
                nearest, radius = key, distance
        return nearest

    def sync(self, token: str, book: HarvestLog) -> None:
        """把凭证和待补捡状态与次数放在同一份每日快照中，不按扫描次数生成文件。"""
        if not book.attempts:
            return
        with account_state_lock():
            data = self._read()
            results = data.setdefault("results", {})
            pending = data.setdefault("returns", {})
            for a in book.attempts:
                if not a.reserved:
                    continue
                key = self._tree_key(data["trees"], a.tree.center)
                if key not in data["trees"]:
                    raise OrchardError("找不到本棵的预留记录，请核对当前账号和游戏日")
                wood = a.direct.total() + a.recovered.total()
                results[key] = [token, a.status, wood]
                # 0 表示已经复查。再次写入同一轮进度时不能重新登记。
                if (a.observed_cost or 0) > wood:
                    pending.setdefault(key, [token, a.tree.side])
                else:
                    pending.pop(key, None)
            write_json(self.file, data)

    def returns(self, token: str, trees: list[Tree], remaining: dict[str, Point]) -> list[Tree]:
        """只复查当前选区、当前底图和游戏日内已预留的目标，按登记的反序折返。"""
        with account_state_lock():
            data = self._read()
            rows = data["trees"]
            selected = {self._tree_key(rows, t.center): t for t in trees
                        if t.name not in remaining and t.name not in self.blocked}
            result = []
            for key, (origin, side) in reversed(data.get("returns", {}).items()):
                if origin == token and side in (-1, 1) and key in selected and rows.get(key):
                    t = selected[key]
                    result.append(Tree(t.name, t.center, side, t.spacing))
            return result

    def selection_status(self, token: str, trees: list[Tree]) -> tuple[set[str], set[str]]:
        """分开返回当日尝试过、在本张地图上已有木材凭证的树位。"""
        with account_state_lock():
            data = self._read()
            attempted: set[str] = set()
            verified: set[str] = set()
            used: set[str] = set()
            for tree in trees:
                key = self._tree_key(data["trees"], tree.center)
                if key not in data["trees"]:
                    continue
                if key in used:
                    raise OrchardError("两个选中点匹配到同一棵已登记的树，请重新选择")
                used.add(key)
                attempted.add(tree.name)
                origin, status, wood = data.get("results", {}).get(key, ("", "", 0))
                if origin == token and status in ("verified", "partial") and wood > 0:
                    verified.add(tree.name)
            return attempted, verified

    def checked(self, token: str, tree: Tree) -> None:
        with account_state_lock():
            data = self._read()
            key = self._tree_key(data["trees"], tree.center)
            if key not in data["trees"]:
                raise OrchardError("折返目标缺少当日记录")
            data.setdefault("returns", {})[key] = [token, 0]
            write_json(self.file, data)

    def refresh_picker(self, token: str) -> None:
        with account_state_lock():
            data = self._read()
            results = data.get("results", {})
            markers: list[list[object]] = []
            for key, reserved in data["trees"].items():
                if reserved:
                    x, y = map(int, key.split(","))
                    origin, status, wood = results.get(key, (token, "reserved", 0))
                    if origin != token:
                        status, wood = "reserved", 0
                    markers.append([x, y, status, wood])
            update_progress(self.folder, token, self.day, markers, legend={
                "verified": ("已到账", "Wood received"),
                "partial": ("部分命中且已到账", "Partial hit, wood received"),
                "no_receipt": ("命中未到账", "Hit, no wood verified"),
                "unconfirmed": ("已尝试，未确认命中", "Hit not confirmed"),
                "reserved": ("已预留", "Reserved"),
            })

    def count(self, tree: Tree, *, reserve: bool = False, batch: int = 1) -> int:
        with account_state_lock():
            data = self._read()
            rows = data["trees"]
            key = self._tree_key(rows, tree.center)
            n = int(rows.get(key, 0))
            if reserve:
                if not 1 <= batch <= 3 or n + batch > 3:
                    raise OrchardError("此树位今天已尝试三次")
                n += batch
                rows[key] = n
                write_json(self.file, data)
            return n
