/** The batch of compost that the host watches (`records/fertilizerTimer`) */
import { beforeEach, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ changed: () => {}, apiGet: vi.fn(), apiPost: vi.fn() }));
vi.mock('@/utils/hostClient', () => ({
  apiGet: host.apiGet, apiPost: host.apiPost, watchJournal: (_: string, changed: () => void) => { host.changed = changed; return () => {}; },
}));

const batch = { id: 'a', bags: 50, minutes: 800, startedAt: 0, dueAt: 60_000, hostNow: 1_000, handled: false };
let timer: typeof import('@/records/fertilizerTimer/store').useFertilizerTimer.getState;

beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  timer = (await import('@/records/fertilizerTimer/store')).useFertilizerTimer.getState;
});

it('is read when the page opens and whenever the host has changed it, by the clock of the host', async () => {
  expect(timer().timer).toBeUndefined();
  host.apiGet.mockResolvedValueOnce(batch);
  await timer().load();
  expect(timer()).toMatchObject({ timer: batch, failed: false });
  expect(Math.abs(Date.now() + timer().clockAhead - batch.hostNow)).toBeLessThan(1_000);
  host.apiGet.mockResolvedValueOnce(null);
  host.changed();
  await vi.waitFor(() => expect(timer().timer).toBeNull());
  expect(host.apiGet).toHaveBeenLastCalledWith('/fertilizer-timer');
});

it('is cleared by its id, and an answer from before that does not bring it back', async () => {
  host.apiGet.mockResolvedValueOnce(batch);
  await timer().load();
  let late!: (answer: unknown) => void;
  host.apiGet.mockImplementationOnce(() => new Promise((answer) => { late = answer; })).mockResolvedValueOnce(null);
  const asked = timer().load();
  await vi.waitFor(() => expect(late).toBeDefined());
  await timer().clear('a');
  expect(host.apiPost).toHaveBeenCalledExactlyOnceWith('/fertilizer-timer/clear', { id: 'a' });
  expect(timer().timer).toBeNull();
  late(batch);
  await asked;
  expect(timer().timer).toBeNull();
});

it('stays as it was when it cannot be read or cleared, and says so until that goes well', async () => {
  host.apiGet.mockResolvedValueOnce(batch);
  await timer().load();
  host.apiGet.mockRejectedValueOnce(new Error('offline'));
  await timer().load();
  expect(timer()).toMatchObject({ timer: batch, failed: true });
  host.apiGet.mockResolvedValueOnce(batch);
  await timer().load();
  expect(timer().failed).toBe(false);
  host.apiPost.mockRejectedValueOnce(new Error('offline'));
  await timer().clear('a');
  expect(timer()).toMatchObject({ timer: batch, failed: true });
});
