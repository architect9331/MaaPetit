import { describe, expect, it } from 'vitest';
import {
  aggregatorWindowKey, aggregatorWindowStartMs, CROP_PRICE_RANGES, filterAggregatorWindowItems, getItemAuthorUid, getItemDisplayPrice,
  getItemLikes, getItemOfferCount, getItemStarCode, isStillOpen, isValidCropPrice, listedAt, parseCropsData, siteTime, vegetablePrices,
} from '@/catalog/listing';
import { AGGREGATOR_SOURCES, isGametaSource, serverForSource, sourceForServer } from '@/catalog/aggregatorSource';
import { GAME_SERVERS } from '@/catalog/gameClock';

describe('for how long a listing counts', () => {
  it('matches all UTC+8 boundaries including the previous evening', () => {
    const e = 'vegetable_prices';
    expect(aggregatorWindowKey(e, Date.parse('2026-12-08T05:59:59+08:00'))).toBe('2026-12-07#20');
    expect(aggregatorWindowKey(e, Date.parse('2026-12-08T06:00:00+08:00'))).toBe('2026-12-07#20');
    expect(aggregatorWindowKey(e, Date.parse('2026-12-08T12:00:00+08:00'))).toBe('2026-12-08#12');
    expect(aggregatorWindowKey(e, Date.parse('2026-12-08T20:00:00+08:00'))).toBe('2026-12-08#20');
    expect(aggregatorWindowKey('shop_items', Date.parse('2026-12-08T05:59:59+08:00'))).toBe('2026-12-07');
  });
  it('goes by the clock of the server that the source belongs to', () => {
    const noon = Date.parse('2026-12-08T12:00:00-05:00');
    expect(aggregatorWindowKey('vegetable_prices', noon, 'gameta_us')).toBe('2026-12-08#12');
    expect(aggregatorWindowKey('vegetable_prices', noon)).toBe('2026-12-08#20');
    expect(aggregatorWindowStartMs('shop_items', noon, 'gameta_us')).toBe(Date.parse('2026-12-08T06:00:00-05:00'));
    expect(GAME_SERVERS.map((server) => serverForSource(sourceForServer(server)))).toEqual([...GAME_SERVERS]);
    expect(AGGREGATOR_SOURCES.filter(isGametaSource)).toHaveLength(4);
    expect([serverForSource('somewhere else'), isGametaSource(undefined)]).toEqual(['cn', false]);
  });
  it('filters old timestamps, preserves exact boundary and keeps rolling channels', () => {
    const now = Date.parse('2026-12-08T12:00:00+08:00');
    const data = { items: [{ id: 1, published_at: '2026-12-08T11:59:59+08:00' }, { id: 2, published_at: '2026-12-08T12:00:00+08:00' }, { id: 3, created_at: '2026-12-08 11:59:59' }, { id: 4, created_at: '2026-12-08 12:00:00' }, { id: 5, published_at: 'bad', created_at: '2026-12-08T04:00:00Z' }, { id: 6, created_at: 'bad' }], pagination: { total: 6, limit: 30 } };
    expect(filterAggregatorWindowItems('vegetable_prices', data, now)).toMatchObject({ items: [{ id: 2 }, { id: 4 }, { id: 5 }, { id: 6 }], pagination: { total: 4 } });
    expect(filterAggregatorWindowItems('wanted_items', data, now)).toBe(data);
    for (const endpoint of ['wanted_items', 'featured_flowers', 'consignment_items'] as const) expect(aggregatorWindowKey(endpoint, now)).toBe('');
    expect(aggregatorWindowStartMs('vegetable_prices', now)).toBe(now);
  });
  it('takes a time without a zone for one of China, wherever the computer stands', () => {
    const noon = Date.parse('2026-12-08T04:00:00Z');
    expect(['2026-12-08 12:00:00', '2026-12-08T12:00:00', '2026-12-08T12:00:00+08:00', '2026-12-08T04:00:00Z'].map(siteTime)).toEqual([noon, noon, noon, noon]);
    expect(['', 'soon', null, undefined, 1_700_000_000_000].map(siteTime)).toEqual([null, null, null, null, null]);
    expect([listedAt({ published_at: 'bad', created_at: '2026-12-08 12:00:00' }), listedAt({}), listedAt(null)]).toEqual([noon, null, null]);
  });
});

describe('what a listing says', () => {
  it('is over for everybody by the same words, however the site writes them', () => {
    for (const status of ['closed', 'Closed', 'SOLD_OUT', 'sold-out', ' sold out ', 'sold', 'fulfilled', 'completed', 'rejected', 'deleted', 'expired']) {
      expect(isStillOpen({ status }), status).toBe(false);
    }
    for (const status of ['active', 'approved', 'pending', '', null, undefined, 'something new']) expect(isStillOpen({ status }), String(status)).toBe(true);
  });
  it('names its owner in one of several fields', () => {
    expect(getItemStarCode({ star_code: '  ', starCode: ' ab12cd34 ' })).toBe('ab12cd34');
    expect([getItemStarCode({ star_code: 'AB12CD34', starCode: 'other' }), getItemStarCode({})]).toEqual(['AB12CD34', '']);
    expect(getItemAuthorUid({ id: 1, author_uid: '123456789' })).toBe('123456789');
    expect(getItemAuthorUid({ id: 1, game_uid: 123456789 })).toBe('123456789');
    expect(getItemLikes({ id: 1, likes: -1 })).toBe(0);
    expect(getItemOfferCount({ id: 1, offer_count: 2 })).toBe(2);
  });
  it('preserves explicit zero, prefers item price and rejects absent/invalid prices', () => {
    expect(getItemDisplayPrice({ id: 1, price: 0, catalog_price: 540 })).toBe(0);
    expect(getItemDisplayPrice({ id: 1, price: '100', catalog_price: 540 })).toBe(100);
    for (const item of [{ id: 1 }, { id: 1, price: null }, { id: 1, price: '' }, { id: 1, price: ' ' }, { id: 1, price: 'NaN' }]) expect(getItemDisplayPrice(item)).toBeNull();
  });
});

describe('crop prices', () => {
  it('lie within the range of the crop, and within that of all crops for one that is not known', () => {
    for (const [crop, [min, max]] of Object.entries(CROP_PRICE_RANGES)) {
      expect([min - 1, min, max, max + 1].map((price) => isValidCropPrice(crop, price)), crop).toEqual([false, true, true, false]);
    }
    expect(isValidCropPrice('unknown', 0)).toBe(true); expect(isValidCropPrice('unknown', 49)).toBe(false); expect(isValidCropPrice('__proto__', 12)).toBe(true);
  });
  it('are read from the text and the JSON form', () => {
    expect(parseCropsData('辣椒:19, 小麦：12')).toEqual([{ crop: '辣椒', price: 19 }, { crop: '小麦', price: 12 }]);
    expect(parseCropsData('{"辣椒":19}')).toEqual([{ crop: '辣椒', price: 19 }]);
  });
  it('recovers only valid generated CN titles when structured prices are absent', () => {
    expect([
      { id: 1, crops_data: '', related_name: '', related_value: 0, title: '草莓 28碎钱' },
      { id: 2, title: '草莓 28碎钱', crops_data: '土豆:40' },
      { id: 3, title: '草莓 99碎钱' },
      { id: 4, title: '收草莓 28碎钱' },
    ].map(vegetablePrices)).toEqual([[{ crop: '草莓', price: 28 }], [{ crop: '土豆', price: 40 }], [], []]);
  });
});
