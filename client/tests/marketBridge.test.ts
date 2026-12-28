import { describe, expect, it } from 'vitest';
import {
  MARKET_BRIDGE_SOURCE, MARKET_BRIDGE_VERSION,
  parseMarketBridgePayload, shopNamesFromPayload, vegetableRowsFromPayload,
  mergeShopNames, marketBridgeExpired, type MarketBridgePayload,
} from '@/services/marketBridge';

const makePayload = (over: Partial<MarketBridgePayload> = {}): MarketBridgePayload => ({
  source: MARKET_BRIDGE_SOURCE, version: MARKET_BRIDGE_VERSION,
  captured_at: 1798419265269, region: 'prod_gf_cn', timezone: 8,
  identity: { starCode: 'HCIDC76H', uid: '123456789', nickname: '芝士咸鱼堡' },
  shop: { refresh_end_at: 1798495200000, items: [{ id: '300205', name: '蓝伶恐龙睡衣', categoryL1: 5 }] },
  vegetables: { refresh_end_at: 1798430400000, items: [{ id: '120027', crop: '水稻', price: 14, pct: 109 }] },
  ...over,
});
const raw = (p: unknown) => JSON.stringify(p);

describe('parseMarketBridgePayload', () => {
  it('解析合法 payload', () => {
    const r = parseMarketBridgePayload(raw(makePayload()));
    expect(r.issues).toEqual([]);
    expect(r.payload?.shop.items[0].name).toBe('蓝伶恐龙睡衣');
    expect(r.payload?.vegetables.items[0]).toEqual({ id: '120027', crop: '水稻', price: 14, pct: 109 });
    expect(r.payload?.identity.starCode).toBe('HCIDC76H');
  });
  it('拒绝畸形 JSON', () => {
    expect(parseMarketBridgePayload('{oops').payload).toBeNull();
    expect(parseMarketBridgePayload('{oops').issues[0].code).toBe('invalid_json');
    expect(parseMarketBridgePayload('[1,2]').issues[0].code).toBe('invalid_json');
  });
  it('拒绝错误 source 与 version', () => {
    expect(parseMarketBridgePayload(raw(makePayload({ source: 'other' as never }))).issues[0].code).toBe('unsupported_source');
    expect(parseMarketBridgePayload(raw(makePayload({ version: 99 as never }))).issues[0].code).toBe('unsupported_version');
  });
  it('拒绝非国服 region', () => {
    expect(parseMarketBridgePayload(raw(makePayload({ region: 'prod_gf_global' }))).issues[0].code).toBe('unsupported_region');
    expect(parseMarketBridgePayload(raw(makePayload({ region: '' }))).issues[0].code).toBe('unsupported_region');
  });
  it('拒绝超大输入', () => {
    expect(parseMarketBridgePayload('x'.repeat(200001)).issues[0].code).toBe('too_large');
  });
  it('空数据拒绝', () => {
    const p = makePayload({ shop: { refresh_end_at: 0, items: [] }, vegetables: { refresh_end_at: 0, items: [] } });
    expect(parseMarketBridgePayload(raw(p)).issues.map(i => i.code)).toContain('empty_data');
  });
  it('超过 50 件截断并提示', () => {
    const items = Array.from({ length: 60 }, (_, i) => ({ id: String(i), name: `商品${i}` }));
    const r = parseMarketBridgePayload(raw(makePayload({ shop: { refresh_end_at: 0, items } })));
    expect(r.payload?.shop.items).toHaveLength(50);
    expect(r.issues.map(i => i.code)).toContain('truncated');
  });
  it('丢弃非法元素保留合法元素', () => {
    const p = makePayload({ shop: { refresh_end_at: 0, items: [{ id: '1', name: ' ok ' }, { id: '2', name: '' }, null as never] } });
    expect(parseMarketBridgePayload(raw(p)).payload?.shop.items.map(i => i.name)).toEqual(['ok']);
  });
  it('提取 next_refresh_at，缺失时为 0', () => {
    const p = makePayload({
      shop: { refresh_end_at: 1, next_refresh_at: 1798495200000, items: [{ id: '1', name: '小麦' }] } as never,
      vegetables: { refresh_end_at: 1, items: [{ id: '2', crop: '水稻', price: 14 }] } as never,
    });
    const r = parseMarketBridgePayload(raw(p));
    expect(r.payload?.shop.next_refresh_at).toBe(1798495200000);
    expect(r.payload?.vegetables.next_refresh_at).toBe(0);
  });
});

describe('shopNamesFromPayload', () => {
  it('去重且拒收超 15 字名称', () => {
    const p = makePayload({ shop: { refresh_end_at: 0, items: [
      { id: '1', name: '蓝伶恐龙睡衣' }, { id: '2', name: '蓝伶恐龙睡衣' },
      { id: '3', name: '一二三四五六七八九十一二三四五六' },
    ] } });
    const r = shopNamesFromPayload(p);
    expect(r.names).toEqual(['蓝伶恐龙睡衣']);
    expect(r.rejected).toEqual(['一二三四五六七八九十一二三四五六']);
  });
});

describe('vegetableRowsFromPayload', () => {
  it('保留合法菜价与 pct，拒收未知作物与越界价格', () => {
    const p = makePayload({ vegetables: { refresh_end_at: 0, items: [
      { id: '1', crop: '水稻', price: 14, pct: 109 },
      { id: '2', crop: '菠萝种子', price: 10 },
      { id: '3', crop: '小麦', price: 99 },
    ] } });
    const r = vegetableRowsFromPayload(p);
    expect(r.rows).toEqual([{ cropName: '水稻', price: '14', pct: 109 }]);
    expect(r.rejected).toEqual([
      { crop: '菠萝种子', reason: 'unknown_crop' },
      { crop: '小麦', reason: 'price_out_of_range' },
    ]);
  });
});

describe('mergeShopNames', () => {
  it('合并去重并计数', () => {
    const r = mergeShopNames('小麦\n番茄,辣椒', ['番茄', '土豆', '土豆']);
    expect(r.next).toBe('小麦\n番茄\n辣椒\n土豆');
    expect(r.added).toBe(1);
    expect(r.duplicates).toBe(2);
  });
  it('空文本直接承接', () => {
    expect(mergeShopNames('', ['小麦']).next).toBe('小麦');
  });
});

describe('marketBridgeExpired', () => {
  it('按 refresh_end_at 判定过期', () => {
    const p = makePayload();
    const r = marketBridgeExpired(p, 1798495200001);
    expect(r.vegetables).toBe(true);
    expect(r.shop).toBe(true);
    expect(marketBridgeExpired(p, 1).shop).toBe(false);
    expect(marketBridgeExpired(makePayload({ shop: { refresh_end_at: 0, items: [] } }), 1e15).shop).toBe(false);
  });
});
