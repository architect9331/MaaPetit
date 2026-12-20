import { afterEach, describe, expect, it, vi } from 'vitest';
import { scheduleIslandCollapse } from '@/utils/islandIdle';

describe('island idle deadline', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('sleeps through pointer traffic and stops after collapsing', () => {
    vi.useFakeTimers();
    const activity = { current: Date.now() };
    const collapse = vi.fn();
    const blocked = vi.fn(() => false);
    scheduleIslandCollapse(15000, activity, blocked, collapse);
    vi.advanceTimersByTime(12000);
    activity.current = Date.now();
    vi.advanceTimersByTime(14999);
    expect(blocked).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(collapse).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('protects focus and cancels a pending retry on mode changes', () => {
    vi.useFakeTimers();
    const collapse = vi.fn();
    const blocked = vi.fn(() => true);
    const cancel = scheduleIslandCollapse(5000, { current: Date.now() }, blocked, collapse);
    vi.advanceTimersByTime(5000);
    expect(blocked).toHaveBeenCalledOnce();
    cancel();
    vi.advanceTimersByTime(1000);
    expect(collapse).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
