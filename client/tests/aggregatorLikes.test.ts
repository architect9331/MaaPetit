import { afterEach, describe, expect, it, vi } from 'vitest';
import { aggregatorLikeKey, loadAggregatorLikes, saveAggregatorLikes, setAggregatorLikeState } from '../src/components/aggregator/aggregatorLikes';

afterEach(() => vi.unstubAllGlobals());

describe('aggregator like state', () => {
  it('toggles a channel item and keeps state scoped to the client token', () => {
    const key = aggregatorLikeKey('shop', 'item-1');
    const liked = setAggregatorLikeState(new Set(), key, true);
    expect(liked.has(key)).toBe(true);
    expect(setAggregatorLikeState(liked, key, false).has(key)).toBe(false);

    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (name: string) => saved.get(name) ?? null,
      setItem: (name: string, value: string) => { saved.set(name, value); },
    });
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
});
