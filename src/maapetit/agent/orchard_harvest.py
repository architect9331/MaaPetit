"""林区木材核验。同一轮的全部通知、树位关联和当日动作预算分别记账。"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field

from .orchard import OrchardError, Point, Tree


@dataclass
class Attempt:
    tree: Tree
    at: Point
    reserved: int = 0
    levels: tuple[int, ...] = ()
    direct: Counter[str] = field(default_factory=Counter)
    recovered: Counter[str] = field(default_factory=Counter)

    @property
    def hit(self) -> bool:
        # 读数跳回、孤立的数字和超过本轮次数的骤降都不足以证明命中。
        return (len(self.levels) >= 2
                and 0 < self.levels[0] - self.levels[-1] <= self.reserved
                and all(a >= b for a, b in zip(self.levels, self.levels[1:])))

    @property
    def confirmed(self) -> bool:
        return self.hit and bool(self.direct or self.recovered)

    @property
    def observed_cost(self) -> int | None:
        """预留次数只是输入上限。体力栏消失或读数不可信时不推测实际命中次数。"""
        return self.levels[0] - self.levels[-1] if self.hit else None

    @property
    def status(self) -> str:
        if not self.hit:
            return "unconfirmed"
        if not self.confirmed:
            return "no_receipt"
        return "verified" if self.observed_cost == 3 else "partial"

    def snapshot(self) -> dict[str, object]:
        return {
            "name": self.tree.name,
            "center": [float(self.tree.center.x), float(self.tree.center.y)],
            "position": [float(self.at.x), float(self.at.y)],
            "side": self.tree.side,
            "reserved": self.reserved,
            "stamina": self.levels,
            "observed_cost": self.observed_cost,
            "status": self.status,
            "hit": self.hit,
            "confirmed": self.confirmed,
            "direct": dict(self.direct),
            "recovered": dict(self.recovered),
        }


class HarvestLog:
    def __init__(self) -> None:
        self.attempts: list[Attempt] = []
        self.total: Counter[str] = Counter()

    def begin(self, tree: Tree, at: Point) -> Attempt:
        if any(a.tree.name == tree.name or a.tree.center.distance(tree.center) < 12 for a in self.attempts):
            raise OrchardError("林区任务出现重复树位")
        attempt = Attempt(tree, at)
        self.attempts.append(attempt)
        return attempt

    def receive(self, items: Counter[str], attempt: Attempt | None = None, *, recovery: bool = False) -> None:
        """旧物和命中不明的拾取只进入总数，已经离开的目标不得接收后续通知。"""
        if attempt is not None and (not self.attempts or self.attempts[-1] is not attempt):
            raise OrchardError("拾取记录与当前树位不符")
        self.total.update(items)
        if attempt is not None and attempt.hit:
            (attempt.recovered if recovery else attempt.direct).update(items)

    @property
    def confirmed(self) -> dict[str, dict[str, int]]:
        return {a.tree.name: dict(a.direct + a.recovered) for a in self.attempts if a.confirmed}

    @property
    def attributed(self) -> Counter[str]:
        amounts: Counter[str] = Counter()
        for a in self.attempts:
            if a.confirmed:
                amounts.update(a.direct)
                amounts.update(a.recovered)
        return amounts

    def snapshot(self) -> dict[str, object]:
        return {
            "confirmed": self.confirmed,
            "total_wood": self.total.total(),
            "by_item": dict(self.total),
            "unassigned": dict(self.total - self.attributed),
            "attempts": [a.snapshot() for a in self.attempts],
        }
