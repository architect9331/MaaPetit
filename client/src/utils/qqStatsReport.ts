import { invoke } from '@tauri-apps/api/core';
import { useAccountStateStore, petitServerDayKey } from '@/stores/accountStateStore';
import { loggers } from '@/utils/logger';
import type { FishingSessionEntry, FishingStatsResponse } from '@/components/FishingReportPanel';
import {
  aggregateFishingSessions,
  formatFishingSummary,
  qqFishingLines,
} from '@/utils/fishingSummary';

export type QqStatsKind = 'progress' | 'summary';

const log = loggers.app;

async function loadSessions(kind: QqStatsKind): Promise<FishingSessionEntry[]> {
  const accountKey = useAccountStateStore.getState().data?.account_key ?? null;
  const stats = await invoke<FishingStatsResponse>('get_fishing_stats', { accountKey });
  const today = petitServerDayKey();
  const sessions: FishingSessionEntry[] = [];
  for (const [dayKey, day] of Object.entries(stats.stats.days ?? {})) {
    for (const session of day.sessions ?? []) {
      if (kind === 'progress') {
        if (session.status === 'running') sessions.push(session);
      } else if (dayKey === today) {
        sessions.push(session);
      }
    }
  }
  return sessions;
}

/**
 * QQ 指令 /钓鱼进度、/钓鱼小结：复用内置的钓鱼小结格式。
 * - progress：当前正在进行的钓鱼场次（过程中的）
 * - summary：今天（06:00 游戏日）的全部场次（当天的小结）
 * 文本由内置的 formatFishingSummary / qqFishingLines 生成，网关再按渠道的纯文本/Markdown 选项发送。
 */
export async function sendQqStats(kind: QqStatsKind, requestId: string): Promise<void> {
  let sessions: FishingSessionEntry[];
  try {
    sessions = await loadSessions(kind);
  } catch (err) {
    log.warn('读取钓鱼统计失败', err);
    await invoke('qq_stats_reply', {
      requestId,
      plain: '钓鱼统计读取失败，请稍后重试。',
    });
    return;
  }
  if (sessions.length === 0) {
    const text =
      kind === 'progress' ? '当前没有正在进行的钓鱼任务。' : '今天（06:00 起）还没有钓鱼记录。';
    await invoke('qq_stats_reply', { requestId, plain: text });
    return;
  }
  const aggregate = aggregateFishingSessions(sessions);
  const title = kind === 'progress' ? 'MaaPetit · 钓鱼进度' : 'MaaPetit · 今日钓鱼小结';
  const plain = `${title}\n${formatFishingSummary(aggregate, false)}`;
  const markdown = `**${title}**\n${qqFishingLines(aggregate, false).join('\n')}`;
  await invoke('qq_stats_reply', { requestId, plain, markdown });
}
