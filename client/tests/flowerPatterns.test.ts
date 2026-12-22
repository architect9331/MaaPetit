import { describe, expect, it, vi } from 'vitest';
import { flowerCandidates } from '@/utils/flowerCandidates';
import {
  computeEffectiveBreedingRate, getFamilyRecipes, summarizeFlowerLayout,
  type SolveMultiRecipeParams as Params, type SolveMultiRecipeResult as Layout,
} from '@/utils/flowerHybrid';
import { flowerPatterns } from '@/utils/flowerPatterns';
import { searchFlowerPlan } from '@/utils/flowerSearch';
import { inspectFlowerLayout, solveFlowerPlan } from '@/utils/flowerSolver';

const rose: Params = {
  family: 'moon_rose', recipes: getFamilyRecipes('moon_rose').filter(r => r.result === 'cream'),
  spaceMode: 'unbounded', boundaryMode: 'open_grass', rows: 7, cols: 7,
  quantityMode: 'fixed_pair', colorCounts: { teal: 64 }, totalCount: 64,
  objective: 'max_expected', strictNoByproduct: false, effectiveRate: computeEffectiveBreedingRate(0.25, 4, 4),
};

const winter: Params = {
  ...rose, family: 'winter_adonis', recipes: getFamilyRecipes('winter_adonis').filter(r => r.result === 'cream'),
  colorCounts: { orange: 14, white: 99 }, totalCount: 113, effectiveRate: 0.08, strictNoByproduct: true,
};

describe('unbounded flower patterns', () => {
  it('meets a skewed-stock floor before extra annealing and resumes after the saved pattern', () => {
    const quick = solveFlowerPlan(winter, 'quick');
    const minimums = { cream: 13.5 };
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 0.1);
    try {
      const result = searchFlowerPlan(winter, quick, {
        deadline: 1000, quick, minimums, onCandidate: () => { now = 1000; },
      });
      expect(result.progress).toMatchObject({ feasible: true, timedOut: true, rounds: 0, proof: null });
      expect(result.layout).toMatchObject({ rows: 15, cols: 15, usedByColor: { orange: 14, white: 98 } });
      const checked = inspectFlowerLayout(winter, result.layout);
      expect(checked).toMatchObject({ blocked: 0, isolated: [], score: { targetJudgments: 196, byproductJudgments: 0 } });
      expect(checked.expected[0]).toBeCloseTo(13.60769714989, 8);
      clock.mockImplementation(() => now += 10);
      const next = searchFlowerPlan(winter, result.layout, {
        deadline: 2000, quick, minimums, resume: result.resume,
      });
      expect(next.progress.feasible).toBe(true);
      expect(next.resume!.patternIndex!).toBeGreaterThan(result.resume!.patternIndex!);
      expect(inspectFlowerLayout(winter, next.layout).expected[0]).toBeGreaterThanOrEqual(checked.expected[0] - 1e-6);
    } finally {
      clock.mockRestore();
    }
  });

  it('keeps both six- and seven-neighbor options for the selected objective at high rates', () => {
    const p = { ...winter, effectiveRate: 0.4, colorCounts: { orange: 99, white: 14 } };
    const base = solveFlowerPlan(p, 'deep');
    const patterns = [...flowerPatterns(p, base, 15)];
    for (const objective of ['max_expected', 'max_judgments'] as const) {
      const pool = flowerCandidates({ ...p, objective }, base, base, {});
      for (const layout of patterns) pool.save(pool.verify(layout)!);
      const best = pool.best!;
      expect(best.layout.usedByColor).toEqual({ orange: objective === 'max_expected' ? 84 : 98, white: 14 });
      expect(best.expected[0]).toBeCloseTo(objective === 'max_expected' ? 48.701442 : 47.003410, 5);
    }
  });

  it('shares odd stock across blocks and leaves the original path alone when blocks do not fit', () => {
    const p = { ...winter, colorCounts: { orange: 16, white: 99 }, totalCount: 115 };
    const base = solveFlowerPlan(p, 'quick');
    const [, blocks] = flowerPatterns(p, base, 15);
    expect(blocks.usedByColor).toEqual(p.colorCounts);
    expect(inspectFlowerLayout(p, blocks)).toMatchObject({ blocked: 0, isolated: [], score: { targetJudgments: 198 } });
    const larger = { ...winter, colorCounts: { orange: 17, white: 99 }, totalCount: 116 };
    const quick = solveFlowerPlan(larger, 'quick');
    expect([...flowerPatterns(larger, quick, 15)].map(field => field.totalUsed)).toEqual([35]);
  });

  it('uses separated corners only when the abundant parent produces a byproduct on self-cross', () => {
    for (const [cream, pink, checks] of [[3, 12, 24], [21, 3, 42]]) {
      const p: Params = {
        ...winter, family: 'dahlia', recipes: getFamilyRecipes('dahlia').filter(r => r.result === 'blush'),
        colorCounts: { cream, pastel_pink: pink }, totalCount: cream + pink,
      };
      const base = solveFlowerPlan(p, 'quick');
      const [, blocks] = flowerPatterns(p, base, 15);
      expect(blocks.usedByColor).toEqual(p.colorCounts);
      expect(inspectFlowerLayout(p, blocks)).toMatchObject({
        blocked: 0, isolated: [], score: { targetJudgments: checks, byproductJudgments: 0 },
      });
    }
  });

  it('finds separated self-cross blocks under a high yield floor within automatic placement bounds', () => {
    const base = solveFlowerPlan(rose, 'deep');
    const pool = flowerCandidates(rose, base, base, { cream: 72 });
    const [blocks] = flowerPatterns(rose, base, pool.maxSide);
    expect(blocks).toMatchObject({ rows: 14, cols: 14, totalUsed: 64, totalUnused: 0 });
    const checked = pool.verify(blocks)!;
    expect(checked.score.expectedYield).toBeCloseTo(72.63871875, 8);
    expect(checked).toMatchObject({ blocked: 0, isolated: [], score: { byproductJudgments: 0 } });
  });

  it('spends shared stock on outside strips without changing any original cell or reducing any target', () => {
    const p: Params = {
      ...rose, family: 'portulaca', recipes: getFamilyRecipes('portulaca'),
      quantityMode: 'auto_split', totalCount: 999, colorCounts: {},
      targetRanks: { fuchsia: 5, tangerine: 4, blush: 3, sunset: 2, pink_sunset: 1 },
      effectiveRate: computeEffectiveBreedingRate(0.08, 0, 4),
    };
    const base = solveFlowerPlan(p, 'deep');
    const pool = flowerCandidates(p, base, base, {});
    const reference = inspectFlowerLayout(p, base);
    const saved = structuredClone(base);
    const patterns = [...flowerPatterns(p, base, pool.maxSide)];
    expect(patterns).toHaveLength(p.recipes.length);
    expect(base).toEqual(saved);
    for (const field of patterns) {
      expect(field.totalUsed).toBe(999);
      expect(field.bestSplitByColor).toEqual(field.usedByColor);
      for (let r = 0; r < base.rows; r++) {
        expect(field.cells.slice(r * field.cols, r * field.cols + base.cols))
          .toEqual(base.cells.slice(r * base.cols, (r + 1) * base.cols));
      }
      const checked = pool.verify(field)!;
      expect(checked.expected.every((n, i) => n >= reference.expected[i] - 1e-9)).toBe(true);
    }
    expect(pool.verify(patterns[0])!.score.expectedYield).toBeGreaterThan(395);
  }, 20_000);

  it('honors fixed stock, odd tails and forbidden self-cross byproducts', () => {
    const p: Params = {
      ...rose, family: 'dahlia', recipes: getFamilyRecipes('dahlia').filter(r => r.result === 'blush'),
      strictNoByproduct: true, colorCounts: { cream: 11, pastel_pink: 5 },
    };
    const cells = Array(9).fill(null);
    const field: Layout = {
      rows: 3, cols: 3, cells, obstacles: Array(9).fill(false), boundaryMode: 'open_grass',
      ...summarizeFlowerLayout(p, cells),
    };
    const pool = flowerCandidates(p, field, field, {});
    const patterns = [...flowerPatterns(p, field, 15)];
    expect(patterns.length).toBeGreaterThan(0);
    for (const candidate of patterns) {
      expect(candidate.usedByColor).toEqual({ cream: 5, pastel_pink: 5 });
      expect(pool.verify(candidate)).toMatchObject({ isolated: [], score: { byproductJudgments: 0 } });
    }
    expect([...flowerPatterns({ ...p, spaceMode: 'custom' }, field, 15)]).toEqual([]);
    expect([...flowerPatterns(p, { ...field, boundaryMode: 'walled' }, 15)]).toEqual([]);
    expect([...flowerPatterns(p, { ...field, obstacles: [true, ...field.obstacles.slice(1)] }, 15)]).toEqual([]);
    expect([...flowerPatterns(p, field, 2)]).toEqual([]);
  });
});
