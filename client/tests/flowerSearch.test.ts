import { afterEach, describe, expect, it, vi } from 'vitest';
import * as anneal from '@/utils/flowerAnneal';
import { exceedsStockYield, flowerCandidates } from '@/utils/flowerCandidates';
import {
  getFamilyRecipes, summarizeFlowerLayout,
  type SolveMultiRecipeParams as Params, type SolveMultiRecipeResult as Layout,
} from '@/utils/flowerHybrid';
import { inspectFlowerLayout, searchFlowerPlan, type FlowerCheckpoint } from '@/utils/flowerSearch';
import { solveFlowerPlan } from '@/utils/flowerSolver';

const winter = getFamilyRecipes('winter_adonis');
const pair: Params = {
  family: 'winter_adonis', recipes: winter.slice(0, 1), spaceMode: 'custom',
  boundaryMode: 'open_grass', rows: 3, cols: 3, quantityMode: 'fixed_pair',
  colorCounts: { orange: 4, white: 4 }, totalCount: 8, objective: 'max_expected',
  strictNoByproduct: true, effectiveRate: 0.08,
};
const mixed: Params = {
  ...pair, recipes: winter.slice(0, 2), objective: 'max_judgments',
  colorCounts: { orange: 4, white: 4, red: 2 },
  obstacles: Array.from({ length: 9 }, (_, i) => i === 0 || i === 2),
};
afterEach(() => { vi.restoreAllMocks(); });

describe('bounded flower search', () => {
  it('extends a deterministic prefix on longer requests and stops after prolonged stagnation', () => {
    const p: Params = { ...pair, spaceMode: 'unbounded', colorCounts: { orange: 1, white: 1 } };
    const quick = solveFlowerPlan(p, 'quick');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
    const batch = vi.spyOn(anneal, 'exploreFlowerBatch').mockReturnValue(true);
    const solve = (seconds: number) => {
      batch.mockClear();
      const result = searchFlowerPlan(p, quick, { deadline: seconds * 1000 });
      expect(result.progress).toMatchObject({ feasible: true, timedOut: false, proof: null });
      return batch.mock.calls.map(([, , options]) => options.round);
    };
    const short = solve(5);
    const long = solve(30);
    expect(short.length).toBeGreaterThan(64);
    expect(long.length).toBeGreaterThan(short.length);
    expect(long.slice(0, short.length)).toEqual(short);
    let tick = 0;
    clock.mockImplementation(() => tick++);
    const interrupted = searchFlowerPlan(p, quick, { deadline: 100, minimums: { cream: 0.16 } });
    expect(interrupted.progress.timedOut).toBe(true);
  });

  it('checks a feasible warm start before claiming the constrained optimum', () => {
    const p: Params = {
      ...mixed, cols: 4, obstacles: [], objective: 'max_expected', quantityMode: 'unlimited',
      targetRanks: { cream: 1, blush: 1 },
    };
    const quick = solveFlowerPlan(p, 'quick');
    const first = vi.fn();
    vi.spyOn(Date, 'now').mockReturnValue(0);
    const result = searchFlowerPlan(p, quick, {
      deadline: Date.now() + 5000, minimums: { blush: 1 },
      onCheckpoint: c => { if (c.progress.feasible) first(c.progress.proof); },
    });
    expect(first).toHaveBeenCalledWith(null);
    expect(result.progress.proof).toBe('optimal');
    const checked = inspectFlowerLayout(p, result.layout);
    expect(checked.expected[1]).toBeGreaterThanOrEqual(1);
    expect(checked.score.expectedYield).toBeCloseTo(2.280372, 6);
  }, 10000);

  it('restarts instead of proving infeasibility with a cursor that lost its qualifying layout', () => {
    const p: Params = {
      ...mixed, cols: 4, obstacles: [], objective: 'max_expected', quantityMode: 'unlimited',
      targetRanks: { cream: 1, blush: 1 },
    };
    const quick = solveFlowerPlan(p, 'quick');
    let tick = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => tick += 100);
    const options = { quick, minimums: { blush: 1 }, deadline: 1e10 };
    let last: FlowerCheckpoint | undefined;
    const full = searchFlowerPlan(p, quick, {
      ...options, onCheckpoint: c => { if (c.progress.feasible && c.resume?.cursor?.depth) last = c; },
    });
    expect(last?.layout.cells).not.toEqual(quick.cells);
    expect(last?.resume?.cursor).toBeDefined();
    const resume = structuredClone(last!.resume);
    for (const initial of [structuredClone(last!.layout), quick]) {
      const result = searchFlowerPlan(p, initial, { ...options, resume });
      expect(result.progress).toMatchObject({ proof: 'optimal', feasible: true });
      expect(result.layout).toEqual(full.layout);
    }
  }, 10000);

  it('distinguishes invalid floors from selected targets removed by a stock shortage', () => {
    const p = { ...mixed, colorCounts: { white: 4, orange: 3, red: 0 } };
    const quick = solveFlowerPlan(p, 'quick');
    const deadline = Date.now() + 5000;
    const result = searchFlowerPlan(p, quick, {
      deadline, minimums: { blush: 0.01 }, onCandidate: () => { throw Error('unavailable parent'); },
    });
    expect(result.layout).toBe(quick);
    expect(result.progress).toMatchObject({ feasible: false, proof: 'infeasible', baselineReady: false });
    expect(searchFlowerPlan(p, quick, { deadline, minimums: { blush: 0 } }).progress.feasible).toBe(true);
    for (const minimums of [
      { frostwhite: 1 }, { cream: NaN }, { cream: Infinity }, { cream: -1 },
      { blush: 0.01, cream: -1 }, { cream: -1, blush: 0.01 }, { blush: 0.01, frostwhite: 1 },
    ]) {
      expect(() => searchFlowerPlan(p, quick, { deadline, minimums })).toThrow(RangeError);
    }
  });

  it('keeps a qualifying preview when the DEEP check floors rule out all non-regressing layouts', () => {
    const p: Params = {
      ...mixed, cols: 4, objective: 'max_expected', boundaryMode: 'walled', effectiveRate: 0.35,
      colorCounts: { orange: 3, white: 4, red: 2 }, targetRanks: {},
      obstacles: Array.from({ length: 12 }, (_, i) => i === 0 || i === 5),
    };
    const quick = solveFlowerPlan(p, 'quick');
    const original = inspectFlowerLayout(p, quick);
    vi.spyOn(Date, 'now').mockReturnValue(0);
    expect(original.checks).toEqual([8, 4]);
    expect(original.score.expectedYield).toBeCloseTo(2.804278, 6);
    const result = searchFlowerPlan(p, quick, {
      deadline: Date.now() + 5000, minimums: { blush: original.expected[1] },
      onCandidate: () => { throw Error('lower-scoring layout would replace the preview'); },
    });
    expect(result.layout).toEqual(quick);
    expect(result.progress).toMatchObject({
      feasible: false, proof: 'infeasible',
      protection: { checks: [10, 4], keepOriginal: true, blocked: 0, isolated: 0, byproducts: 0 },
    });
  });

  it('can recover the unconstrained trajectory when its first improvements miss a yield floor', () => {
    const p: Params = { ...pair, spaceMode: 'unbounded', colorCounts: { orange: 25, white: 58 } };
    const quick = solveFlowerPlan(p, 'quick');
    expect(inspectFlowerLayout(p, quick).expected[0]).toBeLessThan(17.5);
    // 固定批次数，不依赖测试机吞吐。短时间片之间必须保留独立对照路径。
    const batch = vi.spyOn(anneal, 'exploreFlowerBatch');
    let limit = 8;
    vi.spyOn(Date, 'now').mockImplementation(() => batch.mock.calls.length >= limit ? 5000 : 0);
    const options = {
      deadline: 5000, minimums: { cream: 17.5 }, quick,
      onCandidate: (c: { expected: number[] }) => { expect(c.expected[0]).toBeGreaterThanOrEqual(17.5); },
    };
    const first = searchFlowerPlan(p, quick, options);
    expect(first.progress.feasible).toBe(false);
    expect(first.resume?.alternate?.nextSeed).toBeGreaterThan(0);
    expect(first.resume?.near?.length).toBeGreaterThan(0);
    limit = 160;
    const result = searchFlowerPlan(p, first.layout, { ...options, resume: structuredClone(first.resume) });
    expect(result.progress.feasible).toBe(true);
    expect(result.resume?.alternate).toBeUndefined();
    expect(result.resume?.near).toBeUndefined();
    expect(inspectFlowerLayout(p, result.layout).expected[0]).toBeGreaterThanOrEqual(17.5);
  }, 10000);

  it.each([
    { stage: 'annealing', floors: [0, 0, 4.04, 0] },
    { stage: 'pair refinement', floors: [0.95, 1.08, 3.56, 1.41] },
  ])('keeps a qualifying mix below the alternate high score during $stage', ({ floors }) => {
    const p: Params = {
      ...pair, family: 'agapanthus', recipes: getFamilyRecipes('agapanthus'),
      rows: 5, cols: 9, quantityMode: 'auto_split', colorCounts: {}, totalCount: 27,
      strictNoByproduct: false, effectiveRate: 0.08 * 1.1,
      targetRanks: { blue_and_white: 1, blush: 2, baby_blue: 3, black_velvet: 4 },
    };
    const quick = solveFlowerPlan(p, 'quick');
    const minimums = Object.fromEntries(p.recipes.map((r, i) => [r.result, floors[i]]));
    const meets = (expected: number[]) => floors.every((floor, i) => expected[i] >= floor);
    const original = inspectFlowerLayout(p, quick);
    expect(meets(original.expected)).toBe(false);
    // 各跑一批正式与对照搜索，包含双格精修。总期望 7.1487 的对照阵未达标，
    // 两种下限分别在退火、精修时出现总期望 7.0355 的合格试探。
    const batch = vi.spyOn(anneal, 'exploreFlowerBatch');
    vi.spyOn(Date, 'now').mockImplementation(() => batch.mock.calls.length >= 3 ? 5000 : 0);
    const result = searchFlowerPlan(p, quick, {
      deadline: 5000, minimums,
      onCandidate: c => expect(meets(c.expected)).toBe(true),
    });
    expect(result.progress).toMatchObject({ feasible: true, proof: null, timedOut: true });
    expect(result.resume?.alternate).toBeUndefined();
    const checked = inspectFlowerLayout(p, result.layout);
    expect(meets(checked.expected)).toBe(true);
    expect(checked.score.expectedYield).toBeGreaterThan(original.score.expectedYield);
    expect(checked.checks.every((n, i) => n >= result.progress.protection!.checks[i])).toBe(true);
  });

  it('retains an unrounded floor even when checks are unchanged, and reports only verified layouts', () => {
    vi.spyOn(Date, 'now').mockReturnValue(0);
    const quick = solveFlowerPlan(mixed, 'quick');
    const base = inspectFlowerLayout(mixed, solveFlowerPlan(mixed, 'deep', quick));
    const minimums = { blush: base.expected[1] + 0.0001 };
    const checkpoints: FlowerCheckpoint[] = [];
    const result = searchFlowerPlan(mixed, quick, {
      deadline: Date.now() + 5000, minimums, onCheckpoint: c => checkpoints.push(structuredClone(c)),
      onCandidate: c => {
        expect(c.expected[1]).toBeGreaterThanOrEqual(minimums.blush);
        expect(c.checks.every((n, i) => n >= base.checks[i])).toBe(true);
      },
    });
    expect(checkpoints[0].progress).toMatchObject({ baselineReady: true, feasible: false, proof: null });
    expect(checkpoints[0].layout).toEqual(quick);
    expect(result.progress).toMatchObject({ feasible: true, proof: 'optimal', rounds: 0 });
    const next = inspectFlowerLayout(mixed, result.layout);
    expect(next.checks).toEqual(base.checks);
    expect(next.expected[1]).toBeGreaterThanOrEqual(minimums.blush);
    expect(next.expected[0]).toBeLessThan(base.expected[0]);
    expect(result.resume).toBeUndefined();
  });

  it('distinguishes a failed attempt from proven infeasibility and never applies an unverified layout', () => {
    vi.spyOn(Date, 'now').mockReturnValue(0);
    const quick = solveFlowerPlan(mixed, 'quick');
    const minimums = { cream: 3 };
    const deadline = Date.now();
    const expired = searchFlowerPlan(mixed, quick, { deadline, minimums });
    expect(expired.layout).toBe(quick);
    expect(expired.progress).toMatchObject({ timedOut: true, baselineReady: false, proof: null });
    const complete = searchFlowerPlan(mixed, quick, { deadline: deadline + 5000, minimums });
    expect(complete.layout).toBe(quick);
    expect(complete.progress).toMatchObject({ feasible: false, proof: 'infeasible', baselineReady: true });
  });

  it('resumes the actual enumeration stack, rejects stale terrain and ignores mismatched constraints', () => {
    const p: Params = { ...pair, rows: 3, cols: 4, quantityMode: 'unlimited', objective: 'max_judgments' };
    const quick = solveFlowerPlan(p, 'quick');
    let running = false, tick = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => running ? tick++ : 0);
    const interrupted = searchFlowerPlan(p, quick, { deadline: 8, onCheckpoint: () => { running = true; } });
    expect(interrupted.progress).toMatchObject({ proof: null, timedOut: true, phase: 'exact' });
    expect(interrupted.resume?.cursor?.depth).toBeGreaterThan(0);
    const resume = structuredClone(interrupted.resume);
    clock.mockReturnValue(0);
    const final = searchFlowerPlan(p, interrupted.layout, { deadline: 5000, quick, resume });
    expect(final.progress.proof).toBe('optimal');
    expect(final.layout).toEqual(searchFlowerPlan(p, quick, { deadline: 5000 }).layout);
    const changed = searchFlowerPlan(p, quick, { deadline: 5000, resume, minimums: { cream: 30 } });
    expect(changed.progress.proof).toBe('infeasible');
    for (const input of [
      { ...p, rows: 4 }, { ...p, boundaryMode: 'walled' as const }, { ...p, obstacles: [true] },
      { ...p, quantityMode: 'fixed_pair' as const, colorCounts: { orange: 1, white: 1 } },
      { ...p, recipes: winter.slice(1, 2) },
    ]) expect(() => searchFlowerPlan(input, quick, { deadline: 5000 })).toThrow(RangeError);
  });

  it('keeps the complete DEEP floor and advances the seed across short open-ended searches', () => {
    const p: Params = { ...pair, spaceMode: 'unbounded', colorCounts: { orange: 23, white: 92 } };
    const quick = solveFlowerPlan(p, 'quick');
    const base = solveFlowerPlan(p, 'deep', quick);
    let running = false, tick = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => running ? tick++ : 0);
    let layout = quick;
    let resume: FlowerCheckpoint['resume'];
    for (let i = 0; i < 4; i++) {
      running = false;
      tick = 0;
      const next = searchFlowerPlan(p, layout, {
        quick, resume, deadline: 35, onCheckpoint: () => { running = true; },
      });
      expect(next.progress).toMatchObject({ baselineReady: true, proof: null, timedOut: true });
      expect(next.resume?.baseline).toEqual(base);
      expect(next.resume?.seeds.length).toBeLessThanOrEqual(5);
      if (resume && !resume.fork) expect(next.resume!.nextSeed).toBeGreaterThan(resume.nextSeed);
      expect(inspectFlowerLayout(p, next.layout).score.expectedYield)
        .toBeGreaterThanOrEqual(inspectFlowerLayout(p, layout).score.expectedYield - 1e-6);
      expect(Math.max(next.layout.rows, next.layout.cols)).toBeLessThanOrEqual(15);
      layout = next.layout;
      resume = structuredClone(next.resume);
    }
  });

  it('preserves placement bounds on continuation without shrinking the search window', () => {
    const params: Params = { ...pair, spaceMode: 'unbounded' };
    // Two equally productive pairs separated by a gap. Only the last column changes.
    const field = (last: number): Layout => {
      const cells: Layout['cells'] = Array(3 * 17).fill(null);
      for (const i of [1, last]) {
        cells[i] = { family: params.family, color: 'orange' };
        cells[i + 17] = { family: params.family, color: 'white' };
      }
      return { ...summarizeFlowerLayout(params, cells), rows: 3, cols: 17, cells,
        obstacles: Array(cells.length).fill(false), boundaryMode: 'open_grass' };
    };
    const compact = field(15), wide = field(16);
    for (const [baseline, initial] of [[compact, wide], [wide, compact]]) {
      const pool = flowerCandidates(params, baseline, initial, {});
      expect(pool.best?.layout).toEqual(compact);
      expect(pool.verify(field(14))).toBeDefined();
      expect(pool.verify(wide)).toBeUndefined();
    }
    expect(flowerCandidates(params, wide, wide, {}).verify(wide)).toBeDefined();
    expect(flowerCandidates(params, compact, wide, { cream: 0.01 }).protection?.keepOriginal).toBe(true);
  });

  it('does not accumulate the yield tie tolerance across candidates or continuations', () => {
    const p = { ...pair, rows: 5, cols: 5, effectiveRate: 0.005, colorCounts: { orange: 99, white: 99 } };
    const make = (grid: string): Layout => {
      const cells = [...grid].map(v => v === '0' ? null :
        { family: p.family, color: v === '1' ? 'orange' as const : 'white' as const });
      return { ...summarizeFlowerLayout(p, cells), rows: 5, cols: 5, obstacles: Array(25).fill(false),
        boundaryMode: p.boundaryMode, cells };
    };
    const base = make('1211012100112002220022211');
    const peak = make('0120210220222222222101111');
    const compact = make('2011201102101111012101222');
    const pool = flowerCandidates(p, base, base, {});
    expect(pool.save(pool.verify(peak)!)).toBe(true);
    expect(pool.save(pool.verify(compact)!)).toBe(true);
    expect(pool.save(pool.verify(base)!)).toBe(false);
    const resumed = flowerCandidates(p, base, compact, {}, undefined, pool.peak);
    expect(resumed.best?.layout).toEqual(compact);
    expect(resumed.peak).toEqual(inspectFlowerLayout(p, peak).score.expectedYield);

    // 新峰值使当前最省株的解出档，但基线仍在同档，比新峰值少用一株。
    const original = make('1011211112101210020210012');
    const smaller = make('1020010020212021112221120');
    const highest = make('2101110111011112211201020');
    const tied = flowerCandidates(p, original, original, { cream: 0.1 });
    expect(tied.save(tied.verify(smaller)!)).toBe(true);
    tied.save(tied.verify(highest)!);
    expect(tied.best?.layout).toEqual(original);
    expect(tied.peak).toEqual(inspectFlowerLayout(p, highest).score.expectedYield);

    // 18 株的候选既不是原阵也不是 DEEP。17 株阵掉出容差后，续算仍应能找回它。
    const low = make('1210012100121000000010000');
    const history = flowerCandidates(p, low, low, {});
    history.save(history.verify(original)!);
    history.save(history.verify(smaller)!);
    expect(history.best?.layout).toEqual(smaller);
    const continued = flowerCandidates(p, low, smaller, {}, undefined, history.peak, structuredClone(history.ties));
    for (const candidates of [history, continued]) {
      candidates.save(candidates.verify(highest)!);
      expect(candidates.best?.layout).toEqual(original);
      expect(candidates.peak).toEqual(tied.peak);
    }
  });

  it('rules out impossible floors using stock even without a fixed terrain', () => {
    const p: Params = { ...pair, spaceMode: 'unbounded', colorCounts: { orange: 1, white: 1 } };
    const quick = solveFlowerPlan(p, 'quick');
    let tick = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => tick++);
    const impossible = searchFlowerPlan(p, quick, { deadline: 5000, minimums: { cream: 0.17 } });
    expect(impossible.progress).toMatchObject({ proof: 'infeasible', timedOut: false, rounds: 0 });
    expect(impossible.resume).toBeUndefined();
    const reachable = searchFlowerPlan(p, quick, { deadline: 5000, minimums: { cream: 0.16 } });
    expect(reachable.progress).toMatchObject({ proof: null, feasible: true });
  });

  it('bounds an asymmetric cross by the rarer parent without rejecting other modes', () => {
    for (const [a, b] of [[1, 99], [99, 1], [2, 3], [14, 99]]) {
      const p: Params = { ...pair, spaceMode: 'unbounded', colorCounts: { orange: a, white: b } };
      const cap = Math.min(14 * a, 14 * b, 2 * a * b) * p.effectiveRate;
      expect(exceedsStockYield(p, cap)).toBe(false);
      expect(exceedsStockYield(p, cap + 0.001)).toBe(true);
      const quick = solveFlowerPlan(p, 'quick');
      const result = searchFlowerPlan(p, quick, { deadline: Date.now() + 5000, minimums: { cream: cap + 0.001 } });
      expect(result.progress).toMatchObject({ feasible: false, rounds: 0, proof: 'infeasible' });
    }
    expect(exceedsStockYield({ ...pair, quantityMode: 'auto_split', totalCount: 99 }, 10)).toBe(false);
    expect(exceedsStockYield({ ...pair, quantityMode: 'unlimited' }, 10)).toBe(false);
    expect(exceedsStockYield({ ...mixed, colorCounts: { orange: 1, white: 40, red: 40 } }, 10)).toBe(false);
  });

  it('stops an expensive baseline without publishing a partial result', () => {
    const p: Params = { ...pair, spaceMode: 'unbounded', quantityMode: 'auto_split', totalCount: 180 };
    const quick = solveFlowerPlan(p, 'quick');
    let tick = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => tick++);
    const onCheckpoint = vi.fn();
    const result = searchFlowerPlan(p, quick, { deadline: 7, onCheckpoint });
    expect(result.layout).toBe(quick);
    expect(result.progress).toMatchObject({ timedOut: true, baselineReady: false });
    expect(onCheckpoint).not.toHaveBeenCalled();
  });
});
