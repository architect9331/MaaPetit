/**
 * 任务队列断线 / 闪退自动恢复的运行时接线（Issue #74）。
 *
 * 只负责三件事：
 * 1. 任务提交成功后登记本轮队列计划（任务顺序、启动游戏前置任务、是否定时触发）；
 * 2. 监听 `Tasker.Task.Failed`，把失败任务交给 {@link QueueRecoveryStateMachine} 判定；
 * 3. 判定通过后「先单独跑一次启动游戏前置任务，再从被中断的任务续跑」，
 *    全程复用 `taskStartService` 里已有的启动流程，不另写一套连接逻辑。
 *
 * 所有危险动作都在状态机里做前置拦截（手动停止 / 关闭游戏任务 / 锁屏 / 熔断），
 * 本文件不再重复实现判定规则。
 */
import { useEffect } from 'react';

import i18n from '@/i18n';
import { maaService, type MaaCallbackDetails } from '@/services/maaService';
import {
  QueueRecoveryStateMachine,
  normalizeQueueRecoverySettings,
  type QueueRunPlan,
} from '@/services/queueRecovery';
import { taskStartService } from '@/services/taskStartService';
import { peekManualStopRequested } from '@/services/taskStopService';
import { useAppStore } from '@/stores/appStore';
import type { Instance } from '@/types/interface';
import { getPretaskItem, isPretaskName } from '@/types/pretasks';
import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/paths';

const log = loggers.task;

const TERMINAL_FAILED = 'Tasker.Task.Failed';

/** 等任务真正停下再拉起，避免同实例两个 Tasker 抢控制器。 */
const STOP_WAIT_MS = 20_000;
const STOP_POLL_MS = 400;

/** 拉起游戏阶段的最长等待：启动器 + 登录 + 进世界通常远小于该值。 */
const LAUNCH_WAIT_MS = 240_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 从当前 store 推导本轮队列计划；缺少映射或实例时返回 null。 */
export function resolveQueueRunPlan(instanceId: string): QueueRunPlan | null {
  const state = useAppStore.getState();
  const instance = state.instances.find((item) => item.id === instanceId);
  if (!instance) return null;
  const mapping = state.maaTaskIdMapping[instanceId];
  if (!mapping) return null;

  // maaTaskId 单调递增，Object.entries 的数字键顺序即提交顺序。
  const taskOrder: string[] = [];
  for (const selectedTaskId of Object.values(mapping)) {
    if (selectedTaskId && !taskOrder.includes(selectedTaskId)) taskOrder.push(selectedTaskId);
  }
  if (taskOrder.length === 0) return null;

  const projectInterface = state.projectInterface;
  let launchTaskId: string | undefined;
  let hasCloseGameTask = false;
  for (const selectedTaskId of taskOrder) {
    const selectedTask = instance.selectedTasks.find((item) => item.id === selectedTaskId);
    if (!selectedTask) continue;
    if (isPretaskName(selectedTask.taskName)) {
      const pretask = getPretaskItem(projectInterface, selectedTask.taskName);
      if (pretask?.entry && !launchTaskId) launchTaskId = selectedTaskId;
      continue;
    }
    const entry = projectInterface?.task.find((item) => item.name === selectedTask.taskName)?.entry;
    if (entry && entry.includes('CloseGame')) hasCloseGameTask = true;
  }

  return {
    instanceId,
    taskOrder,
    launchTaskId,
    hasCloseGameTask,
    scheduled: Boolean(state.scheduleExecutions[instanceId]),
  };
}

/** 轮询等待实例任务完全停止；超时返回 false，由调用方放弃本次恢复。 */
async function waitUntilStopped(instanceId: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (!(await maaService.isRunning(instanceId))) return true;
    } catch {
      // 实例被销毁等情况按已停止处理，后续启动流程会自行报错。
      return true;
    }
    await sleep(STOP_POLL_MS);
  }
  return false;
}

function currentInstance(instanceId: string): Instance | undefined {
  return useAppStore.getState().instances.find((item) => item.id === instanceId);
}

function addInstanceLog(instanceId: string, message: string, type: 'info' | 'warning' | 'error' = 'info') {
  useAppStore.getState().addLog(instanceId, { type, message });
}

export function createQueueRecoveryRuntime(): () => void {
  const machine = new QueueRecoveryStateMachine();
  // 正在由本模块拉起 / 续跑的实例：此时出现 isRunning 翻转属于恢复流程自身，
  // 不能当成「用户新开一轮」而清零重试计数，否则会绕过熔断无限拉起。
  const recovering = new Set<string>();
  // 冷却期内的补偿定时器：每实例最多一个，避免重复失败堆积定时器。
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let cancelled = false;
  let unlisten: (() => void) | undefined;

  const recover = async (instanceId: string, failedTaskId: string): Promise<void> => {
    if (cancelled) return;
    const settings = normalizeQueueRecoverySettings(useAppStore.getState().queueRecovery);
    let workstationLocked = false;
    try {
      workstationLocked = await maaService.isWorkstationLocked();
    } catch {
      // 非 Windows 控制器不涉及锁屏判定
    }
    if (cancelled) return;

    const decision = machine.decide(
      { instanceId, failedTaskId },
      {
        settings,
        manuallyStopped: peekManualStopRequested(instanceId),
        workstationLocked,
        now: Date.now(),
      },
    );

    if (decision.action === 'skip') {
      if (decision.reason !== 'disabled' && decision.reason !== 'not_planned') {
        log.info(
          `[queue-recovery#${instanceId}] 跳过自动恢复: ${decision.reason} ` +
            `(第 ${decision.attempt}/${decision.maxRetries} 次)`,
        );
      }
      // 冷却期内的再次失败不能直接丢弃：挂一个补偿定时器，冷却结束再试一次。
      if (decision.reason === 'cooldown' && decision.attempt < decision.maxRetries) {
        const waitMs = machine.cooldownRemainingMs(instanceId, settings) + 500;
        if (waitMs > 0 && !retryTimers.has(instanceId)) {
          retryTimers.set(
            instanceId,
            setTimeout(() => {
              retryTimers.delete(instanceId);
              if (cancelled) return;
              void recover(instanceId, failedTaskId);
            }, waitMs),
          );
        }
      }
      return;
    }

    const plan = machine.getPlan(instanceId);
    if (plan?.launchTaskId && plan.launchTaskId !== decision.resumeFromTaskId) {
      // 失败任务本身不是启动游戏任务时，先单独拉起并进入游戏，再续跑剩余队列。
      addInstanceLog(
        instanceId,
        i18n.t('queueRecovery.launching', {
          attempt: decision.attempt,
          max: decision.maxRetries,
        }),
        'warning',
      );
      try {
        await maaService.stopTask(instanceId).catch(() => undefined);
        const stopped = await waitUntilStopped(instanceId, STOP_WAIT_MS);
        if (!stopped || cancelled) return;

        const instance = currentInstance(instanceId);
        if (!instance) return;
        const launchOutcome = await taskStartService.start(instance, {
          singleTaskId: plan.launchTaskId,
        });
        if (launchOutcome !== 'started') {
          addInstanceLog(
            instanceId,
            i18n.t('queueRecovery.launchFailed', { reason: launchOutcome }),
            'error',
          );
          return;
        }
        const launched = await waitUntilStopped(instanceId, LAUNCH_WAIT_MS);
        if (!launched || cancelled) return;
      } catch (error) {
        log.warn(`[queue-recovery#${instanceId}] 拉起游戏失败:`, error);
        addInstanceLog(instanceId, i18n.t('queueRecovery.launchFailed', {
          reason: error instanceof Error ? error.message : String(error),
        }), 'error');
        return;
      }
    }

    const instance = currentInstance(instanceId);
    if (!instance || cancelled) return;
    addInstanceLog(
      instanceId,
      i18n.t('queueRecovery.resuming', { attempt: decision.attempt, max: decision.maxRetries }),
      'warning',
    );
    await taskStartService.start(instance, { startFromTaskId: decision.resumeFromTaskId });
  };

  const handleCallback = (message: string, details: MaaCallbackDetails) => {
    if (message !== TERMINAL_FAILED) return;
    const taskId = details.task_id;
    if (taskId === undefined) return;

    const state = useAppStore.getState();
    let instanceId: string | undefined;
    let failedTaskId: string | undefined;
    for (const [id, mapping] of Object.entries(state.maaTaskIdMapping)) {
      const selectedTaskId = mapping[taskId];
      if (selectedTaskId) {
        instanceId = id;
        failedTaskId = selectedTaskId;
        break;
      }
    }
    if (!instanceId || !failedTaskId) return;

    if (!machine.getPlan(instanceId) || !machine.getPlan(instanceId)?.taskOrder.includes(failedTaskId)) {
      // 计划缺失或与当前队列不符（例如状态同步晚于任务提交）时，按当前 store 重建。
      const plan = resolveQueueRunPlan(instanceId);
      if (!plan) return;
      machine.startRun(plan);
    }

    recovering.add(instanceId);
    void recover(instanceId, failedTaskId).finally(() => {
      machine.finishRecovery(instanceId);
      recovering.delete(instanceId);
    });
  };

  // 新一轮开始时重新登记计划并清零重试计数（手动启动与定时启动都走这里）。
  const unsubscribe = useAppStore.subscribe(
    (state) => state.instances,
    (instances, previous) => {
      for (const instance of instances) {
        if (!instance.isRunning) continue;
        if (previous.find((item) => item.id === instance.id)?.isRunning) continue;
        if (recovering.has(instance.id)) continue;
        const plan = resolveQueueRunPlan(instance.id);
        machine.clearRun(instance.id);
        if (plan) machine.startRun(plan);
      }
      for (const instance of previous) {
        if (!instance.isRunning) continue;
        if (instances.find((item) => item.id === instance.id)?.isRunning) continue;
        machine.finishRecovery(instance.id);
      }
    },
  );

  void maaService
    .onCallback((message, details) => handleCallback(message, details))
    .then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    });

  return () => {
    cancelled = true;
    unlisten?.();
    unsubscribe();
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
  };
}

/** 队列断线 / 闪退自动恢复的 React 入口：仅桌面端启用。 */
export function useQueueRecovery(): void {
  useEffect(() => {
    if (!isTauri()) return;
    return createQueueRecoveryRuntime();
  }, []);
}
