/** 发酵要多久，几小时几分钟 */
export function formatDuration(minutes: number, t: (key: string, opts?: Record<string, unknown>) => string): string {
  if (minutes <= 0) return t('cropWorkbench.durationZero');
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h > 0 && m > 0) return t('cropWorkbench.durationHoursMinutes', { h, m });
  if (h > 0) return t('cropWorkbench.durationHours', { h });
  return t('cropWorkbench.durationMinutes', { m });
}
