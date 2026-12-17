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

function belongsToActiveRun(
  session: FishingSessionEntry,
  activeRunId: string,
  activeRunStartedAt: number | undefined,
): boolean {
  const owner = session.meta?.maa_run_id;
  if (typeof owner === 'string' && owner.trim() !== '') {
    return owner === activeRunId;
  }
  // 旧版 Python agent 不写 maa_run_id。此时仍以当前 run 的开始时间为边界，
  // 排除更早遗留的 running 场次，避免退回“所有 running 场次”的混算。
  if (activeRunStartedAt === undefined) return false;
  const started = Date.parse(session.started_at);
  return Number.isFinite(started) && started >= activeRunStartedAt - 5000;
}

export function selectQqStatsSessions(
  kind: QqStatsKind,
  stats: FishingStatsResponse,
  activeRunId: string | undefined,
  activeRunStartedAt: number | undefined,
  today: string,
): FishingSessionEntry[] {
  const sessions: FishingSessionEntry[] = [];
  for (const [dayKey, day] of Object.entries(stats.stats.days ?? {})) {
    for (const session of day.sessions ?? []) {
      if (kind === 'progress') {
        if (
          activeRunId &&
          session.status === 'running' &&
          belongsToActiveRun(session, activeRunId, activeRunStartedAt)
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
  const active = app.instances.find((instance) => instance.id === app.activeInstanceId);
  return selectQqStatsSessions(
    kind,
    stats,
    active?.activeRunId,
    active?.activeRunStartedAt,
    petitServerDayKey(),
  );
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
