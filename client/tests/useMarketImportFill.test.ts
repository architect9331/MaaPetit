import { describe, expect, it } from 'vitest';
import { planVegetableFill, type KeyedVegetableRow } from '@/components/aggregator/useMarketImportFill';
import type { AggregatorIdentity } from '@/market/contract';

const starter: AggregatorIdentity = { starCode: 'AB12CD34', authorName: '示例昵称', authorUid: '100000001' };
const row = (over: Partial<KeyedVegetableRow> = {}): KeyedVegetableRow => ({
  rowId: 'r1', starCode: starter.starCode, authorName: starter.authorName, gameUid: starter.authorUid,
  cropName: '小麦', price: '', note: '', ...over,
});
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ cropName: '水稻', price: String(6 + (i % 19)) }));

describe('planVegetableFill', () => {
  it('未编辑初始行被替换', () => {
    const p = planVegetableFill([row()], rows(3), starter);
    expect(p.base).toEqual([]);
    expect(p.added).toBe(3);
    expect(p.dropped).toBe(0);
    expect(p.filled).toHaveLength(3);
  });
  it('单行已编辑（备注/作物/价格任一）→ 保留并追加', () => {
    for (const edited of [row({ note: 'x' }), row({ cropName: '茄子' }), row({ price: '12' }), row({ starCode: 'ZZZZ1111' })]) {
      const p = planVegetableFill([edited], rows(2), starter);
      expect(p.base).toHaveLength(1);
      expect(p.base[0]).toBe(edited);
      expect(p.added).toBe(2);
    }
  });
  it('49 行 + 3 → added=1、dropped=2', () => {
    const many = Array.from({ length: 49 }, (_, i) => row({ rowId: `r${i}`, price: '10' }));
    const p = planVegetableFill(many, rows(3), starter);
    expect(p.added).toBe(1);
    expect(p.dropped).toBe(2);
    expect(p.filled).toHaveLength(1);
  });
  it('50 行 + 3 → added=0、dropped=3（调用方仅发 capacityFull）', () => {
    const full = Array.from({ length: 50 }, (_, i) => row({ rowId: `r${i}`, price: '10' }));
    const p = planVegetableFill(full, rows(3), starter);
    expect(p.added).toBe(0);
    expect(p.dropped).toBe(3);
    expect(p.filled).toEqual([]);
    expect(p.base).toHaveLength(50);
  });
});
