import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { randomUUID } from '@/utils/randomUUID';
import {
  AlbumMismatchError,
  commitAlbumSync,
  CREATURE_TABS,
  readCreatureCounts,
  type CreatureTab,
  planAlbumSync,
  type AlbumResults,
  type AlbumSectionKey,
  type AlbumSyncPlan,
} from '@/utils/albumProgress';
import { apiGet } from '@/utils/backendApi';
import i18n from '@/i18n';
import { isTauri } from '@/utils/paths';

const INSTANCE_ID = 'maapetit-album-sync';
const LAST_SESSION_KEY = 'maapetit-album-session-v1';

export type AlbumSyncReport = {
  session?: string;
  status?: 'running' | 'succeeded' | 'failed' | 'stopped';
  sections?: AlbumSectionKey[];
  lines: string[];
  results: AlbumResults | null;
  skipped?: Partial<Record<CreatureTab, number>>;
};

type AlbumState = {
  busy: boolean;
  stopping: boolean;
  speed: number;
  overwrite: boolean;
  sections: AlbumSectionKey[];
  creatureTabs: CreatureTab[];
  skipUnchanged: boolean;
  lines: string[];
  lastPlan: AlbumSyncPlan | null;
  pendingPlan: AlbumSyncPlan | null;
};

export const useAlbum = create<AlbumState>(() => ({
  busy: false,
  stopping: false,
  speed: 1,
  overwrite: false,
  sections: ['creature', 'plant', 'dishes'],
  creatureTabs: [...CREATURE_TABS],
  skipUnchanged: false,
  lines: [],
  lastPlan: null,
  pendingPlan: null,
}));

let cancellation: AbortController | null = null;

function notifyToast(kind: 'success' | 'error' | 'warning', message: string): void {
  void import('sonner').then(({ toast }) => {
    toast[kind](message);
  });
}

async function readAlbumReport(session: string): Promise<AlbumSyncReport | null> {
  if (isTauri()) {
    return invoke<AlbumSyncReport | null>('read_album_sync', { session });
  }
  return apiGet<AlbumSyncReport | null>(`/album-sync?session=${encodeURIComponent(session)}`);
}

export function toggleAlbumSection(section: AlbumSectionKey): void {
  const { sections, busy } = useAlbum.getState();
  if (busy) return;
  const exists = sections.includes(section);
  if (exists && sections.length <= 1) return;
  const next = exists ? sections.filter((item) => item !== section) : [...sections, section];
  useAlbum.setState({ sections: next });
}

export function toggleCreatureTab(tab: CreatureTab): void {
  const { creatureTabs, busy } = useAlbum.getState();
  if (busy || (creatureTabs.includes(tab) && creatureTabs.length === 1)) return;
  useAlbum.setState({
    creatureTabs: creatureTabs.includes(tab)
      ? creatureTabs.filter((key) => key !== tab)
      : [...creatureTabs, tab],
  });
}

export function applyAlbumPlan(plan: AlbumSyncPlan, reportLines?: string[]): void {
  if (plan.totalRemoved > 0) {
    const notice = i18n.t('album.pendingOverwriteToast', { removed: plan.totalRemoved });
    useAlbum.setState((state) => ({
      lines: [...(reportLines ?? state.lines), notice],
      pendingPlan: plan,
    }));
    notifyToast('warning', notice);
    return;
  }
  const message = commitAlbumSync(plan);
  useAlbum.setState((state) => ({
    lines: [...(reportLines ?? state.lines), message],
    lastPlan: plan,
    pendingPlan: null,
  }));
  notifyToast('success', message);
}

export function confirmPendingAlbumOverwrite(): void {
  const { pendingPlan } = useAlbum.getState();
  if (!pendingPlan) return;
  try {
    const message = commitAlbumSync(pendingPlan);
    useAlbum.setState((state) => ({
      lines: [...state.lines, message],
      lastPlan: pendingPlan,
      pendingPlan: null,
    }));
    notifyToast('success', message);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useAlbum.setState((state) => ({ lines: [...state.lines, message], pendingPlan: null }));
    notifyToast('error', message);
  }
}

export function cancelPendingAlbumOverwrite(): void {
  useAlbum.setState((state) => ({
    lines: [...state.lines, i18n.t('album.cancelled')],
    pendingPlan: null,
  }));
}

function applyAlbumResults(report: AlbumSyncReport, overwrite: boolean): void {
  const { results, lines, status, skipped } = report;
  if (!results) throw new Error(i18n.t('album.noCache'));
  if (status === 'succeeded' && !Object.keys(results).length && Object.keys(skipped ?? {}).length) {
    const message = i18n.t('album.skippedAll');
    useAlbum.setState({ lines: [...lines, message], lastPlan: null });
    notifyToast('success', message);
    return;
  }
  try {
    applyAlbumPlan(planAlbumSync(results, overwrite), lines);
  } catch (error) {
    if (error instanceof AlbumMismatchError) {
      // Keep the toast short, but show every blocked tab in the scan/replay log.
      const details = error.mismatches.map(({ tab, matched, expected, unmatched }) => {
        const counts = `${i18n.t(`album.${tab}`)} ${matched}/${expected}`;
        if (!unmatched.length) return counts;
        const names = unmatched.slice(0, 20).map((name) => name.replace(/\s+/g, ' ').slice(0, 64));
        if (unmatched.length > names.length) names.push('…');
        return `${counts} · ${i18n.t('album.blockedUnmatched')}: ${names.join('、')}`;
      });
      useAlbum.setState({ lines: [...lines, details.join('\n')], lastPlan: null });
    }
    throw error;
  }
}

export async function retryAlbum(): Promise<void> {
  if (useAlbum.getState().busy) return;
  useAlbum.setState({ busy: true, pendingPlan: null });
  try {
    const session = localStorage.getItem(LAST_SESSION_KEY);
    const report = session ? await readAlbumReport(session) : null;
    if (!report) throw new Error(i18n.t('album.noCache'));
    applyAlbumResults(report, useAlbum.getState().overwrite);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useAlbum.setState((state) => ({ lines: [...state.lines, message] }));
    notifyToast('error', message);
  } finally {
    useAlbum.setState({ busy: false });
  }
}

export function stopAlbum(): void {
  if (!cancellation) return;
  useAlbum.setState({ stopping: true });
  cancellation.abort();
}

export async function startAlbum(): Promise<void> {
  if (cancellation || useAlbum.getState().busy) return;
  const { speed, sections, creatureTabs, skipUnchanged, overwrite } = useAlbum.getState();
  if (!sections.length || (sections.includes('creature') && !creatureTabs.length)) return;
  const creatureOptions = sections.includes('creature') ? {
    creature_tabs: creatureTabs,
    ...(skipUnchanged && !overwrite ? { creature_counts: readCreatureCounts() } : {}),
  } : {};

  const session = randomUUID().replace(/-/g, '');
  cancellation = new AbortController();
  const signal = cancellation.signal;
  useAlbum.setState({
    busy: true,
    stopping: false,
    lastPlan: null,
    pendingPlan: null,
    lines: [i18n.t('album.connecting')],
  });

  let reading = false;
  let finished = false;
  const pollStatus = async () => {
    if (reading || finished || signal.aborted) return;
    reading = true;
    try {
      const report = await readAlbumReport(session);
      if (report && !finished && !signal.aborted) {
        useAlbum.setState({ lines: report.lines });
      }
    } catch {
      /* Next poll or final read will retry. */
    } finally {
      reading = false;
    }
  };

  try {
    const { runWorkbenchTask } = await import('./workbenchTask');
    await runWorkbenchTask({
      instanceId: INSTANCE_ID,
      taskName: 'album_sync',
      label: i18n.t('album.task'),
      entry: 'MaaPetit_AlbumSync',
      params: { session, speed, sections, ...creatureOptions },
      signal,
      allowWeb: true,
      pollIntervalMs: 750,
      onStarted: () => {
        localStorage.setItem(LAST_SESSION_KEY, session);
      },
      poll: pollStatus,
      failureDetail: async () => {
        finished = true;
        const report = await readAlbumReport(session).catch(() => null);
        if (report?.lines?.length) {
          useAlbum.setState({ lines: report.lines });
          if (report.status === 'failed') return report.lines[report.lines.length - 1] || i18n.t('album.failed');
        }
        return i18n.t('album.failed');
      },
      onSuccess: async () => {
        finished = true;
        const report = await readAlbumReport(session);
        if (signal.aborted) return;
        if (report) useAlbum.setState({ lines: report.lines });
        if (!report?.results || report.status !== 'succeeded') throw new Error(i18n.t('album.failed'));
        applyAlbumResults(report, overwrite);
      },
      onError: (message, aborted) => {
        finished = true;
        const line = aborted ? i18n.t('album.stopped') : message;
        useAlbum.setState((state) => ({
          lines: state.lines[state.lines.length - 1] === line ? state.lines : [...state.lines, line],
        }));
      },
    });
  } finally {
    finished = true;
    cancellation = null;
    useAlbum.setState({ busy: false, stopping: false });
  }
}
