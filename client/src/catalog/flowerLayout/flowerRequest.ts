/** 要排的是什么样的阵：配方、株数、地形、每种花色的下限和秒数；排出来的写成什么样。 */
import { type BoundaryMode, type PlantedGarden, type SpaceMode } from '@/catalog/flowerGarden';
import {
  getMultiRecipeTopology, hasParents, minimumFlowerParents, type FlowerColorId, type FlowerFamilyId,
  type FlowerRecipe,
} from '@/catalog/flowerHybrid';
import { type BreedingModel } from '@/catalog/flowerYield';

export type QuantityMode = 'fixed_pair' | 'auto_split' | 'unlimited';

export type SolveObjective = 'max_judgments' | 'max_expected';

export interface SolveMultiRecipeParams {
  family: FlowerFamilyId;
  recipes: ReadonlyArray<FlowerRecipe>;
  /** 目标花色的优先级，数字越大越优先。同级目标沿用均衡分配。 */
  targetRanks?: Partial<Record<FlowerColorId, number>>;
  spaceMode: SpaceMode;
  rows: number;
  cols: number;
  obstacles?: ReadonlyArray<boolean>;
  boundaryMode: BoundaryMode;
  quantityMode: QuantityMode;
  /** 每种亲本花色的株数预算（仅 fixed_pair 模式生效） */
  colorCounts: Partial<Record<FlowerColorId, number>>;
  totalCount: number;
  strictNoByproduct: boolean;
  objective: SolveObjective;
  effectiveRate: number;
  breedingModel?: BreedingModel;
}

export interface SolveMultiRecipeResult extends PlantedGarden {
  parentColors: FlowerColorId[];
  usedByColor: Partial<Record<FlowerColorId, number>>;
  unusedByColor: Partial<Record<FlowerColorId, number>>;
  totalUsed: number;
  totalUnused: number;
  bestSplitByColor?: Partial<Record<FlowerColorId, number>>;
}

/** 各求解路径共用同一预算。未传数量时沿用默认值，显式零库存不得补足。 */
export function flowerBudget(params: SolveMultiRecipeParams) {
  const quantityMode =
    params.spaceMode === 'unbounded' && params.quantityMode === 'unlimited'
      ? 'fixed_pair'
      : params.quantityMode;
  const count = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0);
  const totalCount = count(params.totalCount);
  const { parentColors } = getMultiRecipeTopology(params.recipes);
  const colorCounts: SolveMultiRecipeParams['colorCounts'] = {};
  for (const color of parentColors) colorCounts[color] = count(params.colorCounts[color] ?? 4);
  const recipes = quantityMode === 'fixed_pair'
    ? params.recipes.filter(recipe => hasParents(recipe, colorCounts[recipe.parentA]!, colorCounts[recipe.parentB]!))
    : params.recipes;
  const insufficient = quantityMode === 'auto_split' && totalCount < minimumFlowerParents(recipes);
  return { ...params, quantityMode, totalCount, colorCounts, recipes, insufficient };
}

/** 按最终阵型统计。自动配比的预算属于整阵，未用株数不预分配给具体花色。 */
export function summarizeFlowerLayout(
  params: SolveMultiRecipeParams,
  cells: SolveMultiRecipeResult['cells'],
) {
  const { parentColors } = getMultiRecipeTopology(params.recipes);
  const usedByColor: SolveMultiRecipeResult['usedByColor'] = {};
  const unusedByColor: SolveMultiRecipeResult['unusedByColor'] = {};
  for (const color of parentColors) usedByColor[color] = 0;
  let totalUsed = 0;
  for (const cell of cells) {
    if (!cell) continue;
    usedByColor[cell.color] = (usedByColor[cell.color] ?? 0) + 1;
    totalUsed++;
  }
  const auto = params.quantityMode === 'auto_split';
  let totalUnused = auto ? params.totalCount - totalUsed : 0;
  for (const color of parentColors) {
    const remaining =
      params.quantityMode === 'fixed_pair'
        ? (params.colorCounts[color] ?? 4) - usedByColor[color]!
        : 0;
    unusedByColor[color] = remaining;
    totalUnused += remaining;
  }
  return {
    parentColors,
    usedByColor,
    unusedByColor,
    totalUsed,
    totalUnused,
    bestSplitByColor: auto ? { ...usedByColor } : undefined,
  };
}

export type FlowerMinimums = Partial<Record<FlowerColorId, number>>;

export const DEFAULT_FLOWER_SECONDS = 5;

export const MIN_FLOWER_SECONDS = 1;

export const MAX_FLOWER_SECONDS = 30;

// 只缓存当前工作台上次搜索。版本、排阵输入和逐色下限共同标识问题，时间仅影响本次执行。
export function flowerInputKey(params: SolveMultiRecipeParams, minimums?: FlowerMinimums) {
  return JSON.stringify([1, params, minimums ?? {}]);
}

export function flowerSeconds(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) &&
    value >= MIN_FLOWER_SECONDS && value <= MAX_FLOWER_SECONDS ? value : DEFAULT_FLOWER_SECONDS;
}
