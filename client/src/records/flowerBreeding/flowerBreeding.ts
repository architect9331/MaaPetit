/** 手头的花能杂交出什么：现在配得出哪几组，一条配方还差几株，接下来能得到哪些新花 */
import { requirements } from '@/catalog/flowerGarden';
import {
  FLOWER_RECIPES, flowerKey, flowerRoutes, hasParents, TRIAL_RECIPES, type FlowerColorId, type FlowerFamilyId, type FlowerRecipe,
} from '@/catalog/flowerHybrid';
import { SHOP_FLOWER_KEYS } from '@/catalog/handbookFlowers';
import type { FlowerInventory } from '@/records/flowerInventory';
import type { Marked } from '@/records/marks';

/** 一条配方的两个亲本各要几株，还差几株；`missing` 是 null 时，不知道手头有几株 */
export function parentNeeds(recipe: FlowerRecipe, stock: FlowerInventory) {
  const { family, parentA, parentB } = recipe;
  const needs = requirements([parentA, parentB].map(color => ({ family, color })));
  return [...new Set([parentA, parentB])].map(color => {
    const key = flowerKey(family, color);
    return { color, need: needs[key], missing: stock[key] === undefined ? null : Math.max(0, needs[key] - stock[key]) };
  });
}

/** 找出当前已解锁花色中「可直接一步杂交出、但尚未解锁」的新花配方 */
export function getNextUnlockableRecipes(ownedKeys: ReadonlySet<string>): FlowerRecipe[] {
  const seen = new Set<string>();
  return [...FLOWER_RECIPES, ...TRIAL_RECIPES].filter(r => {
    const key = flowerKey(r.family, r.result);
    if (seen.has(key) || ownedKeys.has(key) || !ownedKeys.has(flowerKey(r.family, r.parentA)) ||
      !ownedKeys.has(flowerKey(r.family, r.parentB))) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 有过的花再杂交一步，能得到哪些没收集过的：收集过的、手头有的和格连商店有卖的都算有过。同一种花有几条配方时，给亲本够用的那条。
 * 不知道收集了哪些时，也不知道哪些是新花，是 null
 */
export function nextNewFlowers(collected: Marked, inventory: FlowerInventory, available: FlowerInventory): FlowerRecipe[] | null {
  if (!collected) return null;
  const known = new Set([...collected, ...SHOP_FLOWER_KEYS, ...Object.keys(inventory).filter((key) => inventory[key] > 0)]);
  return getNextUnlockableRecipes(known).map((recipe) => flowerRoutes(recipe.family).find((route) =>
    route.result === recipe.result && parentNeeds(route, available).every(({ missing }) => missing === 0)) ?? recipe);
}

export interface BreedRecommendation {
  /** 去重键：family:父本+母本->子代 */
  id: string;
  family: FlowerFamilyId;
  parentA: FlowerColorId;
  parentB: FlowerColorId;
  result: FlowerColorId;
  /** 自交：两个父本是同一个颜色，需要持有 2 朵 */
  selfCross: boolean;
  recipe: FlowerRecipe;
}

/**
 * 按库存算出可执行的杂交组合。
 *
 * 规则：两个父本各消耗 1 朵；自交需要同一颜色持有 2 朵。数量不够的组合不出现。
 */
export function buildBreedRecommendations(inventory: FlowerInventory): BreedRecommendation[] {
  const seen = new Set<string>();
  const list: BreedRecommendation[] = [];
  for (const recipe of FLOWER_RECIPES) {
    const { family, parentA, parentB } = recipe;
    const a = inventory[flowerKey(family, parentA)] ?? 0;
    const b = inventory[flowerKey(family, parentB)] ?? 0;
    if (!hasParents(recipe, a, b)) continue;
    const selfCross = recipe.parentA === recipe.parentB;
    const id = `${recipe.family}:${recipe.parentA}+${recipe.parentB}->${recipe.result}`;
    if (seen.has(id)) continue;
    seen.add(id);
    list.push({
      id,
      family: recipe.family,
      parentA: recipe.parentA,
      parentB: recipe.parentB,
      result: recipe.result,
      selfCross,
      recipe,
    });
  }
  return list;
}

// Expand shared prerequisites once per generation. Quantities are lower bounds, not guaranteed harvests.
export function unlockStages(recipes: readonly FlowerRecipe[], stock: FlowerInventory) {
  const known: Record<string, number> = { ...stock };
  const stages: FlowerRecipe[][] = [];
  for (;;) {
    const needsSecondForSelfCross = (r: FlowerRecipe) => (known[flowerKey(r.family, r.result)] ?? 0) < 2 &&
      recipes.some(candidate => candidate.family === r.family && candidate.parentA === r.result && candidate.parentB === r.result);
    const next = recipes.filter(r => ((known[flowerKey(r.family, r.result)] ?? 0) === 0 || needsSecondForSelfCross(r)) &&
      parentNeeds(r, known).every(p => p.missing === 0));
    if (!next.length) return stages;
    stages.push(next);
    for (const r of next) {
      const key = flowerKey(r.family, r.result);
      known[key] = (known[key] ?? 0) + 2;
    }
  }
}
