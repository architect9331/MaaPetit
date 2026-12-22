import { describe, expect, it } from 'vitest';
import {
  createFastMultiEvalContext,
  evaluateGarden,
  fastEvaluateMultiGrid,
  TRIAL_RECIPES,
  type CandidateScore,
  type FlowerColorId,
} from '@/utils/flowerHybrid';
import { createIncrementalScorer } from '@/utils/flowerIncremental';

function compare(actual: CandidateScore, expected: CandidateScore) {
  expect(actual.expectedYield).toBeCloseTo(expected.expectedYield, 9);
  expect({ ...actual, expectedYield: expected.expectedYield }).toEqual(expected);
}

describe('incremental flower scoring', () => {
  it('restores shared slots, including unmoved competitors, on a diagonal → orthogonal → diagonal change', () => {
    const ctx = createFastMultiEvalContext(
      7, 7, false, 'portulaca', ['purple', 'white', 'fuchsia'], new Set(['fuchsia']), 0.95, undefined,
    );
    const grid = Int8Array.from([
      0, 0, 0, 0, 0, 0, 0,
      0, 1, 2, 0, 2, 3, 0,
      0, 0, 0, 1, 0, 0, 0,
      0, 0, 2, 2, 3, 0, 0,
      0, 0, 0, -1, 0, 0, 0,
      0, 1, 2, 0, 2, 3, 0,
      0, 0, 0, 0, 0, 0, 0,
    ]);
    const scorer = createIncrementalScorer(grid, ctx);
    const initial = scorer.evaluate([]);
    expect(initial.byproductJudgments).toBeGreaterThan(0);
    for (let step = 0; step < 200; step++) {
      grid[17] = 0;
      const next = scorer.evaluate([17, 17]);
      compare(next, fastEvaluateMultiGrid(grid, ctx));
      expect(next.expectedYield).not.toBe(initial.expectedYield);
      grid[17] = 1;
      scorer.rollback();
      expect(scorer.evaluate([])).toEqual(initial);
    }
  });

  it('retains all 56 checks sharing one slot and handles a reset to an empty garden', () => {
    const ctx = createFastMultiEvalContext(9, 9, false, 'lily', ['teal'], new Set(['mauve']), 0.08, undefined);
    const grid = new Int8Array(81).fill(1);
    const scorer = createIncrementalScorer(grid, ctx);
    expect(scorer.blocked).toBe(81);
    grid[40] = 0;
    const next = scorer.evaluate([40]);
    expect(next.targetJudgments).toBe(56);
    expect(next.expectedYield).toBeCloseTo(1 - 0.92 ** 56, 12);
    expect(scorer.blocked).toBe(72);
    grid.fill(0);
    compare(scorer.evaluate([...grid.keys()]), fastEvaluateMultiGrid(grid, ctx));
    expect(scorer.blocked).toBe(0);
    scorer.rollback();
    grid.fill(1);
    grid[40] = 0;
    expect(scorer.evaluate([])).toEqual(next);
    grid[40] = 1;
    compare(scorer.evaluate([40]), fastEvaluateMultiGrid(grid, ctx));
    expect(scorer.blocked).toBe(81);
  });

  it('updates color expectations even when the aggregate slot counts are unchanged', () => {
    const ctx = createFastMultiEvalContext(
      9, 9, false, 'portulaca', ['purple', 'white', 'yellow'], new Set(['fuchsia', 'tangerine']), 0.45, undefined,
    );
    const grid = new Int8Array(81);
    grid[40] = 1;
    grid[41] = 2;
    const expected: number[] = [];
    const scorer = createIncrementalScorer(grid, ctx, expected);
    const first = expected[0];
    expect(first).toBeGreaterThan(0);
    grid[41] = 3;
    expect(scorer.evaluate([41]).expectedYield).toBeCloseTo(first);
    expect(expected[0]).toBeCloseTo(0, 12);
    expect(expected[1]).toBeCloseTo(first, 12);
    grid[41] = 2;
    scorer.rollback();
    expect(expected).toEqual([first, 0]);
  });

  it.each([
    [15, 15, false, 0.005], [16, 16, true, 0.95], [13, 20, true, 0.08],
    [9, 29, false, 0.26], [17, 17, false, 0.12], [32, 32, true, 0.55], [48, 48, true, 0.08],
  ] as const)('matches full scoring through accepted and rejected moves on %i × %i', (rows, cols, open, rate) => {
    const parents: FlowerColorId[] = ['purple', 'yellow', 'white', 'blush', 'fuchsia'];
    const targets: FlowerColorId[] = ['fuchsia', 'tangerine', 'sunset', 'pink_sunset'];
    const ctx = createFastMultiEvalContext(
      rows, cols, open, 'portulaca', parents, new Set(targets), rate,
      { fuchsia: 2, tangerine: 1, sunset: 2 },
    );
    let seed = rows * cols + 5;
    const rand = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor(seed * n / 2 ** 32);
    };
    const grid = Int8Array.from({ length: rows * cols }, () => Math.max(-1, rand(ctx.stride + 3) - 3));
    const incrementalExpected: number[] = [];
    const fullExpected: number[] = [];
    const scorer = createIncrementalScorer(grid, ctx, incrementalExpected);
    const checks: number[] = [];
    for (let step = 0; step < 240; step++) {
      const before = grid.slice();
      const previousExpected = incrementalExpected.slice();
      const changed = step % 59 === 0 ? [...grid.keys()] :
        Array.from({ length: 1 + step % 5 }, () => rand(grid.length));
      for (const i of changed) if (grid[i] >= 0) grid[i] = rand(ctx.stride);
      compare(scorer.evaluate(changed), fastEvaluateMultiGrid(grid, ctx, undefined, fullExpected, checks));
      expect(scorer.checksByTarget).toEqual(checks);
      fullExpected.forEach((n, t) => expect(incrementalExpected[t]).toBeCloseTo(n, 9));
      if (rand(2)) {
        grid.set(before);
        scorer.rollback();
        expect(incrementalExpected).toEqual(previousExpected);
      }
      if (step % 19 !== 0) continue;
      const garden = evaluateGarden(rows, cols,
        Array.from(grid, v => v > 0 ? { family: 'portulaca', color: parents[v - 1] } : null),
        { boundaryMode: open ? 'open_grass' : 'walled', obstacles: Array.from(grid, v => v < 0),
          targetFamily: 'portulaca', targetColors: targets });
      expect(scorer.blocked).toBe(garden.blockedCount);
      expect(scorer.checksByTarget).toEqual(
        targets.map(c => garden.outcomeCounts.find(o => o.color === c)?.judgments ?? 0),
      );
      const occupied = [...grid.keys()].filter(i => grid[i] > 0);
      expect(scorer.isolated).toBe(occupied.filter(i => !occupied.some(j => j !== i &&
        Math.abs(i % cols - j % cols) <= 1 && Math.abs(Math.floor(i / cols) - Math.floor(j / cols)) <= 1,
      )).length);
      expect(Array.from(scorer.counts.slice(1))).toEqual(
        parents.map((_, c) => occupied.filter(i => grid[i] === c + 1).length),
      );
    }
  });

  it('keeps the selected trial mapping when a parent on the open border moves', () => {
    for (const trial of TRIAL_RECIPES) {
      const parents = [...new Set([trial.parentA, trial.parentB])];
      const ctx = createFastMultiEvalContext(
        9, 29, true, trial.family, parents, new Set([trial.result]), 0.28, undefined, trial.id,
      );
      const grid = new Int8Array(9 * 29);
      grid[0] = 1;
      grid[1] = parents.length;
      const expected: number[] = [];
      const scorer = createIncrementalScorer(grid, ctx, expected);
      grid[1] = 0;
      grid[30] = parents.length;
      const next = scorer.evaluate([1, 30]);
      expect(next.targetJudgments).toBe(2);
      compare(next, fastEvaluateMultiGrid(grid, ctx));
      expect(expected).toEqual([next.expectedYield]);
    }
  });
});
