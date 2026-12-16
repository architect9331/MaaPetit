import type { SelectedTask } from '@/types/interface';

const CAST_AIM_CALIBRATION_TASKS = new Set([
  'cast_aim_calibration_coastal',
  'cast_aim_calibration_pond',
]);

/**
 * Put cache clearing before calibration, and calibration before the fishing
 * tasks they serve. The task queue is sequential; this prevents a fishing task
 * from running before its calibration task even if the user selected them in
 * the opposite order.
 */
export function prioritizeCastAimCalibrationTasks<T extends { taskName: string }>(
  tasks: readonly T[],
): T[] {
  const clear = tasks.filter((task) => task.taskName === 'clear_cast_aim_cache');
  const calibration = tasks.filter((task) => CAST_AIM_CALIBRATION_TASKS.has(task.taskName));
  const rest = tasks.filter(
    (task) =>
      task.taskName !== 'clear_cast_aim_cache' &&
      !CAST_AIM_CALIBRATION_TASKS.has(task.taskName),
  );
  return [...clear, ...calibration, ...rest];
}

export interface TaskRunFilterOptions {
  /** 从此任务开始运行（包含该任务，忽略之前的任务） */
  startFromTaskId?: string;
  /** 仅运行指定任务 */
  singleTaskId?: string;
}

/**
 * Apply the calibration priority only for a normal full run. Starting from a
 * specific task or running one task must preserve the explicit user choice.
 */
export function orderCastAimCalibrationTasksForRun<T extends { taskName: string }>(
  tasks: readonly T[],
  options?: Pick<TaskRunFilterOptions, 'startFromTaskId' | 'singleTaskId'>,
): T[] {
  if (options?.startFromTaskId || options?.singleTaskId) return [...tasks];
  return prioritizeCastAimCalibrationTasks(tasks);
}

/** 判断任务是否应在常规启动时被包含 */
export function isTaskSelectedForRun(task: SelectedTask): boolean {
  return task.enabled || Boolean(task.runOnce);
}

/** 根据运行模式筛选待执行任务 */
export function filterTasksForRun(
  tasks: SelectedTask[],
  options?: TaskRunFilterOptions,
): SelectedTask[] {
  if (options?.singleTaskId) {
    const task = tasks.find((t) => t.id === options.singleTaskId);
    return task ? [task] : [];
  }

  let startIndex = 0;
  if (options?.startFromTaskId) {
    const idx = tasks.findIndex((t) => t.id === options.startFromTaskId);
    if (idx < 0) return [];
    startIndex = idx;
  }

  const sliced = tasks.slice(startIndex);
  if (sliced.length === 0) return [];

  if (options?.startFromTaskId) {
    const [anchor, ...rest] = sliced;
    return [anchor, ...rest.filter(isTaskSelectedForRun)];
  }

  return sliced.filter(isTaskSelectedForRun);
}
