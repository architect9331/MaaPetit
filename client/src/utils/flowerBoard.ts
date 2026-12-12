/**
 * 种花看板的纯计算部分（Issue #212）。
 *
 * 只做一件事：给定「花系:颜色 → 持有数量」，跑一遍现有 `FLOWER_RECIPES`，列出当前能实际配出来的组合。
 * 抽成独立模块是为了能离线单测，组件那边只负责渲染。
 */
import {
  FLOWER_RECIPES,
  flowerKey,
  type FlowerColorId,
  type FlowerFamilyId,
  type FlowerRecipe,
} from './flowerHybrid';

export type FlowerInventory = Record<string, number>;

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
    const aQty = inventory[flowerKey(recipe.family, recipe.parentA)] ?? 0;
    const selfCross = recipe.parentA === recipe.parentB;
    const bQty = selfCross ? aQty : inventory[flowerKey(recipe.family, recipe.parentB)] ?? 0;
    const affordable = selfCross ? aQty >= 2 : aQty >= 1 && bQty >= 1;
    if (!affordable) continue;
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
