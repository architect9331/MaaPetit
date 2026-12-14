import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import enUS from '@/i18n/locales/en-US';
import viVN from '@/i18n/locales/vi-VN';
import { catalogTagLabel, marketItemName } from '@/components/aggregator/aggregatorLocale';
import { DEFAULT_VEGETABLE_CROPS, FEATURED_FLOWER_TYPES } from '@/components/aggregator/aggregatorUtils';

const translator = (dict: Record<string, unknown>) => ((key: string) =>
  key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], dict) ?? key) as unknown as TFunction;

describe('community market localisation', () => {
  it('shows official Vietnamese names for market items only in the Vietnamese UI', () => {
    expect(marketItemName('行人信号灯', 'vi-VN')).toBe('Đèn Cho Người Đi Bộ');
    expect(marketItemName('灰色西装外套', 'vi-VN')).toBe('Áo Khoác Vest Xám');
    expect(marketItemName(' 碎木 ', 'vi-VN')).toBe('Mảnh Gỗ Vỡ');
    expect(marketItemName('行人信号灯', 'zh-CN')).toBe('行人信号灯');
    expect(marketItemName('行人信号灯', 'en-US')).toBe('行人信号灯');
  });

  it('keeps user-typed names without an official match unchanged', () => {
    expect(marketItemName('求互赞 好友', 'vi-VN')).toBe('求互赞 好友');
  });

  it('covers every crop and featured flower option', () => {
    for (const name of [...DEFAULT_VEGETABLE_CROPS, ...FEATURED_FLOWER_TYPES]) {
      expect(marketItemName(name, 'vi-VN'), name).not.toMatch(/[一-鿿]/);
    }
  });

  it('translates catalog categories and qualities, passing unknown tags through', () => {
    const vi = translator(viVN), en = translator(enUS);
    expect(catalogTagLabel('家具', vi)).toBe('Nội thất');
    expect(catalogTagLabel('蓝色', vi)).toBe('Xanh lam');
    expect(catalogTagLabel('服饰', en)).toBe('Clothing');
    expect(catalogTagLabel('未知分类', en)).toBe('未知分类');
  });
});
