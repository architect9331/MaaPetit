import type { ExternalNotificationDeliverySettings } from '@/types/config';

// Local example of a scheduled run, following maapetit-app/src/delivery.rs.
export function reportPreview(
  language: string | undefined,
  delivery: Pick<ExternalNotificationDeliverySettings, 'detailLevel' | 'includeFishingStats'>,
) {
  const zh = !language || ['system', 'zh-CN', 'zh-TW'].includes(language);
  const title = zh ? 'MaaPetit · 定时 · 任务失败' : 'MaaPetit · Scheduled · Failed';
  const lines = [zh ? '用时 612s · 成功 1/2' : 'Duration 612s · Succeeded 1/2'];
  if (delivery.detailLevel !== 'compact') lines.push(zh ? '失败任务序号 [2]' : 'Failed jobs [2]');
  if (delivery.includeFishingStats !== false) lines.push(zh ? '抛竿 12 · 渔获 8' : 'Casts 12 · Catches 8');
  return { title, content: lines.join('\n') };
}
