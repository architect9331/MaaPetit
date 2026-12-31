/** 照着选的配方、手头的花和试算，拿什么去问求解器：每种亲本几株，哪几条配方缺亲本，花田多大 */
import { computeEffectiveBreedingRate } from '@/catalog/flowerGarden';
import {
  canToggleMultiRecipe, flowerKey, flowerRoutes, getFamilyRecipes, getMultiRecipeByproductColors, getMultiRecipeTopology,
  hasParents, minimumFlowerParents, trialRecipe, selectedFlowerRecipes, type FlowerColorId, type FlowerFamilyId, type FlowerRecipe,
} from '@/catalog/flowerHybrid';
import type { QuantityMode, SolveMultiRecipeParams } from '@/catalog/flowerLayout';
import type { FlowerInventory } from '@/records/flowerInventory';
import type { FlowerPlan } from './flowerPlan';

/** 选中的配方决定亲本、目标和画布评估，不能随库存不足而消失。 */
export function getRecipeSelection(
  simFamily: FlowerFamilyId, trialRoute: string | undefined, activeTargets: readonly FlowerColorId[],
) {
  const trial = trialRecipe(trialRoute)?.family === simFamily;
  const simRecipes = trial ? flowerRoutes(simFamily, trialRoute) : getFamilyRecipes(simFamily);
  const selected = selectedFlowerRecipes(simRecipes, activeTargets);
  const activeRecipes = selected.length ? selected : simRecipes.slice(0, 1);
  const activeRecipe = activeRecipes[0];
  const multiTopology = getMultiRecipeTopology(activeRecipes);
  const isMultiRecipe = activeRecipes.length > 1;
  const isSelfCross = activeRecipes.length === 1 && activeRecipe.parentA === activeRecipe.parentB;
  const familySupportsMultiRecipe = isMultiRecipe || simRecipes.some(
    r => !activeRecipes.some(s => s.id === r.id) && canToggleMultiRecipe(activeRecipes, r),
  );
  return {
    trial, simRecipes, activeRecipes, activeRecipe, multiTopology,
    parentColors: multiTopology.parentColors, targetColors: multiTopology.targetColors,
    isMultiRecipe, isSelfCross, familySupportsMultiRecipe,
    byproductRiskColors: getMultiRecipeByproductColors(activeRecipes, trialRoute),
    requiredParents: minimumFlowerParents(activeRecipes),
  };
}

type ParentCounts = Partial<Record<FlowerColorId, number>>;

/** 看板改过的花色以最新库存为准，保留其余试算值（包括 0）。 */
export function syncParentDraft(
  family: FlowerFamilyId, parents: readonly FlowerColorId[], draft: ParentCounts,
  previous: FlowerInventory, next: FlowerInventory,
) {
  const changed = (color: FlowerColorId) => {
    const key = flowerKey(family, color);
    return previous[key] !== next[key];
  };
  const overrides = (Object.keys(draft) as FlowerColorId[]).filter(changed);
  const remaining = overrides.length ? { ...draft } : draft;
  for (const color of overrides) delete remaining[color];
  return { affectsPlan: parents.some(changed), remaining };
}

/**
 * 商店花不限量，没手填时按这么多株试算：两种商店花各 40 株的阵型约 11×11，放得进自动摆阵的
 * 15×15；按数量上限（默认 99）试算会排出 18×18，摆不了。
 */
export const SHOP_FLOWER_TRIAL = 40;

/** 输入区保留全部亲本，求解器只接收满足数量要求的配方和对应亲本。 */
export function getInventoryLayoutInputs(
  recipes: readonly FlowerRecipe[],
  inventory: FlowerInventory,
  draft: ParentCounts = {},
  limit = Infinity,
) {
  const displayCounts: ParentCounts = {};
  const editedCounts: ParentCounts = {};
  const cappedStock = new Map<FlowerColorId, number>();
  const colorCounts: ParentCounts = {};
  const available: FlowerRecipe[] = [];
  const missing: FlowerRecipe[] = [];
  const count = (family: FlowerFamilyId, color: FlowerColorId) => {
    const stock = inventory[flowerKey(family, color)] ?? 0;
    const value = Math.min(limit, draft[color] ?? (Number.isFinite(stock) ? stock : SHOP_FLOWER_TRIAL));
    // 商店花是无限的，不算「库存超过上限」
    if (draft[color] === undefined && stock > limit && Number.isFinite(stock)) cappedStock.set(color, stock);
    // 上限只约束试算，未手动修改的库存不能因截断而被写回。
    if (draft[color] !== undefined && draft[color] !== stock) editedCounts[color] = value;
    return value;
  };
  for (const recipe of recipes) {
    const { family, parentA, parentB } = recipe;
    const a = count(family, parentA);
    const b = count(family, parentB);
    displayCounts[parentA] = a;
    displayCounts[parentB] = b;
    if (!hasParents(recipe, a, b)) {
      missing.push(recipe);
      continue;
    }
    available.push(recipe);
    colorCounts[parentA] = a;
    colorCounts[parentB] = b;
  }
  return { displayCounts, editedCounts, cappedStock, colorCounts, recipes: available, missing };
}

type LayoutSettings = Pick<FlowerPlan,
  'simFamily' | 'spaceMode' | 'customRows' | 'customCols' | 'customObstacles' | 'boundaryMode' |
  'quantityMode' | 'totalCount' | 'strictNoByproduct' | 'breedingModel' | 'objective' |
  'baseRatePct' | 'guestWaterCount' | 'npcWaterCount'
>;

/** 只在固定数量模式过滤缺亲本的配方。离开排阵页时传空配方，沿用求解器的取消语义。 */
export function getLayoutInputs(
  settings: LayoutSettings,
  { activeRecipes, requiredParents, isSelfCross }: ReturnType<typeof getRecipeSelection>,
  inputs: ReturnType<typeof getInventoryLayoutInputs>,
  targetRanks: SolveMultiRecipeParams['targetRanks'],
  maxFlowerCount: number,
  showingSimulator: boolean,
) {
  const {
    simFamily, spaceMode, customRows, customCols, customObstacles, boundaryMode,
    quantityMode, totalCount, strictNoByproduct, breedingModel, objective, baseRatePct, guestWaterCount, npcWaterCount,
  } = settings;
  const effectiveQuantityMode: QuantityMode =
    (spaceMode === 'unbounded' && quantityMode === 'unlimited') ||
    (isSelfCross && quantityMode === 'auto_split')
      ? 'fixed_pair'
      : quantityMode;
  const fixed = effectiveQuantityMode === 'fixed_pair';
  const missingRecipes = fixed ? inputs.missing : [];
  const minTotalForAutoSplit = Math.min(maxFlowerCount, Math.max(2, requiredParents));
  const effTotalCount = Math.max(minTotalForAutoSplit, Math.min(maxFlowerCount, totalCount));
  const insufficient = effectiveQuantityMode === 'auto_split' && effTotalCount < requiredParents;
  const effectiveRate = computeEffectiveBreedingRate(baseRatePct / 100, guestWaterCount, npcWaterCount);
  const solveRecipes = fixed ? inputs.recipes : activeRecipes;
  // flowerInputKey 按 JSON 序列化，字段和配方顺序均参与结果校验和续算。
  const solveParams: SolveMultiRecipeParams = {
    family: simFamily,
    recipes: showingSimulator ? solveRecipes : [],
    targetRanks,
    spaceMode,
    rows: customRows,
    cols: customCols,
    obstacles: spaceMode === 'custom' ? customObstacles : undefined,
    boundaryMode,
    quantityMode: effectiveQuantityMode,
    colorCounts: fixed ? inputs.colorCounts : {},
    totalCount: effTotalCount,
    strictNoByproduct,
    breedingModel,
    objective,
    effectiveRate,
  };
  return {
    effectiveQuantityMode, missingRecipes, minTotalForAutoSplit, effTotalCount,
    insufficient, effectiveRate, solveParams,
  };
}
