import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';

const SCAN = 'CN:100000002';
const host = vi.hoisted(() => ({
  report: null as Record<string, unknown> | null,
  saved: [] as [string, unknown][],
  shown: 'CN:100000002',
  broken: false,
  end: 'success' as 'success' | 'failure',
  params: null as Record<string, unknown> | null,
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/utils/backendApi', () => ({
  apiGet: async (path: string) => (path.startsWith('/neighbor-scan') ? structuredClone(host.report)
    : { account_key: host.shown, found: Object.assign({}, ...host.saved.filter(([key]) => key === host.shown).map(([, changes]) => (changes as { found: object }).found)), settled: {}, sent: {} }),
  apiPost: async (path: string, { accountKey, changes }: { accountKey: string; changes: unknown }) => {
    if (host.broken || path !== '/neighbors') throw new Error('refused');
    host.saved.push([accountKey, changes]);
    return { account_key: accountKey, found: (changes as { found: object }).found, settled: {}, sent: {} };
  },
}));
vi.mock('@/services/workbenchTask', () => ({
  runWorkbenchTask: async ({ params, poll, onSuccess, failureDetail, onError }: Record<string, (...args: unknown[]) => Promise<string>> & { params: Record<string, unknown> }) => {
    host.params = params;
    await poll();
    if (host.end === 'success') await onSuccess();
    else onError(await failureDetail(), false);
  },
}));

import { startNeighborScan, useNeighborScan } from '@/services/neighborScanService';
import { useNeighborRecord } from '@/stores/neighborRecordStore';

const found = { heyu: { love: { 得闲茶炉: true, 地三鲜: false } } };
const lines = () => useNeighborScan.getState().lines;

beforeEach(() => {
  setLanguage('zh-CN');
  Object.assign(host, { report: { status: 'succeeded', lines: ['鹤玉 · 已解锁 1 条，未解锁 1 条'], account: SCAN, results: found }, saved: [], shown: SCAN, broken: false, end: 'success', params: null });
  useNeighborScan.setState({ busy: false, stopping: false, lines: [] });
  useNeighborRecord.setState({ accountKey: null, found: {}, saveFailed: false });
});
afterEach(() => vi.restoreAllMocks());

describe('the scan of the gift preferences', () => {
  it('saves what was read for the account the game showed, and shows it', async () => {
    await startNeighborScan();
    expect(host.params!.session).toMatch(/^[0-9a-f]{32}$/);
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(useNeighborRecord.getState()).toMatchObject({ accountKey: SCAN, found });
    expect(lines().at(-1)).toBe('扫描完成，已更新解锁的喜好');
    expect(useNeighborScan.getState().busy).toBe(false);
  });

  it('saves who moved in as well, when the scan could tell', async () => {
    host.report = { ...host.report, settled: { heyu: true, harpeno: false } };
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found, settled: { heyu: true, harpeno: false } }]]);
  });

  it('says so when the client shows another account', async () => {
    host.shown = 'CN:100000001';
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(useNeighborRecord.getState().found).toEqual({});
    expect(lines().join('\n')).toContain('已存到扫描时的账号');
  });

  it('keeps what was read before the scan failed', async () => {
    host.end = 'failure';
    host.report = { ...host.report, status: 'failed', lines: ['鹤玉 · 已解锁 1 条，未解锁 1 条', '「鹤玉」之后的友邻没有读到。'] };
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(lines().at(-1)).toBe('「鹤玉」之后的友邻没有读到。');
  });

  it('does not call it saved when nothing was read or saving failed', async () => {
    host.report = { ...host.report, results: {} };
    await startNeighborScan();
    expect(host.saved).toEqual([]);
    expect(lines().at(-1)).toBe('友邻喜好扫描未完成，请检查游戏画面');
    host.report = { ...host.report, results: found };
    host.broken = true;
    await startNeighborScan();
    expect(lines().at(-1)).toBe('无法保存扫描到的喜好');
  });
});
