/** 家具「自动制作」：把队列交给 agent 在手工图桌前逐个做，边做边从队列里减掉做好的 */
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { dispatchWorkbenchProgressReload } from '@/hooks/useSaveWorkbenchProgress';
import i18n from '@/i18n';
import { useCraftQueueStore } from '@/stores/craftQueueStore';
import { apiGet } from '@/utils/backendApi';
import { craftLines, craftSeen, type CraftLine } from '@/utils/craftQueue';
import { readKnownProgress } from '@/utils/handbook';
import type { LivingCatalog } from '@/utils/livingCatalog';
import { isTauri } from '@/utils/paths';
import { randomUUID } from '@/utils/randomUUID';

const INSTANCE_ID = 'maapetit-craft-queue';

interface CraftReport {
  status?: 'running' | 'succeeded' | 'failed' | 'stopped';
  lines?: unknown;
  queue?: unknown;
  /** 列表里看到的卡片：打着勾（以前做过）的，和带小袋子（背包里有）的家具名 */
  crafted?: unknown;
  carried?: unknown;
}

interface CraftRun {
  busy: boolean;
  stopping: boolean;
  lines: string[];
  /** 这一次（或刚结束的那一次）每种家具做得怎样 */
  progress: CraftLine[];
  /** 这一次给图鉴的收集进度补上了几种 */
  collected: number;
}

export const useCraftRun = create<CraftRun>(() => ({ busy: false, stopping: false, lines: [], progress: [], collected: 0 }));

let cancellation: AbortController | null = null;

function readReport(session: string): Promise<CraftReport | null> {
  return isTauri()
    ? invoke<CraftReport | null>('read_craft_queue', { session })
    : apiGet<CraftReport | null>(`/craft-queue?session=${encodeURIComponent(session)}`);
}

export function stopCraftQueue(): void {
  if (!cancellation) return;
  useCraftRun.setState({ stopping: true });
  cancellation.abort();
}

/** 收起上一次的结果 */
export function dismissCraftRun(): void {
  if (!cancellation) useCraftRun.setState({ lines: [], progress: [], collected: 0 });
}

/** 做过、背包里有的家具一定收集过：图鉴里还没勾的补上，不取消任何勾选。返回补了几种 */
function collectSeen(catalog: LivingCatalog, seen: ReadonlySet<string>): number {
  const owned = readKnownProgress(catalog.progressKey, catalog.ids);
  const added = [...seen].filter((id) => !owned.has(id));
  if (!added.length) return 0;
  try {
    localStorage.setItem(catalog.progressKey, JSON.stringify([...owned, ...added]));
  } catch {
    return 0;
  }
  dispatchWorkbenchProgressReload(catalog.progressKey);
  return added.length;
}

export async function startCraftQueue(catalog: LivingCatalog): Promise<void> {
  if (cancellation) return;
  const queue = useCraftQueueStore.getState().entries.flatMap(({ id, count }) => {
    const item = catalog.byId.get(id);
    return item?.craft ? [{ id, name: item.name, count }] : [];
  });
  if (!queue.length) return;
  const session = randomUUID().replace(/-/g, '');
  const controller = new AbortController();
  cancellation = controller;
  if (typeof document !== 'undefined') document.addEventListener('mxu-stop-tasks', stopCraftQueue);
  useCraftRun.setState({ busy: true, stopping: false, lines: [i18n.t('craftQueue.connecting')], progress: [], collected: 0 });

  const addLine = (line: string) => useCraftRun.setState(({ lines }) => ({
    lines: lines[lines.length - 1] === line ? lines : [...lines, line],
  }));
  /** 每种已经从队列里减掉几件 */
  const taken = new Map<string, number>();
  let reading: Promise<CraftReport | null> | null = null;
  const read = async () => {
    const report = await readReport(session);
    const lines = Array.isArray(report?.lines) ? report.lines.filter((line): line is string => typeof line === 'string') : [];
    const progress = craftLines(report?.queue);
    if (lines.length) useCraftRun.setState({ lines, progress });
    for (const { id, made } of progress) {
      const more = made - (taken.get(id) ?? 0);
      if (more <= 0) continue;
      taken.set(id, made);
      useCraftQueueStore.getState().take(id, more);
    }
    return report;
  };
  /** 同一时刻只读一次 */
  const refresh = () => {
    reading ??= read().catch(() => null).finally(() => { reading = null; });
    return reading;
  };
  /** 等正在读的那次读完再读，拿到的一定是现在的 */
  const latest = async () => {
    await reading;
    return refresh();
  };

  let failure: string | null = null;
  try {
    const { runWorkbenchTask } = await import('./workbenchTask');
    await runWorkbenchTask({
      instanceId: INSTANCE_ID,
      taskName: 'craft_queue',
      label: i18n.t('craftQueue.task'),
      entry: 'MaaPetit_CraftQueue',
      params: { session, queue },
      signal: controller.signal,
      allowWeb: true,
      pollIntervalMs: 750,
      poll: async () => { await refresh(); },
      failureDetail: async () => {
        await latest();
        return useCraftRun.getState().lines.slice(-1)[0] ?? i18n.t('craftQueue.failed');
      },
      onSuccess: async () => {
        if ((await latest())?.status !== 'succeeded') throw new Error(i18n.t('craftQueue.failed'));
        const { toast } = await import('sonner');
        toast.success(useCraftRun.getState().lines.slice(-1)[0] ?? i18n.t('craftQueue.task'));
      },
      onError: (message, aborted) => { failure = aborted ? i18n.t('craftQueue.stopped') : message; },
    });
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    // 停下来以后再读一次：最后做好的那几件也要减掉
    const report = await latest();
    useCraftRun.setState({ collected: collectSeen(catalog, craftSeen(catalog, report)) });
    if (failure) addLine(failure);
    if (typeof document !== 'undefined') document.removeEventListener('mxu-stop-tasks', stopCraftQueue);
    cancellation = null;
    useCraftRun.setState({ busy: false, stopping: false });
  }
}
