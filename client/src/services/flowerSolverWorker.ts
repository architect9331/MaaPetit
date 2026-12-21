import type { SolveMultiRecipeParams, SolveMultiRecipeResult as Layout } from '@/utils/flowerHybrid';
import type { FlowerCheckpoint, FlowerMinimums, FlowerProgress, FlowerResume } from '@/utils/flowerSearch';
import { flowerInputKey, flowerSeconds } from '@/utils/flowerTimeBudget';
import type { FlowerReply, FlowerRequest } from '@/workers/flowerSolver.worker';

export interface FlowerSolution {
  params: SolveMultiRecipeParams;
  layout: Layout;
  outcome: 'applied' | 'kept' | 'timeout' | null;
  unavailable: boolean;
  search?: {
    inputKey: string;
    quick: Layout;
    previous: Layout;
    progress?: FlowerProgress;
    resume?: FlowerResume;
  };
}

interface SearchOptions {
  seconds?: number;
  minimums?: FlowerMinimums;
  quick?: Layout;
  resume?: FlowerResume;
}

const DEBOUNCE_MS = 75;

/** 单工作台复用一个空闲 Worker。求解是同步计算，正在执行时必须终止线程才能取消。 */
export class FlowerSolverWorker {
  private worker?: Worker;
  private timer?: ReturnType<typeof setTimeout>;
  private id = 0;
  private unavailable = false;

  constructor(
    private readonly publish: (result: FlowerSolution) => void,
    private readonly quickFallback: (params: SolveMultiRecipeParams) => Layout,
    private readonly report?: (progress: FlowerProgress) => void,
  ) {}

  cancel() {
    this.id++;
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = undefined;
  }

  run(params: SolveMultiRecipeParams, baseline?: Layout, options: SearchOptions = {}) {
    const timeBudgetMs = flowerSeconds(options.seconds) * 1000;
    const deadline = Date.now() + timeBudgetMs;
    if (this.worker?.onmessage) this.cancel();
    clearTimeout(this.timer);
    const id = ++this.id;
    const inputKey = flowerInputKey(params, options.minimums);
    let sequence = 0;
    let checkpoint: FlowerCheckpoint | undefined;
    const finish = (layout: Layout, outcome: FlowerSolution['outcome'], search?: FlowerSolution['search']) => {
      this.id++;
      clearTimeout(this.timer);
      if (this.worker) this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null;
      this.publish({ params, layout, outcome, unavailable: this.unavailable, search });
    };
    const complete = (initial: Layout, result?: FlowerCheckpoint) => {
      const progress = result?.progress;
      // 未完成保护基线或未找到满足下限的候选，不能把参考布局当成新解。
      const next = result && progress?.baselineReady && progress.feasible ? result.layout : initial;
      const same = next.rows === initial.rows && next.cols === initial.cols &&
        next.cells.every((cell, i) => cell?.color === initial.cells[i]?.color);
      const outcome = !progress?.baselineReady ? 'timeout' : same ? 'kept' : 'applied';
      finish(same ? initial : next, outcome, {
        inputKey, quick: options.quick ?? initial, previous: initial, progress,
        resume: result ? result.resume : options.resume,
      });
    };
    const timeout = () => {
      if (id !== this.id || !baseline) return;
      this.cancel();
      complete(baseline, checkpoint && {
        ...checkpoint, progress: { ...checkpoint.progress, timedOut: true },
      });
    };
    const fail = () => {
      if (id !== this.id) return;
      this.cancel();
      this.unavailable = true;
      // 深度优化失败时保留已展示的结果，不在主线程补算。
      finish(baseline ?? this.quickFallback(params), null);
    };
    const start = () => {
      if (id !== this.id) return;
      if (this.unavailable) return fail();
      try {
        const worker = (this.worker ??= new Worker(
          new URL('../workers/flowerSolver.worker.ts', import.meta.url), { type: 'module' },
        ));
        worker.onerror = worker.onmessageerror = fail;
        worker.onmessage = ({ data }: MessageEvent<FlowerReply>) => {
          if (id !== this.id || data.id !== id || data.inputKey !== inputKey || data.sequence <= sequence) return;
          if (baseline && Date.now() >= deadline) return timeout();
          sequence = data.sequence;
          if (data.kind === 'quick') {
            if (!baseline) finish(data.layout, null);
            return;
          }
          if (!baseline) return;
          if (data.kind === 'progress') return this.report?.(data.progress);
          if (data.kind === 'checkpoint') {
            if (data.result.progress.baselineReady && (data.result.progress.feasible || !checkpoint?.progress.feasible)) {
              checkpoint = data.result;
            }
            this.report?.(data.result.progress);
            return;
          }
          complete(baseline, data.result);
        };
        const request: FlowerRequest = baseline ? {
          id, inputKey, params, mode: 'deep', baseline, quick: options.quick ?? baseline,
          minimums: options.minimums, resume: options.resume, timeBudgetMs, deadline,
        } : { id, inputKey, params, mode: 'quick' };
        worker.postMessage(request);
      } catch {
        fail();
      }
    };
    if (!baseline) {
      this.timer = setTimeout(start, DEBOUNCE_MS);
      return;
    }
    this.timer = setTimeout(timeout, Math.max(0, deadline - Date.now()));
    start();
  }
}
