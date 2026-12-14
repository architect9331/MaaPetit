import type { TFunction } from 'i18next';
import marketNames from '@/data/aggregatorViNames.json';
import { isVietnameseLanguage, vietnameseName, VI_FLOWER_FAMILY_NAMES } from '@/utils/handbook';

/**
 * Display-only localisation for community market data. Upstream listings are published in
 * Chinese; search, filters and mutations must keep using the original values.
 */
const MARKET_VI_NAMES: Record<string, string> = marketNames.names;

// Market shorthand that names a crop or flower family rather than a specific item.
const VI_ALIASES: Record<string, string | undefined> = {
  水稻: vietnameseName('稻米'),
  雏菊: VI_FLOWER_FAMILY_NAMES.daisy,
};

const CATALOG_CATEGORY_KEYS: Record<string, string> = {
  家具: 'furniture',
  服饰: 'clothing',
  杂货: 'sundries',
  种子: 'seeds',
  材料: 'materials',
  菜品: 'dishes',
  食物: 'food',
  图纸: 'blueprints',
  围栏: 'fences',
};

const CATALOG_QUALITY_KEYS: Record<string, string> = {
  白色: 'white',
  绿色: 'green',
  蓝色: 'blue',
  紫色: 'purple',
  金色: 'gold',
  橙色: 'orange',
  红色: 'red',
};

/** Official Vietnamese name for a Chinese market item name, or the original text. */
export function marketItemName(name: string, language: string): string {
  if (!isVietnameseLanguage(language)) return name;
  const key = name.trim();
  return MARKET_VI_NAMES[key] || vietnameseName(key) || VI_ALIASES[key] || name;
}

/** Translates the shop catalog's category / quality tags; unknown tags are shown as published. */
export function catalogTagLabel(tag: string, t: TFunction): string {
  const category = CATALOG_CATEGORY_KEYS[tag];
  if (category) return t(`aggregator.catalogCategory.${category}`);
  const quality = CATALOG_QUALITY_KEYS[tag];
  if (quality) return t(`aggregator.catalogQuality.${quality}`);
  return tag;
}
