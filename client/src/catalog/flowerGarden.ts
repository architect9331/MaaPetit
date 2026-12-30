/**
 * 一块花田：谁和谁配对，能开出什么、开几朵，摆阵和手绘最大能有多大。
 *
 * 判定模型（社区实测，kazari-qwp/petit-planet-flower-breeding，2026-12-26/27，171 块田 / 890 株子代）：
 * - M3（默认，发起花锁定）：全田花株按随机顺位依次行动，每株至多主动发起 1 次，在周围 8 格未锁定的同花系邻株里随机选一株，
 *   没有配方的邻株也会被选中，因而抢占配对机会。没有配方或判定失败时只锁定发起的这株，成功时锁定双方并落苗。
 * - M1（候选对照，双亲锁定）：同样的顺位和选法，没有配方或失败时也锁定双方。哪个是对的还没有定论，两个都不是游戏源码。
 * - 出苗优先使用上下左右 4 格空位；当上下左右全部被占据或受阻时，兜底使用四个斜角空位。
 *   仅当周围 8 格均无有效空位时，本株才记为受阻（不发起判定，但仍可作为邻株的配对亲本）。
 * - 浇水加成（核验自客户端官方配置表 BFlowerGuestWaterParticipCfg / BFlowerNpcWaterParticipCfg）：
 *   好友帮浇水 1~4 次：+10% / +25% / +35% / +45%
 *   友邻(NPC)帮浇水 1~4 次：+15% / +25% / +35% / +50%
 */
import {
  FLOWER_RECIPES, flowerKey, getFamilyColorTiers, getFlowerIconName, getFlowerQualityIndex, trialRecipe,
  type FlowerColorId, type FlowerFamilyId, type FlowerRecipe,
} from './flowerHybrid';
import {
  computeEmpiricalYieldDistribution, DEFAULT_BREEDING_MODEL, EMPIRICAL_NEW_COLOR_SHARE, type BreedingModel,
  type EmpiricalNeighborEdge, type EmpiricalPlantInput, type QualityYieldBreakdown,
  type YieldDistributionOptions, type YieldEstimationMethod,
} from './flowerYield';

export interface FlowerPlantCell {
  family: FlowerFamilyId;
  color: FlowerColorId;
}

export type BoundaryMode = 'open_grass' | 'walled';

export type SpaceMode = 'unbounded' | 'custom';

/** 种着花的一块田 */
export interface PlantedGarden {
  rows: number;
  cols: number;
  cells: Array<FlowerPlantCell | null>;
  obstacles: boolean[];
  boundaryMode: BoundaryMode;
}

export const CUSTOM_GARDEN_MAX_SIZE = 32;

export const MAX_PLACEMENT_SIDE = 15;

/** 手绘地形的一边能有多长 */
export const customSide = (side: number) => Math.max(CUSTOM_GARDEN_MIN_SIZE, Math.min(CUSTOM_GARDEN_MAX_SIZE, side));

export const SPAWN_DIRS = [[-1, 0], [0, -1], [0, 1], [1, 0]] as const;

export const DIAG_SPAWN_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const;

/** 八方向配对偏移：低 4 位为正交方向，高 4 位为斜角方向。 */
export const PAIR_DIRS = [...SPAWN_DIRS, ...DIAG_SPAWN_DIRS] as const;

export const NEIGHBOR_DR8 = new Int8Array(PAIR_DIRS.map(([dr]) => dr));

export const NEIGHBOR_DC8 = new Int8Array(PAIR_DIRS.map(([, dc]) => dc));

// PAIR_DIRS 的低四位为正交方向，高四位为斜角。快速评估在扫描配对时同时收集空位。
export function preferredSpawnMask(empty: number): number {
  return (empty & 15) || empty;
}

export function resolveSpawnMask(
  r: number,
  c: number,
  isEmpty: (r: number, c: number) => boolean,
): number {
  let mask = 0;
  for (let di = 0; di < PAIR_DIRS.length; di++) {
    if (isEmpty(r + NEIGHBOR_DR8[di], c + NEIGHBOR_DC8[di])) mask |= 1 << di;
  }
  return preferredSpawnMask(mask);
}

/** 开放草地外仍有出苗位。仅不限空间的无障碍自动阵型可按花株占地判限。 */
export function canTrimForPlacement(
  spaceMode: SpaceMode, boundary: BoundaryMode,
  garden: Pick<GardenEvaluation, 'obstacleCount' | 'boundingBoxRows' | 'boundingBoxCols'>,
) {
  const { obstacleCount, boundingBoxRows, boundingBoxCols } = garden;
  return spaceMode === 'unbounded' && boundary === 'open_grass' && !obstacleCount &&
    boundingBoxRows > 0 && boundingBoxCols > 0 && Math.max(boundingBoxRows, boundingBoxCols) <= MAX_PLACEMENT_SIDE;
}

export interface CellEvalResult {
  judgments: number;
  targetJudgments: number;
  byproductJudgments: number;
  /** 周围 8 格中无配方的同花系邻株数（在 M1/M3 实测模型下会抢占本株的随机配对机会）。 */
  invalidNeighbors: number;
  /** 实际生效的出苗空位数（优先上下左右 1～4 格；四向全堵时兜底统计斜角 1～4 格；全堵为 0）。 */
  openNeighborCount: number;
  /** 是否因上下左右四向全被遮挡而启用了斜角出苗兜底。 */
  diagonalFallback: boolean;
  blocked: boolean;
  producedColors: FlowerColorId[];
}

export interface GardenEvaluationOptions {
  trialRoute?: string;
  obstacles?: ReadonlyArray<boolean>;
  boundaryMode?: BoundaryMode;
  targetFamily?: FlowerFamilyId;
  targetColor?: FlowerColorId;
  /** 多配方混种时可同时指定多个目标产出花色（优先级高于 targetColor） */
  targetColors?: ReadonlyArray<FlowerColorId>;
  breedingModel?: BreedingModel;
}

export interface GardenEvaluation {
  totalJudgments: number;
  targetJudgments: number;
  byproductJudgments: number;
  /** 全盘活跃花株指向无配方同花系邻株的有向邻接总数（反映无效同种干扰强度）。 */
  invalidNeighborPairs: number;
  plantedCount: number;
  blockedCount: number;
  obstacleCount: number;
  playableCount: number;
  activeSpawnSlots: number;
  boundingBoxRows: number;
  boundingBoxCols: number;
  spawnCompetition: number[];
  perCell: CellEvalResult[];
  outcomeCounts: Array<{
    family: FlowerFamilyId;
    color: FlowerColorId;
    judgments: number;
    isTarget: boolean;
  }>;
}

export interface YieldDistributionBin {
  count: number;
  label: string;
  prob: number;
}

export interface PerTargetYield {
  family: FlowerFamilyId;
  color: FlowerColorId;
  judgments: number;
  expectedYield: number;
}

export interface YieldEstimate {
  breedingModel: BreedingModel;
  newColorShare: number;
  baseRate: number;
  guestBonusPct: number;
  npcBonusPct: number;
  effectiveRate: number;
  effectiveTargetAttempts: number;
  rawExpectedTarget: number;
  expectedTargetYield: number;
  expectedByproductYield: number;
  expectedCloneYield: number;
  expectedTotalOffspring: number;
  atLeastOneProb: number;
  activeSpawnSlots: number;
  maxPossibleYield: number;
  estimationMethod: YieldEstimationMethod;
  sampleCount?: number;
  pmf: number[];
  distribution: YieldDistributionBin[];
  perTargetYields: PerTargetYield[];
  /** M1/M3 实测模型下的分品质（白/蓝/紫/金）新色与亲本复制联合分布，用于共享每日限额试算。 */
  byQuality: QualityYieldBreakdown[];
}

export const WATER_BONUS_INFO = {
  guest: [
    { count: 1, percent: 10 },
    { count: 2, percent: 25 },
    { count: 3, percent: 35 },
    { count: 4, percent: 45 },
  ],
  npc: [
    { count: 1, percent: 15 },
    { count: 2, percent: 25 },
    { count: 3, percent: 35 },
    { count: 4, percent: 50 },
  ],
} as const;

function findMatchingRecipes(
  a: FlowerPlantCell,
  b: FlowerPlantCell,
  trialRoute?: string,
): FlowerRecipe[] {
  if (a.family !== b.family) return [];
  // A disputed alternative replaces the product of that pair for this simulation only.
  const trial = trialRecipe(trialRoute);
  if (trial?.family === a.family && ((a.color === trial.parentA && b.color === trial.parentB) ||
    (a.color === trial.parentB && b.color === trial.parentA))) return [trial];
  return FLOWER_RECIPES.filter(
    (r) =>
      r.family === a.family &&
      ((r.parentA === a.color && r.parentB === b.color) ||
        (r.parentA === b.color && r.parentB === a.color)),
  );
}

/** 根据官方浇水次数表查询加成百分比（0~4 次） */
export function getWaterBonusPct(type: 'guest' | 'npc', count: number): number {
  const clamped = Math.max(0, Math.min(4, Math.floor(count)));
  if (clamped === 0) return 0;
  return WATER_BONUS_INFO[type][clamped - 1].percent;
}

/** 结合可调基础参考概率与官方浇水倍率，计算单次判定参考成功率 */
export function computeEffectiveBreedingRate(
  baseRate: number,
  guestWaterCount: number,
  npcWaterCount: number,
): number {
  const safeBase = Math.max(0.005, Math.min(0.95, baseRate));
  const guestPct = getWaterBonusPct('guest', guestWaterCount);
  const npcPct = getWaterBonusPct('npc', npcWaterCount);
  return Math.min(0.95, safeBase * (1 + (guestPct + npcPct) / 100));
}

/** 计算整块花田的杂交判定次数、串色副产物与产出分布。 */
export function evaluateGarden(
  rows: number,
  cols: number,
  cells: ReadonlyArray<FlowerPlantCell | null>,
  options: GardenEvaluationOptions = {},
): GardenEvaluation {
  const total = rows * cols;
  const obstacles = options.obstacles;
  const boundaryMode: BoundaryMode = options.boundaryMode ?? 'walled';
  const targetColorSet =
    options.targetColors && options.targetColors.length > 0
      ? new Set<FlowerColorId>(options.targetColors)
      : options.targetColor !== undefined
        ? new Set<FlowerColorId>([options.targetColor])
        : null;
  const hasTarget = options.targetFamily !== undefined && targetColorSet !== null;

  const spawnCompetition = new Array<number>(total).fill(0);
  const perCell: CellEvalResult[] = new Array(total);
  let totalJudgments = 0;
  let targetJudgments = 0;
  let byproductJudgments = 0;
  let invalidNeighborPairs = 0;
  let plantedCount = 0;
  let blockedCount = 0;
  let obstacleCount = 0;
  let minR = rows;
  let maxR = -1;
  let minC = cols;
  let maxC = -1;

  const activeSpawnKeys = new Set<string>();
  const outcomeMap = new Map<
    string,
    { family: FlowerFamilyId; color: FlowerColorId; judgments: number; isTarget: boolean }
  >();

  const isEmpty = (r: number, c: number): boolean => {
    if (r < 0 || r >= rows || c < 0 || c >= cols) {
      return boundaryMode === 'open_grass';
    }
    const idx = r * cols + c;
    return !obstacles?.[idx] && cells[idx] === null;
  };

  for (let i = 0; i < total; i++) {
    if (obstacles?.[i]) {
      obstacleCount++;
      perCell[i] = {
        judgments: 0,
        targetJudgments: 0,
        byproductJudgments: 0,
        invalidNeighbors: 0,
        openNeighborCount: 0,
        diagonalFallback: false,
        blocked: false,
        producedColors: [],
      };
      continue;
    }
    const plant = cells[i];
    if (!plant) {
      perCell[i] = {
        judgments: 0,
        targetJudgments: 0,
        byproductJudgments: 0,
        invalidNeighbors: 0,
        openNeighborCount: 0,
        diagonalFallback: false,
        blocked: false,
        producedColors: [],
      };
      continue;
    }
    plantedCount++;
    const r = Math.floor(i / cols);
    const c = i % cols;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;

    const mask = resolveSpawnMask(r, c, isEmpty);
    const diagonalFallback = mask > 15;
    const openNeighborCoords: Array<[number, number]> = [];
    for (let di = 0; di < PAIR_DIRS.length; di++) {
      if (mask & (1 << di)) openNeighborCoords.push([r + NEIGHBOR_DR8[di], c + NEIGHBOR_DC8[di]]);
    }

    if (openNeighborCoords.length === 0) {
      blockedCount++;
      perCell[i] = {
        judgments: 0,
        targetJudgments: 0,
        byproductJudgments: 0,
        invalidNeighbors: 0,
        openNeighborCount: 0,
        diagonalFallback: false,
        blocked: true,
        producedColors: [],
      };
      continue;
    }

    let count = 0;
    let cellTarget = 0;
    let cellByproduct = 0;
    let cellInvalid = 0;
    const produced = new Set<FlowerColorId>();

    for (const [dr, dc] of PAIR_DIRS) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
      const nIdx = nr * cols + nc;
      if (obstacles?.[nIdx]) continue;
      const neighbor = cells[nIdx];
      if (!neighbor) continue;
      const matches = findMatchingRecipes(plant, neighbor, options.trialRoute);
      if (matches.length === 0) {
        if (neighbor.family === plant.family) {
          cellInvalid++;
          invalidNeighborPairs++;
        }
        continue;
      }
      count++;
      totalJudgments++;
      let matchedTarget = false;
      for (const m of matches) {
        const isT =
          !hasTarget ||
          (m.family === options.targetFamily && (targetColorSet?.has(m.result) ?? false));
        if (isT) matchedTarget = true;
        produced.add(m.result);
        const key = flowerKey(m.family, m.result);
        const existing = outcomeMap.get(key);
        if (existing) {
          existing.judgments++;
        } else {
          outcomeMap.set(key, {
            family: m.family,
            color: m.result,
            judgments: 1,
            isTarget: isT,
          });
        }
      }
      if (matchedTarget) {
        cellTarget++;
        targetJudgments++;
      } else {
        cellByproduct++;
        byproductJudgments++;
      }
    }

    if (count > 0) {
      for (const [er, ec] of openNeighborCoords) {
        if (er >= 0 && ec >= 0 && er < rows && ec < cols) spawnCompetition[er * cols + ec] += count;
        activeSpawnKeys.add(`${er},${ec}`);
      }
    }

    perCell[i] = {
      judgments: count,
      targetJudgments: cellTarget,
      byproductJudgments: cellByproduct,
      invalidNeighbors: cellInvalid,
      openNeighborCount: openNeighborCoords.length,
      diagonalFallback,
      blocked: false,
      producedColors: Array.from(produced),
    };
  }

  const outcomeCounts = Array.from(outcomeMap.values()).sort((a, b) => {
    if (a.isTarget !== b.isTarget) return a.isTarget ? -1 : 1;
    return b.judgments - a.judgments;
  });

  return {
    totalJudgments,
    targetJudgments: hasTarget ? targetJudgments : totalJudgments,
    byproductJudgments: hasTarget ? byproductJudgments : 0,
    invalidNeighborPairs,
    plantedCount,
    blockedCount,
    obstacleCount,
    playableCount: total - obstacleCount,
    activeSpawnSlots: activeSpawnKeys.size,
    boundingBoxRows: maxR >= minR ? maxR - minR + 1 : 0,
    boundingBoxCols: maxC >= minC ? maxC - minC + 1 : 0,
    spawnCompetition,
    perCell,
    outcomeCounts,
  };
}

/** 将离散 PMF 合并为柱状展示桶：0, 1, ..., maxExplicit (超出时合并为 maxExplicit+)。 */
function buildYieldDistributionBins(pmf: readonly number[]): YieldDistributionBin[] {
  const maxYield = Math.max(0, pmf.length - 1);
  const maxExplicit = Math.min(5, maxYield);
  const distribution: YieldDistributionBin[] = [];
  for (let k = 0; k < maxExplicit; k++) {
    distribution.push({
      count: k,
      label: `${k}`,
      prob: pmf[k] ?? 0,
    });
  }
  let tailProb = 0;
  for (let k = maxExplicit; k < pmf.length; k++) {
    tailProb += pmf[k];
  }
  distribution.push({
    count: maxExplicit,
    label: maxYield > maxExplicit ? `${maxExplicit}+` : `${maxExplicit}`,
    prob: tailProb,
  });
  return distribution;
}

/**
 * 估算当前阵型在指定杂交模型、参考概率与浇水加成下的次日目标花色产出期望与概率分布：
 * - breedingModel = 'm3' / 'm1'：按社区实测逐株选邻锁定模型（含无效同种邻株抢占与亲本复制分品质统计）；
 */
export function estimateYieldDistribution(
  rows: number,
  cols: number,
  cells: ReadonlyArray<FlowerPlantCell | null>,
  options: GardenEvaluationOptions &
    YieldDistributionOptions & {
      baseRate: number;
      guestWaterCount: number;
      npcWaterCount: number;
      newColorShare?: number;
    },
): YieldEstimate {
  const breedingModel: BreedingModel = options.breedingModel ?? DEFAULT_BREEDING_MODEL;
  const boundaryMode: BoundaryMode = options.boundaryMode ?? 'walled';
  const obstacles = options.obstacles;
  const guestBonusPct = getWaterBonusPct('guest', options.guestWaterCount);
  const npcBonusPct = getWaterBonusPct('npc', options.npcWaterCount);
  const effectiveRate = computeEffectiveBreedingRate(
    options.baseRate,
    options.guestWaterCount,
    options.npcWaterCount,
  );
  const evalResult = evaluateGarden(rows, cols, cells, options);
  const targetColorSet =
    options.targetColors && options.targetColors.length > 0
      ? new Set<FlowerColorId>(options.targetColors)
      : options.targetColor !== undefined
        ? new Set<FlowerColorId>([options.targetColor])
        : null;
  const hasTarget = options.targetFamily !== undefined && targetColorSet !== null;

  const isEmpty = (r: number, c: number): boolean => {
    if (r < 0 || r >= rows || c < 0 || c >= cols) {
      return boundaryMode === 'open_grass';
    }
    const idx = r * cols + c;
    return !obstacles?.[idx] && cells[idx] === null;
  };

  const targetOutcomes = evalResult.outcomeCounts.filter((o) => o.isTarget);
  const targetKeyToIdx = new Map<string, number>();
  for (let i = 0; i < targetOutcomes.length; i++) {
    targetKeyToIdx.set(flowerKey(targetOutcomes[i].family, targetOutcomes[i].color), i);
  }

    const newColorShare = Math.max(
      0,
      Math.min(1, options.newColorShare ?? EMPIRICAL_NEW_COLOR_SHARE),
    );
    const totalCells = rows * cols;
    const cellToPlantIdx = new Int32Array(totalCells).fill(-1);
    const plantedIndices: number[] = [];
    for (let i = 0; i < totalCells; i++) {
      if (obstacles?.[i] || !cells[i]) continue;
      cellToPlantIdx[i] = plantedIndices.length;
      plantedIndices.push(i);
    }

    const slotKeyToId = new Map<string, number>();
    const getSlotId = (er: number, ec: number): number => {
      const key = `${er},${ec}`;
      let id = slotKeyToId.get(key);
      if (id === undefined) {
        id = slotKeyToId.size;
        slotKeyToId.set(key, id);
      }
      return id;
    };

    const empPlants: EmpiricalPlantInput[] = plantedIndices.map((cellIdx) => {
      const plant = cells[cellIdx]!;
      const r = Math.floor(cellIdx / cols);
      const c = cellIdx % cols;
      const orthoSlots: number[] = [];
      const diagSlots: number[] = [];
      for (let di = 0; di < SPAWN_DIRS.length; di++) {
        const er = r + SPAWN_DIRS[di][0];
        const ec = c + SPAWN_DIRS[di][1];
        if (isEmpty(er, ec)) orthoSlots.push(getSlotId(er, ec));
      }
      for (let di = 0; di < DIAG_SPAWN_DIRS.length; di++) {
        const er = r + DIAG_SPAWN_DIRS[di][0];
        const ec = c + DIAG_SPAWN_DIRS[di][1];
        if (isEmpty(er, ec)) diagSlots.push(getSlotId(er, ec));
      }

      const neighbors: EmpiricalNeighborEdge[] = [];
      for (const [dr, dc] of PAIR_DIRS) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const nIdx = nr * cols + nc;
        const neighborPlantIdx = cellToPlantIdx[nIdx];
        if (neighborPlantIdx === -1) continue;
        const neighbor = cells[nIdx]!;
        if (neighbor.family !== plant.family) continue;

        const matches = findMatchingRecipes(plant, neighbor, options.trialRoute);
        if (matches.length === 0) {
          neighbors.push({
            neighborIdx: neighborPlantIdx,
            recipeKind: 0,
            targetIdx: -1,
            resultQuality: 0,
          });
          continue;
        }
        // Each canonical (family, parentA, parentB) pair in FLOWER_RECIPES has a unique result
        // (and trialRoute substitutes that single outcome); prefer a target-matching recipe defensively
        // if multiple outcomes are ever registered for the same parent pair.
        const m =
          matches.find(
            (r) =>
              !hasTarget ||
              (r.family === options.targetFamily && (targetColorSet?.has(r.result) ?? false)),
          ) ?? matches[0];
        const isT =
          !hasTarget ||
          (m.family === options.targetFamily && (targetColorSet?.has(m.result) ?? false));
        const tk = flowerKey(m.family, m.result);
        const tIdx = isT ? (targetKeyToIdx.get(tk) ?? -1) : -1;
        neighbors.push({
          neighborIdx: neighborPlantIdx,
          recipeKind: isT && tIdx !== -1 ? 1 : 2,
          targetIdx: tIdx,
          resultQuality: getFlowerQualityIndex(m.family, m.result),
        });
      }

      return {
        quality: getFlowerQualityIndex(plant.family, plant.color),
        orthoSlots,
        diagSlots,
        neighbors,
      };
    });

    const empRes = computeEmpiricalYieldDistribution(
      empPlants,
      slotKeyToId.size,
      targetOutcomes.length,
      breedingModel,
      effectiveRate,
      { seed: options.seed, sampleCount: options.sampleCount, newColorShare },
    );

    const rawExpectedTarget = empRes.effectiveTargetAttempts * effectiveRate * newColorShare;
    const perTargetYields: PerTargetYield[] = targetOutcomes.map((o, idx) => ({
      family: o.family,
      color: o.color,
      judgments: o.judgments,
      expectedYield: empRes.perTargetExpected[idx] ?? 0,
    }));

    return {
      breedingModel,
      newColorShare,
      baseRate: options.baseRate,
      guestBonusPct,
      npcBonusPct,
      effectiveRate,
      effectiveTargetAttempts: empRes.effectiveTargetAttempts,
      rawExpectedTarget,
      expectedTargetYield: empRes.expectedTargetYield,
      expectedByproductYield: empRes.expectedByproductYield,
      expectedCloneYield: empRes.expectedCloneYield,
      expectedTotalOffspring: empRes.expectedTotalOffspring,
      atLeastOneProb: empRes.atLeastOneProb,
      activeSpawnSlots: evalResult.activeSpawnSlots,
      maxPossibleYield: empRes.maxPossibleYield,
      estimationMethod: empRes.estimationMethod,
      ...(empRes.sampleCount !== undefined ? { sampleCount: empRes.sampleCount } : {}),
      pmf: empRes.pmf,
      distribution: buildYieldDistributionBins(empRes.pmf),
      perTargetYields,
      byQuality: empRes.byQuality,
    };
}

/** 一个区块的承载，每株花占多少，所以最多放几株 */
export const CHUNK_LOAD_LIMIT = 10_000;

export const FLOWER_LOAD = 75;

export const CHUNK_FLOWER_CAP = Math.floor(CHUNK_LOAD_LIMIT / FLOWER_LOAD);

export const CUSTOM_GARDEN_MIN_SIZE = 3;

export function exceedsPlacementLimit(rows: number, cols: number) {
  return rows > MAX_PLACEMENT_SIDE || cols > MAX_PLACEMENT_SIDE;
}

/** 只调整展示和摆放的矩形，保留原始搜索窗口及其逐格续算键。 */
export function flowerPlacementLayout(spaceMode: SpaceMode, layout: PlantedGarden): PlantedGarden {
  const { rows, cols, cells, obstacles, boundaryMode } = layout;
  if (!exceedsPlacementLimit(rows, cols) || spaceMode !== 'unbounded' ||
      cells.length !== rows * cols || obstacles.length !== cells.length) return layout;

  let top = rows, left = cols, bottom = -1, right = -1, obstacleCount = 0;
  cells.forEach((cell, i) => {
    if (obstacles[i]) obstacleCount++;
    if (!cell) return;
    const row = Math.floor(i / cols), col = i % cols;
    top = Math.min(top, row);
    bottom = Math.max(bottom, row);
    left = Math.min(left, col);
    right = Math.max(right, col);
  });
  const boundingBoxRows = bottom - top + 1, boundingBoxCols = right - left + 1;
  if (!canTrimForPlacement(spaceMode, boundaryMode, { obstacleCount, boundingBoxRows, boundingBoxCols })) return layout;

  // 窄阵尽量保留到手绘可恢复的最小边长，不扩大原阵。
  const height = Math.min(rows, Math.max(CUSTOM_GARDEN_MIN_SIZE, boundingBoxRows));
  const width = Math.min(cols, Math.max(CUSTOM_GARDEN_MIN_SIZE, boundingBoxCols));
  top = Math.min(top, rows - height);
  left = Math.min(left, cols - width);
  const trimmed = Array.from({ length: height * width }, (_, i) =>
    cells[(top + Math.floor(i / width)) * cols + left + i % width]);
  return { rows: height, cols: width, cells: trimmed, obstacles: Array<boolean>(trimmed.length).fill(false), boundaryMode };
}

export function placementCells(cells: readonly (FlowerPlantCell | null)[], obstacles: readonly boolean[]) {
  return cells.map((cell, index) =>
    cell && !obstacles[index] ? getFlowerIconName(cell.family, cell.color) : null);
}

/** 每种花要几株 */
export function requirements(cells: readonly (FlowerPlantCell | null)[], obstacles: readonly boolean[] = []) {
  const result: Record<string, number> = {};
  cells.forEach((cell, i) => {
    if (!cell || obstacles[i]) return;
    const key = flowerKey(cell.family, cell.color);
    result[key] = (result[key] ?? 0) + 1;
  });
  return result;
}

/**
 * 社区实测暂定每日品质限额（2026-12-26/27 口径，待进一步核实）：
 * 普通（白）10 / 蓝 10 / 紫 8 / 金 6；新花色与亲本复制共享对应产出品质的当日限额。
 */
export const COMMUNITY_DAILY_CAPS = [10, 10, 8, 6] as const;

export function cappedYield(pmf: number[], limit: number, used: number) {
  const remaining = Math.max(0, Math.floor(limit - used));
  let expected = 0, hit = 0;
  pmf.forEach((prob, k) => {
    expected += prob * Math.min(k, remaining);
    if (k >= remaining) hit += prob;
  });
  return { remaining, expected, hit };
}

/**
 * 新花色与亲本复制共享同一品质当日限额时的截断期望估算。
 * 设该品质总产出分布为 pmfTotal[n]，且在总产出恰好为 n 时的目标新色概率质量之和为 targetMassByTotal[n]：
 * 随机结算次序下，触顶后剩余名额在 n 株同品质后代中均匀分配，因此
 *   E[目标_限额后] = Σ_{n>=1} targetMassByTotal[n] * min(1, remaining / n)
 *   E[总产_限额后] = Σ_{n>=0} pmfTotal[n] * min(n, remaining)
 */
export function cappedSharedYield(
  pmfTotal: readonly number[],
  targetMassByTotal: readonly number[],
  limit: number,
  used: number,
) {
  const remaining = Math.max(0, Math.floor(limit - used));
  let cappedTotal = 0;
  let cappedTarget = 0;
  let hit = 0;
  for (let n = 0; n < pmfTotal.length; n++) {
    const prob = pmfTotal[n] ?? 0;
    if (prob > 0) {
      cappedTotal += prob * Math.min(n, remaining);
      if (n >= remaining) hit += prob;
    }
    const tMass = targetMassByTotal[n] ?? 0;
    if (n > 0 && tMass > 0 && remaining > 0) {
      cappedTarget += tMass * Math.min(1, remaining / n);
    }
  }
  return { remaining, cappedTotal, cappedTarget, hit };
}

export interface GardenSnapshot {
  family: FlowerFamilyId;
  rows: number;
  cols: number;
  cells: (FlowerColorId | null)[];
  obstacles: boolean[];
  boundaryMode: BoundaryMode;
  targets: FlowerColorId[];
  trialRoute?: string;
}

export function validSnapshot(value: GardenSnapshot): boolean {
  if (!value || typeof value.family !== 'string' || ![value.rows, value.cols].every(n => Number.isInteger(n) && n > 0 && n <= 128) ||
      !Array.isArray(value.cells) || !Array.isArray(value.obstacles) ||
      value.cells.length !== value.rows * value.cols || value.obstacles.length !== value.cells.length ||
      !['open_grass', 'walled'].includes(value.boundaryMode) ||
      !Array.isArray(value.targets) || !value.targets.length || value.targets.length > 32 ||
      !value.obstacles.every(x => typeof x === 'boolean')) return false;
  const colors = new Set(getFamilyColorTiers(value.family).map(({ color }) => color));
  const valid = (c: FlowerColorId) => colors.has(c);
  return value.cells.every(c => c === null || valid(c)) && value.targets.every(valid);
}

/** Older unbounded layouts can be 2×2. Pad them without moving planted cells. */
export function padSnapshotForManualLayout(g: GardenSnapshot): GardenSnapshot {
  const rows = Math.max(3, g.rows);
  const cols = Math.max(3, g.cols);
  if (rows === g.rows && cols === g.cols) return g;
  const top = Math.floor((rows - g.rows) / 2);
  const left = Math.floor((cols - g.cols) / 2);
  const cells = Array<FlowerColorId | null>(rows * cols).fill(null);
  const obstacles = Array<boolean>(rows * cols).fill(false);
  for (let row = 0; row < g.rows; row++) for (let col = 0; col < g.cols; col++) {
    const from = row * g.cols + col;
    const to = (row + top) * cols + col + left;
    cells[to] = g.cells[from];
    obstacles[to] = g.obstacles[from];
  }
  return { ...g, rows, cols, cells, obstacles };
}

// Keep one cell of padding around plants, so clipping never removes a potential spawn slot.
export function compactGarden(g: GardenSnapshot): GardenSnapshot {
  const occupied = g.cells.flatMap((c, i) => c || g.obstacles[i] ? [i] : []);
  if (!occupied.length || Math.min(g.rows, g.cols) < 3) return g;
  const bounds = (coords: number[], size: number) => {
    const start = Math.max(0, Math.min(...coords) - 1);
    const end = Math.min(size, Math.max(3, Math.max(...coords) + 2));
    return [Math.min(start, end - 3), end];
  };
  const [top, bottom] = bounds(occupied.map(i => Math.floor(i / g.cols)), g.rows);
  const [left, right] = bounds(occupied.map(i => i % g.cols), g.cols);
  const rows = bottom - top, cols = right - left;
  const indices = Array.from({ length: rows * cols }, (_, i) => (top + Math.floor(i / cols)) * g.cols + left + i % cols);
  return { ...g, rows, cols, cells: indices.map(i => g.cells[i]), obstacles: indices.map(i => g.obstacles[i]) };
}
