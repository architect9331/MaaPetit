"""Which ingredients to put together so that the sale price rounds up the most (#1001).

A dish at 完美 sells for the sum S of its ingredients' resale prices × 1.2, rounded once. S is whole,
so what the rounding adds depends only on S modulo 5: +0.4 for 3, +0.2 for 4, 0 for 0, -0.2 for 1
and -0.4 for 2. The 20 % itself is the same whatever goes together, so over a whole bag the pairing
decides only this part.

No ingredient goes in two slots, at one star level or at two. The game refills the slots after each
cook, and a slot keeps its ingredient only while the others hold different ones: with the same fish
in both, the next cook may be made of another fish. Two slots that take nothing else (竹笋 in
珍蟹腌笃鲜) are the exception (``only_choice``).

``best`` picks the next combination; the task cooks it as far as it says and asks again with what is
left. Taking the best rounding first loses little or nothing: when two dishes swap an ingredient,
what the rounding adds to both together stays the same or changes by a whole coin, and it cannot
grow by one when one of the two already has the best rounding there is.

Nothing here looks at the screen.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from itertools import permutations, product

BATCH = 5  # dishes of a full round: a combination for fewer waits for the others of its rounding


def sale(total: int) -> int:
    """What a dish at 完美 sells for (``perfectSale`` in the client's ``cookingSale.ts``)."""
    return (12 * total + 5) // 10


def rounding(total: int) -> int:
    """What rounding adds to the sale price, in tenths: 4, 2, 0, -2 or -4."""
    return sale(total) * 10 - 12 * total


def signed(tenths: int) -> str:
    """``4`` → ``+0.4``, ``0`` → ``0``."""
    return f"{tenths / 10:+.1f}" if tenths else "0"


@dataclass(frozen=True, order=True)
class Unit:
    """An ingredient at one star level (0: it has none): what a slot can be held to, and one price."""

    price: int
    name: str
    stars: int = 0

    def __str__(self) -> str:
        return f"{self.name} {self.stars}★" if self.stars else self.name


@dataclass(frozen=True)
class Combo:
    """One unit for each slot, and how many portions to cook of them in a row."""

    units: tuple[Unit, ...]
    portions: int

    @property
    def total(self) -> int:
        return sum(unit.price for unit in self.units)

    @property
    def rounding(self) -> int:
        return rounding(self.total)

    @property
    def sale(self) -> int:
        return sale(self.total)

    @property
    def key(self) -> tuple[Unit, ...]:
        """The units whatever slot each is in, for ``best``'s ``skip``."""
        return tuple(sorted(self.units))

    def describe(self) -> str:
        """For the log, e.g. ``草鱼 1★ + 罗非鱼 1★（14 + 14 = 28，卖 34，凑整 +0.4）``."""
        prices = " + ".join(str(unit.price) for unit in self.units)
        return (" + ".join(map(str, self.units))
                + f"（{prices} = {self.total}，卖 {self.sale}，凑整 {signed(self.rounding)}）")


def only_choice(accepts: Sequence[Sequence[str]]) -> frozenset[str]:
    """The ingredients that more than one slot takes alone, from the names each slot ``accepts``."""
    alone = Counter(names[0] for names in accepts if len(set(names)) == 1)
    return frozenset(name for name, slots in alone.items() if slots > 1)


def portions(units: Sequence[Unit], stock: Mapping[Unit, int]) -> int:
    """Portions ``stock`` makes of ``units``: one in several slots gives a unit to each of them."""
    return min(stock.get(unit, 0) // units.count(unit) for unit in units)


def _fill(lists: Sequence[Sequence[Unit]], stock: Mapping[Unit, int], need: int, twice: Collection[str],
          skip: Collection[tuple[Unit, ...]]) -> tuple[Unit, ...] | None:
    """One unit out of each slot's list, for ``need`` portions: the first there is in the order of
    the lists, with a different ingredient in every slot (one of ``twice``: the same star level)."""
    for units in product(*lists):
        names = [unit.name for unit in units]
        if (portions(units, stock) >= need and tuple(sorted(units)) not in skip
                and all(names.count(unit.name) == (units.count(unit) if unit.name in twice else 1) for unit in units)):
            return units
    return None


def _room(units: Sequence[Unit], lists: Sequence[Collection[Unit]], stock: Mapping[Unit, int]) -> int:
    """How many portions of ``units`` the two ``lists`` they come from can spare: after these, what
    is left still makes as many pairs as it could before, less these. An ingredient that is more
    than half of what is left finds no partner for all of it, so with three alike in number the
    first two are not cooked up while the third waits."""
    held: Counter[str] = Counter()
    for unit in {unit for units_ in lists for unit in units_}:
        held[unit.name] += stock[unit]
    total = held.total()
    pairs = min(total // 2, total - max(held.values()), *(sum(stock[unit] for unit in units_) for units_ in lists))
    names = {unit.name for unit in units}
    return total - pairs - max((count for name, count in held.items() if name not in names), default=0)


def _seated(units: Sequence[Unit], slots: Sequence[Collection[Unit]], current: Sequence[Unit]) -> tuple[Unit, ...]:
    """``units`` with as many as can be in the slot that holds them already (``current``)."""
    ways = (way for way in permutations(units) if all(unit in slot for unit, slot in zip(way, slots)))
    return min(ways, key=lambda way: sum(unit != now for unit, now in zip(way, current)))


def best(slots: Sequence[Collection[Unit]], stock: Mapping[Unit, int], *, least: int, twice: Collection[str] = (),
         current: Sequence[Unit] = (), skip: Collection[tuple[Unit, ...]] = ()) -> Combo | None:
    """The combination to cook next: the best rounding of at least ``least`` tenths, then one that
    fills a round, then one that keeps what a narrower slot takes (any freshwater fish) out of a
    wider one (any fish), then the one for the most portions. None when nothing is left. ``twice``
    are the ingredients that may go in several slots (``only_choice``), ``current`` is what the slots
    hold, and ``skip`` are combinations the kitchen could not make (``Combo.key``)."""
    # Units whose prices have the same remainder by 5 round alike, so only the remainder of each slot
    # is gone through, and the order of its units says which one it gets: the ingredient there is
    # the most of. Another slot may have that one, at any of its star levels, so a few are looked at.
    kept = 3 * len(slots) - 2 + len(skip)
    narrower = [{unit for other in slots if len(other) < len(units) for unit in other} for units in slots]
    classes: list[dict[int, list[Unit]]] = []
    for units, wanted in zip(slots, narrower):
        groups: dict[int, list[Unit]] = {}
        for unit in units:
            if stock.get(unit, 0) > 0:
                groups.setdefault(unit.price % 5, []).append(unit)
        for group in groups.values():
            held: Counter[str] = Counter()
            for unit in group:
                held[unit.name] += stock[unit]
            group.sort(key=lambda unit: (unit in wanted, -held[unit.name], -stock[unit], unit))
        classes.append(groups)
    found: list[tuple[tuple[int, bool, int, int, tuple[Unit, ...]], Combo]] = []
    for need in (BATCH, 1):
        for remainders in product(*classes):
            if rounding(sum(remainders)) < least:
                continue
            lists = [groups[remainder] for groups, remainder in zip(classes, remainders)]
            units = _fill([[unit for unit in group if stock[unit] >= need][:kept] for group in lists],
                          stock, need, twice, skip)
            if units is None:
                continue
            made = portions(units, stock)
            if len(slots) == 2:  # in whole rounds, and at least one
                made = min(made, max(1, -(-_room(units, lists, stock) // BATCH)) * BATCH)
            combo = Combo(_seated(units, slots, current), made)
            taken = sum(unit in wanted for unit, wanted in zip(units, narrower))
            found.append(((-combo.rounding, made < BATCH, taken, -made, combo.key), combo))
    return min(found, key=lambda item: item[0])[1] if found else None


def schedule(slots: Sequence[Collection[Unit]], stock: Mapping[Unit, int], *, least: int,
             twice: Collection[str] = (), limit: int = 0) -> list[Combo]:
    """The combinations ``best`` gives one after the other, for ``limit`` portions in all (0: until
    none is left)."""
    left = dict(stock)
    plan: list[Combo] = []
    made = 0
    while not limit or made < limit:
        combo = best(slots, left, least=least, twice=twice, current=plan[-1].units if plan else ())
        if combo is None:
            break
        if limit:
            combo = Combo(combo.units, min(combo.portions, limit - made))
        for unit in combo.units:
            left[unit] -= combo.portions
        made += combo.portions
        plan.append(combo)
    return plan
