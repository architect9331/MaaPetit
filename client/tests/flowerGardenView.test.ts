import { describe, expect, it } from 'vitest';
import { columnLabel, gardenHistogram, heatColor } from '@/features/flowers/flowerGardenView';

describe('flower garden presentation', () => {
  it('labels columns independently of the grass margin', () => {
    expect([0, 12, 25, 26, 51, 52].map(columnLabel)).toEqual(['A', 'M', 'Z', 'AA', 'AZ', 'BA']);
  });

  it('counts only planted cells, including zero checks, without adding byproducts', () => {
    const results = [4, 5, 0, 0, 4].map(targetJudgments => ({ targetJudgments, byproductJudgments: 2 }));
    expect(gardenHistogram([{}, {}, null, {}, {}], [false, true, false, false, false], results))
      .toEqual([{ checks: 0, count: 1 }, { checks: 4, count: 2 }]);
    expect(gardenHistogram([], [], [])).toEqual([]);
  });

  it('keeps zero and max heat stable for empty, small and large gardens', () => {
    expect(heatColor(0, 0).background).toBe('#fff0c3');
    expect(heatColor(0, 6)).toEqual(heatColor(0, 0));
    expect(heatColor(2, 2)).toEqual(heatColor(12, 12));
    expect(heatColor(1, 2)).not.toEqual(heatColor(2, 2));
  });
});
