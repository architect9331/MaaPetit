import { describe, expect, it, vi } from 'vitest';
import {
  createFastEvalContext, fastEvaluateGrid, getFamilyRecipes, type SolveMultiRecipeParams,
} from '@/utils/flowerHybrid';
import { flowerRowInfeasible } from '@/utils/flowerRowBound';
import { searchFlowerPlan } from '@/utils/flowerSearch';
import { inspectFlowerLayout, solveFlowerPlan } from '@/utils/flowerSolver';

const violet = getFamilyRecipes('violet');
const field: SolveMultiRecipeParams = {
  family: 'violet', recipes: [violet[0], violet[2]], spaceMode: 'custom',
  rows: 8, cols: 6, boundaryMode: 'open_grass', quantityMode: 'unlimited',
  colorCounts: {}, totalCount: 15, objective: 'max_judgments', strictNoByproduct: true,
  effectiveRate: 0.08, targetRanks: { fuchsia: 1, twilight: 2 },
};
const never = () => false;

describe('flower row bound', () => {
  it('rules out preserving both preview yields and the stronger DEEP checks, including after transpose', () => {
    const quick = solveFlowerPlan(field, 'quick');
    const deep = inspectFlowerLayout(field, solveFlowerPlan(field, 'deep', quick));
    const [fuchsia, twilight] = inspectFlowerLayout(field, quick).expected;
    const floor = fuchsia + twilight;
    expect(deep.checks).toEqual([68, 116]);
    expect(deep.blocked).toBe(0);
    expect(floor).toBeCloseTo(8.25728705284094, 10);
    for (const p of [field, { ...field, rows: 6, cols: 8 }]) {
      expect(flowerRowInfeasible(p, deep.checks, floor, 0, never)).toBe(true);
      // 在这 184 判下，16 个二色骨架中总期望最高为 8.176508837630479。
      expect(flowerRowInfeasible(p, deep.checks, 8.176508837630479 + 1e-10, 0, never)).toBe(false);
      expect(flowerRowInfeasible(p, [68, 114], floor, 0, never)).toBe(false);
    }
    const result = searchFlowerPlan(field, quick, { deadline: Date.now() + 3000, minimums: { fuchsia, twilight } });
    expect(result.progress).toMatchObject({
      proof: 'infeasible', feasible: false, timedOut: false, phase: 'exact', rounds: 0,
      protection: { keepOriginal: true, checks: [68, 116] },
    });
    expect(result.layout).toEqual(quick);
    expect(result.resume).toBeUndefined();
  });

  it('retries an interrupted row bound on continuation', () => {
    const quick = solveFlowerPlan(field, 'quick');
    const [fuchsia, twilight] = inspectFlowerLayout(field, quick).expected;
    const minimums = { fuchsia, twilight };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
    try {
      let tick = 0;
      const first = searchFlowerPlan(field, quick, {
        deadline: 30, minimums, onCheckpoint: () => { clock.mockImplementation(() => ++tick); },
      });
      expect(first.progress).toMatchObject({ timedOut: true, proof: null, phase: 'exact', baselineReady: true });
      expect(first.resume?.rowBoundDone).toBe(false);
      clock.mockReturnValue(0);
      const resumed = searchFlowerPlan(field, first.layout, { deadline: 1000, minimums, resume: first.resume });
      expect(resumed.progress).toMatchObject({ proof: 'infeasible', timedOut: false, rounds: 0 });
      expect(resumed.layout).toEqual(quick);
    } finally {
      clock.mockRestore();
    }
  });

  it('agrees with exhaustive two-color enumeration at each attainable check threshold', () => {
    for (const rate of [0.005, 0.08, 0.95]) {
      const p = { ...field, rows: 3, cols: 3, recipes: [violet[0]], effectiveRate: rate };
      const grid = new Int8Array(9);
      const ctx = createFastEvalContext(3, 3, true, false, false, false, rate);
      const best: number[] = [];
      for (let code = 0; code < 3 ** 9; code++) {
        let digits = code;
        for (let i = 0; i < grid.length; i++) {
          grid[i] = digits % 3;
          digits = Math.floor(digits / 3);
        }
        if (!grid.includes(0)) continue; // 开放 3×3 恰好只有全满时中心受阻。
        const { targetJudgments: j, expectedYield: y } = fastEvaluateGrid(grid, ctx);
        best[j] = Math.max(best[j] ?? 0, y);
      }
      let peak = 0;
      for (let j = best.length - 1; j >= 1; j--) {
        peak = Math.max(peak, best[j] ?? 0);
        expect(flowerRowInfeasible(p, [j], peak, 0, never)).toBe(false);
        expect(flowerRowInfeasible(p, [j], peak + 1e-7, 0, never)).toBe(true);
      }
    }
  });

  it('keeps lower-check branches that can beat the yield of all maximum-check layouts', () => {
    // 穷举 3×4 的 531441 个骨架，排除受阻后有 507889 个。
    // 34 判时最高期望约 8.435，32 判时最高期望约 8.661。
    const p = { ...field, rows: 3, cols: 4, effectiveRate: 0.49 };
    expect(flowerRowInfeasible(p, [16, 18], 8.5, 0, never)).toBe(true);
    expect(flowerRowInfeasible(p, [16, 16], 8.5, 0, never)).toBe(false);
  });

  it('declines unsupported geometry, non-bipartite relations, self-crosses and byproducts', () => {
    const dahlia = getFamilyRecipes('dahlia');
    const unsupported: Partial<SolveMultiRecipeParams>[] = [
      { spaceMode: 'unbounded' }, { boundaryMode: 'walled' }, { obstacles: [true] },
      { cols: 7 }, { rows: 12 }, { rows: 33, cols: 3 },
      { family: 'dahlia', recipes: [dahlia[2]] }, { family: 'dahlia', recipes: dahlia.slice(2) },
      { family: 'portulaca', recipes: getFamilyRecipes('portulaca').slice(0, 3) },
    ];
    for (const input of unsupported) {
      const p = { ...field, ...input };
      expect(flowerRowInfeasible(p, p.recipes.map(() => 999), 1, 0, never)).toBe(false);
    }
    expect(flowerRowInfeasible(field, [999, 999], 1, 1, never)).toBe(false);
    expect(flowerRowInfeasible(field, [999, 999], 0, 0, never)).toBe(false);
    expect(flowerRowInfeasible(field, [999], 1, 0, never)).toBe(false);
    expect(flowerRowInfeasible(field, [Infinity, 0], 1, 0, never)).toBe(false);
  });

  it('does not turn interruptions or a large remaining search into a proof', () => {
    let calls = 0;
    const solve = (limit: number) => {
      calls = 0;
      return flowerRowInfeasible(field, [68, 116], 8.25, 0, () => ++calls >= limit);
    };
    expect(solve(Infinity)).toBe(true);
    const total = calls;
    for (const limit of [1, Math.floor(total / 2), total - 2]) expect(solve(limit)).toBe(false);
    expect(flowerRowInfeasible(field, [1, 0], 1000, 0, never)).toBe(false);
  });
});
