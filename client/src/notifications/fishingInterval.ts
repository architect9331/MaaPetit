// Both the task editor and the runtime supply the same option map. Other
// options (including credentials and controller state) are irrelevant here.
type IntervalOption = {
  type: string;
  value?: boolean;
  values?: { minutes?: string };
};

const INTERVAL_NOTIFY_SPECS = [
  {
    taskName: 'fishing_coastal',
    toggleKey: 'CoastalFishing_IntervalNotify',
    minutesKey: 'CoastalFishing_IntervalMinutes',
    scope: 'coastal_progress' as const,
    mode: 'coastal' as const,
    warnMessage: '[notifier] 海岸巡逻进度通知生成失败',
  },
  {
    taskName: 'fishing_inland_lake',
    toggleKey: 'InlandLakeFishing_IntervalNotify',
    minutesKey: 'InlandLakeFishing_IntervalMinutes',
    scope: 'inland_lake_progress' as const,
    mode: 'inland_lake' as const,
    warnMessage: '[notifier] 鱼塘自动钓鱼进度通知生成失败',
  },
] as const;

export type ProgressSpec = (typeof INTERVAL_NOTIFY_SPECS)[number];

export function fishingProgressSpec(taskName: string) {
  return INTERVAL_NOTIFY_SPECS.find(spec => spec.taskName === taskName);
}

// An invalid value pauses progress just like a disabled interval, but needs a different hint.
export function fishingInterval(options: Readonly<Record<string, IntervalOption>>, spec: ProgressSpec) {
  const toggle = options[spec.toggleKey];
  if (toggle?.type !== 'switch' || !toggle.value) return 'off';
  const input = options[spec.minutesKey];
  const value = input?.type === 'input' ? input.values?.minutes ?? '30' : '30';
  return /^[1-9][0-9]{0,3}$/.test(value) ? Number(value) : 'invalid';
}
