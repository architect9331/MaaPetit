"""Which ingredients to put together so that the sale price rounds up the most (#1001).

A dish at 完美 sells for the sum S of its ingredients' resale prices × 1.2, rounded once. S is whole,
so what the rounding adds depends only on S modulo 5: +0.4 for 3, +0.2 for 4, 0 for 0, -0.2 for 1
and -0.4 for 2. The 20 % itself is the same whatever goes together, so over a whole bag the pairing
decides only this part.

``best`` picks the next combination; the task cooks it as far as the stock goes and asks again with
what is left. For a dish of two slots taking the best rounding first loses nothing: when two dishes
swap an ingredient, what the rounding adds to both together stays the same or changes by a whole
coin, and it cannot grow by one when one of the two already has the best rounding there is. With more
slots it is a good order, not always the best one.

Nothing here looks at the screen.
"""

from __future__ import annotations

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
    """One unit for each slot, and the portions the stock makes of them."""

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
    def split(self) -> bool:
        """One ingredient at two star levels: the slots then have to be filled anew every round."""
        return len(set(self.units)) > len({unit.name for unit in self.units})

    @property
    def key(self) -> tuple[Unit, ...]:
        """The units whatever slot each is in, for ``best``'s ``skip``."""
        return tuple(sorted(self.units))

    def describe(self) -> str:
        """For the log, e.g. ``草鱼 1★ + 罗非鱼 1★（14 + 14 = 28，卖 34，凑整 +0.4）``."""
        prices = " + ".join(str(unit.price) for unit in self.units)
        return (" + ".join(map(str, self.units))
                + f"（{prices} = {self.total}，卖 {self.sale}，凑整 {signed(self.rounding)}）")


def portions(units: Sequence[Unit], stock: Mapping[Unit, int]) -> int:
    """Portions ``stock`` makes of ``units``: one in several slots gives a unit to each of them."""
    return min(stock.get(unit, 0) // units.count(unit) for unit in units)


def _fill(lists: Sequence[Sequence[Unit]], stock: Mapping[Unit, int], need: int,
          skip: Collection[tuple[Unit, ...]]) -> tuple[Unit, ...] | None:
    """One unit out of each slot's list, for ``need`` portions: the first there is in the order of
    the lists, or the first of a ``split`` combination when there is no other."""
    spare = None
    for units in product(*lists):
        if portions(units, stock) < need or Combo(units, need).key in skip:
            continue
        if not Combo(units, need).split:
            return units
        spare = spare or units
    return spare


def best(slots: Sequence[Collection[Unit]], stock: Mapping[Unit, int], *, least: int,
         current: Sequence[Unit] = (), skip: Collection[tuple[Unit, ...]] = ()) -> Combo | None:
    """The combination to cook next: the best rounding of at least ``least`` tenths, then one that
    fills a round, then one that keeps what a narrower slot takes (any freshwater fish) out of a
    wider one (any fish), then one that is not ``split``, then the cheapest (the same extra for
    less), then the one that leaves most of the slots as they are (``current``), then the one for the
    most portions. None when nothing is left. ``skip`` are combinations the kitchen could not make
    (``Combo.key``)."""
    # Units whose prices have the same remainder by 5 round alike, so only the remainder of each slot
    # is gone through, and the order of its units says which one it gets. Another slot may use a
    # unit up, or have the ingredient at another star level, so a few of each are looked at.
    kept = 2 * len(slots) - 1 + len(skip)
    narrower = [{unit for other in slots if len(other) < len(units) for unit in other} for units in slots]
    classes: list[dict[int, list[Unit]]] = []
    for index, units in enumerate(slots):
        now, wanted = current[index] if index < len(current) else None, narrower[index]
        groups: dict[int, list[Unit]] = {}
        for unit in sorted((unit for unit in units if stock.get(unit, 0) > 0),
                           key=lambda unit: (unit in wanted, unit.price, unit != now, -stock[unit], unit)):
            groups.setdefault(unit.price % 5, []).append(unit)
        classes.append(groups)
    found: list[tuple[tuple[int, bool, int, bool, int, int, int, tuple[Unit, ...]], Combo]] = []
    for need in (BATCH, 1):
        lists = [{remainder: [unit for unit in units if stock[unit] >= need][:kept]
                  for remainder, units in groups.items()} for groups in classes]
        for remainders in product(*lists):
            if rounding(sum(remainders)) < least:
                continue
            units = _fill([lists[index][remainder] for index, remainder in enumerate(remainders)], stock, need, skip)
            if units is None:
                continue
            combo = Combo(units, portions(units, stock))
            taken = sum(unit in wanted for unit, wanted in zip(units, narrower))
            changes = sum(unit != now for unit, now in zip(units, current))
            found.append(((-combo.rounding, combo.portions < BATCH, taken, combo.split, combo.total, changes,
                           -combo.portions, units), combo))
    return min(found, key=lambda item: item[0])[1] if found else None


def seated(combo: Combo, slots: Sequence[Collection[Unit]], current: Sequence[Unit]) -> Combo:
    """``combo`` with each unit in the slot it is best put in, going by what the slots hold
    (``current``). A slot is emptied through the minus signs of the list, and while two slots hold one
    ingredient at different star levels, nothing tells which slot a minus takes from. So no slot
    is to take an ingredient that another one still holds at another level; then the slots that
    can stay as they are do."""
    def cost(units: tuple[Unit, ...]) -> tuple[int, int]:
        clashes = sum(unit.name == now.name and unit.stars != now.stars
                      for index, unit in enumerate(units) for other, now in enumerate(current) if other != index)
        return clashes, sum(unit != now for unit, now in zip(units, current))

    ways = [units for units in permutations(combo.units) if all(unit in slot for unit, slot in zip(units, slots))]
    return Combo(min(ways, key=cost), combo.portions)


def schedule(slots: Sequence[Collection[Unit]], stock: Mapping[Unit, int], *, least: int,
             limit: int = 0) -> list[Combo]:
    """The combinations ``best`` gives one after the other, each cooked as far as the stock goes, for
    ``limit`` portions in all (0: until none is left)."""
    left = dict(stock)
    plan: list[Combo] = []
    made = 0
    while not limit or made < limit:
        combo = best(slots, left, least=least, current=plan[-1].units if plan else ())
        if combo is None:
            break
        if limit:
            combo = Combo(combo.units, min(combo.portions, limit - made))
        for unit in combo.units:
            left[unit] -= combo.portions
        made += combo.portions
        plan.append(combo)
    return plan
