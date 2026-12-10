import { beforeEach, expect, it, vi } from 'vitest';
import type { FishingSessionEntry, FishingStatsAccount, FishingStatsResponse } from '@/components/FishingReportPanel';
import { aggregateFishingSessions, buildFishingSummary, collectFishingSessions } from '@/utils/fishingSummary';

const { invoke, account, warn } = vi.hoisted(() => ({
  invoke: vi.fn(),
  account: { key: null as string | null },
  warn: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@/stores/accountStateStore', () => ({
  useAccountStateStore: { getState: () => ({ data: { account_key: account.key } }) },
}));
vi.mock('@/utils/logger', () => ({ loggers: { app: { warn } } }));

const second = '2026-12-09T12:00:00Z';
const runStart = Date.parse('2026-12-09T12:00:00.250Z');
const runEnd = Date.parse('2026-12-09T12:00:00.900Z');

function session(overrides: Partial<FishingSessionEntry> = {}): FishingSessionEntry {
  return {
    id: 'catch-1', session_id: 'catch-1', mode: 'spot',
    started_at: second, ended_at: second, duration_secs: 0, status: 'completed',
    casts: 1, catches: 1, gold_catches: 0, new_catches: 0, eats: 0, escaped: 0, timeouts: 0,
    ...overrides,
  };
}

function ledgerAccount(key: string, updated_at?: string): FishingStatsAccount {
  return { key, label: key, days_count: 1, updated_at };
}

function stats(selected_key: string, sessions: FishingSessionEntry[], accounts: FishingStatsAccount[] = []): FishingStatsResponse {
  return {
    selected_key,
    accounts,
    stats: {
      schema_version: 1, scope: 'fishing_stats', account_key: selected_key,
      days: { '2026-12-09': { sessions } },
    },
  };
}

beforeEach(() => {
  invoke.mockReset();
  warn.mockClear();
  account.key = null;
});

it('keeps an ended session recorded in the start second but excludes adjacent and running sessions', () => {
  const sameSecond = session();
  const before = session({ started_at: '2026-12-09T11:59:59Z', ended_at: '2026-12-09T11:59:59Z' });
  const after = session({ started_at: '2026-12-09T12:00:01Z', ended_at: '2026-12-09T12:00:01Z' });
  const running = session({ status: 'running', ended_at: null, updated_at: second });

  expect(collectFishingSessions(stats('default', [before, running, sameSecond, after]), runStart, runEnd))
    .toEqual([sameSecond]);
});

it('looks up missing rarity, falls back to recorded rarity for unknown fish, and sorts gold then count', () => {
  const aggregate = aggregateFishingSessions([
    session({
      fish: { 金鳟: 1, 红鲑: 3, 虹鳟: 9, 草鱼: 11, 新鱼种: 2 },
      fish_rarity: { 新鱼种: 'gold' },
    }),
    session({ fish: { 红鲑: 1 } }),
  ]);

  expect(aggregate.rareFish).toEqual([
    { name: '红鲑', rarity: 'gold', count: 4 },
    { name: '新鱼种', rarity: 'gold', count: 2 },
    { name: '金鳟', rarity: 'gold', count: 1 },
    { name: '虹鳟', rarity: 'purple', count: 9 },
  ]);
});

it('queries the active account first and stops when it has a matching session', async () => {
  account.key = 'CN:111';
  invoke.mockResolvedValue(stats('CN:111', [session()], [ledgerAccount('CN:222', second)]));

  expect(await buildFishingSummary(runStart, runEnd)).toContain('taskRuntime.notifyFishingHeader');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('get_fishing_stats', { accountKey: 'CN:111' });
});

it('tries other accounts in newest-first order and stops at the first matching ledger', async () => {
  invoke
    .mockResolvedValueOnce(stats('default', [], [
      ledgerAccount('CN:stale', '2026-12-09T11:59:59Z'),
      ledgerAccount('CN:match', second),
      ledgerAccount('default', second),
      ledgerAccount('CN:newer', '2026-12-09T12:00:10Z'),
    ]))
    .mockResolvedValueOnce(stats('CN:newer', []))
    .mockResolvedValueOnce(stats('CN:match', [session()]));

  expect(await buildFishingSummary(runStart, runEnd)).toContain('taskRuntime.notifyFishingHeader');
  expect(invoke.mock.calls).toEqual([
    ['get_fishing_stats', { accountKey: null }],
    ['get_fishing_stats', { accountKey: 'CN:newer' }],
    ['get_fishing_stats', { accountKey: 'CN:match' }],
  ]);
});

it('still checks an older or undated account when recent accounts have no match', async () => {
  invoke
    .mockResolvedValueOnce(stats('default', [], [
      ledgerAccount('CN:unknown'),
      ledgerAccount('CN:older', '2026-12-09T11:59:59Z'),
      ledgerAccount('CN:current', second),
    ]))
    .mockResolvedValueOnce(stats('CN:current', []))
    .mockResolvedValueOnce(stats('CN:older', []))
    .mockResolvedValueOnce(stats('CN:unknown', [session()]));

  expect(await buildFishingSummary(runStart, runEnd)).not.toBeNull();
  expect(invoke.mock.calls.map(([, args]) => args.accountKey))
    .toEqual([null, 'CN:current', 'CN:older', 'CN:unknown']);
});

it('returns null when statistics cannot be read', async () => {
  const error = new Error('statistics unavailable');
  invoke.mockRejectedValueOnce(error);

  await expect(buildFishingSummary(runStart, runEnd)).resolves.toBeNull();
  expect(warn).toHaveBeenCalledWith(expect.any(String), error);
});
