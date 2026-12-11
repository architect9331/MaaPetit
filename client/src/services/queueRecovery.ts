/**
 * 任务队列断线 / 闪退自动恢复（Issue #74）。
 *
 * 设计边界（与 Issue 描述逐条对齐）：
 * - 仅在**任务队列运行期间**触发，且队列必须包含「启动游戏」前置任务（含 `entry`），
 *   拉起游戏时直接复用该前置任务的启动器路径与超时配置。
 * - 只做「检测 → 重新拉起 → 从被中断的任务续跑」，不承诺任务内部断点续跑；
 *   强依赖现场站位的任务（定点钓鱼 / 海岸巡逻 / 自动做菜）续跑后若再次失败，
 *   由调用方按普通失败处理，不在此处特殊照顾。
 * - 用户手动停止、队列内已出现「关闭游戏」任务、桌面已锁屏、账号需要人工登录 /
 *   验证码 / 扫码时一律不触发，避免误拉起与无人值守时的拉起风暴。
 * - 最大连续恢复次数与冷却时间双重熔断（默认 2 次、60 秒），达到上限后只写日志不再重试。
 *
 * 本文件只放纯逻辑与状态机，不直接依赖 Tauri / MaaFramework，便于在 Node 环境单测；
 * 真正的拉起与续跑动作由 `useQueueRecovery` 注入。
 */

import { defaultQueueRecoverySettings, type QueueRecoverySettings } from '@/types/config';

export type { QueueRecoverySettings };

export const DEFAULT_QUEUE_RECOVERY_SETTINGS: QueueRecoverySettings = defaultQueueRecoverySettings;

export const QUEUE_RECOVERY_MAX_RETRIES_LIMIT = 5;
export const QUEUE_RECOVERY_MIN_COOLDOWN_SECONDS = 10;
export const QUEUE_RECOVERY_MAX_COOLDOWN_SECONDS = 600;

/** 把外部配置（老配置文件 / 手改 JSON）收敛成合法设置。 */
export function normalizeQueueRecoverySettings(
  raw?: Partial<QueueRecoverySettings> | null,
): QueueRecoverySettings {
  const enabled =
    typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_QUEUE_RECOVERY_SETTINGS.enabled;
  const onlyScheduled =
    typeof raw?.onlyScheduled === 'boolean'
      ? raw.onlyScheduled
      : DEFAULT_QUEUE_RECOVERY_SETTINGS.onlyScheduled;

  const retries = Number(raw?.maxRetries);
  const maxRetries = Number.isFinite(retries)
    ? Math.min(
        QUEUE_RECOVERY_MAX_RETRIES_LIMIT,
        Math.max(1, Math.trunc(retries)),
      )
    : DEFAULT_QUEUE_RECOVERY_SETTINGS.maxRetries;

  const cooldown = Number(raw?.cooldownSeconds);
  const cooldownSeconds = Number.isFinite(cooldown)
    ? Math.min(
        QUEUE_RECOVERY_MAX_COOLDOWN_SECONDS,
        Math.max(QUEUE_RECOVERY_MIN_COOLDOWN_SECONDS, Math.trunc(cooldown)),
      )
    : DEFAULT_QUEUE_RECOVERY_SETTINGS.cooldownSeconds;

  return { enabled, maxRetries, cooldownSeconds, onlyScheduled };
}

/** 一次不触发的具体原因，用于日志与单测断言。 */
export type QueueRecoverySkipReason =
  | 'disabled'
  | 'not_scheduled'
  | 'manual_stop'
  | 'close_game_task'
  | 'workstation_locked'
  | 'recovering'
  | 'cooldown'
  | 'retries_exhausted'
  | 'no_remaining_task'
  | 'not_planned';

/** 本轮运行的计划快照：由启动流程在任务提交后登记。 */
export interface QueueRunPlan {
  instanceId: string;
  /** 按提交顺序排列的 selectedTask.id（即用户任务列表顺序）。 */
  taskOrder: string[];
  /** 「启动游戏」前置任务的 selectedTask.id，缺失时不参与自动恢复。 */
  launchTaskId?: string;
  /** 队列中出现「关闭游戏」任务：视为用户明确要求结束，不再自动拉起。 */
  hasCloseGameTask: boolean;
  /** 本轮是否由定时策略触发。 */
  scheduled: boolean;
}

export interface QueueFailureEvent {
  instanceId: string;
  /** 失败任务对应的 selectedTask.id。 */
  failedTaskId: string;
}

export interface QueueRecoveryDecisionInput {
  settings: QueueRecoverySettings;
  /** 用户是否手动点过停止（后端标记，非破坏性读取）。 */
  manuallyStopped: boolean;
  /** 当前桌面是否已锁屏。 */
  workstationLocked: boolean;
  /** 当前时间戳，便于单测注入。 */
  now?: number;
}

export type QueueRecoveryDecision =
  | {
      action: 'recover';
      failedTaskId: string;
      resumeFromTaskId: string;
      remainingTaskIds: string[];
      attempt: number;
      maxRetries: number;
    }
  | {
      action: 'skip';
      reason: QueueRecoverySkipReason;
      attempt: number;
      maxRetries: number;
    };

interface InstanceRecoveryState {
  plan: QueueRunPlan | null;
  attempts: number;
  lastAttemptAt: number;
  inFlight: boolean;
}

function emptyState(): InstanceRecoveryState {
  return { plan: null, attempts: 0, lastAttemptAt: 0, inFlight: false };
}

/**
 * 队列自动恢复状态机。
 *
 * 生命周期：
 * 1. 任务提交成功后 `startRun(plan)` 登记本轮计划并清零重试计数；
 * 2. 收到 `Tasker.Task.Failed` 且实例仍在运行 / 刚停下时调用 `decide()`；
 * 3. 拿到 `action === 'recover'` 后调用方执行「拉起 + 续跑」，结束调用
 *    `finishRecovery(instanceId)` 释放 inFlight；
 * 4. 用户重新手动开始时再次 `startRun()`，计数归零。
 */
export class QueueRecoveryStateMachine {
  private readonly states = new Map<string, InstanceRecoveryState>();

  startRun(plan: QueueRunPlan): void {
    this.states.set(plan.instanceId, {
      plan,
      attempts: 0,
      lastAttemptAt: 0,
      inFlight: false,
    });
  }

  /** 实例停止或用户手动启动新一轮时清理，避免残留计划影响下一轮。 */
  clearRun(instanceId: string): void {
    this.states.delete(instanceId);
  }

  getPlan(instanceId: string): QueueRunPlan | null {
    return this.states.get(instanceId)?.plan ?? null;
  }

  isRecovering(instanceId: string): boolean {
    return this.states.get(instanceId)?.inFlight ?? false;
  }

  getAttempts(instanceId: string): number {
    return this.states.get(instanceId)?.attempts ?? 0;
  }

  finishRecovery(instanceId: string): void {
    const state = this.states.get(instanceId);
    if (state) state.inFlight = false;
  }

  /**
   * 距离下一次允许恢复还剩多少毫秒；调用方据此挂一个补偿定时器，
   * 避免「冷却期内的再次失败」被直接丢弃、之后再也不重试。
   */
  cooldownRemainingMs(
    instanceId: string,
    settings: QueueRecoverySettings,
    now: number = Date.now(),
  ): number {
    const state = this.states.get(instanceId);
    if (!state) return 0;
    return Math.max(0, state.lastAttemptAt + settings.cooldownSeconds * 1000 - now);
  }

  decide(event: QueueFailureEvent, input: QueueRecoveryDecisionInput): QueueRecoveryDecision {
    const state = this.states.get(event.instanceId) ?? emptyState();
    const { settings } = input;
    const maxRetries = settings.maxRetries;
    const skip = (reason: QueueRecoverySkipReason): QueueRecoveryDecision => ({
      action: 'skip',
      reason,
      attempt: state.attempts,
      maxRetries,
    });

    if (!state.plan) return skip('not_planned');
    if (!settings.enabled) return skip('disabled');
    if (settings.onlyScheduled && !state.plan.scheduled) return skip('not_scheduled');
    if (input.manuallyStopped) return skip('manual_stop');
    if (state.plan.hasCloseGameTask) return skip('close_game_task');
    if (input.workstationLocked) return skip('workstation_locked');
    if (state.inFlight) return skip('recovering');
    if (state.attempts >= maxRetries) return skip('retries_exhausted');

    // 从失败任务开始重跑；找不到失败任务说明它不是本轮队列的一部分，不做处理。
    const index = state.plan.taskOrder.indexOf(event.failedTaskId);
    if (index < 0) return skip('no_remaining_task');
    const remainingTaskIds = state.plan.taskOrder.slice(index);
    if (remainingTaskIds.length === 0) return skip('no_remaining_task');

    const now = input.now ?? Date.now();
    const cooldownMs = settings.cooldownSeconds * 1000;
    if (state.attempts > 0 && now - state.lastAttemptAt < cooldownMs) {
      return skip('cooldown');
    }

    state.attempts += 1;
    state.lastAttemptAt = now;
    state.inFlight = true;
    this.states.set(event.instanceId, state);

    return {
      action: 'recover',
      failedTaskId: event.failedTaskId,
      resumeFromTaskId: event.failedTaskId,
      remainingTaskIds,
      attempt: state.attempts,
      maxRetries,
    };
  }
}
