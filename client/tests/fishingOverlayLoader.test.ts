import { describe, expect, it, vi } from 'vitest';
import { createFishingOverlayLoader } from '@/utils/fishingOverlayLoader';
import type { FishingStatsResponse } from '@/utils/fishingStats';

function snapshot(selected: string, latest = 'CN:2'): FishingStatsResponse {
  return {
    selected_key: selected,
    multi_account_enabled: latest !== 'default',
    accounts: ['CN:1', 'CN:2', 'default'].map((key) => ({
      key, label: key, days_count: 1, updated_at: key === latest ? '2026-12-20T08:00:00Z' : null,
    })),
    stats: { account_key: selected, schema_version: 1, scope: 'fishing_stats', days: {} },
  };
}

function deferredRead() {
  let resolve!: (result: FishingStatsResponse) => void;
  const promise = new Promise<FishingStatsResponse>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('fishing overlay statistics refresh', () => {
  it('keeps the account hint on changes and follows switches in both directions', async () => {
    let latest = 'CN:2';
    const read = vi.fn(async (key: string | null) => snapshot(key ?? 'CN:1', latest));
    const publish = vi.fn();
    const loader = createFishingOverlayLoader(read, publish);
    await loader.refresh();
    await loader.refresh();
    expect(read.mock.calls.flat()).toEqual([null, 'CN:2', 'CN:2']);
    for (latest of ['CN:1', 'default', 'CN:2']) {
      await loader.refresh();
      expect(publish).toHaveBeenLastCalledWith(snapshot(latest, latest));
    }
    expect(publish).toHaveBeenCalledTimes(5);
  });

  it('skips ticks during a slow read and resumes polling when it settles', async () => {
    const slow = deferredRead();
    const read = vi.fn(async (_key: string | null) => snapshot('CN:2'))
      .mockReturnValueOnce(slow.promise);
    const publish = vi.fn();
    const loader = createFishingOverlayLoader(read, publish);
    const first = loader.refresh();
    for (let i = 0; i < 10; i++) loader.poll();
    expect(read).toHaveBeenCalledTimes(1);
    slow.resolve(snapshot('CN:2'));
    await first;
    expect(publish).toHaveBeenCalledTimes(1);
    loader.poll();
    expect(read.mock.calls.flat()).toEqual([null, 'CN:2']);
  });

  it('coalesces changes during a secondary read and discards its stale result', async () => {
    const slow = deferredRead();
    const read = vi.fn(async (_key: string | null) => snapshot('CN:2'))
      .mockResolvedValueOnce(snapshot('CN:2'))
      .mockResolvedValueOnce(snapshot('CN:2', 'CN:1'))
      .mockReturnValueOnce(slow.promise);
    const publish = vi.fn();
    const loader = createFishingOverlayLoader(read, publish);
    await loader.refresh();
    const first = loader.refresh();
    await Promise.resolve();
    for (let i = 0; i < 5; i++) void loader.refresh();
    expect(read.mock.calls.flat()).toEqual([null, 'CN:2', 'CN:1']);
    slow.resolve(snapshot('CN:1', 'CN:1'));
    await first;
    expect(read.mock.calls.flat()).toEqual([null, 'CN:2', 'CN:1', 'CN:2']);
    expect(publish.mock.calls.map(([result]) => result.selected_key)).toEqual(['CN:2', 'CN:2']);
  });

  it.each([1, 2])('drops pending work when hidden during read %i, then reloads on show', async (step) => {
    const slow = deferredRead();
    const read = vi.fn(async (_key: string | null) => snapshot('CN:2'));
    if (step === 2) read.mockResolvedValueOnce(snapshot('CN:1'));
    read.mockReturnValueOnce(slow.promise);
    const publish = vi.fn();
    const loader = createFishingOverlayLoader(read, publish);
    const first = loader.refresh();
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(step);
    void loader.refresh();
    loader.invalidate();
    slow.resolve(snapshot('CN:2'));
    await first;
    expect(read).toHaveBeenCalledTimes(step);
    expect(publish).not.toHaveBeenCalled();
    await loader.refresh();
    expect(read).toHaveBeenLastCalledWith(null);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it.each(['CN:1', 'default'])('switches to %s when the previous account disappears', async (next) => {
    const removed = snapshot('CN:2', next);
    removed.multi_account_enabled = true;
    removed.accounts = removed.accounts.filter((a) => a.key === next);
    const read = vi.fn(async (_key: string | null) => snapshot(next, next))
      .mockResolvedValueOnce(snapshot('CN:2'))
      .mockResolvedValueOnce(removed);
    const publish = vi.fn();
    const loader = createFishingOverlayLoader(read, publish);
    await loader.refresh();
    await loader.refresh();
    expect(read.mock.calls.flat()).toEqual([null, 'CN:2', next]);
    expect(publish).toHaveBeenLastCalledWith(snapshot(next, next));
  });

  it('defers a switch during the secondary read instead of publishing a deleted ledger', async () => {
    const removed = snapshot('CN:2', 'CN:1');
    removed.accounts = removed.accounts.filter((a) => a.key !== 'CN:2');
    const read = vi.fn(async (_key: string | null) => snapshot('CN:1', 'CN:1'))
      .mockResolvedValueOnce(snapshot('CN:1'))
      .mockResolvedValueOnce(removed);
    const publish = vi.fn();
    const loader = createFishingOverlayLoader(read, publish);
    await loader.refresh();
    expect(publish).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(2);
    await loader.refresh();
    expect(read).toHaveBeenLastCalledWith('CN:1');
    expect(publish).toHaveBeenCalledWith(snapshot('CN:1', 'CN:1'));
  });

  it.each([1, 2])('resets the hint and retries after read %i fails', async (step) => {
    const read = vi.fn(async (_key: string | null) => snapshot('CN:2'));
    const publish = vi.fn();
    const loader = createFishingOverlayLoader(read, publish);
    await loader.refresh();
    if (step === 2) read.mockResolvedValueOnce(snapshot('CN:2', 'CN:1'));
    read.mockRejectedValueOnce(new Error('unavailable'));
    await loader.refresh();
    expect(publish).toHaveBeenCalledTimes(1);
    await loader.refresh();
    expect(read).toHaveBeenLastCalledWith(null);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('keeps the selected ledger when an older response omits accounts', async () => {
    const response = snapshot('CN:2');
    Reflect.deleteProperty(response, 'accounts');
    const publish = vi.fn();
    await createFishingOverlayLoader(async () => response, publish).refresh();
    expect(publish).toHaveBeenCalledWith(response);
  });
});
