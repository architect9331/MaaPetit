/** 从头找一个阵：只有两种亲本的交给 `flowerPairSolver`；几条配方一起种的，能按共享的亲本拆开就拆开，不能的交给 `flowerMultiSolver`。 */
import { customSide, evaluateGarden } from '@/catalog/flowerGarden';
import {
  FLOWER_RECIPES, getFamilyRecipes, getMultiRecipeByproductColors, getMultiRecipeTopology,
  type FlowerColorId, type FlowerFamilyId, type MultiRecipeTopology,
} from '@/catalog/flowerHybrid';
import { DEFAULT_BREEDING_MODEL } from '@/catalog/flowerYield';
import {
  createFastMultiEvalContext, EXPANDED_SEARCH_SIDE, FlowerSearchInterrupted, type FastMultiEvalContext,
} from './flowerEmpiricalEval';
import {
  assignStarSecondaryColors, cropUnboundedMultiGrid, MULTI_SEARCH_SIDE, solveMultiColorOnCanvas,
} from './flowerMultiSolver';
import { solveOptimalPairLayout, type SolveLayoutParams, type SolveLayoutResult } from './flowerPairSolver';
import {
  flowerBudget, summarizeFlowerLayout, type SolveMultiRecipeParams, type SolveMultiRecipeResult,
} from './flowerRequest';

/**
 * 空间 + 数量双约束最优杂交阵型求解器。
 * 支持：不限空间（无限草地自动紧凑裁剪）、自由圈定地形（含障碍物 + 开放/封闭边界切换）、
 * 指定亲本数量、按总株数自动配比 A:B、避串色/严格防串色，以及最高判定 / 最高期望双目标。
 */
export function solveOptimalFlowerLayout(
  params: SolveLayoutParams,
  expanded = false,
  stop?: () => boolean,
): SolveLayoutResult {
  const selfCross = params.parentA === params.parentB;
  const aByproduct =
    !selfCross &&
    FLOWER_RECIPES.some(
      (r) =>
        r.family === params.family &&
        r.parentA === params.parentA &&
        r.parentB === params.parentA &&
        r.result !== params.targetColor,
    );
  const bByproduct =
    !selfCross &&
    FLOWER_RECIPES.some(
      (r) =>
        r.family === params.family &&
        r.parentA === params.parentB &&
        r.parentB === params.parentB &&
        r.result !== params.targetColor,
    );
  return solveOptimalPairLayout(params, aByproduct, bByproduct, expanded, stop);
}

function checkStarFastPath(
  family: FlowerFamilyId,
  topology: MultiRecipeTopology,
  targetColorSet: ReadonlySet<FlowerColorId>,
): { canUse: boolean; hubHasSelfByproduct: boolean } {
  if (topology.kind !== 'star' || !topology.hubColor) {
    return { canUse: false, hubHasSelfByproduct: false };
  }
  const famRecipes = getFamilyRecipes(family);
  const hub = topology.hubColor;
  const secondaries = topology.parentColors.slice(1);
  let hubHasSelfByproduct = false;

  for (const r of famRecipes) {
    if (r.parentA === hub && r.parentB === hub) {
      if (targetColorSet.has(r.result)) return { canUse: false, hubHasSelfByproduct: false };
      hubHasSelfByproduct = true;
    }
  }
  for (let i = 0; i < secondaries.length; i++) {
    for (let j = i; j < secondaries.length; j++) {
      const s1 = secondaries[i];
      const s2 = secondaries[j];
      if (famRecipes.some((r) => (r.parentA === s1 && r.parentB === s2) || (r.parentA === s2 && r.parentB === s1))) {
        return { canUse: false, hubHasSelfByproduct: false };
      }
    }
  }
  return { canUse: true, hubHasSelfByproduct };
}

function solveStarFastPath(
  params: SolveMultiRecipeParams,
  budget: ReturnType<typeof flowerBudget>,
  topology: MultiRecipeTopology,
  hubHasSelfByproduct: boolean,
  expanded: boolean,
  stop?: () => boolean,
): SolveMultiRecipeResult {
  const { recipes, quantityMode: effectiveQuantityMode, totalCount, colorCounts } = budget;
  const hub = topology.hubColor!;
  const secondaries = topology.parentColors.slice(1);
  const rankOf = (color: FlowerColorId) => {
    const recipe = recipes.find((r) => r.parentA === color || r.parentB === color);
    return recipe ? (params.targetRanks?.[recipe.result] ?? 0) : 0;
  };
  secondaries.sort((a, b) => rankOf(b) - rankOf(a));
  const ranks = secondaries.map(rankOf);
  const reqHub = colorCounts[hub]!;
  const reqSecs = secondaries.map((c) => colorCounts[c]!);
  const sumReqSecs = reqSecs.reduce((s, v) => s + v, 0);
  const repSec = secondaries[0];
  const repRecipe =
    recipes.find((r) => (r.parentA === hub && r.parentB === repSec) || (r.parentA === repSec && r.parentB === hub)) ??
    recipes[0];
  const basePairParams = {
    family: params.family,
    parentA: hub,
    parentB: repSec,
    targetColor: repRecipe.result,
    spaceMode: params.spaceMode,
    rows: params.rows,
    cols: params.cols,
    obstacles: params.obstacles,
    boundaryMode: params.boundaryMode,
    totalCount,
    strictNoByproduct: params.strictNoByproduct && hubHasSelfByproduct,
    objective: params.objective,
    effectiveRate: params.effectiveRate,
    breedingModel: params.breedingModel,
  };

  let baseRes = solveOptimalFlowerLayout(
    { ...basePairParams, quantityMode: effectiveQuantityMode, countA: reqHub, countB: sumReqSecs },
    expanded,
    stop,
  );
  if (effectiveQuantityMode === 'auto_split' && baseRes.usedB < secondaries.length) {
    baseRes = solveOptimalFlowerLayout(
      {
        ...basePairParams,
        quantityMode: 'fixed_pair',
        countA: totalCount - secondaries.length,
        countB: secondaries.length,
      },
      expanded,
      stop,
    );
  }

  const { perCell } = evaluateGarden(baseRes.rows, baseRes.cols, baseRes.cells, {
    obstacles: baseRes.obstacles,
    boundaryMode: baseRes.boundaryMode,
    targetFamily: params.family,
    targetColor: repRecipe.result,
  });
  const outCells = assignStarSecondaryColors({
    family: params.family,
    hub,
    secondaries,
    ranks,
    reqSecs,
    effectiveQuantityMode,
    baseRes,
    effectiveRate: params.effectiveRate,
    hubHasSelfByproduct,
    breedingModel: params.breedingModel ?? DEFAULT_BREEDING_MODEL,
    perCell,
  });

  return {
    rows: baseRes.rows,
    cols: baseRes.cols,
    cells: outCells,
    obstacles: baseRes.obstacles,
    boundaryMode: baseRes.boundaryMode,
    ...summarizeFlowerLayout(budget, outCells),
  };
}

/**
 * 多配方 / 多色杂交阵型统一求解器（自动兼容单配方 2 色、共享亲本星形 3~5 色，以及链式混种）。
 * - 共享亲本无副产物星形：先求二色布局，再按实测等效尝试贡献与目标优先级分配优质格位；
 * - 链式混种或含副产物风险的多配方组合：走通用 K 色拓扑分段、局部搜索与自同构对齐引擎。
 */
export function solveMultiRecipeFlowerLayout(
  params: SolveMultiRecipeParams,
  expanded = false,
  stop?: () => boolean,
): SolveMultiRecipeResult {
  if (stop?.()) throw new FlowerSearchInterrupted();
  const budget = flowerBudget(params);
  const { recipes, quantityMode: effectiveQuantityMode, totalCount, colorCounts } = budget;
  if (recipes.length === 0 || budget.insufficient) {
    const r = customSide(params.rows);
    const c = customSide(params.cols);
    return {
      rows: r,
      cols: c,
      cells: new Array(r * c).fill(null),
      obstacles: Array.from({ length: r * c }, (_, i) => Boolean(params.obstacles?.[i])),
      boundaryMode: params.spaceMode === 'unbounded' ? 'open_grass' : params.boundaryMode,
      parentColors: [],
      usedByColor: {},
      unusedByColor: {},
      totalUsed: 0,
      totalUnused: budget.insufficient ? totalCount : 0,
    };
  }

  const topology = getMultiRecipeTopology(recipes);
  const parentColors = topology.parentColors;
  const targetColorSet = new Set<FlowerColorId>(topology.targetColors);
  const unbounded = params.spaceMode === 'unbounded';

  if (recipes.length === 1) {
    const r0 = recipes[0];
    const selfCross = r0.parentA === r0.parentB;
    const reqA = selfCross && effectiveQuantityMode === 'auto_split' ? totalCount : colorCounts[r0.parentA]!;
    const reqB = selfCross ? 0 : colorCounts[r0.parentB]!;
    const res = solveOptimalFlowerLayout(
      {
        family: params.family,
        parentA: r0.parentA,
        parentB: r0.parentB,
        targetColor: r0.result,
        spaceMode: params.spaceMode,
        rows: params.rows,
        cols: params.cols,
        obstacles: params.obstacles,
        boundaryMode: params.boundaryMode,
        quantityMode: effectiveQuantityMode,
        countA: reqA,
        countB: reqB,
        totalCount,
        strictNoByproduct: params.strictNoByproduct,
        objective: params.objective,
        effectiveRate: params.effectiveRate,
        breedingModel: params.breedingModel,
      },
      expanded,
      stop,
    );
    return {
      rows: res.rows,
      cols: res.cols,
      cells: res.cells,
      obstacles: res.obstacles,
      boundaryMode: res.boundaryMode,
      ...summarizeFlowerLayout(budget, res.cells),
    };
  }

  const star = checkStarFastPath(params.family, topology, targetColorSet);
  if (star.canUse) {
    return solveStarFastPath(params, budget, topology, star.hubHasSelfByproduct, expanded, stop);
  }

  const perColorBudget = new Int32Array(parentColors.length);
  let targetTotal = 0;
  for (let i = 0; i < parentColors.length; i++) {
    const v = colorCounts[parentColors[i]]!;
    perColorBudget[i] = v;
    targetTotal += v;
  }
  if (effectiveQuantityMode === 'auto_split') targetTotal = totalCount;

  const openGrass = unbounded ? true : params.boundaryMode === 'open_grass';
  const needsSparse = params.strictNoByproduct && getMultiRecipeByproductColors(recipes).length > 0;
  const areaFactor = targetTotal <= 60 ? 3.2 : needsSparse ? 2.6 : 2.2;
  const maxSide = expanded ? EXPANDED_SEARCH_SIDE : MULTI_SEARCH_SIDE;
  const baseSide = Math.min(maxSide, Math.ceil(Math.sqrt(targetTotal * areaFactor)) + 3);
  const workRows = unbounded ? Math.max(6, baseSide) : customSide(params.rows);
  const workCols = unbounded ? Math.max(7, baseSide) : customSide(params.cols);
  const workObstacles = unbounded
    ? new Array<boolean>(workRows * workCols).fill(false)
    : Array.from({ length: workRows * workCols }, (_, i) => Boolean(params.obstacles?.[i]));

  const ctx = createFastMultiEvalContext(
    workRows, workCols, openGrass, params.family, parentColors, targetColorSet,
    params.effectiveRate, params.targetRanks, undefined, params.breedingModel,
  );
  ctx.stop = stop;
  const solve = (context: FastMultiEvalContext, balancedGrid?: Int8Array) =>
    solveMultiColorOnCanvas(
      context, workObstacles, effectiveQuantityMode, perColorBudget, targetTotal,
      params.strictNoByproduct, params.objective, expanded, balancedGrid,
    );
  const balancedGrid = ctx.rankCount > 1 ? solve({ ...ctx, rankCount: 1 }).grid : undefined;
  const sol = solve(ctx, balancedGrid);

  const output = unbounded
    ? cropUnboundedMultiGrid(params.family, parentColors, workRows, workCols, sol.grid)
    : {
        rows: workRows,
        cols: workCols,
        cells: Array.from(sol.grid, (v) =>
          v > 0 && v <= parentColors.length ? { family: params.family, color: parentColors[v - 1] } : null,
        ),
        obstacles: workObstacles,
      };

  return {
    ...output,
    boundaryMode: openGrass ? 'open_grass' : 'walled',
    ...summarizeFlowerLayout(budget, output.cells),
  };
}
