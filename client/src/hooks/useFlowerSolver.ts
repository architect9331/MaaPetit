import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FlowerSolverWorker, type FlowerSolution } from '@/services/flowerSolverWorker';
import { flowerInputKey } from '@/utils/flowerTimeBudget';
import type { SolveMultiRecipeParams } from '@/utils/flowerHybrid';
import type { FlowerMinimums, FlowerProgress } from '@/utils/flowerSearch';
import { solveFlowerPlan } from '@/utils/flowerSolver';

interface PendingSearch {
  id: number;
  key: string;
  progress?: FlowerProgress;
  completed?: FlowerSolution;
}

// 只调整数量时保留上一帧。不能把旧布局套用到新地形、配方或成功率上。
function previewKey(params: SolveMultiRecipeParams) {
  return flowerInputKey({ ...params, colorCounts: {}, totalCount: 0 });
}

export function useFlowerSolver(
  input: SolveMultiRecipeParams,
  manual: boolean,
  { seconds, minimums }: { seconds: number; minimums: FlowerMinimums },
) {
  // 保存试算数量、更新采摘记录等会重建输入对象。按排阵内容复用同一份快照，
  // 让 QUICK、结果校验和续算使用相同引用。期望下限仅属于深度优化。
  const inputKey = useMemo(() => flowerInputKey(input), [input]);
  const [snapshot, setSnapshot] = useState({ inputKey, params: input });
  const params = snapshot.inputKey === inputKey ? snapshot.params : input;
  if (snapshot.inputKey !== inputKey) setSnapshot({ inputKey, params });
  const [solution, setSolution] = useState<FlowerSolution | null>(null);
  const [pending, setPending] = useState<PendingSearch | null>(null);
  const requestId = useRef(0);
  const updatePending = (changes: Pick<PendingSearch, 'progress' | 'completed'>) => {
    // 按收到消息时的请求编号入队，避免同一组参数取消后立即重启时混用进度或结果。
    const id = requestId.current;
    setPending(current => current?.id === id ? { ...current, ...changes } : current);
  };
  const key = useMemo(() => flowerInputKey(params, minimums), [params, minimums]);
  const [worker] = useState(() => new FlowerSolverWorker(
    result => {
      // Worker 已结束时，用户仍可能在 React 提交前取消或修改下限。
      // 将完成消息和进度暂存在同一次请求里，取消可一并丢弃排队中的更新。
      if (result.search) {
        updatePending({ completed: result });
        return;
      }
      setSolution(result);
      setPending(null);
    },
    input => solveFlowerPlan(input, 'quick'),
    progress => updatePending({ progress }),
  ));
  const active = !manual && params.recipes.length > 0;
  const ready = active && solution?.params === params;

  // 在提交新输入时立即作废旧消息，手动编辑、切换花系和关闭工作台都不能被覆盖。
  useLayoutEffect(() => () => worker.cancel(), [worker]);
  useLayoutEffect(() => {
    setPending(null);
    if (active) worker.run(params);
    else {
      worker.cancel();
      setSolution(null);
    }
  }, [worker, params, active]);

  // 下限变化只取消在途深度优化。保留当前阵型和最初的 QUICK，重新求解时重建保护条件。
  useLayoutEffect(() => {
    if (!ready || !pending) return;
    if (pending.key !== key) {
      worker.cancel();
      setPending(null);
    } else if (pending.completed) {
      setSolution(pending.completed);
      setPending(null);
    }
  }, [worker, ready, pending, key]);

  const search = ready && solution.search?.inputKey === key ? solution.search : null;
  const optimizing = pending !== null;
  const shown = useMemo(
    () => active && solution && (ready || previewKey(solution.params) === previewKey(params)) ? solution : null,
    [active, solution, ready, params],
  );
  const layout = useMemo(
    () => shown?.layout ?? solveFlowerPlan({ ...params, recipes: [] }, 'quick'),
    [shown, params],
  );
  const optimize = () => {
    if (!ready || optimizing || solution.unavailable || search?.progress?.proof) return;
    setPending({ id: ++requestId.current, key });
    worker.run(params, solution.layout, {
      seconds, minimums, quick: solution.search?.quick, resume: search?.resume,
    });
  };
  const cancel = () => {
    if (!ready || !optimizing) return;
    worker.cancel();
    setPending(null);
    // 仅隐藏本次续算的旧提示，保留断点以及其他下限组合下已确认的证明。
    setSolution(current => current?.outcome && current.search?.inputKey === pending.key
      ? { ...current, outcome: null } : current);
  };

  const outcome = ready && search && !optimizing ? solution.outcome : null;
  const progress = outcome ? search?.progress : pending?.progress;
  return {
    layout,
    params: shown?.params ?? params,
    computing: active && (!ready || optimizing),
    optimizing: ready && optimizing,
    optimize,
    cancel,
    unavailable: solution?.unavailable ?? false,
    outcome,
    previous: outcome ? search?.previous ?? null : null,
    progress: ready ? progress ?? null : null,
    canContinue: Boolean(!optimizing && search?.resume && !search.progress?.proof),
  };
}
