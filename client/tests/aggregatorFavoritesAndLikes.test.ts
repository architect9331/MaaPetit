import { aggregatorLikeKey, loadAggregatorLikes, optimisticAggregatorLikeCount, rollbackAggregatorLikeCount, saveAggregatorLikes, setAggregatorLikeState } from '../src/components/aggregator/aggregatorLikes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
let values: Map<string, string>;

beforeEach(() => {
  values = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('aggregator like state', () => {
  it('toggles a channel item and keeps state scoped to the client token', () => {
    const key = aggregatorLikeKey('shop', 'item-1');
    const liked = setAggregatorLikeState(new Set(), key, true);
    expect(liked.has(key)).toBe(true);
    expect(setAggregatorLikeState(liked, key, false).has(key)).toBe(false);

    expect(saveAggregatorLikes('token-a', liked)).toBe(true);
    expect(loadAggregatorLikes('token-a')).toEqual(liked);
    expect(loadAggregatorLikes('token-b')).toEqual(new Set());
  });

  it('contains blocked local storage and malformed data', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => '{bad json',
      setItem: () => { throw new Error('storage blocked'); },
    });
    expect(loadAggregatorLikes('token')).toEqual(new Set());
    expect(saveAggregatorLikes('token', new Set(['shop:item']))).toBe(false);
  });

  it('persists only confirmed concurrent likes when another request rolls back', () => {
    const token = 'concurrent';
    let confirmed = new Set<string>();
    let optimistic = setAggregatorLikeState(confirmed, 'shop:a', true);
    optimistic = setAggregatorLikeState(optimistic, 'shop:b', true);

    confirmed = setAggregatorLikeState(confirmed, 'shop:a', true);
    expect(saveAggregatorLikes(token, confirmed)).toBe(true);
    optimistic = setAggregatorLikeState(optimistic, 'shop:b', false);
    expect(saveAggregatorLikes(token, confirmed)).toBe(true);

    expect(optimistic).toEqual(new Set(['shop:a']));
    expect(loadAggregatorLikes(token)).toEqual(new Set(['shop:a']));
  });

  it('rolls back only the like-count delta that was actually applied', () => {
    const unchanged = optimisticAggregatorLikeCount(0, true);
    expect(unchanged).toEqual({ next: 0, appliedDelta: 0 });
    expect(rollbackAggregatorLikeCount(unchanged.next, unchanged.appliedDelta)).toBe(0);

    const removed = optimisticAggregatorLikeCount(4, true);
    expect(rollbackAggregatorLikeCount(removed.next, removed.appliedDelta)).toBe(4);
    const added = optimisticAggregatorLikeCount(4, false);
    expect(rollbackAggregatorLikeCount(added.next, added.appliedDelta)).toBe(4);
  });
});
