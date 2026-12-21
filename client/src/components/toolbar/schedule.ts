import type { Instance } from '@/types/interface';

export interface SchedulePanelTarget {
  instanceId: string;
  /** Omitted for the list, null for explicit creation, otherwise the saved policy ID. */
  editingPolicyId?: string | null;
}

/** Resolve against the latest configuration without retargeting an open editor. */
export function resolveSchedulePanel(
  instance: Pick<Instance, 'id' | 'schedulePolicies'> | null,
  target: SchedulePanelTarget,
) {
  if (instance?.id !== target.instanceId) return null;
  const policies = instance.schedulePolicies ?? [];
  if (target.editingPolicyId == null) return { policies, existing: null };
  const existing = policies.find((policy) => policy.id === target.editingPolicyId);
  return existing ? { policies, existing } : null;
}

/** Compute the earliest upcoming HH:MM trigger across enabled schedule policies using local weekday & time. */
export function computeNextScheduleLabel(
  policies: Array<{ enabled: boolean; weekdays: number[]; times?: string[] }> | undefined,
  now: Date = new Date(),
): string | null {
  if (!policies || policies.length === 0) return null;
  let bestTimeMs = Number.POSITIVE_INFINITY;
  let bestLabel: string | null = null;
  const nowMs = now.getTime();

  for (const policy of policies) {
    if (!policy.enabled || !policy.weekdays?.length || !policy.times?.length) continue;
    for (let dayOffset = 0; dayOffset <= 7; dayOffset++) {
      const candidateDay = (now.getDay() + dayOffset) % 7;
      if (!policy.weekdays.includes(candidateDay)) continue;
      for (const rawTime of policy.times) {
        const match = /^(\d{1,2}):(\d{2})$/.exec(rawTime.trim());
        if (!match) continue;
        const hours = Number(match[1]);
        const minutes = Number(match[2]);
        if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) continue;
        const candidate = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate() + dayOffset,
          hours,
          minutes,
          0,
          0,
        );
        const ms = candidate.getTime();
        if (ms > nowMs && ms < bestTimeMs) {
          bestTimeMs = ms;
          bestLabel = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
        }
      }
    }
  }

  return bestLabel;
}
