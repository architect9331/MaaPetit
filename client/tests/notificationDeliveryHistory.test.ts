import { describe, expect, it } from 'vitest';
import type { ChannelDeliveryResult, DeliveryHistory } from '@/stores/types';
import { normalizeDeliveryResult } from '@/notifications/receipts';
import { beginDelivery, finishDelivery, testKey } from '@/utils/notificationDeliveryHistory';

const initial: DeliveryHistory = { generation: 0, manual: new Map(), latest: null };

function accepted(id: string): ChannelDeliveryResult {
  return {
    id, type: 'qqBot', success: true, error: null, status: 'accepted', phase: 'finished',
    acceptedSegments: 1, totalSegments: 1, currentSegment: { index: 1, state: 'accepted' },
    safeErrorCode: null,
  };
}

describe('delivery history', () => {
  const qq = accepted('qq');
  const key = testKey(qq);

  it('keeps the latest global receipt separate from the manual result in both reply orders', () => {
    const uncertain = { ...qq, success: false, status: 'unknown' as const };
    let history = beginDelivery(initial, [qq], 'run');
    history = beginDelivery(history, [qq], 'test');
    history = finishDelivery(history, 2, [uncertain], 'test', 2);
    history = finishDelivery(history, 1, [qq], 'run', 3);
    expect(history.latest?.results).toEqual([uncertain]);
    expect(history.manual.get(key)?.result).toEqual(uncertain);
    history = beginDelivery(history, [qq], 'test');
    history = beginDelivery(history, [qq], 'run');
    history = finishDelivery(history, 4, [qq], 'run', 4);
    expect(history.manual.get(key)?.result).toBeNull();
    history = finishDelivery(history, 3, [uncertain], 'test', 5);
    expect(history.manual.get(key)?.result).toEqual(uncertain);
    expect(history.latest?.results).toEqual([qq]);
  });

  it('requires matching type and generation and releases only the completed attempt', () => {
    const hook = { ...qq, type: 'customWebhook' };
    let history = beginDelivery(initial, [qq], 'test');
    history = beginDelivery(history, [hook], 'test');
    history = finishDelivery(history, 1, [hook], 'test', 1);
    expect(history.manual.has(key)).toBe(false);
    expect(history.manual.get(testKey(hook))?.result).toBeNull();
    history = finishDelivery(history, 2, [], 'test', 2);
    expect(history.manual.size).toBe(0);
  });

  it('supports legacy results without guessing segment totals or exposing arbitrary errors', () => {
    expect(normalizeDeliveryResult({ id: 'qq', type: 'qqBot', success: true })).toMatchObject({
      status: 'accepted', totalSegments: null, acceptedSegments: 0,
    });
    expect(normalizeDeliveryResult({ id: 'qq', type: 'qqBot', success: false, error: 'secret' })).toMatchObject({
      status: 'unknown', phase: null, error: null,
    });
    const partial = { ...accepted('qq'), success: false, status: 'partial' as const, totalSegments: 2 };
    expect(normalizeDeliveryResult(partial)).toEqual(partial);
  });
});

it('normalizes v2 flags from evidence and removes free-form text', () => {
  for (const status of ['accepted', 'failed', 'unknown', 'partial', 'not_attempted'] as const) {
    const result = normalizeDeliveryResult({ ...accepted('id'), status, success: status !== 'accepted', error: 'private' });
    expect(result.success).toBe(status === 'accepted');
    expect(result.error).toBeNull();
  }
});
