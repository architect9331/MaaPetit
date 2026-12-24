import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { randomUUID } from '@/utils/randomUUID';
import {
  ALBUM_SECTIONS,
  commitAlbumSync,
  CREATURE_TABS,
  loadLivingNames,
  readCreatureCounts,
  resolveAlbumItemId,
  type CreatureTab,
  planAlbumSync,
  prepareDishProgress,
  setDishProgressStorage,
  unmarkStale,
  type AlbumResults,
  type AlbumSectionKey,
  type AlbumStale,
  type AlbumSyncPlan,
  type AlbumSuggestion,
  type AlbumTab,
} from '@/utils/albumProgress';
import { recallChoices, rememberChoices } from '@/utils/albumCorrections';
import { apiGet } from '@/utils/backendApi';
import i18n from '@/i18n';
import { isTauri } from '@/utils/paths';
import { syncCollectedIngredients } from '@/services/cuisineCollectedSync';
import { cuisineDishProgressStorage } from '@/stores/cuisineRecordStore';

// 菜品收集写进游戏当前账号的料理记录，和料理食谱工作台里的勾选是同一份
setDishProgressStorage(cuisineDishProgressStorage);

/** 最近一次对齐的料理记录账号：菜品收集写进它，食材收集也写进它 */
let dishAccount: string | null = null;

/** 对齐到游戏当前账号再读菜品收集；写入前都要调用，弹窗期间工作台可能切了查看的账号 */
async function alignDishProgress(): Promise<void> {
  dishAccount = await prepareDishProgress();
}

/**
 * Commit album progress (the cooking record write is awaited and rolled back as a whole on failure),
 * then mirror the collected ingredients into the same account's cooking record for the inventory scan.
 */
async function commitAndRecordAlbum(plan: AlbumSyncPlan): Promise<string> {
  const message = await commitAlbumSync(plan);
  await syncCollectedIngredients(dishAccount);
  return message;
}

/** 正在写入：期间不接受新的确认、扫描或选项修改 */
function albumLocked(): boolean {
  const { busy, saving } = useAlbum.getState();
  return busy || saving;
}

const INSTANCE_ID = 'maapetit-album-sync';
const LAST_SESSION_KEY = 'maapetit-album-session-v1';

export type AlbumSyncReport = {
  session?: string;
  status?: 'running' | 'succeeded' | 'failed' | 'stopped';
  sections?: AlbumSectionKey[];
  lines: string[];
  results: AlbumResults | null;
  skipped?: Partial<Record<AlbumTab, number>>;
};

export interface AlbumReview {
  report: AlbumSyncReport;
  rows: AlbumSuggestion[];
  sourceResults?: AlbumResults;
  /** 重放出来的，见 `applyReport` */
  replayed?: boolean;
}

type AlbumState = {
  busy: boolean;
  retrying: boolean;
  stopping: boolean;
  speed: number;
  sections: AlbumSectionKey[];
  creatureTabs: CreatureTab[];
  skipUnchanged: boolean;
  lines: string[];
  lastPlan: AlbumSyncPlan | null;
  /** 游戏里没有收集、等着确认取消的标记；菜品的属于 `account` */
  pendingStale: { stale: AlbumStale[]; account: string | null } | null;
  review: AlbumReview | null;
  /** 正在取消标记，或者保存纠错框里的选择 */
  saving: boolean;
};

export const useAlbum = create<AlbumState>(() => ({
  busy: false,
  retrying: false,
  stopping: false,
  speed: 1,
  sections: ['creature', 'plant', 'dishes'],
  creatureTabs: [...CREATURE_TABS],
  skipUnchanged: false,
  lines: [],
  lastPlan: null,
  pendingStale: null,
  review: null,
  saving: false,
}));

let cancellation: AbortController | null = null;

function notifyToast(kind: 'success' | 'error' | 'warning', message: string): void {
  void import('sonner').then(({ toast }) => {
    toast[kind](message);
  });
}

function safeReportLines(report: AlbumSyncReport | null | undefined): string[] {
  return Array.isArray(report?.lines)
    ? report.lines.filter((line): line is string => typeof line === 'string')
    : [];
}

async function readAlbumReport(session: string): Promise<AlbumSyncReport | null> {
  if (isTauri()) {
    return invoke<AlbumSyncReport | null>('read_album_sync', { session });
  }
  return apiGet<AlbumSyncReport | null>(`/album-sync?session=${encodeURIComponent(session)}`);
}

/** 读扫描的最终结果，并准备好核对名字要用的物品表 */
async function readFinalReport(session: string): Promise<AlbumSyncReport | null> {
  const report = await readAlbumReport(session);
  await loadLivingNames(report?.results);
  return report;
}

/** 从家具或服饰页打开同步前选的分类；回到别的页面再打开时恢复 */
let sectionsBeforePreset: AlbumSectionKey[] | null = null;

/** 打开同步窗口时调用：家具页、服饰页（`section`）只选自己，其他页面用平时的选择 */
export function presetAlbumSections(section?: AlbumSectionKey): void {
  const { sections, pendingStale } = useAlbum.getState();
  if (albumLocked() || pendingStale) return;
  if (section) {
    sectionsBeforePreset ??= sections;
    useAlbum.setState({ sections: [section] });
  } else if (sectionsBeforePreset) {
    useAlbum.setState({ sections: sectionsBeforePreset });
    sectionsBeforePreset = null;
  }
}

export function toggleAlbumSection(section: AlbumSectionKey): void {
  const { sections } = useAlbum.getState();
  if (albumLocked()) return;
  const exists = sections.includes(section);
  if (exists && sections.length <= 1) return;
  const next = exists ? sections.filter((item) => item !== section) : [...sections, section];
  useAlbum.setState({ sections: next });
}

export function toggleCreatureTab(tab: CreatureTab): void {
  const { creatureTabs } = useAlbum.getState();
  if (albumLocked() || (creatureTabs.includes(tab) && creatureTabs.length === 1)) return;
  useAlbum.setState({
    creatureTabs: creatureTabs.includes(tab) ? creatureTabs.filter((key) => key !== tab) : [...creatureTabs, tab],
  });
}

// A failed task may have cached complete earlier tabs. Only present suggestions;
// do not commit a partially scanned batch.
function reviewFailedScan(report: AlbumSyncReport): void {
  if (report.status !== 'failed' || !report.results || !Object.keys(report.results).length) return;
  const rows = planAlbumSync(report.results).summaries.flatMap((summary) => summary.suggestions);
  if (rows.length) useAlbum.setState({ review: { report, rows, sourceResults: report.results } });
}

/** `replayed`：重放的是以前的扫描，那之后可能又收集了新的，只补充，不问要不要取消 */
async function applyReport(
  report: AlbumSyncReport,
  sourceResults?: AlbumResults,
  replayed = false,
): Promise<void> {
  if (!report.results) throw new Error(i18n.t('album.noCache'));
  const originalResults = sourceResults ?? report.results;
  const reportLines = safeReportLines(report);
  if (
    !Object.keys(report.results).length &&
    report.status === 'succeeded' &&
    Object.keys(report.skipped ?? {}).length
  ) {
    const message = i18n.t('album.skippedAll');
    useAlbum.setState({ lines: [...reportLines, message], lastPlan: null });
    notifyToast('success', message);
    return;
  }
  let plan = planAlbumSync(report.results);
  if (report.status === 'succeeded' && plan.totalUnmatched) {
    const hits = recallChoices(report.results, plan.summaries.flatMap((s) => s.suggestions));
    if (hits.length) {
      const results = { ...report.results };
      for (const { tab, index, label } of hits) {
        const source = results[tab]!;
        const names = [...source.names];
        names[index] = label;
        results[tab] = { ...source, names };
      }
      plan = planAlbumSync(results);
      const message = i18n.t('album.recalled', { count: hits.length });
      report = { ...report, results, lines: [...reportLines, message] };
    }
  }
  await applyAlbumPlan(replayed ? { ...plan, stale: [] } : plan, safeReportLines(report));
  const rows = plan.summaries.flatMap((summary) => summary.suggestions);
  useAlbum.setState({ review: rows.length ? { report, rows, sourceResults: originalResults, replayed } : null });
}

export async function applyAlbumChoices(
  review: AlbumReview,
  choices: ReadonlyMap<number, string>,
  remember = false,
): Promise<void> {
  const stale = () => {
    const state = useAlbum.getState();
    return state.busy || state.review !== review;
  };
  if (stale() || useAlbum.getState().saving || !choices.size) return;
  // Copy only edited tabs. Never alter the cached scan.
  const results = { ...review.report.results };
  const selected: AlbumResults = {};
  const used = new Set<string>();
  for (const [rowIndex, label] of choices) {
    const row = review.rows[rowIndex];
    if (!row?.candidates.includes(label)) return;
    const canonical = resolveAlbumItemId(row.tab, label);
    const key = `${row.tab}:${canonical ?? label}`;
    if (used.has(key)) return;
    used.add(key);
    const tab = results[row.tab];
    if (!tab || tab.names[row.index] !== row.raw) return;
    if (review.report.status === 'failed') {
      const picked = selected[row.tab] ??= { count: 0, names: [] };
      picked.names.push(label);
      picked.count++;
      continue;
    }
    const names = [...tab.names];
    names[row.index] = label;
    results[row.tab] = { ...tab, names };
  }
  useAlbum.setState({ saving: true });
  try {
    // 和开始同步一样先对齐到游戏当前账号：纠错框打开期间工作台可能切了查看的账号
    await alignDishProgress();
    if (stale()) return;
    if (review.report.status === 'failed') {
      const plan = planAlbumSync(selected);
      const message = await commitAndRecordAlbum(plan);
      const rows = review.rows
        .filter((_, index) => !choices.has(index))
        .map((row) => ({
          ...row,
          candidates: row.candidates.filter((candidate) => {
            const canonical = resolveAlbumItemId(row.tab, candidate);
            return !used.has(`${row.tab}:${canonical ?? candidate}`);
          }),
        }))
        .filter((row) => row.candidates.length > 0);
      useAlbum.setState((current) => ({
        lines: [...current.lines, message],
        review: rows.length ? { ...review, rows } : null,
      }));
      notifyToast('success', message);
      return;
    }
    const originalResults = review.sourceResults ?? review.report.results;
    await applyReport({ ...review.report, results }, originalResults ?? undefined, review.replayed);
    if (remember && review.report.status === 'succeeded' && originalResults) {
      try {
        rememberChoices(originalResults, review.rows, choices);
      } catch {
        notifyToast('warning', i18n.t('album.memoryFailed'));
      }
    }
    if (useAlbum.getState().review === review) useAlbum.setState({ review: null });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useAlbum.setState((current) => ({ lines: [...current.lines, message] }));
    notifyToast('error', message);
  } finally {
    useAlbum.setState({ saving: false });
  }
}

export async function applyAlbumPlan(plan: AlbumSyncPlan, reportLines?: string[]): Promise<void> {
  const message = await commitAndRecordAlbum(plan);
  const gone = plan.stale.reduce((sum, { ids }) => sum + ids.length, 0);
  const notice = gone > 0 ? [i18n.t('album.staleToast', { count: gone })] : [];
  useAlbum.setState((state) => ({
    lines: [...(reportLines ?? state.lines), message, ...notice],
    lastPlan: plan,
    pendingStale: gone > 0 ? { stale: plan.stale, account: dishAccount } : null,
  }));
  if (gone > 0) notifyToast('warning', notice[0]);
  else notifyToast(plan.totalMatched === 0 && plan.totalMissing > 0 ? 'warning' : 'success', message);
}

/** 取消那些游戏里没有收集的标记 */
export async function confirmStale(): Promise<void> {
  const { pendingStale } = useAlbum.getState();
  if (!pendingStale || albumLocked()) return;
  useAlbum.setState({ saving: true });
  let line: string;
  try {
    // 和开始同步一样先对齐到游戏当前账号：确认框显示期间工作台可能切了查看的账号，游戏也可能换了账号
    await alignDishProgress();
    if (pendingStale.stale.some(({ group }) => group === 'cuisine') && dishAccount !== pendingStale.account) {
      throw new Error(i18n.t('album.accountChanged'));
    }
    await unmarkStale(pendingStale.stale);
    await syncCollectedIngredients(dishAccount);
    line = i18n.t('album.staleDone', { count: pendingStale.stale.reduce((sum, { ids }) => sum + ids.length, 0) });
    notifyToast('success', line);
  } catch (error) {
    line = error instanceof Error ? error.message : String(error);
    notifyToast('error', line);
  }
  useAlbum.setState((state) => ({ lines: [...state.lines, line], pendingStale: null, saving: false }));
}

export function keepStale(): void {
  if (useAlbum.getState().saving) return;
  useAlbum.setState((state) => ({ lines: [...state.lines, i18n.t('album.staleKept')], pendingStale: null }));
}

export async function retryAlbum(): Promise<void> {
  if (albumLocked()) return;
  useAlbum.setState({ busy: true, retrying: true, pendingStale: null, review: null, lastPlan: null });
  try {
    let session: string | null = null;
    try {
      session = localStorage.getItem(LAST_SESSION_KEY);
    } catch {
      session = null;
    }
    const report = session ? await readFinalReport(session) : null;
    if (!report?.results) throw new Error(i18n.t('album.noCache'));
    await alignDishProgress();
    if (report.status === 'running') {
      const reportLines = safeReportLines(report);
      if (reportLines.length) useAlbum.setState({ lines: reportLines });
      throw new Error(i18n.t('album.failed'));
    }
    await applyReport(report, undefined, true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useAlbum.setState((state) => ({ lines: [...state.lines, message] }));
    notifyToast('error', message);
  } finally {
    useAlbum.setState({ busy: false, retrying: false });
  }
}

export function stopAlbum(): void {
  if (!cancellation) return;
  useAlbum.setState({ stopping: true });
  cancellation.abort();
}

export async function startAlbum(): Promise<void> {
  if (cancellation || albumLocked()) return;
  const { speed, sections, creatureTabs, skipUnchanged } = useAlbum.getState();
  if (!sections.length || (sections.includes('creature') && !creatureTabs.length)) return;
  const tabs = ALBUM_SECTIONS.filter(({ key }) => sections.includes(key))
    .flatMap<AlbumTab>(({ key, tabs: all }) => (key === 'creature' ? creatureTabs : all));
  const options = {
    tabs,
    ...(sections.includes('creature') && skipUnchanged ? { known_counts: readCreatureCounts() } : {}),
  };

  const session = randomUUID().replace(/-/g, '');
  cancellation = new AbortController();
  const signal = cancellation.signal;
  const onGlobalStop = () => stopAlbum();
  if (typeof document !== 'undefined') {
    document.addEventListener('mxu-stop-tasks', onGlobalStop);
  }
  useAlbum.setState({
    busy: true,
    retrying: false,
    stopping: false,
    review: null,
    lastPlan: null,
    pendingStale: null,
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
        useAlbum.setState({ lines: safeReportLines(report) });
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
      entry: 'MaaPetit_AlbumScanNext',
      params: { session, speed, ...options },
      signal,
      allowWeb: true,
      pollIntervalMs: 750,
      onStarted: () => {
        try {
          localStorage.setItem(LAST_SESSION_KEY, session);
        } catch {
          /* Ignore storage quota or private-mode restriction when persisting last session id. */
        }
      },
      poll: pollStatus,
      failureDetail: async () => {
        finished = true;
        const report = await readFinalReport(session).catch(() => null);
        if (report && !signal.aborted) {
          // 失败时可能还会在纠错框里保存部分菜品，先加载料理记录（保存时会再对齐一次）
          await alignDishProgress();
          reviewFailedScan(report);
        }
        const lines = safeReportLines(report);
        if (lines.length) {
          useAlbum.setState({ lines });
          if (report?.status === 'failed') {
            return lines[lines.length - 1] || i18n.t('album.failed');
          }
        }
        return i18n.t('album.failed');
      },
      onSuccess: async () => {
        finished = true;
        const report = await readFinalReport(session);
        if (signal.aborted) throw new Error(i18n.t('album.stopped'));
        const lines = safeReportLines(report);
        if (report) useAlbum.setState({ lines });
        if (!report?.results || report.status !== 'succeeded') throw new Error(i18n.t('album.failed'));
        await alignDishProgress();
        if (signal.aborted) throw new Error(i18n.t('album.stopped'));
        await applyReport(report);
      },
      onError: (message, aborted) => {
        finished = true;
        const line = aborted ? i18n.t('album.stopped') : message;
        useAlbum.setState((state) => ({
          lines: state.lines[state.lines.length - 1] === line ? state.lines : [...state.lines, line],
        }));
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useAlbum.setState((state) => ({
      lines: state.lines[state.lines.length - 1] === message ? state.lines : [...state.lines, message],
    }));
    notifyToast('error', message);
  } finally {
    finished = true;
    if (typeof document !== 'undefined') {
      document.removeEventListener('mxu-stop-tasks', onGlobalStop);
    }
    cancellation = null;
    useAlbum.setState({ busy: false, retrying: false, stopping: false });
  }
}
