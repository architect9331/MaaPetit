import { describe, expect, it } from 'vitest';
import {
  computeEffectiveBreedingRate,
  createFastMultiEvalContext,
  createFastEvalContext,
  fastEvaluateGrid,
  estimateYieldDistribution,
  evaluateGarden,
  fastEvaluateMultiGrid,
  getFamilyRecipes,
  solveMultiRecipeFlowerLayout,
  type FlowerColorId,
  type FlowerFamilyId,
  type FlowerPlantCell,
} from '@/utils/flowerHybrid';
import {
  DEFAULT_YIELD_SAMPLE_COUNT,
  DEFAULT_YIELD_SEED,
  computeMutuallyExclusiveYieldDistribution,
  type YieldPlantInput,
} from '@/utils/flowerYield';

function plant(color: FlowerColorId, family: FlowerFamilyId = 'daisy'): FlowerPlantCell {
  return { family, color };
}

/**
 * 独立暴力枚举基准（直接模拟每一次判定的精确联合概率空间）：
 * 用于校验小阵型下 computeMutuallyExclusiveYieldDistribution / estimateYieldDistribution
 * 的全分布、期望与至少 1 株概率。
 */
function bruteForceEnumeratePmf(
  plants: ReadonlyArray<{ slots: number[]; targetChecks: number; byproductChecks: number }>,
  totalSlots: number,
  p: number,
): number[] {
  type Check = { slots: number[]; isTarget: boolean };
  const checks: Check[] = [];
  for (const pl of plants) {
    for (let i = 0; i < pl.targetChecks; i++) checks.push({ slots: pl.slots, isTarget: true });
    for (let i = 0; i < pl.byproductChecks; i++) checks.push({ slots: pl.slots, isTarget: false });
  }

  const slotT = new Int32Array(totalSlots);
  const slotB = new Int32Array(totalSlots);
  const maxYield = Math.min(
    checks.filter((c) => c.isTarget).length,
    totalSlots,
  );
  const pmf = new Array<number>(maxYield + 1).fill(0);

  function finish(prob: number) {
    // 各空位最终按 kT / (kT + kB) 独立决定是否产出目标花色
    let dp = [1];
    for (let s = 0; s < totalSlots; s++) {
      const kt = slotT[s];
      const kb = slotB[s];
      if (kt <= 0) continue;
      const win = kb === 0 ? 1 : kt / (kt + kb);
      const lose = 1 - win;
      const next = new Array<number>(dp.length + 1).fill(0);
      for (let k = 0; k < dp.length; k++) {
        next[k] += dp[k] * lose;
        next[k + 1] += dp[k] * win;
      }
      dp = next;
    }
    for (let k = 0; k < dp.length; k++) {
      if (k < pmf.length) pmf[k] += prob * dp[k];
    }
  }

  function dfs(idx: number, prob: number) {
    if (prob === 0) return;
    if (idx === checks.length) {
      finish(prob);
      return;
    }
    const ch = checks[idx];
    const d = ch.slots.length;
    dfs(idx + 1, prob * (1 - p));
    const hit = p / d;
    for (const s of ch.slots) {
      if (ch.isTarget) slotT[s]++;
      else slotB[s]++;
      dfs(idx + 1, prob * hit);
      if (ch.isTarget) slotT[s]--;
      else slotB[s]--;
    }
  }

  dfs(0, 1);
  return pmf;
}

describe('flowerYield mutually exclusive distribution model (Issue #1037)', () => {
  it('matches the exact minimal 3x4 white+yellow daisy benchmark from Issue #1037', () => {
    // 3×4 封闭花田，中间并排摆放白雏菊与黄雏菊，参考成功率 25%，无额外浇水加成
    // · · · ·
    // · 白 黄 ·
    // · · · ·
    const cells: Array<FlowerPlantCell | null> = new Array(12).fill(null);
    cells[5] = plant('white', 'daisy');
    cells[6] = plant('yellow', 'daisy');

    const est = estimateYieldDistribution(3, 4, cells, {
      boundaryMode: 'walled',
      targetFamily: 'daisy',
      targetColor: 'pastel_pink',
      baseRate: 0.25,
      guestWaterCount: 0,
      npcWaterCount: 0,
    });

    expect(est.estimationMethod).toBe('exact');
    expect(est.maxPossibleYield).toBe(2);
    expect(est.pmf).toHaveLength(3);
    expect(est.pmf[0]).toBeCloseTo(0.5625, 10);
    expect(est.pmf[1]).toBeCloseTo(0.375, 10);
    expect(est.pmf[2]).toBeCloseTo(0.0625, 10);
    expect(est.atLeastOneProb).toBeCloseTo(0.4375, 10);
    expect(est.expectedTargetYield).toBeCloseTo(0.5, 10);
    expect(est.collisionLoss).toBeCloseTo(0, 10);

    // 柱状图不给 3 株及以上分配非零概率
    expect(est.distribution.map((b) => b.label)).toEqual(['0', '1', '2']);
    expect(est.distribution[0].prob).toBeCloseTo(0.5625, 10);
    expect(est.distribution[1].prob).toBeCloseTo(0.375, 10);
    expect(est.distribution[2].prob).toBeCloseTo(0.0625, 10);

    const probSum = est.pmf.reduce((s, x) => s + x, 0);
    const distMean = est.pmf.reduce((s, x, k) => s + k * x, 0);
    expect(probSum).toBeCloseTo(1, 10);
    expect(distMean).toBeCloseTo(est.expectedTargetYield, 10);
  });

  it('matches brute-force joint enumeration for two plants competing on shared empty slots', () => {
    // 3×3 封闭花田，两株花斜角相邻并共享两个正交空位：
    // 白 · ·
    // · 黄 ·
    // · · ·
    // 白(0,0) 正交空位: (0,1), (1,0) -> 2 格
    // 黄(1,1) 正交空位: (0,1), (1,0), (1,2), (2,1) -> 4 格，共享 (0,1) 与 (1,0)
    const cells: Array<FlowerPlantCell | null> = new Array(9).fill(null);
    cells[0] = plant('white', 'daisy');
    cells[4] = plant('yellow', 'daisy');

    const est = estimateYieldDistribution(3, 3, cells, {
      boundaryMode: 'walled',
      targetFamily: 'daisy',
      targetColor: 'pastel_pink',
      baseRate: 0.25,
      guestWaterCount: 4,
      npcWaterCount: 4,
    });

    const p = est.effectiveRate;
    const expectedPmf = bruteForceEnumeratePmf(
      [
        { slots: [0, 1], targetChecks: 1, byproductChecks: 0 },
        { slots: [0, 1, 2, 3], targetChecks: 1, byproductChecks: 0 },
      ],
      4,
      p,
    );

    expect(est.estimationMethod).toBe('exact');
    expect(est.maxPossibleYield).toBe(2);
    expect(est.pmf).toHaveLength(expectedPmf.length);
    for (let k = 0; k < expectedPmf.length; k++) {
      expect(est.pmf[k]).toBeCloseTo(expectedPmf[k], 10);
    }
    const mean = expectedPmf.reduce((s, x, k) => s + k * x, 0);
    expect(est.expectedTargetYield).toBeCloseTo(mean, 10);
    expect(est.atLeastOneProb).toBeCloseTo(1 - expectedPmf[0], 10);
    expect(est.collisionLoss).toBeGreaterThan(0);
  });

  it('matches brute-force joint enumeration under target vs byproduct competition', () => {
    // 马齿苋（portulaca）目标 sunset (yellow+blush)，两株 blush 相邻触发副产物 pink_sunset
    // 3×3 封闭花田：
    // · B ·
    // B Y ·
    // · · ·
    // (0,1)=B 配对 (1,0)=B(副产物) 和 (1,1)=Y(目标)，正交空位 (0,0), (0,2)
    // (1,0)=B 配对 (0,1)=B(副产物) 和 (1,1)=Y(目标)，正交空位 (0,0), (2,0)
    // (1,1)=Y 配对 (0,1)=B(目标) 和 (1,0)=B(目标)，正交空位 (1,2), (2,1)
    const cells: Array<FlowerPlantCell | null> = new Array(9).fill(null);
    cells[1] = plant('blush', 'portulaca');
    cells[3] = plant('blush', 'portulaca');
    cells[4] = plant('yellow', 'portulaca');

    const est = estimateYieldDistribution(3, 3, cells, {
      boundaryMode: 'walled',
      targetFamily: 'portulaca',
      targetColor: 'sunset',
      baseRate: 0.2,
      guestWaterCount: 2,
      npcWaterCount: 0,
    });

    // 独立映射空位：(0,0)=0, (0,2)=1, (2,0)=2, (1,2)=3, (2,1)=4
    const expectedPmf = bruteForceEnumeratePmf(
      [
        { slots: [0, 1], targetChecks: 1, byproductChecks: 1 },
        { slots: [0, 2], targetChecks: 1, byproductChecks: 1 },
        { slots: [3, 4], targetChecks: 2, byproductChecks: 0 },
      ],
      5,
      est.effectiveRate,
    );

    expect(est.estimationMethod).toBe('exact');
    expect(est.maxPossibleYield).toBe(4);
    expect(est.pmf).toHaveLength(expectedPmf.length);
    for (let k = 0; k < expectedPmf.length; k++) {
      expect(est.pmf[k]).toBeCloseTo(expectedPmf[k], 10);
    }
    const mean = expectedPmf.reduce((s, x, k) => s + k * x, 0);
    expect(est.expectedTargetYield).toBeCloseTo(mean, 10);
    expect(est.pmf.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 10);
  });

  it('handles open grass vs walled boundaries, diagonal pairing, and multi-target mixes consistently', () => {
    // 2×2 开放草地 vs 封闭围墙：多目标冰凌花混种（白 + 橙 -> 奶黄，白 + 红 -> 奶桃）
    // W O
    // R ·
    const cells: Array<FlowerPlantCell | null> = [
      plant('white', 'winter_adonis'),
      plant('orange', 'winter_adonis'),
      plant('red', 'winter_adonis'),
      null,
    ];

    for (const boundaryMode of ['walled', 'open_grass'] as const) {
      const est = estimateYieldDistribution(2, 2, cells, {
        boundaryMode,
        targetFamily: 'winter_adonis',
        targetColors: ['cream', 'blush'],
        baseRate: 0.2,
        guestWaterCount: 1,
        npcWaterCount: 1,
      });

      const ev = evaluateGarden(2, 2, cells, {
        boundaryMode,
        targetFamily: 'winter_adonis',
        targetColors: ['cream', 'blush'],
      });

      expect(est.estimationMethod).toBe('exact');
      expect(est.maxPossibleYield).toBeLessThanOrEqual(
        Math.min(ev.targetJudgments, ev.activeSpawnSlots),
      );
      expect(est.pmf.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 10);
      const distMean = est.pmf.reduce((s, x, k) => s + k * x, 0);
      expect(distMean).toBeCloseTo(est.expectedTargetYield, 10);
      const perTargetSum = est.perTargetYields.reduce((s, t) => s + t.expectedYield, 0);
      expect(perTargetSum).toBeCloseTo(est.expectedTargetYield, 10);
      expect(est.perTargetYields).toHaveLength(2);
      // 对称构型下两目标期望相等
      expect(est.perTargetYields[0].expectedYield).toBeCloseTo(
        est.perTargetYields[1].expectedYield,
        10,
      );
    }

    // 封闭围墙下 W(0,0) 四向被围墙与 O/R 堵死，触发斜角兜底到 (1,1)，总有效空位 1 格
    const walledEv = evaluateGarden(2, 2, cells, {
      boundaryMode: 'walled',
      targetFamily: 'winter_adonis',
      targetColors: ['cream', 'blush'],
    });
    expect(walledEv.perCell[0]).toMatchObject({
      blocked: false,
      diagonalFallback: true,
      openNeighborCount: 1,
      targetJudgments: 2,
    });
    expect(walledEv.activeSpawnSlots).toBe(1);
  });

  it('uses orthogonal spawn first and only falls back to diagonal spawn when all 4 edges are blocked', () => {
    const P = plant('mauve', 'moon_rose');
    const options = {
      boundaryMode: 'walled',
      targetFamily: 'moon_rose',
      targetColor: 'black_velvet',
      baseRate: 0.1,
      guestWaterCount: 0,
      npcWaterCount: 0,
    } as const;

    // 情况 1：中心花株有 1 个正交空位 (0,1) 且也有斜角空位 (0,0)/(2,2) -> 必须只使用正交空位 (openNeighborCount = 1, diagonalFallback = false)
    // . . P
    // P P P
    // P P .
    const orthoFirst = [null, null, P, P, P, P, P, P, null];
    const ev1 = evaluateGarden(3, 3, orthoFirst, options);
    expect(ev1.perCell[4]).toMatchObject({
      blocked: false,
      diagonalFallback: false,
      openNeighborCount: 1,
      targetJudgments: 5,
    });

    // 情况 2：中心花株四向全堵，仅右下斜角 (2,2) 为空 -> 启用斜角兜底 (openNeighborCount = 1, diagonalFallback = true)
    // P P P
    // P P P
    // P P .
    const diagFallback = [P, P, P, P, P, P, P, P, null];
    const ev2 = evaluateGarden(3, 3, diagFallback, options);
    expect(ev2.perCell[4]).toMatchObject({
      blocked: false,
      diagonalFallback: true,
      openNeighborCount: 1,
      targetJudgments: 7,
    });
    expect(ev2.blockedCount).toBe(5);
    expect(ev2.activeSpawnSlots).toBe(1);
    const est2 = estimateYieldDistribution(3, 3, diagFallback, options);
    expect(est2.maxPossibleYield).toBe(1);
    expect(est2.expectedTargetYield).toBeCloseTo(1 - 0.9 ** ev2.targetJudgments, 10);

    // 情况 3：周围 8 格全部被堵死 -> 记为真正受阻 (blocked = true, diagonalFallback = false)
    const fullyBlocked = [P, P, P, P, P, P, P, P, P];
    const ev3 = evaluateGarden(3, 3, fullyBlocked, options);
    expect(ev3.blockedCount).toBe(9);
    expect(ev3.perCell[4]).toMatchObject({
      blocked: true,
      diagonalFallback: false,
      openNeighborCount: 0,
      targetJudgments: 0,
    });
    const est3 = estimateYieldDistribution(3, 3, fullyBlocked, options);
    expect(est3.expectedTargetYield).toBe(0);
    expect(est3.atLeastOneProb).toBe(0);
    expect(est3.maxPossibleYield).toBe(0);
  });

  it('keeps fastEvaluateMultiGrid aligned with diagonal fallback rules', () => {
    // 3×3 封闭：W 在 (0,0) 四向全堵，斜角 (1,1) 为空；O 在 (0,1)、R 在 (1,0) 正交相邻 (1,1)
    const grid = new Int8Array([1, 2, -1, 3, 0, -1, -1, -1, -1]);
    const colors: FlowerColorId[] = ['white', 'orange', 'red'];
    const targets: FlowerColorId[] = ['cream', 'blush'];
    const cells = Array.from(grid, (v) => (v > 0 ? plant(colors[v - 1], 'winter_adonis') : null));
    const obstacles = Array.from(grid, (v) => v < 0);

    const est = estimateYieldDistribution(3, 3, cells, {
      boundaryMode: 'walled',
      obstacles,
      targetFamily: 'winter_adonis',
      targetColors: targets,
      baseRate: 0.08,
      guestWaterCount: 0,
      npcWaterCount: 0,
    });
    const ctx = createFastMultiEvalContext(
      3,
      3,
      false,
      'winter_adonis',
      colors,
      new Set(targets),
      0.08,
      { cream: 1, blush: 2 },
    );
    const score = fastEvaluateMultiGrid(grid, ctx);
    expect(score).toMatchObject({ targetJudgments: 4, checksByRank: [2, 2], byproductJudgments: 0 });
    expect(est.activeSpawnSlots).toBe(1);
    expect(est.expectedTargetYield).toBeCloseTo(1 - 0.92 ** 4, 8);
    expect(score.expectedYield).toBeCloseTo(est.expectedTargetYield, 8);
  });

  it('uses deterministic seeded Monte Carlo on large coupled gardens with exact mean & bounded error', () => {
    // 16×16 开放草地双色密集棋盘（每 2 格留空），形成单个大型高前沿连通分量，触发确定性蒙特卡洛回退
    const rows = 16;
    const cols = 16;
    const cells: Array<FlowerPlantCell | null> = new Array(rows * cols).fill(null);
    for (let r = 1; r < rows - 1; r++) {
      for (let c = 1; c < cols - 1; c++) {
        if ((r + c) % 2 === 1) continue;
        cells[r * cols + c] = plant(r % 2 === 0 ? 'white' : 'yellow', 'daisy');
      }
    }

    const opts = {
      boundaryMode: 'open_grass' as const,
      targetFamily: 'daisy' as const,
      targetColor: 'pastel_pink' as const,
      baseRate: 0.08,
      guestWaterCount: 4,
      npcWaterCount: 0,
      seed: DEFAULT_YIELD_SEED,
      sampleCount: DEFAULT_YIELD_SAMPLE_COUNT,
    };

    const start = performance.now();
    const est1 = estimateYieldDistribution(rows, cols, cells, opts);
    const elapsedMs = performance.now() - start;
    const est2 = estimateYieldDistribution(rows, cols, cells, opts);

    expect(est1.estimationMethod).toBe('monte_carlo');
    expect(est1.sampleCount).toBe(DEFAULT_YIELD_SAMPLE_COUNT);
    // 相同种子完全确定
    expect(est1.pmf).toEqual(est2.pmf);
    expect(est1.atLeastOneProb).toBe(est2.atLeastOneProb);

    // 数学不变量：概率和为 1、支撑不超过 min(目标判定, 可用空位)、分布期望与展示期望一致
    const ev = evaluateGarden(rows, cols, cells, opts);
    expect(est1.maxPossibleYield).toBeLessThanOrEqual(
      Math.min(ev.targetJudgments, ev.activeSpawnSlots),
    );
    expect(est1.pmf.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 10);
    const distMean = est1.pmf.reduce((s, x, k) => s + k * x, 0);
    expect(distMean).toBeCloseTo(est1.expectedTargetYield, 8);
    expect(est1.distribution.reduce((s, b) => s + b.prob, 0)).toBeCloseTo(1, 10);

    // 不同随机种子对大样本的差异在合理误差范围内
    const estOtherSeed = estimateYieldDistribution(rows, cols, cells, {
      ...opts,
      seed: 0x12345678,
      sampleCount: 16384,
    });
    expect(estOtherSeed.expectedTargetYield).toBeCloseTo(est1.expectedTargetYield, 10);
    expect(Math.abs(estOtherSeed.atLeastOneProb - est1.atLeastOneProb)).toBeLessThan(0.02);
    // 大花田单次分布模拟耗时应保持轻量，避免阻塞交互
    expect(elapsedMs).toBeLessThan(500);
  });

  it('stays responsive on a 32x32 large garden edit', () => {
    const res = solveMultiRecipeFlowerLayout({
      family: 'winter_adonis',
      recipes: getFamilyRecipes('winter_adonis').slice(0, 1),
      spaceMode: 'custom',
      rows: 32,
      cols: 32,
      boundaryMode: 'open_grass',
      quantityMode: 'fixed_pair',
      colorCounts: { orange: 120, white: 120 },
      totalCount: 240,
      strictNoByproduct: true,
      objective: 'max_expected',
      effectiveRate: computeEffectiveBreedingRate(0.08, 4, 0),
    });

    const start = performance.now();
    const est = estimateYieldDistribution(res.rows, res.cols, res.cells, {
      obstacles: res.obstacles,
      boundaryMode: res.boundaryMode,
      targetFamily: 'winter_adonis',
      targetColor: 'cream',
      baseRate: 0.08,
      guestWaterCount: 4,
      npcWaterCount: 0,
    });
    const elapsedMs = performance.now() - start;

    expect(est.pmf.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 10);
    const distMean = est.pmf.reduce((s, x, k) => s + k * x, 0);
    expect(distMean).toBeCloseTo(est.expectedTargetYield, 8);
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('agrees with exact calculation across different Monte Carlo seeds on a verifiable medium component', () => {
    // 构造可通过精确计算核验的 2 株共用 1 空位场景，直接对比精确结果与固定种子大样本抽样
    const plants: YieldPlantInput[] = [
      { slots: [0, 1, 2], targetChecks: [{ targetIdx: 0, count: 2 }], totalTargetChecks: 2, byproductChecks: 0 },
      { slots: [2, 3, 4], targetChecks: [{ targetIdx: 0, count: 2 }], totalTargetChecks: 2, byproductChecks: 0 },
    ];
    const exact = computeMutuallyExclusiveYieldDistribution(plants, 5, 1, 0.3);
    expect(exact.estimationMethod).toBe('exact');
    const brute = bruteForceEnumeratePmf(
      [
        { slots: [0, 1, 2], targetChecks: 2, byproductChecks: 0 },
        { slots: [2, 3, 4], targetChecks: 2, byproductChecks: 0 },
      ],
      5,
      0.3,
    );
    expect(exact.pmf).toHaveLength(brute.length);
    for (let k = 0; k < brute.length; k++) {
      expect(exact.pmf[k]).toBeCloseTo(brute[k], 10);
    }
  });
});

describe('flower yield handoff regressions', () => {
  it.each([0.005, 0.08, 0.25, 0.5])('scores mixed-degree portulaca competition exactly at %f', rate => {
    const single = createFastEvalContext(3, 3, false, false, true, false, rate);
    const multi = createFastMultiEvalContext(3, 3, false, 'portulaca', ['blush', 'yellow'],
      new Set(['sunset']), rate, undefined);
    for (const layout of ['110020000', '011020100', '110020000']) {
      const grid = Int8Array.from(layout, Number);
      const cells = Array.from(grid, v => v ? plant(v === 1 ? 'blush' : 'yellow', 'portulaca') : null);
      const exact = estimateYieldDistribution(3, 3, cells, {
        boundaryMode: 'walled', targetFamily: 'portulaca', targetColor: 'sunset',
        baseRate: rate, guestWaterCount: 0, npcWaterCount: 0,
      });
      expect(exact.estimationMethod).toBe('exact');
      expect(fastEvaluateGrid(grid, single).expectedYield).toBeCloseTo(exact.expectedTargetYield, 12);
      expect(fastEvaluateMultiGrid(grid, multi).expectedYield).toBeCloseTo(exact.expectedTargetYield, 12);
    }
  });

  it.each([0.0001, 0.002])('preserves analytic zero mass and rare buckets at %f', p => {
    // One trial per plant, four adjacent slots. Collisions can only reduce the binomial yield.
    const plants: YieldPlantInput[] = [];
    for (let r = 1; r <= 14; r++) {
      for (let c = 1; c <= 14; c++) {
        if ((r + c) % 2) continue;
        const i = r * 16 + c;
        plants.push({ slots: [i - 16, i - 1, i + 1, i + 16], targetChecks: [{ targetIdx: 0, count: 1 }],
          totalTargetChecks: 1, byproductChecks: 0 });
      }
    }
    const result = computeMutuallyExclusiveYieldDistribution(plants, 256, 1, p, { sampleCount: 256 });
    const n = plants.length;
    expect(result.estimationMethod).toBe('monte_carlo');
    expect(result.atLeastOneProb).toBeCloseTo(1 - (1 - p) ** n, 13);
    expect(result.pmf.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(result.pmf.reduce((a, b, i) => a + i * b, 0)).toBeCloseTo(result.expectedTargetYield, 11);
    const tolerance = p < 0.001 ? 0.00001 : 0.005;
    expect(Math.abs(result.pmf[1] - n * p * (1 - p) ** (n - 1))).toBeLessThan(tolerance);
    expect(Math.abs(result.pmf[2] - n * (n - 1) / 2 * p ** 2 * (1 - p) ** (n - 2))).toBeLessThan(tolerance);
  });
});
