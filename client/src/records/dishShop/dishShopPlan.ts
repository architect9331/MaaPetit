/** Which of the dishes in the shop to sell and which to keep: what gives the most stamina for its price stays */
import type { DishStack } from './dishShopReport';

export type Policy = { mode: 'ratio' | 'reserve'; value: number };

export function planDishes(dishes: DishStack[], policy: Policy, protectedSlots: ReadonlySet<number>,
                           overrides: ReadonlyMap<string, number>) {
  const groups = dishes.flatMap(dish => {
    const prices = new Map<number, number[]>();
    dish.prices.forEach((price, i) => {
      const indices = prices.get(price) ?? [];
      indices.push(i);
      prices.set(price, indices);
    });
    return Array.from(prices, ([price, indices]) => ({
      dish, price, indices, key: dish.slot + '/' + price, ratio: dish.stamina / price, sell: 0,
    }));
  }).sort((a, b) => b.ratio - a.ratio || a.dish.slot - b.dish.slot);

  const sell: Record<number, number[]> = {};
  let stamina = 0;
  let coins = 0;
  let count = 0;
  // Count protected and manually retained servings before allocating the reserve.
  for (const group of groups) {
    const { dish, key, indices } = group;
    const manual = protectedSlots.has(dish.slot) ? 0 : overrides.get(key);
    if (manual === undefined || !Number.isFinite(manual)) continue;
    group.sell = Math.max(0, Math.min(indices.length, Math.floor(manual)));
    stamina += (indices.length - group.sell) * dish.stamina;
  }
  for (const group of groups) {
    const { dish, indices, key, ratio, price } = group;
    if (!protectedSlots.has(dish.slot) && !Number.isFinite(overrides.get(key))) {
      const keep = policy.mode === 'ratio'
        ? (ratio >= policy.value ? indices.length : 0)
        : Math.min(indices.length, Math.max(0, Math.ceil((policy.value - stamina) / dish.stamina)));
      group.sell = indices.length - keep;
      stamina += keep * dish.stamina;
    }
    if (group.sell) (sell[dish.slot] ??= []).push(...indices.slice(0, group.sell));
    count += group.sell;
    coins += group.sell * price;
  }
  return { groups, sell, stamina, coins, count };
}
