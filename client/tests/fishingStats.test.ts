import { describe, expect, it } from 'vitest';
import { calcCatchesPerHour, calculateCatchRatePct } from '@/utils/fishingStats';
import rates from './fishingRates.json';

it.each(rates)('rounds %s catches in %s seconds to %s tenths per hour', (count, seconds, tenths) => {
  expect(calcCatchesPerHour(count!, seconds ?? NaN)).toBe(tenths! / 10);
});

describe('calculateCatchRatePct', () => {
  it('caps fish totals that exceed tracked casts at 100 percent', () => {
    expect(calculateCatchRatePct(838, 772)).toBe(100);
  });

  it('preserves ordinary rates and requested precision', () => {
    expect(calculateCatchRatePct(1, 4)).toBe(25);
    expect(calculateCatchRatePct(1, 3, 1)).toBe(33.3);
  });

  it('returns zero when there are no tracked casts', () => {
    expect(calculateCatchRatePct(5, 0)).toBe(0);
  });
});
