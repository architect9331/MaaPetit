import { describe, expect, it } from 'vitest';
import data from '@/features/flower-dye/flowerHairDye.json';
import { flowerDetails, flowerTargets } from '@/catalog/handbookFlowers';
import {
  DYE_COLORS, dyeFlowers, getDyeCost, getDyeRecipesByTarget, getDyeResultsByFlowers,
  getFlowerDyeColors, getFlowersByDyeColor, DYE_SHADES, getDyeResult,
} from '@/features/flower-dye/dyeLookup';

describe('flower hair dye', () => {
  it('covers the whole catalog with one or two distinct dye colors and a known price', () => {
    const ids = Object.values(flowerDetails).map(f => f.sourceId).sort();
    expect(Object.keys(data.flowers).sort()).toEqual(ids);
    expect([...flowerTargets.keys()].sort()).toEqual(ids);
    expect(dyeFlowers).toHaveLength(93);
    expect(dyeFlowers.filter(f => f.colors.length === 2)).toHaveLength(22);
    for (const { colors } of dyeFlowers) {
      expect([1, 2]).toContain(colors.length);
      expect(new Set(colors).size).toBe(colors.length);
      for (const color of colors) expect(DYE_COLORS).toContain(color);
    }
    expect(DYE_COLORS.map(color => getFlowersByDyeColor(color).length)).toEqual([23, 14, 16, 15, 10, 6, 3, 18, 6, 4]);
  });

  it('lists single-color flowers first in the original color group and retains catalog quality', () => {
    const qualities = new Map(Object.values(flowerDetails).map(f => [f.sourceId, f.quality]));
    for (const color of DYE_COLORS) {
      const flowers = getFlowersByDyeColor(color, 'singleFirst');
      const counts = flowers.map(f => f.colors.length);
      expect(counts).toEqual([...counts].sort());
      for (const flower of flowers) expect(flower.quality).toBe(qualities.get(flower.sourceId));
    }
  });

  it('has exactly one recipe for every distinct, unordered pair', () => {
    const pairs = DYE_COLORS.flatMap((a, i) => DYE_COLORS.slice(i + 1).map(b => [a, b].sort()));
    expect(data.recipes.map(({ a, b }) => [a, b].sort()).sort()).toEqual(pairs.sort());
    for (const { result } of data.recipes) expect(DYE_COLORS).toContain(result);
    expect(getDyeRecipesByTarget('blue').map(({ a, b }) => [a, b])).toEqual([
      ['white', 'cyan'], ['purple', 'cyan'], ['cyan', 'green'], ['cyan', 'black'],
    ]);
  });

  it('mirrors all recipes on the chart and keeps the diagonal empty', () => {
    for (const color of DYE_COLORS) {
      expect(getDyeResult(color, color)).toBeUndefined();
      for (const { a, b } of getDyeRecipesByTarget(color)) {
        expect(getDyeResult(a, b)).toBe(color);
        expect(getDyeResult(b, a)).toBe(color);
      }
    }
  });

  it('has six distinct reference shades for every hair color', () => {
    for (const color of DYE_COLORS) {
      const shades = DYE_SHADES[color];
      expect(shades).toHaveLength(6);
      expect(new Set(shades).size).toBe(6);
      for (const hex of shades) expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('uses per-flower prices and sorts candidates by consumption', () => {
    expect([2, 12, 48, 240, 0].map(getDyeCost)).toEqual([30, 3, 2, 1, undefined]);
    for (const color of DYE_COLORS) {
      const costs = getFlowersByDyeColor(color).map(flower => flower.cost);
      expect(costs).toEqual([...costs].sort((a, b) => a - b));
    }
    expect(getFlowersByDyeColor('white')).toContainEqual(expect.objectContaining({ sourceId: 'amaryllis-qingxia', cost: 2 }));
    expect(getFlowersByDyeColor('cyan')).toContainEqual(expect.objectContaining({ sourceId: 'lily-qing', cost: 30 }));
  });

  it('uses the dye mapping even when the name suggests a different color', () => {
    expect(getFlowerDyeColors('stock-fen')).toEqual(['purple']);
    expect(getDyeResultsByFlowers('stock-fen', 'lily-qing')).toEqual([{ a: 'purple', b: 'cyan', result: 'blue' }]);
    expect(getDyeResultsByFlowers('stock-fen', 'lily-zixia')).toEqual([]);
    expect(getDyeResultsByFlowers('unknown')).toEqual([]);
  });

  it('keeps all valid two-color combinations without counting a pair twice', () => {
    expect(getFlowerDyeColors('amaryllis-qingxia')).toEqual(['white', 'green']);
    expect(getDyeResultsByFlowers('amaryllis-qingxia')).toHaveLength(17);
    const both = getDyeResultsByFlowers('amaryllis-qingxia', 'lily-heirong');
    expect(both).toHaveLength(4);
    expect(both).toEqual(getDyeResultsByFlowers('lily-heirong', 'amaryllis-qingxia'));
    expect(getDyeResultsByFlowers('lily-heirong', 'rose-heirong')).toHaveLength(1);
  });
});
