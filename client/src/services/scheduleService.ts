export interface ScheduleTriggerMark {
  policyName: string;
  slotLabel: string;
  at: number;
}

/**
 * 最近一次定时触发记录（按实例）：运行结果通知在结算时消费，
 * 用于在报告中标注「由定时策略触发」；启动失败时则由触发方直接发通知，
 * 不留标记。标记只在内存中，超过 24 小时视为过期。
 */
const lastScheduleTriggers = new Map<string, ScheduleTriggerMark>();

export function recordScheduleTrigger(
  instanceId: string,
  policyName: string,
  slotLabel: string,
): void {
  lastScheduleTriggers.set(instanceId, { policyName, slotLabel, at: Date.now() });
}

export function consumeScheduleTrigger(instanceId: string): ScheduleTriggerMark | null {
  const mark = lastScheduleTriggers.get(instanceId);
  if (!mark) return null;
  lastScheduleTriggers.delete(instanceId);
  return Date.now() - mark.at < 24 * 60 * 60 * 1000 ? mark : null;
}

/** 启动失败或取消时清除标记，避免被下一次运行错误继承。 */
export function clearScheduleTrigger(instanceId: string): void {
  lastScheduleTriggers.delete(instanceId);
}
