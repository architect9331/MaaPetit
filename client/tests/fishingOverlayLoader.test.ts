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
    expect(publish).toHaveBeenCalledTimes(4);
  });

  it('publishes a slow snapshot during a notification burst, then reads the latest once', async () => {
    const first = deferredRead();
    const last = deferredRead();
    const read = vi.fn().mockResolvedValueOnce(snapshot('CN:2'))
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);
    const publish = vi.fn();
    const loader = createFishingOverlayLoader(read, publish);
    try {
      loader.start(true);
      await Promise.resolve();
      read.mockClear();
      publish.mockClear();
      loader.notify('run:one');
      for (let i = 0; i < 10; i++) loader.notify('run:one');
      expect(read).toHaveBeenCalledTimes(1);
      const intermediate = snapshot('CN:2');
      intermediate.accounts[0].days_count = 3;
      first.resolve(intermediate);
      await Promise.resolve();
      expect(publish).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(2);
      const latest = snapshot('CN:2');
      latest.accounts[0].days_count++;
      last.resolve(latest);
      await Promise.resolve();
      expect(publish).toHaveBeenLastCalledWith(latest);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      loader.invalidate();
    }
  });

  it.each([undefined, 'run:two'])('invalidates a slow read on clear or scope change (%s)', async (scope) => {
    const slow = deferredRead();
    const read = vi.fn().mockResolvedValueOnce(snapshot('CN:2'))
      .mockReturnValueOnce(slow.promise).mockResolvedValueOnce(snapshot('default', 'default'));
    const publish = vi.fn();
    const loader = createFishingOverlayLoader(read, publish);
    try {
      loader.start(true);
      await Promise.resolve();
      loader.notify('run:one');
      loader.notify(scope);
      slow.resolve(snapshot('CN:1', 'CN:1'));
      await Promise.resolve();
      await Promise.resolve();
      expect(publish.mock.calls.map(([response]) => response.selected_key)).toEqual(['CN:2', 'default']);
    } finally {
      loader.invalidate();
    }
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
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(snapshot('default', 'default'));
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
    expect(publish.mock.calls.map(([result]) => result.selected_key)).toEqual(['CN:2', 'default']);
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
    read.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(snapshot('CN:1', 'CN:1'));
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

  it('skips identical snapshots but updates within one timestamp and across hours', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-20T19:59:59Z'));
      const publish = vi.fn();
      let count = 1;
      const loader = createFishingOverlayLoader(async () => {
        const result = snapshot('CN:2');
        result.accounts[0].days_count = count;
        return result;
      }, publish);
      await loader.refresh();
      await loader.refresh();
      expect(publish).toHaveBeenCalledTimes(1);
      count++;
      await loader.refresh();
      expect(publish).toHaveBeenCalledTimes(2);
      vi.setSystemTime(new Date('2026-12-20T20:00:00Z'));
      await loader.refresh();
      expect(publish).toHaveBeenCalledTimes(3);
      loader.invalidate();
      await loader.refresh();
      expect(publish).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('restarts fallback polling on notifications, reads on stop and pauses when hidden', async () => {
    vi.useFakeTimers();
    const read = vi.fn(async () => snapshot('CN:2'));
    const loader = createFishingOverlayLoader(read, vi.fn());
    try {
      loader.start(true);
      await vi.advanceTimersByTimeAsync(1900);
      loader.notify();
      await vi.advanceTimersByTimeAsync(100);
      expect(read).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1900);
      expect(read).toHaveBeenCalledTimes(3);
      loader.start(false);
      expect(read).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(4999);
      expect(read).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(5);
      loader.invalidate();
      loader.notify();
      await vi.advanceTimersByTimeAsync(10000);
      expect(read).toHaveBeenCalledTimes(5);
    } finally {
      loader.invalidate();
      vi.useRealTimers();
    }
  });
});
