import { invoke } from '@tauri-apps/api/core';
import { useAccountStateStore, petitServerDayKey } from '@/stores/accountStateStore';
import { useAppStore } from '@/stores/appStore';
import { loggers } from '@/utils/logger';
import { escapeQqLine } from '@/utils/notificationRenderers';
import i18n from '@/i18n';
import type { FishingSessionEntry, FishingStatsResponse } from '@/components/FishingReportPanel';
import {
  aggregateFishingSessions,
  formatFishingSummary,
  qqFishingLines,
} from '@/utils/fishingSummary';

export type QqStatsKind = 'progress' | 'summary';

const log = loggers.app;

export function selectQqStatsSessions(
  kind: QqStatsKind,
  stats: FishingStatsResponse,
  activeRunId: string | undefined,
  today: string,
): FishingSessionEntry[] {
  const sessions: FishingSessionEntry[] = [];
  for (const [dayKey, day] of Object.entries(stats.stats.days ?? {})) {
    for (const session of day.sessions ?? []) {
      if (kind === 'progress') {
        // 只取当前活动实例正在运行的那一轮，避免异常残留的 running 场次混算。
        if (
          activeRunId &&
          session.status === 'running' &&
          session.meta?.maa_run_id === activeRunId
        ) {
          sessions.push(session);
        }
      } else if (dayKey === today) {
        sessions.push(session);
      }
    }
  }
  return sessions;
}

async function loadSessions(kind: QqStatsKind): Promise<FishingSessionEntry[]> {
  const accountKey = useAccountStateStore.getState().data?.account_key ?? null;
  const stats = await invoke<FishingStatsResponse>('get_fishing_stats', { accountKey });
  const app = useAppStore.getState();
  const activeRunId =
    app.instances.find((instance) => instance.id === app.activeInstanceId)?.activeRunId;
  return selectQqStatsSessions(kind, stats, activeRunId, petitServerDayKey());
}

/**
 * QQ 指令 /钓鱼进度、/钓鱼小结：复用内置的钓鱼小结格式。
 * - progress：当前活动自动流本轮（按 activeRunId 锁定）
 * - summary：今天（06:00 游戏日）的全部场次
 * 详略跟随通知设置里的 detailLevel。
 */
export async function sendQqStats(kind: QqStatsKind, requestId: string): Promise<void> {
  let sessions: FishingSessionEntry[];
  try {
    sessions = await loadSessions(kind);
  } catch (err) {
    log.warn('读取钓鱼统计失败', err);
    await invoke('qq_stats_reply', {
      requestId,
      plain: i18n.t('notification.botStatsReadFailed'),
    });
    return;
  }
  if (sessions.length === 0) {
    const text = i18n.t(
      kind === 'progress' ? 'notification.botStatsEmptyProgress' : 'notification.botStatsEmptySummary',
    );
    await invoke('qq_stats_reply', { requestId, plain: text });
    return;
  }
  const compact = useAppStore.getState().externalNotification?.delivery?.detailLevel === 'compact';
  const aggregate = aggregateFishingSessions(sessions);
  const title = i18n.t(
    kind === 'progress' ? 'notification.botStatsTitleProgress' : 'notification.botStatsTitleSummary',
  );
  const plain = `${title}\n${formatFishingSummary(aggregate, compact)}`;
  const markdown = `**${escapeQqLine(title)}**\n${qqFishingLines(aggregate, compact)
    .map(escapeQqLine)
    .join('\n')}`;
  await invoke('qq_stats_reply', { requestId, plain, markdown });
}
