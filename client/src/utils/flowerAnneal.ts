import {
  createFastMultiEvalContext,
  fastEvaluateMultiGrid,
  getMultiRecipeTopology,
  isBetterScore,
  type CandidateScore,
  type SolveMultiRecipeParams,
  type SolveMultiRecipeResult,
} from './flowerHybrid';

const MAX_ANNEAL_CELLS = 260;

/** 确定性 xorshift32 伪随机数生成器，保证同一输入始终产生完全一致的布局。 */
function createRng(seed: number): () => number {
  let state = (seed | 0) || 0x6d2b79f5;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function hashGrid(
  grid: Int8Array,
  rows: number,
  cols: number,
  choices: number,
  objective: SolveMultiRecipeParams['objective'],
  strictNoByproduct: boolean,
): number {
  let h = 2166136261;
  h = Math.imul(h ^ rows, 16777619);
  h = Math.imul(h ^ cols, 16777619);
  h = Math.imul(h ^ choices, 16777619);
  h = Math.imul(h ^ (objective === 'max_expected' ? 1 : 2), 16777619);
  h = Math.imul(h ^ (strictNoByproduct ? 3 : 4), 16777619);
  for (let i = 0; i < grid.length; i++) {
    h = Math.imul(h ^ (grid[i] + 2), 16777619);
  }
  return h | 0;
}

function scalarEnergy(
  score: CandidateScore,
  strictNoByproduct: boolean,
  objective: SolveMultiRecipeParams['objective'],
): number {
  const byproductPenalty = strictNoByproduct ? 25 : 0.5;
  if (objective === 'max_expected') {
    return (
      score.expectedYield * 10
      + score.targetJudgments * 0.01
      - score.byproductJudgments * byproductPenalty
    );
  }
  return (
    score.targetJudgments
    + score.expectedYield * 0.05
    - score.byproductJudgments * byproductPenalty
  );
}

/**
 * 基于切比雪夫距离（八邻域）矩阵目标的确定性模拟退火（Simulated Annealing）深度优化。
 *
 * 在给定地形、障碍、花色库存与防串色约束下，通过两格互换、单格增删改色与三格轮换操作，
 * 跳出贪心/局部相邻互换的局部最优，寻找更高的目标判定数或期望产出。
 */
export function annealFlowerCandidate(
  params: SolveMultiRecipeParams,
  field: SolveMultiRecipeResult,
  onImprove: (grid: Int8Array, score: CandidateScore) => boolean,
): void {
  const { rows, cols, parentColors } = field;
  const cellCount = rows * cols;
  if (cellCount > MAX_ANNEAL_CELLS || parentColors.length === 0) return;

  const { targetColors } = getMultiRecipeTopology(params.recipes);
  const context = createFastMultiEvalContext(
    rows,
    cols,
    field.boundaryMode === 'open_grass',
    params.family,
    parentColors,
    new Set(targetColors),
    params.effectiveRate,
    params.targetRanks,
  );

  const grid = Int8Array.from(field.cells, (cell, i) =>
    field.obstacles[i] ? -1 : cell ? parentColors.indexOf(cell.color) + 1 : 0,
  );

  const free: number[] = [];
  for (let i = 0; i < cellCount; i++) {
    if (grid[i] >= 0) free.push(i);
  }
  if (free.length < 4) return;

  const choices = parentColors.length + 1;
  const remaining = [
    Infinity,
    ...parentColors.map(c =>
      params.quantityMode === 'fixed_pair' ? (field.unusedByColor[c] ?? 0) : Infinity,
    ),
  ];
  let spare = params.quantityMode === 'auto_split' ? field.totalUnused : Infinity;

  const trialChecks = context.rankCount > 1 ? new Array<number>(context.rankCount) : undefined;
  let curScore = fastEvaluateMultiGrid(grid, context, trialChecks);
  if (trialChecks) curScore.checksByRank = trialChecks.slice();
  let curEnergy = scalarEnergy(curScore, params.strictNoByproduct, params.objective);

  let bestScore = curScore;
  const bestGrid = grid.slice();
  const bestRemaining = remaining.slice();
  let bestSpare = spare;

  const rand = createRng(
    hashGrid(grid, rows, cols, choices, params.objective, params.strictNoByproduct),
  );

  // 按网格规模自适应分配退火步数，保证 Web Worker 内在数十至百余毫秒内完成
  const totalSteps = Math.min(18_000, Math.max(3_000, Math.floor(720_000 / cellCount)));
  const cycles = 2;
  const stepsPerCycle = Math.floor(totalSteps / cycles);
  const baseTemp = params.objective === 'max_expected' ? 1.8 : 2.2;
  const endTemp = 0.02;

  for (let cycle = 0; cycle < cycles; cycle++) {
    if (cycle > 0) {
      // 第二轮从迄今最优解温和回火，进一步精修
      grid.set(bestGrid);
      for (let c = 0; c < choices; c++) remaining[c] = bestRemaining[c];
      spare = bestSpare;
      curScore = bestScore;
      curEnergy = scalarEnergy(curScore, params.strictNoByproduct, params.objective);
    }

    const startTemp = cycle === 0 ? baseTemp : baseTemp * 0.45;
    const cooling = Math.pow(endTemp / startTemp, 1 / stepsPerCycle);
    let temp = startTemp;

    for (let step = 0; step < stepsPerCycle; step++) {
      temp *= cooling;
      const moveType = rand();

      if (moveType < 0.60) {
        // 1. 两格互换：保持各类花朵总数不变
        const i = free[Math.floor(rand() * free.length)];
        const j = free[Math.floor(rand() * free.length)];
        if (i === j || grid[i] === grid[j]) continue;

        const a = grid[i];
        const b = grid[j];
        grid[i] = b;
        grid[j] = a;

        const nextScore = fastEvaluateMultiGrid(grid, context, trialChecks);
        const nextEnergy = scalarEnergy(nextScore, params.strictNoByproduct, params.objective);
        const delta = nextEnergy - curEnergy;

        if (delta >= 0 || rand() < Math.exp(delta / temp)) {
          if (trialChecks) nextScore.checksByRank = trialChecks.slice();
          curScore = nextScore;
          curEnergy = nextEnergy;
          if (isBetterScore(nextScore, bestScore, params.strictNoByproduct, params.objective)) {
            if (onImprove(grid, nextScore)) {
              bestScore = nextScore;
              bestGrid.set(grid);
              for (let c = 0; c < choices; c++) bestRemaining[c] = remaining[c];
              bestSpare = spare;
            }
          }
        } else {
          grid[i] = a;
          grid[j] = b;
        }
      } else if (moveType < 0.85) {
        // 2. 单格增删/改色：允许利用未用完的库存或腾出空位解除受阻
        const i = free[Math.floor(rand() * free.length)];
        const oldV = grid[i];
        const newV = Math.floor(rand() * choices);
        if (newV === oldV) continue;

        const spareDelta = (oldV > 0 ? 1 : 0) - (newV > 0 ? 1 : 0);
        if (remaining[newV] <= 0 || spare + spareDelta < 0) continue;

        grid[i] = newV;
        remaining[oldV]++;
        remaining[newV]--;
        spare += spareDelta;

        const nextScore = fastEvaluateMultiGrid(grid, context, trialChecks);
        const nextEnergy = scalarEnergy(nextScore, params.strictNoByproduct, params.objective);
        const delta = nextEnergy - curEnergy;

        if (delta >= 0 || rand() < Math.exp(delta / temp)) {
          if (trialChecks) nextScore.checksByRank = trialChecks.slice();
          curScore = nextScore;
          curEnergy = nextEnergy;
          if (isBetterScore(nextScore, bestScore, params.strictNoByproduct, params.objective)) {
            if (onImprove(grid, nextScore)) {
              bestScore = nextScore;
              bestGrid.set(grid);
              for (let c = 0; c < choices; c++) bestRemaining[c] = remaining[c];
              bestSpare = spare;
            }
          }
        } else {
          grid[i] = oldV;
          remaining[newV]++;
          remaining[oldV]--;
          spare -= spareDelta;
        }
      } else {
        // 3. 三格轮换：跳出两格互换难以跨越的局部最优
        const i = free[Math.floor(rand() * free.length)];
        const j = free[Math.floor(rand() * free.length)];
        const k = free[Math.floor(rand() * free.length)];
        if (i === j || j === k || i === k) continue;
        const a = grid[i];
        const b = grid[j];
        const c = grid[k];
        if (a === b && b === c) continue;

        grid[i] = c;
        grid[j] = a;
        grid[k] = b;

        const nextScore = fastEvaluateMultiGrid(grid, context, trialChecks);
        const nextEnergy = scalarEnergy(nextScore, params.strictNoByproduct, params.objective);
        const delta = nextEnergy - curEnergy;

        if (delta >= 0 || rand() < Math.exp(delta / temp)) {
          if (trialChecks) nextScore.checksByRank = trialChecks.slice();
          curScore = nextScore;
          curEnergy = nextEnergy;
          if (isBetterScore(nextScore, bestScore, params.strictNoByproduct, params.objective)) {
            if (onImprove(grid, nextScore)) {
              bestScore = nextScore;
              bestGrid.set(grid);
              for (let col = 0; col < choices; col++) bestRemaining[col] = remaining[col];
              bestSpare = spare;
            }
          }
        } else {
          grid[i] = a;
          grid[j] = b;
          grid[k] = c;
        }
      }
    }
  }
}
