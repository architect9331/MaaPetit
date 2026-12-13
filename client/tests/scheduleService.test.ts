import { describe, expect, it, vi } from 'vitest';
import { consumeScheduleTrigger, recordScheduleTrigger, clearScheduleTrigger } from '@/services/scheduleService';

describe('schedule result attribution', () => {
  it('consumes a trigger once and isolates cancellation by instance', () => {
    recordScheduleTrigger('first', 'morning', '08:00');
    recordScheduleTrigger('second', 'evening', '20:00');
    clearScheduleTrigger('first');
    expect(consumeScheduleTrigger('first')).toBeNull();
    expect(consumeScheduleTrigger('second')?.policyName).toBe('evening');
    expect(consumeScheduleTrigger('second')).toBeNull();
  });

  it('expires unconsumed trigger metadata', () => {
    vi.useFakeTimers();
    try {
      recordScheduleTrigger('old', 'morning', '08:00');
      vi.advanceTimersByTime(24 * 3600 * 1000);
      expect(consumeScheduleTrigger('old')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
