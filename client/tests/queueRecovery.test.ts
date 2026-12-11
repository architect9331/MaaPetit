import { describe, expect, it } from 'vitest';

import {
  DEFAULT_QUEUE_RECOVERY_SETTINGS,
  QueueRecoveryStateMachine,
  normalizeQueueRecoverySettings,
  type QueueRecoverySettings,
  type QueueRunPlan,
} from '../src/services/queueRecovery';

const plan: QueueRunPlan = {
  instanceId: 'inst-1',
  taskOrder: ['start-game', 'daily', 'fishing', 'cooking'],
  launchTaskId: 'start-game',
  hasCloseGameTask: false,
  scheduled: false,
};

function settings(patch: Partial<QueueRecoverySettings> = {}): QueueRecoverySettings {
  return { ...DEFAULT_QUEUE_RECOVERY_SETTINGS, enabled: true, ...patch };
}

function input(patch: Partial<Parameters<QueueRecoveryStateMachine['decide']>[1]> = {}) {
  return {
    settings: settings(),
    manuallyStopped: false,
    workstationLocked: false,
    now: 1_000_000,
    ...patch,
  };
}

describe('normalizeQueueRecoverySettings', () => {
  it('默认关闭并给出 2 次 / 60 秒的保守边界', () => {
    const normalized = normalizeQueueRecoverySettings(undefined);
    expect(normalized.enabled).toBe(false);
    expect(normalized.maxRetries).toBe(2);
    expect(normalized.cooldownSeconds).toBe(60);
    expect(normalized.onlyScheduled).toBe(false);
  });

  it('把越界与脏数据收敛到合法区间', () => {
    expect(normalizeQueueRecoverySettings({ maxRetries: 99 }).maxRetries).toBe(5);
    expect(normalizeQueueRecoverySettings({ maxRetries: 0 }).maxRetries).toBe(1);
    expect(normalizeQueueRecoverySettings({ maxRetries: Number.NaN }).maxRetries).toBe(2);
    expect(normalizeQueueRecoverySettings({ cooldownSeconds: 1 }).cooldownSeconds).toBe(10);
    expect(normalizeQueueRecoverySettings({ cooldownSeconds: 9999 }).cooldownSeconds).toBe(600);
  });
});

describe('QueueRecoveryStateMachine', () => {
  it('未登记计划时不做任何恢复', () => {
    const machine = new QueueRecoveryStateMachine();
    const decision = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input(),
    );
    expect(decision).toMatchObject({ action: 'skip', reason: 'not_planned' });
  });

  it('开关关闭时不恢复（默认行为）', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun(plan);
    const decision = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input({ settings: settings({ enabled: false }) }),
    );
    expect(decision).toMatchObject({ action: 'skip', reason: 'disabled' });
    expect(machine.getAttempts('inst-1')).toBe(0);
  });

  it('首次失败时从被中断的任务开始续跑', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun(plan);
    const decision = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input(),
    );
    expect(decision).toMatchObject({
      action: 'recover',
      failedTaskId: 'fishing',
      resumeFromTaskId: 'fishing',
      remainingTaskIds: ['fishing', 'cooking'],
      attempt: 1,
      maxRetries: 2,
    });
    expect(machine.isRecovering('inst-1')).toBe(true);
  });

  it('恢复进行中重复失败不会叠加新的恢复', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun(plan);
    machine.decide({ instanceId: 'inst-1', failedTaskId: 'fishing' }, input());
    const again = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input({ now: 1_000_000 + 120_000 }),
    );
    expect(again).toMatchObject({ action: 'skip', reason: 'recovering' });
  });

  it('冷却时间内不重复拉起', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun(plan);
    machine.decide({ instanceId: 'inst-1', failedTaskId: 'fishing' }, input());
    machine.finishRecovery('inst-1');
    const decision = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input({ now: 1_000_000 + 30_000 }),
    );
    expect(decision).toMatchObject({ action: 'skip', reason: 'cooldown' });
  });

  it('冷却结束后允许第二次恢复，达到上限后熔断', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun(plan);
    machine.decide({ instanceId: 'inst-1', failedTaskId: 'fishing' }, input());
    machine.finishRecovery('inst-1');

    const second = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input({ now: 1_000_000 + 61_000 }),
    );
    expect(second).toMatchObject({ action: 'recover', attempt: 2 });
    machine.finishRecovery('inst-1');

    const third = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input({ now: 1_000_000 + 200_000 }),
    );
    expect(third).toMatchObject({ action: 'skip', reason: 'retries_exhausted' });
  });

  it('用户手动停止后不拉起游戏', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun(plan);
    const decision = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input({ manuallyStopped: true }),
    );
    expect(decision).toMatchObject({ action: 'skip', reason: 'manual_stop' });
  });

  it('队列含关闭游戏任务时不拉起游戏', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun({ ...plan, hasCloseGameTask: true });
    const decision = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input(),
    );
    expect(decision).toMatchObject({ action: 'skip', reason: 'close_game_task' });
  });

  it('锁屏时不拉起游戏', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun(plan);
    const decision = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input({ workstationLocked: true }),
    );
    expect(decision).toMatchObject({ action: 'skip', reason: 'workstation_locked' });
  });

  it('仅定时生效时跳过手动触发的队列', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun(plan);
    const decision = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input({ settings: settings({ onlyScheduled: true }) }),
    );
    expect(decision).toMatchObject({ action: 'skip', reason: 'not_scheduled' });
  });

  it('定时触发的队列在仅定时模式下可以恢复', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun({ ...plan, scheduled: true });
    const decision = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'daily' },
      input({ settings: settings({ onlyScheduled: true }) }),
    );
    expect(decision).toMatchObject({ action: 'recover', resumeFromTaskId: 'daily' });
  });

  it('失败任务不在本轮计划内时不做恢复', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun(plan);
    const decision = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'resident-assist' },
      input(),
    );
    expect(decision).toMatchObject({ action: 'skip', reason: 'no_remaining_task' });
  });

  it('新一轮开始会清零上一轮的重试计数', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun(plan);
    machine.decide({ instanceId: 'inst-1', failedTaskId: 'fishing' }, input());
    machine.finishRecovery('inst-1');
    expect(machine.getAttempts('inst-1')).toBe(1);

    machine.startRun(plan);
    expect(machine.getAttempts('inst-1')).toBe(0);
    const decision = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input({ now: 1_000_000 + 1 }),
    );
    expect(decision).toMatchObject({ action: 'recover', attempt: 1 });
  });

  it('冷却期内可以算出剩余等待时间，供补偿定时器使用', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun(plan);
    machine.decide({ instanceId: 'inst-1', failedTaskId: 'fishing' }, input());
    machine.finishRecovery('inst-1');

    expect(
      machine.cooldownRemainingMs('inst-1', settings(), 1_000_000 + 20_000),
    ).toBe(40_000);
    expect(
      machine.cooldownRemainingMs('inst-1', settings(), 1_000_000 + 61_000),
    ).toBe(0);
    expect(machine.cooldownRemainingMs('unknown', settings(), 1_000_000)).toBe(0);
  });

  it('clearRun 后不再接管该实例', () => {
    const machine = new QueueRecoveryStateMachine();
    machine.startRun(plan);
    machine.clearRun('inst-1');
    const decision = machine.decide(
      { instanceId: 'inst-1', failedTaskId: 'fishing' },
      input(),
    );
    expect(decision).toMatchObject({ action: 'skip', reason: 'not_planned' });
  });
});
