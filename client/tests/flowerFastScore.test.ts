import { describe, expect, it } from 'vitest';
import {
  FLOWER_RECIPES,
  FlowerSearchInterrupted,
  TRIAL_RECIPES,
  computeEffectiveBreedingRate,
  createFastEvalContext,
  createFastMultiEvalContext,
  estimateYieldDistribution,
  evaluateGarden,
  fastEvaluateGrid,
  fastEvaluateMultiGrid,
  getFamilyRecipes,
  getMultiRecipeTopology,
  solveMultiRecipeFlowerLayout,
  type FlowerRecipe,
  type SolveMultiRecipeParams,
} from '../src/utils/flowerHybrid';

// Independent 3×3 oracle. Enumerate coordinates, retain the orthogonal slots when
// present, then multiply miss probabilities one directed check at a time.
function naive(grid: Int8Array, open: boolean, self: boolean, rate: number) {
  const misses = new Float64Array(25).fill(1);
  let judgments = 0;
  for (let i = 0; i < 9; i++) {
    if (grid[i] <= 0) continue;
    let pairs = 0;
    const orthogonal: number[] = [], diagonal: number[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const r = Math.floor(i / 3) + dy, c = i % 3 + dx;
        const v = r < 0 || c < 0 || r >= 3 || c >= 3 ? (open ? 0 : -1) : grid[r * 3 + c];
        if (!v) (dx && dy ? diagonal : orthogonal).push((r + 1) * 5 + c + 1);
        if (v > 0 && (self || v !== grid[i])) pairs++;
      }
    }
    const slots = orthogonal.length ? orthogonal : diagonal;
    if (!slots.length) continue;
    judgments += pairs;
    for (const s of slots) {
      for (let n = 0; n < pairs; n++) misses[s] *= 1 - rate / slots.length;
    }
  }
  return { judgments, expected: misses.reduce((sum, x) => sum + (1 - x), 0) };
}

describe('flower scoring equivalence', () => {
  it.each([
    getFamilyRecipes('winter_adonis').slice(0, 1),
    getFamilyRecipes('winter_adonis').slice(0, 2),
    getFamilyRecipes('violet').slice(0, 3),
  ].map(recipes => ({ kind: getMultiRecipeTopology(recipes).kind, recipes })))(
    'interrupts the $kind canvas search without changing a completed run', ({ recipes }) => {
      const params: SolveMultiRecipeParams = {
        family: recipes[0].family, recipes, targetRanks: { primrose: 1 },
        rows: 7, cols: 7, spaceMode: 'custom', boundaryMode: 'open_grass',
        quantityMode: 'auto_split', totalCount: 20, colorCounts: {},
        objective: 'max_expected', effectiveRate: 0.08, strictNoByproduct: true,
      };
      let polls = 0;
      expect(() => solveMultiRecipeFlowerLayout(params, true, () => ++polls === 4))
        .toThrow(FlowerSearchInterrupted);
      const expected = solveMultiRecipeFlowerLayout(params, true);
      expect(solveMultiRecipeFlowerLayout(params, true, () => false)).toEqual(expected);
    },
  );

  it.each([false, true])('exhausts 3×3 grids with zero or one obstacle (open=%s)', open => {
    for (const self of [false, true]) {
      const radix = self ? 2 : 3;
      const rate = self ? 0.005 : 0.95;
      const ctx = createFastEvalContext(3, 3, open, self, false, false, rate);
      const grid = new Int8Array(9);
      let worstError = 0;
      for (let blocked = -1; blocked < 9; blocked++) {
        const count = radix ** (blocked < 0 ? 9 : 8);
        for (let key = 0; key < count; key++) {
          let value = key;
          for (let i = 0; i < 9; i++) {
            if (i === blocked) grid[i] = -1;
            else {
              grid[i] = value % radix;
              value = Math.floor(value / radix);
            }
          }
          const { judgments, expected } = naive(grid, open, self, rate);
          const score = fastEvaluateGrid(grid, ctx);
          if (score.targetJudgments !== judgments || score.byproductJudgments !== 0) {
            throw new Error(`Unexpected checks for ${grid} (self=${self})`);
          }
          worstError = Math.max(worstError, Math.abs(score.expectedYield - expected));
        }
      }
      expect(worstError).toBeLessThan(1e-12);
    }
  });

  it('holds all 56 directed checks at one slot and clears them on reuse', () => {
    const grid = new Int8Array(25).fill(1);
    const ctx = createFastEvalContext(5, 5, false, true, false, false, 0.08);
    grid[12] = 0;
    const score = fastEvaluateGrid(grid, ctx);
    expect(score.targetJudgments).toBe(56);
    expect(score.expectedYield).toBeCloseTo(1 - 0.92 ** 56, 12);
    grid[12] = 1;
    expect(fastEvaluateGrid(grid, ctx).expectedYield).toBe(0);
    grid[12] = 0;
    expect(fastEvaluateGrid(grid, ctx)).toEqual(score);
  });

  it('matches the displayed distribution for all routes, priorities and competing colors', () => {
    const sets: FlowerRecipe[][] = [
      ...[...FLOWER_RECIPES, ...TRIAL_RECIPES].map(recipe => [recipe]),
      getFamilyRecipes('winter_adonis').slice(0, 3),
      // Yellow + blush and white + fuchsia are targets. Blush + blush competes.
      getFamilyRecipes('portulaca').slice(2, 4),
      getFamilyRecipes('violet').slice(0, 3),
    ];
    const expected: number[] = [], checks: number[] = [];
    for (const recipes of sets) {
      const { family, id } = recipes[0];
      const { parentColors, targetColors } = getMultiRecipeTopology(recipes);
      const ranks = Object.fromEntries(targetColors.map((t, i) => [t, -i]));
      for (const open of [false, true]) {
        const watering = { baseRate: open ? 0.5 : 0.08, guestWaterCount: 4, npcWaterCount: 4 };
        const rate = computeEffectiveBreedingRate(watering.baseRate, 4, 4);
        const ctx = createFastMultiEvalContext(3, 4, open, family, parentColors, new Set(targetColors),
          rate, ranks, id);
        for (const pattern of ['1230432#3010', '123430441200', '111111111111', '100120034#00']) {
          const grid = Int8Array.from(pattern, v =>
            v === '#' ? -1 : v === '0' ? 0 : (Number(v) - 1) % parentColors.length + 1);
          const cells = Array.from(grid, v => v > 0 ? { family, color: parentColors[v - 1] } : null);
          const options = {
            ...watering, targetFamily: family, trialRoute: id, targetColors,
            obstacles: Array.from(grid, v => v < 0),
            boundaryMode: open ? 'open_grass' as const : 'walled' as const, sampleCount: 16,
          };
          const garden = evaluateGarden(3, 4, cells, options);
          const distribution = estimateYieldDistribution(3, 4, cells, options);
          const score = fastEvaluateMultiGrid(grid, ctx, undefined, expected, checks);
          expect(score).toEqual(fastEvaluateMultiGrid(grid, ctx));
          expect(score.targetJudgments).toBe(garden.targetJudgments);
          expect(score.byproductJudgments).toBe(garden.byproductJudgments);
          expect(score.expectedYield).toBeCloseTo(distribution.expectedTargetYield, 12);
          expect(checks).toHaveLength(targetColors.length);
          expect(expected).toHaveLength(targetColors.length);
          if (targetColors.length > 1) expect(score.checksByRank).toEqual([...checks].reverse());
          for (const [t, color] of targetColors.entries()) {
            const item = distribution.perTargetYields.find(x => x.color === color);
            expect(checks[t]).toBe(item?.judgments ?? 0);
            expect(expected[t]).toBeCloseTo(item?.expectedYield ?? 0, 12);
          }
        }
      }
    }
  });
});
