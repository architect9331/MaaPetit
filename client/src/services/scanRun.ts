/**
 * 跑一次会写报告的扫描（「扫描背包」「扫描喜好」）：发起任务，轮询报告里的进度，结束时按报告收尾。
 * 报告由 agent 写在 `cache/` 下（next/l4/scan_report.py），用会话编号认是不是这一次的。
 */
import { invoke } from '@tauri-apps/api/core';
import i18n from '@/i18n';
import { apiGet } from '@/utils/backendApi';
import { isTauri } from '@/utils/paths';
import { randomUUID } from '@/utils/randomUUID';

export interface ScanReport {
  status?: 'running' | 'succeeded' | 'failed' | 'stopped';
  lines?: unknown;
  /** 扫描的是哪个账号，扫描开始时就定下 */
  account?: string | null;
}

export interface ScanProgress {
  busy: boolean;
  stopping: boolean;
  lines: string[];
}

interface ScanTask<R extends ScanReport> {
  instanceId: string;
  taskName: string;
  /** 流水线节点 */
  entry: string;
  /** 读报告的命令和网页端的地址 */
  report: { command: string; path: string };
  /** 界面文字所在的一段，里面有 connecting、task、stopped、failed、saved */
  texts: string;
  state: { get: () => ScanProgress; set: (progress: Partial<ScanProgress>) => void };
  /** 报告里有没有读到东西；一样也没有时不能说成已保存 */
  hasResults: (report: R) => boolean;
  /** 存下报告里读完的部分。扫描失败时也会调用：失败前读完的照样存下 */
  keep: (report: R) => Promise<void>;
}

const linesOf = (report: ScanReport | null): string[] =>
  Array.isArray(report?.lines) ? report.lines.filter((line): line is string => typeof line === 'string') : [];

function notifyToast(kind: 'success' | 'error', message: string): void {
  void import('sonner').then(({ toast }) => toast[kind](message));
}

export function createScanRun<R extends ScanReport>({ instanceId, taskName, entry, report, texts, state, hasResults, keep }: ScanTask<R>) {
  let cancellation: AbortController | null = null;
  const text = (key: string) => i18n.t(`${texts}.${key}`);

  /** 加一行进度；和上一行相同时不重复 */
  const addLine = (line: string): void => {
    const { lines } = state.get();
    if (lines[lines.length - 1] !== line) state.set({ lines: [...lines, line] });
  };

  const read = (session: string): Promise<R | null> => (isTauri()
    ? invoke<R | null>(report.command, { session })
    : apiGet<R | null>(`${report.path}?session=${encodeURIComponent(session)}`));

  const stop = (): void => {
    if (!cancellation) return;
    state.set({ stopping: true });
    cancellation.abort();
  };

  async function start(params: Record<string, unknown> = {}): Promise<void> {
    if (cancellation) return;
    const session = randomUUID().replace(/-/g, '');
    const controller = new AbortController();
    cancellation = controller;
    const { signal } = controller;
    if (typeof document !== 'undefined') document.addEventListener('mxu-stop-tasks', stop);
    state.set({ busy: true, stopping: false, lines: [text('connecting')] });

    let reading = false;
    let finished = false;
    const poll = async () => {
      if (reading || finished || signal.aborted) return;
      reading = true;
      try {
        const lines = linesOf(await read(session));
        if (lines.length && !finished && !signal.aborted) state.set({ lines });
      } catch {
        /* 下一次轮询或结束时再读 */
      } finally {
        reading = false;
      }
    };

    try {
      const { runWorkbenchTask } = await import('./workbenchTask');
      await runWorkbenchTask({
        instanceId,
        taskName,
        label: text('task'),
        entry,
        params: { session, ...params },
        signal,
        allowWeb: true,
        pollIntervalMs: 750,
        poll,
        failureDetail: async () => {
          finished = true;
          const last = await read(session).catch(() => null);
          const lines = linesOf(last);
          if (lines.length) state.set({ lines });
          if (!signal.aborted && last && hasResults(last)) await keep(last);
          return (last?.status === 'failed' && lines[lines.length - 1]) || text('failed');
        },
        onSuccess: async () => {
          finished = true;
          const last = await read(session);
          if (signal.aborted) throw new Error(text('stopped'));
          const lines = linesOf(last);
          if (lines.length) state.set({ lines });
          if (last?.status !== 'succeeded' || !hasResults(last)) throw new Error(text('failed'));
          await keep(last);
          const message = text('saved');
          addLine(message);
          notifyToast('success', message);
        },
        onError: (message, aborted) => {
          finished = true;
          addLine(aborted ? text('stopped') : message);
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      addLine(message);
      notifyToast('error', message);
    } finally {
      finished = true;
      if (typeof document !== 'undefined') document.removeEventListener('mxu-stop-tasks', stop);
      cancellation = null;
      state.set({ busy: false, stopping: false });
    }
  }

  return { start, stop, addLine, running: () => cancellation !== null };
}
