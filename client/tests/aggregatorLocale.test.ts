import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import enUS from '@/i18n/locales/en-US';
import viVN from '@/i18n/locales/vi-VN';
import {
  catalogAttributeLabel,
  catalogTagLabel,
  expandLocalizedMarketSearch,
  marketItemName,
  matchesLocalizedText,
  resolveLocalizedMarketSearch,
  resolvePrimaryChineseSearch,
  searchLocalizedMarketCatalog,
} from '@/components/aggregator/aggregatorLocale';
import { DEFAULT_VEGETABLE_CROPS, FEATURED_FLOWER_TYPES, getChannelSiteUrl, isGametaSource } from '@/components/aggregator/aggregatorUtils';

const translator = (dict: Record<string, unknown>) => ((key: string) =>
  key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], dict) ?? key) as unknown as TFunction;

describe('community market localisation', () => {
  it('shows official localized names for market items across all 6 UI languages', () => {
    expect(marketItemName('行人信号灯', 'zh-CN')).toBe('行人信号灯');
    expect(marketItemName('行人信号灯', 'zh-TW')).toBe('行人信號燈');
    expect(marketItemName('行人信号灯', 'en-US')).toBe('Traffic Light');
    expect(marketItemName('行人信号灯', 'ja-JP')).toBe('歩行者用信号機');
    expect(marketItemName('行人信号灯', 'ko-KR')).toBe('보행자 신호등');
    expect(marketItemName('行人信号灯', 'vi-VN')).toBe('Đèn Cho Người Đi Bộ');
    expect(marketItemName('灰色西装外套', 'vi-VN')).toBe('Áo Khoác Vest Xám');
    expect(marketItemName(' 碎木 ', 'vi-VN')).toBe('Mảnh Gỗ Vỡ');
  });

  it('keeps user-typed names without an official match unchanged', () => {
    expect(marketItemName('求互赞 好友', 'vi-VN')).toBe('求互赞 好友');
    expect(marketItemName('求互赞 好友', 'en-US')).toBe('求互赞 好友');
  });

  it('replaces official names inside free text and gameta swap notes across locales, longest match first', () => {
    expect(marketItemName('热木*10', 'vi-VN')).toBe('Gỗ Lửa*10');
    expect(marketItemName('丰硕卷心菜一个', 'vi-VN')).toBe('Bắp Cải Tươi Tốt 一个');
    expect(marketItemName('灰色西装外套2件', 'vi-VN')).toBe('Áo Khoác Vest Xám2件');
    expect(marketItemName('热木*10', 'zh-CN')).toBe('热木*10');
    expect(marketItemName('丰硕玉米 ×1', 'vi-VN')).toBe('Ngô Tươi Tốt ×1');
    expect(marketItemName('奇异甜瓜 ×1', 'vi-VN')).toBe('Dưa Lưới Kỳ Dị ×1');
    expect(marketItemName('丰硕甜瓜 ×2, 丰硕百香果 ×1', 'vi-VN')).toBe('Dưa Lưới Tươi Tốt ×2, Chanh Dây Tươi Tốt ×1');
    expect(marketItemName('奇异菠萝 ×1', 'vi-VN')).toBe('Dứa Kỳ Dị ×1');
    expect(marketItemName('丰硕玉米 ×1', 'en-US')).toBe('Plump Corn ×1');
    expect(marketItemName('丰硕玉米 ×1', 'ja-JP')).toBe('大きなトウモロコシ ×1');
    expect(marketItemName('丰硕玉米 ×1', 'ko-KR')).toBe('풍성한 옥수수 ×1');
    expect(marketItemName('丰硕玉米 ×1', 'zh-TW')).toBe('豐碩玉米 ×1');
  });

  it('covers every crop and featured flower option in all non-zh-CN languages', () => {
    for (const name of [...DEFAULT_VEGETABLE_CROPS, ...FEATURED_FLOWER_TYPES]) {
      expect(marketItemName(name, 'vi-VN'), `vi:${name}`).not.toMatch(/[\u4e00-\u9fff]/);
      expect(marketItemName(name, 'en-US'), `en:${name}`).not.toMatch(/[\u4e00-\u9fff]/);
      expect(marketItemName(name, 'ko-KR'), `ko:${name}`).not.toMatch(/[\u4e00-\u9fff]/);
      // Japanese officially writes Wheat as 小麦 (same kanji as Simplified Chinese); all other crops/flowers differ.
      if (name !== '小麦') {
        expect(marketItemName(name, 'ja-JP'), `ja:${name}`).not.toBe(name);
      }
    }
    expect(marketItemName('胡萝卜', 'zh-TW')).toBe('胡蘿蔔');
    expect(marketItemName('菠萝', 'zh-TW')).toBe('鳳梨');
    expect(marketItemName('雏菊', 'zh-TW')).toBe('小雛菊');
  });

  it('translates catalog categories and qualities, passing unknown tags through', () => {
    const vi = translator(viVN), en = translator(enUS);
    expect(catalogTagLabel('家具', vi)).toBe('Nội thất');
    expect(catalogTagLabel('蓝色', vi)).toBe('Xanh lam');
    expect(catalogTagLabel('服饰', en)).toBe('Clothing');
    expect(catalogTagLabel('未知分类', en)).toBe('未知分类');
  });

  it('expands localized market queries into canonical Chinese names across EN/zh-TW/JA/KO/VI bounded to 64 chars', () => {
    const expandedVi = expandLocalizedMarketSearch('ca chua', 'vi-VN');
    expect(expandedVi.split('|')).toContain('番茄');
    expect(Array.from(expandedVi).length).toBeLessThanOrEqual(64);
    expect(expandLocalizedMarketSearch('Cúc', 'vi-VN').split('|')).toContain('雏菊');

    const expandedEn = expandLocalizedMarketSearch('tomato', 'en-US');
    expect(expandedEn.split('|')).toContain('番茄');
    expect(Array.from(expandedEn).length).toBeLessThanOrEqual(64);

    expect(expandLocalizedMarketSearch('トマト', 'ja-JP').split('|')).toContain('番茄');
    expect(expandLocalizedMarketSearch('とまと', 'ja-JP').split('|')).toContain('番茄');
    expect(expandLocalizedMarketSearch('토마토', 'ko-KR').split('|')).toContain('番茄');
    expect(expandLocalizedMarketSearch('鳳梨', 'zh-TW').split('|')).toContain('菠萝');
    expect(expandLocalizedMarketSearch('番茄', 'zh-CN')).toBe('番茄');

    // Canonical Chinese match must appear before long localized text so the 64-char bound never drops it.
    const longVi = expandLocalizedMarketSearch('Đèn Cho Người Đi Bộ', 'vi-VN');
    expect(longVi.split('|')[0]).toBe('行人信号灯');
    expect(Array.from(longVi).length).toBeLessThanOrEqual(64);

    // Mixed-accent multi-word Vietnamese queries keep strict diacritics per accented token while folding ASCII tokens.
    expect(expandLocalizedMarketSearch('go lửa', 'vi-VN').split('|')).toContain('热木');
    expect(resolvePrimaryChineseSearch('den cho người đi bộ', 'vi-VN')).toBe('行人信号灯');
    const mixedWoodChairs = expandLocalizedMarketSearch('ghe gỗ', 'vi-VN').split('|').filter(t => t !== 'ghe gỗ');
    expect(mixedWoodChairs.length).toBeGreaterThan(0);
    expect(mixedWoodChairs.every(zh => marketItemName(zh, 'vi-VN').toLowerCase().includes('gỗ'))).toBe(true);
  });

  it('preserves valid Hanzi/Kanji homographs in zh-TW and ja market dictionaries', () => {
    // Regression test: zh-TW homographs identical to zh-CN must stay indexed so searching them
    // never mis-resolves to a blueprint/create-card compound (e.g. "创想卡：向日葵躺椅").
    for (const item of ['向日葵躺椅', '向日葵茶几', '不知寒梅地板', '三月李地毯']) {
      expect(marketItemName(item, 'zh-TW')).toBe(item);
      expect(resolveLocalizedMarketSearch(item, 'zh-TW').exact).toContain(item);
      expect(resolvePrimaryChineseSearch(item, 'zh-TW')).toBe(item);
      expect(searchLocalizedMarketCatalog(item, 'zh-TW', 5)[0]).toBe(item);
    }
    expect(expandLocalizedMarketSearch('向日葵躺椅', 'zh-TW')).toBe('向日葵躺椅');

    for (const item of ['原木', '三角眉', '漂流星', '肉']) {
      expect(resolveLocalizedMarketSearch(item, 'ja-JP').exact).toContain(item);
      expect(resolvePrimaryChineseSearch(item, 'ja-JP')).toBe(item);
      expect(searchLocalizedMarketCatalog(item, 'ja-JP', 5)).toContain(item);
    }
    expect(expandLocalizedMarketSearch('原木', 'ja-JP')).toBe('原木');
  });

  it('matches localized text with Vietnamese diacritic awareness, mixed-accent tokens, and kana folding', () => {
    // Explicit Vietnamese diacritics stay strict so "ghế" never matches "Ghẹ" and "bàn" never matches "Bánh".
    expect(matchesLocalizedText('Ghế Gỗ Sồi', 'ghế', 'vi-VN')).toBe(true);
    expect(matchesLocalizedText('Ghẹ Xanh', 'ghế', 'vi-VN')).toBe(false);
    expect(matchesLocalizedText('Bàn Trà Gỗ', 'bàn', 'vi-VN')).toBe(true);
    expect(matchesLocalizedText('Bánh Quy Bơ', 'bàn', 'vi-VN')).toBe(false);
    expect(matchesLocalizedText('Gỗ Lửa', 'gỗ', 'vi-VN')).toBe(true);
    expect(matchesLocalizedText('Gói Quà', 'gỗ', 'vi-VN')).toBe(false);

    // Plain ASCII input automatically folds Vietnamese diacritics and matches multi-word tokens.
    expect(matchesLocalizedText('Cà Chua', 'ca chua', 'vi-VN')).toBe(true);
    expect(matchesLocalizedText('Gỗ Thông Sương Giá', 'go thong', 'vi-VN')).toBe(true);
    expect(matchesLocalizedText('Gỗ Thông Sương Giá', 'go suong', 'vi-VN')).toBe(true);
    expect(matchesLocalizedText('Ghế Gỗ Sồi', 'ghe gỗ', 'vi-VN')).toBe(true);
    expect(matchesLocalizedText('Ghẹ Xanh', 'ghe gỗ', 'vi-VN')).toBe(false);

    // EN / JA (Hiragana<->Katakana) / KO / zh-TW matching.
    expect(matchesLocalizedText('Plump Corn ×1', 'plump corn', 'en-US')).toBe(true);
    expect(matchesLocalizedText('トマト', 'とまと', 'ja-JP')).toBe(true);
    expect(matchesLocalizedText('大きなトウモロコシ', 'とうもろこし', 'ja-JP')).toBe(true);
    expect(matchesLocalizedText('풍성한 옥수수', '옥수수', 'ko-KR')).toBe(true);
    expect(matchesLocalizedText('行人信號燈', '信號燈', 'zh-TW')).toBe(true);
  });

  it('classifies exact localized item lookups vs broad category keywords across locales', () => {
    // Broad words have many partial matches and no single exact match -> catalog browse on Glenn's Goods.
    const broadVi = resolveLocalizedMarketSearch('ghế', 'vi-VN');
    expect(broadVi.partialCount).toBeGreaterThan(10);
    expect(resolvePrimaryChineseSearch('ghế', 'vi-VN')).toBeNull();

    const broadJaKanji = resolveLocalizedMarketSearch('帽子', 'ja-JP');
    expect(broadJaKanji.partialCount).toBeGreaterThan(5);
    expect(resolveLocalizedMarketSearch('いす', 'ja-JP').partialCount).toBeGreaterThan(5);

    // Exact unique item names resolve cleanly to canonical Simplified Chinese.
    const exactVi = resolveLocalizedMarketSearch('Đèn Cho Người Đi Bộ', 'vi-VN');
    expect(exactVi.exact).toEqual(['行人信号灯']);
    expect(exactVi.partialCount).toBe(0);
    expect(resolvePrimaryChineseSearch('Đèn Cho Người Đi Bộ', 'vi-VN')).toBe('行人信号灯');
    expect(resolvePrimaryChineseSearch('den cho nguoi di bo', 'vi-VN')).toBe('行人信号灯');
    expect(resolvePrimaryChineseSearch('Traffic Light', 'en-US')).toBe('行人信号灯');
    expect(resolvePrimaryChineseSearch('歩行者用信号機', 'ja-JP')).toBe('行人信号灯');
    expect(resolvePrimaryChineseSearch('보행자 신호등', 'ko-KR')).toBe('行人信号灯');
    expect(resolvePrimaryChineseSearch('行人信號燈', 'zh-TW')).toBe('行人信号灯');

    // Localized catalog autocomplete returns ranked canonical matches across languages with strict Vietnamese accents.
    const chairSuggestions = searchLocalizedMarketCatalog('ghế', 'vi-VN', 10);
    expect(chairSuggestions.length).toBeGreaterThan(0);
    expect(chairSuggestions.every((zh) => marketItemName(zh, 'vi-VN').toLowerCase().includes('ghế'))).toBe(true);
    expect(searchLocalizedMarketCatalog('ca chua', 'vi-VN', 5)).toContain('番茄');
    expect(searchLocalizedMarketCatalog('とまと', 'ja-JP', 5)).toContain('番茄');
    expect(searchLocalizedMarketCatalog('토마토', 'ko-KR', 5)).toContain('番茄');
  });

  it('routes publish/site links to xbgd for CN and gameta.gg for external regions', () => {
    expect(isGametaSource('cn')).toBe(false);
    expect(isGametaSource('gameta_asia')).toBe(true);
    expect(getChannelSiteUrl('vegetable_price', 'cn', 'vi-VN')).toBe('https://xbgd.sanha2333.cn/trade/vegetable-price');
    expect(getChannelSiteUrl('vegetable_price', 'gameta_asia', 'vi-VN')).toBe('https://gameta.gg/petit-planet/vi/greenmarket/');
    expect(getChannelSiteUrl('shop', 'gameta_us', 'en-US')).toBe('https://gameta.gg/petit-planet/greenmarket/');
    expect(getChannelSiteUrl('shop', 'gameta_cht', 'zh-CN')).toBe('https://gameta.gg/petit-planet/zh-hans/greenmarket/');
    expect(getChannelSiteUrl('shop', 'gameta_cht', 'zh-TW')).toBe('https://gameta.gg/petit-planet/zh-hant/greenmarket/');
    expect(getChannelSiteUrl('shop', 'gameta_asia', 'ja-JP')).toBe('https://gameta.gg/petit-planet/ja/greenmarket/');
    expect(getChannelSiteUrl('shop', 'gameta_asia', 'ko-KR')).toBe('https://gameta.gg/petit-planet/ko/greenmarket/');
  });

  it('translates shop filter subcategories, colors, materials, and styles while passing unknown values through', () => {
    const vi = translator(viVN), en = translator(enUS);
    expect(catalogAttributeLabel('categories', '服饰', en)).toBe('Clothing');
    expect(catalogAttributeLabel('subcategories', '户外布设', en)).toBe('Outdoor');
    expect(catalogAttributeLabel('subcategories', '饰品', vi)).toBe('Phụ kiện');
    expect(catalogAttributeLabel('colors', '粉色', en)).toBe('Pink');
    expect(catalogAttributeLabel('materials', '木制', en)).toBe('Wood');
    expect(catalogAttributeLabel('styles', '浪漫', en)).toBe('Romantic');
    expect(catalogAttributeLabel('itemTypes', '头饰', en)).toBe('头饰');
    expect(catalogAttributeLabel('styles', '未知风格', vi)).toBe('未知风格');
  });
});
