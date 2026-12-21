import { describe, expect, it } from 'vitest';
import { WINTER_SNOW_END, WINTER_SNOW_START, isWinterSnowSeason } from '@/utils/winterSnow';

describe('winter snowfall season', () => {
  it('is active from the release day through early February', () => {
    expect(isWinterSnowSeason(WINTER_SNOW_START)).toBe(true);
    expect(isWinterSnowSeason(WINTER_SNOW_END - 1)).toBe(true);
    expect(isWinterSnowSeason(WINTER_SNOW_END)).toBe(false);
  });

  it('is inactive before the release window', () => {
    expect(isWinterSnowSeason(WINTER_SNOW_START - 1)).toBe(false);
  });
});
