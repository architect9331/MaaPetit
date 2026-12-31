/** Whom the pages show for a report whose finds a page keeps itself. How such a task runs is in `album.test.ts`, and a scan that the host keeps in `scanRun.test.ts` */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { create } from 'zustand';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('@/utils/paths', () => ({ isTauri: () => false }));

import { useAccounts } from '@/records/account/shownAccount';
import { createReportRun, type RunProgress, type TaskReport } from '@/runs';

/** `sure`: whose it is */
interface Report extends TaskReport { sure: boolean }
let report: Report;
const run = createReportRun<Report>({
  instanceId: 'a-sync', taskName: 'a_sync', entry: 'ASync', texts: 'texts', store: create<RunProgress>(() => ({ busy: false, stopping: false, lines: [] })),
  read: async () => report, lastKey: 'a-sync-session', foundFor: ({ account, sure }) => (sure ? { account } : null),
});
/** Whom the player has picked on a page */
const picked = () => useAccounts.getState().picked;

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => 'a'.repeat(32), setItem: () => {} });
  useAccounts.setState({ ...useAccounts.getInitialState(), inUse: 'CN:1', picked: 'CN:9' });
  report = { status: 'succeeded', account: 'CN:2', sure: true };
});
afterEach(() => { vi.unstubAllGlobals(); });

it('shows whose it is once it is kept, and not before: the account may be new here', async () => {
  await run.again(async () => { expect(picked()).toBe('CN:9'); });
  expect(picked()).toBe('CN:2');
});

it('shows it also when not all of it could be kept, and whoever keeps it hears why', async () => {
  await expect(run.again(async () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
  expect(picked()).toBe('CN:2');
});

it('shows nobody else as long as nobody can say whose it is, and then whom the player has named', async () => {
  report.sure = false;
  await run.again(async () => {});
  expect(picked()).toBe('CN:9');
  await run.keepFor('CN:3', async () => { expect(picked()).toBe('CN:9'); });
  expect(picked()).toBe('CN:3');
  await run.keepFor('CN:1', async () => {}); // the one in use: the pages go along with the game again
  expect(picked()).toBeNull();
});
