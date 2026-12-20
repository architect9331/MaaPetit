import { describe, expect, it } from 'vitest';

import type { CuisineInventory } from '@/services/cuisineRecordService';
import { knownTotal, mayBe, possibleTotal, stockLevels } from '@/utils/cuisineInventory';

const inventory = (extra: Partial<CuisineInventory> = {}): CuisineInventory => ({
  items: { 41002: [1, 0, 2], 30001: [4] },
  source: 'scan',
  updated_at: '2026-12-18T08:00:00Z',
  ...extra,
});

describe('cuisine inventory states', () => {
  it('reads an old record as complete with nothing unread', () => {
    const old = inventory();
    expect(knownTotal(old, '41002')).toBe(3);
    expect(possibleTotal(old, '41002')).toBe(3);
    expect(possibleTotal(old, '99999')).toBe(0);
    expect(stockLevels(old).get('41002')).toEqual({ counts: [1, 0, 2], carried: [0, 0, 0], unknown: [false, false, false], unknownStars: false });
  });

  it('lets an unread stack be only what its quality or name allows', () => {
    expect(mayBe({ rank: 0, stars: 1, count: 2 }, '41002')).toBe(true); // 草鱼 is white
    expect(mayBe({ rank: 1, stars: 1, count: 2 }, '41002')).toBe(false);
    expect(mayBe({ rank: null, stars: 0, count: null }, '41002')).toBe(true);
    expect(mayBe({ rank: 0, stars: 0, count: null, material: '30001' }, '41002')).toBe(false);
    const unread = inventory({ unresolved: [{ rank: 0, stars: 1, count: 2 }, { rank: 0, stars: 3, count: null, material: '30001' }] });
    expect(possibleTotal(unread, '41002')).toBe(5);
    expect(possibleTotal(unread, '30001')).toBe(Infinity);
    expect(knownTotal(unread, '30001')).toBe(4);
  });

  it('shows the levels a partial scan did not see with their old counts, and unread levels as unknown', () => {
    const partial = inventory({
      coverage: 'partial',
      carried: { 41002: [0, 5, 0], 41006: [7] },
      carried_at: '2026-12-01T08:00:00Z',
      unresolved: [{ rank: 0, stars: 2, count: null, material: '41003' }, { rank: 0, stars: 0, count: 1, material: '41002' }],
    });
    const levels = stockLevels(partial);
    expect(levels.get('41002')).toEqual({ counts: [1, 0, 2], carried: [0, 5, 0], unknown: [false, false, false], unknownStars: true });
    expect(levels.get('41006')).toMatchObject({ counts: [0], carried: [7] });
    expect(levels.get('41003')).toMatchObject({ counts: [0, 0, 0], unknown: [false, true, false] });
    expect(possibleTotal(partial, '99999')).toBe(Infinity);
    // Carried counts belong to a partial scan only.
    expect(stockLevels(inventory({ carried: { 41006: [7] } })).has('41006')).toBe(false);
  });
});

describe('a material seen only without its stars', () => {
  it('gets its three star levels', () => {
    const levels = stockLevels({
      items: {},
      source: 'scan',
      updated_at: null,
      unresolved: [{ rank: 0, stars: 0, count: null, material: '41001' }],
    } as never);
    expect(levels.get('41001')).toEqual({ counts: [0, 0, 0], carried: [0, 0, 0], unknown: [false, false, false], unknownStars: true });
  });
});
