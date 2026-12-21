import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { useFlowerSolver } from '@/hooks/useFlowerSolver';
import { FlowerSolverWorker, type FlowerSolution } from '@/services/flowerSolverWorker';
import { getFamilyRecipes, solveMultiRecipeFlowerLayout, type SolveMultiRecipeParams } from '@/utils/flowerHybrid';
import type { FlowerCheckpoint, FlowerMinimums, FlowerProgress, FlowerResume } from '@/utils/flowerSearch';
import { FLOWER_SECONDS_KEY, flowerInputKey, loadFlowerSeconds } from '@/utils/flowerTimeBudget';
import type { FlowerReply, FlowerRequest } from '@/workers/flowerSolver.worker';
import { makeWorkbenchDom } from './stubs/workbenchDom';

const params: SolveMultiRecipeParams = {
  family: 'winter_adonis', recipes: getFamilyRecipes('winter_adonis').slice(0, 1),
  spaceMode: 'custom', rows: 3, cols: 4, boundaryMode: 'open_grass', quantityMode: 'fixed_pair',
  colorCounts: { orange: 2, white: 6 }, totalCount: 8,
  objective: 'max_expected', strictNoByproduct: true, effectiveRate: 0.08,
};
const layout = solveMultiRecipeFlowerLayout(params);
const changed = { ...layout, cells: [...layout.cells.slice(1), layout.cells[0]] };
const progress: FlowerProgress = {
  phase: 'search', rounds: 12, baselineReady: true, feasible: true, proof: null, timedOut: false,
};
const resume: FlowerResume = {
  key: flowerInputKey(params), baseline: layout, layoutKey: 'mock', rounds: 12, nextSeed: 12, peak: 0, seeds: [],
};
const checkpoint: FlowerCheckpoint = { progress, resume, layout: changed };
const fallback = vi.fn(() => layout);
const workers: TestWorker[] = [];

class TestWorker {
  onmessage!: (event: { data: FlowerReply }) => void;
  onerror!: () => void;
  onmessageerror!: () => void;
  terminate = vi.fn();
  postMessage = vi.fn<(request: FlowerRequest) => void>();
  constructor() { workers.push(this); }
  get lastRequest() { return this.postMessage.mock.lastCall![0]; }
  header(sequence = 1) {
    const { id, inputKey } = this.lastRequest;
    return { id, inputKey, sequence };
  }
  finishQuick() {
    this.onmessage({ data: { ...this.header(), kind: 'quick', layout } });
  }
  reply(result: FlowerCheckpoint, sequence = 1, kind: 'checkpoint' | 'complete' = 'complete') {
    this.onmessage({ data: { ...this.header(sequence), kind, result } });
  }
}

// Worker 入口只注册一次。双向都走结构化克隆，避免共享搜索栈掩盖漏发断点。
const scope = {
  onmessage: (_event: { data: FlowerRequest }) => { throw new Error('worker did not register'); },
  postMessage: (_message: FlowerReply) => {},
};
async function connectWorker(deliver: (worker: TestWorker, data: FlowerReply) => void) {
  vi.stubGlobal('self', scope);
  await import('@/workers/flowerSolver.worker');
  return (worker: TestWorker) => {
    scope.postMessage = message => deliver(worker, structuredClone(message));
    scope.onmessage({ data: structuredClone(worker.lastRequest) });
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', TestWorker);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  workers.length = 0;
});

describe('flower solver worker', () => {
  it('round-trips real quick and deep messages, including a structured-clone checkpoint and a proof', async () => {
    const publish = vi.fn();
    const queue = new FlowerSolverWorker(publish, fallback);
    const input = { ...params, cols: 3 };
    const replies: FlowerReply[] = [];
    const dispatch = await connectWorker((worker, data) => {
      replies.push(data);
      worker.onmessage({ data });
    });
    queue.run(input);
    vi.advanceTimersByTime(75);
    const w = workers[0];
    dispatch(w);
    const quick = publish.mock.lastCall![0].layout;
    queue.run(input, quick);
    dispatch(w);
    expect(replies.map(r => r.kind)).toEqual(['quick', 'progress', 'checkpoint', 'complete']);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish.mock.lastCall![0].search.progress.proof).toBe('optimal');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { phase: 'exact', input: { ...params, rows: 4, cols: 4, quantityMode: 'unlimited' as const } },
    {
      phase: 'search',
      input: { ...params, rows: 7, cols: 7, boundaryMode: 'walled' as const, colorCounts: { orange: 10, white: 15 } },
    },
  ])('resumes $phase from the latest checkpoint after consecutive late completions', async ({ phase, input }) => {
    const publish = vi.fn<(result: FlowerSolution) => void>();
    const queue = new FlowerSolverWorker(publish, fallback);
    const checkpoints: FlowerCheckpoint[] = [];
    let late = true;
    let clock = 0;
    const dispatch = await connectWorker((worker, data) => {
      if (data.kind === 'checkpoint') checkpoints.push(data.result);
      const request = worker.lastRequest;
      if (late && data.kind === 'complete' && request.mode === 'deep') clock = request.deadline;
      worker.onmessage({ data });
    });
    queue.run(input);
    vi.advanceTimersByTime(75);
    dispatch(workers[0]);
    let result = publish.mock.lastCall![0];
    const quick = result.layout;
    // 基线就绪后每次查看时钟前进一格。只推迟前两次完成消息，进度和复核结果按原顺序送达。
    vi.spyOn(Date, 'now').mockImplementation(() => checkpoints.length ? ++clock : clock);
    for (let i = 0; i < 3; i++) {
      late = i < 2;
      const previous = result.search?.resume;
      checkpoints.length = 0;
      queue.run(input, result.layout, { seconds: 1, quick, resume: previous });
      const worker = workers[i];
      dispatch(worker);
      expect(publish).toHaveBeenCalledTimes(i + 2);
      result = publish.mock.lastCall![0];
      const current = result.search?.resume;
      expect(result.search?.progress?.phase).toBe(phase);
      if (late) {
        expect(worker.terminate).toHaveBeenCalledOnce();
        expect(result.search?.progress?.timedOut).toBe(true);
        expect(result.layout).toEqual(checkpoints.at(-1)?.layout);
        expect(current).toEqual(checkpoints.at(-1)?.resume);
      } else expect(worker.terminate).not.toHaveBeenCalled();
      const first = checkpoints[0].resume;
      if (phase === 'exact') {
        expect(first?.cursor).toEqual(previous?.cursor);
        expect(current?.cursor?.choices).toBeInstanceOf(Uint8Array);
        expect(current?.cursor).not.toEqual(previous?.cursor);
      } else {
        expect(first?.nextSeed).toBe(previous?.nextSeed ?? 0);
        expect(current?.nextSeed).toBeGreaterThan(previous?.nextSeed ?? 0);
      }
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('debounces quick requests, terminates obsolete work and ignores a late reply', () => {
    const publish = vi.fn();
    const queue = new FlowerSolverWorker(publish, fallback);
    queue.run(params);
    queue.run({ ...params, effectiveRate: 0.15 });
    vi.advanceTimersByTime(100);
    expect(workers).toHaveLength(1);
    const old = workers[0];
    expect(old.lastRequest.params.effectiveRate).toBe(0.15);
    const late = old.onmessage;
    queue.run(params);
    expect(old.terminate).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(100);
    const current = workers[1];
    const stale = { data: { ...old.header(), kind: 'quick' as const, layout } };
    late(stale);
    current.onmessage(stale);
    expect(publish).not.toHaveBeenCalled();
    current.finishQuick();
    expect(publish).toHaveBeenCalledExactlyOnceWith({ params, layout, unavailable: false, outcome: null });
  });

  it('reuses an idle worker and reports kept or applied after an explicit deep search', () => {
    const publish = vi.fn();
    const queue = new FlowerSolverWorker(publish, fallback);
    queue.run(params);
    vi.advanceTimersByTime(100);
    const w = workers[0];
    expect(w.lastRequest.mode).toBe('quick');
    w.finishQuick();
    queue.run(params, layout);
    expect(w.lastRequest.mode).toBe('deep');
    expect(w.lastRequest).toMatchObject({ baseline: layout, quick: layout, timeBudgetMs: 5000 });
    w.reply({ layout: structuredClone(layout), progress });
    expect(publish.mock.lastCall![0].outcome).toBe('kept');
    queue.run(params, layout);
    w.reply(checkpoint);
    expect(publish.mock.lastCall![0].outcome).toBe('applied');
    expect(workers).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels pending timers and active requests without publishing their results', () => {
    const publish = vi.fn();
    const queue = new FlowerSolverWorker(publish, fallback);
    queue.run(params);
    queue.cancel();
    vi.runAllTimers();
    expect(workers).toHaveLength(0);
    queue.run(params, layout);
    workers[0].reply(checkpoint, 1, 'checkpoint');
    queue.cancel();
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(publish).not.toHaveBeenCalled();
  });

  it('times out deep work and preserves the baseline even if a queued reply arrives', () => {
    const publish = vi.fn();
    const queue = new FlowerSolverWorker(publish, fallback);
    queue.run(params, layout);
    const w = workers[0];
    const late = w.onmessage;
    vi.advanceTimersByTime(5000);
    expect(w.terminate).toHaveBeenCalledOnce();
    late({ data: { ...w.header(), kind: 'complete', result: checkpoint } });
    expect(publish).toHaveBeenCalledOnce();
    expect(publish.mock.lastCall![0]).toMatchObject({ params, layout, unavailable: false, outcome: 'timeout' });
  });

  it('keeps the last reviewed checkpoint on timeout and ignores stale or mismatched messages', () => {
    const publish = vi.fn();
    const report = vi.fn();
    const queue = new FlowerSolverWorker(publish, fallback, report);
    queue.run(params, layout, { seconds: 1, minimums: { pink: 0.2 } });
    const w = workers[0];
    expect(w.lastRequest).toMatchObject({ timeBudgetMs: 1000, deadline: Date.now() + 1000, minimums: { pink: 0.2 } });
    vi.advanceTimersByTime(500);
    w.onmessage({ data: { ...w.header(), kind: 'progress', progress } });
    w.reply(checkpoint, 3, 'checkpoint');
    w.reply({ layout, progress }, 2, 'checkpoint');
    w.reply({ layout, progress }, 3);
    w.onmessage({ data: { ...w.header(4), inputKey: flowerInputKey(params), kind: 'complete', result: checkpoint } });
    expect(report).toHaveBeenCalledTimes(2);
    expect(publish).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(w.terminate).toHaveBeenCalledOnce();
    expect(publish.mock.lastCall![0]).toMatchObject({
      layout: changed, outcome: 'applied', search: { previous: layout, resume, progress: { ...progress, timedOut: true } },
    });
  });

  it('keeps the original layout if the baseline is incomplete or the minimums are unmet', () => {
    const publish = vi.fn();
    const queue = new FlowerSolverWorker(publish, fallback);
    queue.run(params, layout);
    workers[0].reply({ ...checkpoint, progress: { ...progress, baselineReady: false, timedOut: true } });
    expect(publish.mock.lastCall![0]).toMatchObject({ layout, outcome: 'timeout' });
    queue.run(params, layout);
    workers[0].reply({ ...checkpoint, progress: { ...progress, feasible: false, proof: 'infeasible' } });
    expect(publish.mock.lastCall![0]).toMatchObject({ layout, outcome: 'kept' });
  });

  it('does not restart the deadline on progress or truncate a 30-second request', () => {
    const publish = vi.fn();
    const queue = new FlowerSolverWorker(publish, fallback);
    queue.run(params, layout, { seconds: 30 });
    const w = workers[0];
    expect(w.lastRequest).toMatchObject({ deadline: Date.now() + 30000, timeBudgetMs: 30000 });
    vi.advanceTimersByTime(29999);
    w.onmessage({ data: { ...w.header(), kind: 'progress', progress } });
    expect(w.terminate).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(publish.mock.lastCall![0].outcome).toBe('timeout');
  });

  it('rejects a completion after the deadline even if the timer is still queued', () => {
    const publish = vi.fn();
    const queue = new FlowerSolverWorker(publish, fallback);
    queue.run(params, layout, { seconds: 1.5 });
    expect(workers[0].lastRequest).toMatchObject({ timeBudgetMs: 5000 });
    vi.setSystemTime(Date.now() + 5001);
    workers[0].reply(checkpoint);
    expect(publish.mock.lastCall![0]).toMatchObject({ layout, outcome: 'timeout' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('falls back to quick solving when the browser does not support Worker', () => {
    vi.stubGlobal('Worker', undefined);
    const publish = vi.fn();
    new FlowerSolverWorker(publish, fallback).run(params);
    vi.runAllTimers();
    expect(fallback).toHaveBeenCalledExactlyOnceWith(params);
    expect(publish).toHaveBeenCalledExactlyOnceWith({ params, layout, unavailable: true, outcome: null });
  });

  it.each(['onerror', 'onmessageerror'] as const)('preserves the baseline on %s without running deep on the UI thread', event => {
    const publish = vi.fn();
    const queue = new FlowerSolverWorker(publish, fallback);
    queue.run(params, layout);
    workers[0][event]();
    vi.runAllTimers();
    expect(fallback).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledExactlyOnceWith({ params, layout, unavailable: true, outcome: null });
    queue.run(params);
    vi.runAllTimers();
    expect(fallback).toHaveBeenCalledExactlyOnceWith(params);
    expect(workers).toHaveLength(1);
  });
});

describe('flower solver budget and continuation', () => {
  it('reads a single stored integer across families and defaults to five on bad or inaccessible storage', () => {
    const getItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem });
    for (const raw of [null, '', '0', '31', '-1', '6.5', '12s', '1e1', 'NaN']) {
      getItem.mockReturnValueOnce(raw);
      expect(loadFlowerSeconds()).toBe(5);
    }
    for (const seconds of [1, 9, 30]) {
      getItem.mockReturnValueOnce(String(seconds));
      expect(loadFlowerSeconds()).toBe(seconds);
    }
    getItem.mockImplementationOnce(() => { throw new Error('disabled'); });
    expect(loadFlowerSeconds()).toBe(5);
    expect(getItem).toHaveBeenCalledWith(FLOWER_SECONDS_KEY);
  });

  async function mount() {
    const { document } = makeWorkbenchDom();
    vi.stubGlobal('window', document.defaultView);
    vi.stubGlobal('document', document);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const { createRoot } = await import('react-dom/client');
    const root = createRoot(document.body.appendChild(document.createElement('div')) as unknown as HTMLElement);
    let current!: ReturnType<typeof useFlowerSolver>;
    function Harness({ input, manual, seconds, minimums }: {
      input: SolveMultiRecipeParams; manual: boolean; seconds: number; minimums: FlowerMinimums;
    }) {
      current = useFlowerSolver(input, manual, { seconds, minimums });
      return null;
    }
    const render = (seconds = 5, minimums: FlowerMinimums = {}, manual = false, input = params) =>
      act(() => root.render(createElement(Harness, { input, manual, seconds, minimums })));
    await render();
    act(() => { vi.advanceTimersByTime(75); });
    act(() => workers[0].finishQuick());
    return { render, get state() { return current; }, unmount: () => act(() => root.unmount()) };
  }

  it('changes only the next time budget, resumes a reviewed result, and preserves it on cancellation', async () => {
    const hook = await mount();
    const w = workers[0];
    try {
      await hook.render(1);
      expect(hook.state.layout).toBe(layout);
      act(hook.state.optimize);
      expect(w.lastRequest).toMatchObject({ mode: 'deep', timeBudgetMs: 1000 });
      await hook.render(30);
      act(() => w.reply(checkpoint, 1, 'checkpoint'));
      expect(hook.state.layout).toBe(layout);
      expect(hook.state.progress).toBe(progress);
      act(() => { vi.advanceTimersByTime(1000); });
      expect(hook.state.layout).toBe(changed);
      expect(hook.state.previous).toBe(layout);
      expect(hook.state.canContinue).toBe(true);
      expect(w.postMessage).toHaveBeenCalledTimes(2);
      act(hook.state.optimize);
      const next = workers[1];
      expect(next.lastRequest).toMatchObject({ mode: 'deep', baseline: changed, quick: layout, resume, timeBudgetMs: 30000 });
      act(() => next.reply({ layout, progress }, 1, 'checkpoint'));
      const late = next.onmessage;
      act(hook.state.cancel);
      act(() => late({ data: { ...next.header(2), kind: 'complete', result: { layout, progress } } }));
      expect(hook.state.layout).toBe(changed);
      expect(hook.state.canContinue).toBe(true);
    } finally {
      await hook.unmount();
    }
  });

  it('invalidates ongoing search on a new floor without resetting the board or reusing a proof', async () => {
    const hook = await mount();
    try {
      act(hook.state.optimize);
      act(() => workers[0].reply(checkpoint));
      act(hook.state.optimize);
      await hook.render(5, { pink: 1 });
      expect(workers[0].terminate).toHaveBeenCalledOnce();
      expect(hook.state.layout).toBe(changed);
      expect(hook.state.canContinue).toBe(false);
      expect(hook.state.progress).toBeNull();
      act(hook.state.optimize);
      expect(workers[1].lastRequest).toMatchObject({
        mode: 'deep', quick: layout, baseline: changed, minimums: { pink: 1 }, resume: undefined,
      });
      act(() => workers[1].reply({ ...checkpoint, progress: { ...progress, proof: 'optimal' } }));
      expect(hook.state.canContinue).toBe(false);
      act(hook.state.optimize);
      expect(workers[1].postMessage).toHaveBeenCalledOnce();
    } finally {
      await hook.unmount();
    }
  });

  it('keeps queued progress and results out of an immediate restart with the same inputs', async () => {
    const hook = await mount();
    const { flushSync } = await import('react-dom');
    try {
      act(hook.state.optimize);
      const w = workers[0];
      act(() => {
        w.reply(checkpoint, 1, 'checkpoint');
        w.reply(checkpoint, 2);
        flushSync(hook.state.cancel);
        flushSync(hook.state.optimize);
      });
      expect(hook.state.layout).toBe(layout);
      expect(hook.state.optimizing).toBe(true);
      expect(hook.state.progress).toBeNull();
      const next = workers[1];
      expect(next.lastRequest).toMatchObject({ mode: 'deep', baseline: layout, resume: undefined });
      act(() => next.reply(checkpoint));
      expect(hook.state.layout).toBe(changed);
      expect(hook.state.outcome).toBe('applied');
    } finally {
      await hook.unmount();
    }
  });

  it('discards a late result on manual editing, input changes or unmount', async () => {
    const hook = await mount();
    try {
      act(hook.state.optimize);
      const w = workers[0];
      const late = w.onmessage;
      await hook.render(5, {}, true);
      expect(w.terminate).toHaveBeenCalledOnce();
      act(() => late({ data: { ...w.header(), kind: 'complete', result: checkpoint } }));
      expect(hook.state.optimizing).toBe(false);
      expect(hook.state.layout.totalUsed).toBe(0);
      await hook.render();
      act(() => { vi.advanceTimersByTime(75); });
      act(() => workers[1].finishQuick());
      act(hook.state.optimize);
      await hook.render(5, {}, false, { ...params, effectiveRate: 0.1 });
      expect(workers[1].terminate).toHaveBeenCalledOnce();
      expect(hook.state.layout.totalUsed).toBe(0);
      act(() => { vi.advanceTimersByTime(75); });
      expect(workers[2].lastRequest.mode).toBe('quick');
    } finally {
      await hook.unmount();
    }
    expect(workers[2].terminate).toHaveBeenCalledOnce();
  });
});
