import { describe, expect, it } from 'vitest';
import { evaluateCropMarketPlan } from '@/catalog/cropMarket';
import { CROP_CATALOG } from '@/catalog/cropPlantingData';

describe('market allocation', () => {
  const offer = { crop: CROP_CATALOG[0], isCurrentPeriod: true, ownPricePct: 110, friendPricePct: 240 };

  it('does not recommend selling zero crops at a high price', () => {
    const empty = evaluateCropMarketPlan({ ...offer, quantity: 0, dailyUsedSoFar: 0 });
    expect(empty.totalRevenue).toBe(0);
    expect(empty.adviceTone).toBe('info');
    const locales = ['zh-CN', 'zh-TW', 'ja-JP', 'en-US', 'vi-VN', 'ko-KR'];
    for (const locale of locales) {
      const advice = empty.adviceLocalized(locale);
      expect(advice.length).toBeGreaterThan(0);
      expect(advice).not.toContain('240%');
    }
    expect(new Set(locales.map(empty.adviceLocalized)).size).toBe(locales.length);
  });

  it('allocates the last daily slot to the better price, then stops', () => {
    const plan = (dailyUsedSoFar: number) => evaluateCropMarketPlan({ ...offer, quantity: 12, dailyUsedSoFar });
    expect(plan(199)).toMatchObject({ sellFriendCount: 1, sellOwnCount: 0, remainingCount: 11 });
    expect(plan(200)).toMatchObject({ sellFriendCount: 0, remainingCount: 12, adviceTone: 'warning' });
  });
});
