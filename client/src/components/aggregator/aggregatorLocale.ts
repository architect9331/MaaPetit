import type { TFunction } from 'i18next';
import enMarketNames from '@/data/aggregator/locales/en.json';
import jaMarketNames from '@/data/aggregator/locales/ja.json';
import koMarketNames from '@/data/aggregator/locales/ko.json';
import zhTwMarketNames from '@/data/aggregator/locales/zh-TW.json';
import viMarketNames from '@/data/aggregatorViNames.json';
import { uiLanguage } from '@/i18n';
import {
  getHandbookPackNames,
  localizedFlowerFamilyName,
  resolveHandbookPackLocale,
  type HandbookPackLocale,
} from '@/utils/handbook';
import type { ShopFilterGroupKey } from './aggregatorShopFilters';

/**
 * Display-only localisation for community market data across all 6 supported UI languages.
 * Upstream listings are published in Simplified Chinese; search, filters and mutations keep
 * using the canonical values.
 */
const MARKET_LOCALE_NAMES: Readonly<Record<HandbookPackLocale, Readonly<Record<string, string>>>> = {
  en: enMarketNames.names,
  'zh-TW': zhTwMarketNames.names,
  ja: jaMarketNames.names,
  ko: koMarketNames.names,
  vi: viMarketNames.names,
};

function localeAliases(locale: HandbookPackLocale): Record<string, string | undefined> {
  const handbook = getHandbookPackNames(locale);
  const langTag = locale === 'zh-TW' ? 'zh-TW' : locale;
  return {
    水稻: handbook['稻米'],
    雏菊: localizedFlowerFamilyName('daisy', langTag),
  };
}

const ALIASES_BY_LOCALE: Readonly<Record<HandbookPackLocale, Readonly<Record<string, string | undefined>>>> = {
  en: localeAliases('en'),
  'zh-TW': localeAliases('zh-TW'),
  ja: localeAliases('ja'),
  ko: localeAliases('ko'),
  vi: localeAliases('vi'),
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

const CATALOG_SUBCATEGORY_KEYS: Record<string, string> = {
  起居: 'living',
  基础家具: 'basicFurniture',
  功能家具: 'functional',
  硬装: 'interior',
  户外布设: 'outdoor',
  装饰物: 'decor',
  绿植: 'plants',
  其他: 'other',
  上装: 'tops',
  下装: 'bottoms',
  连体装: 'onePiece',
  鞋子: 'shoes',
  袜子: 'socks',
  饰品: 'accessories',
  头部饰品: 'headAccessories',
};

const CATALOG_COLOR_KEYS: Record<string, string> = {
  白色: 'white',
  黑色: 'black',
  灰色: 'gray',
  棕色: 'brown',
  红色: 'red',
  粉色: 'pink',
  橙色: 'orange',
  黄色: 'yellow',
  绿色: 'green',
  青色: 'cyan',
  蓝色: 'blue',
  紫色: 'purple',
  金色: 'gold',
  银色: 'silver',
  彩色: 'multicolor',
};

const CATALOG_MATERIAL_KEYS: Record<string, string> = {
  木制: 'wood',
  布艺: 'fabric',
  金属: 'metal',
  石制: 'stone',
  陶瓷: 'ceramic',
  玻璃: 'glass',
  纸制: 'paper',
  藤草: 'rattan',
  塑料: 'plastic',
  毛绒: 'plush',
  毛线: 'yarn',
  皮革: 'leather',
  牛仔布: 'denim',
  橡胶: 'rubber',
};

const CATALOG_STYLE_KEYS: Record<string, string> = {
  青春: 'youthful',
  浪漫: 'romantic',
  运动: 'sporty',
  趣味: 'playful',
  帅气: 'cool',
  职业: 'professional',
  古典: 'classic',
  艺术: 'artistic',
};

function exactLocalized(key: string, locale: HandbookPackLocale): string | undefined {
  return (
    MARKET_LOCALE_NAMES[locale][key]
    || getHandbookPackNames(locale)[key]
    || ALIASES_BY_LOCALE[locale][key]
  );
}

// Known names grouped by first character per locale, longest first, for in-text replacement.
const byFirstCharByLocale = new Map<HandbookPackLocale, Map<string, string[]>>();
function knownNamesFrom(character: string, locale: HandbookPackLocale): string[] {
  let byFirstChar = byFirstCharByLocale.get(locale);
  if (!byFirstChar) {
    byFirstChar = new Map();
    const names = new Set([
      ...Object.keys(MARKET_LOCALE_NAMES[locale]),
      ...Object.keys(getHandbookPackNames(locale)),
      ...Object.keys(ALIASES_BY_LOCALE[locale]),
    ]);
    for (const name of names) {
      if ([...name].length < 2 || !exactLocalized(name, locale)) continue;
      const first = [...name][0];
      byFirstChar.set(first, [...(byFirstChar.get(first) ?? []), name]);
    }
    for (const list of byFirstChar.values()) list.sort((a, b) => b.length - a.length);
    byFirstCharByLocale.set(locale, byFirstChar);
  }
  return byFirstChar.get(character) ?? [];
}

const CJK = /[\u3400-\u9fff]/;
const LATIN_DIACRITIC_RE = /[\u00C0-\u024F\u1E00-\u1EFF]/;
const cache = new Map<string, string>();

/**
 * Replaces official item names inside free text (e.g. "热木*10", "丰硕玉米 ×1", "丰硕卷心菜一个"),
 * longest match first, keeping the rest of what the user typed.
 */
function replaceKnownNames(text: string, locale: HandbookPackLocale): string {
  const cacheKey = `${locale}\0${text}`;
  const cached = cache.get(cacheKey);
  if (cached !== undefined) return cached;
  const padAroundCjk = locale === 'vi' || locale === 'en' || locale === 'ko';
  let out = '', i = 0, replaced = false;
  while (i < text.length) {
    const match = knownNamesFrom(text[i], locale).find(name => text.startsWith(name, i));
    if (!match) { out += text[i++]; continue; }
    const localized = exactLocalized(match, locale)!;
    const before = padAroundCjk && out.length && CJK.test(out[out.length - 1]) ? ' ' : '';
    const after = padAroundCjk && i + match.length < text.length && CJK.test(text[i + match.length]) ? ' ' : '';
    out += before + localized + after;
    i += match.length;
    replaced = true;
  }
  const result = replaced ? out : text;
  if (cache.size > 4000) cache.clear();
  cache.set(cacheKey, result);
  return result;
}

function resolveMarketLocale(language: string): HandbookPackLocale | null {
  return resolveHandbookPackLocale(uiLanguage(language));
}

/** Official localized name for a Chinese market item name; free text gets known names replaced inline. */
export function marketItemName(name: string, language: string): string {
  const locale = resolveMarketLocale(language);
  if (!locale) return name;
  const key = name.trim();
  return exactLocalized(key, locale) || replaceKnownNames(name, locale);
}

/** Translates the shop catalog's category / quality tags; unknown tags are shown as published. */
export function catalogTagLabel(tag: string, t: TFunction): string {
  const category = CATALOG_CATEGORY_KEYS[tag];
  if (category) return t(`aggregator.catalogCategory.${category}`);
  const quality = CATALOG_QUALITY_KEYS[tag];
  if (quality) return t(`aggregator.catalogQuality.${quality}`);
  return tag;
}

function normalizeExactText(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function normalizeSearchToken(value: string, locale: HandbookPackLocale | null): string {
  if (locale === 'ja') {
    // Fold katakana (U+30A1..U+30F6) to hiragana (U+3041..U+3096) so either kana script matches.
    return value
      .normalize('NFKC')
      .replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60))
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function queryHasLatinDiacritics(query: string): boolean {
  return LATIN_DIACRITIC_RE.test(query.normalize('NFC'));
}

function matchesAllTokens(
  exactText: string,
  foldedText: string,
  exactTokens: readonly string[],
  locale: HandbookPackLocale | null,
): boolean {
  return exactTokens.every(token => {
    if (locale !== 'ja' && queryHasLatinDiacritics(token)) {
      return exactText.includes(token);
    }
    const foldedToken = normalizeSearchToken(token, locale);
    return Boolean(foldedToken) && foldedText.includes(foldedToken);
  });
}

/**
 * Locale-aware client-side text matcher for Community Market search across all 6 languages:
 * - Preserves Vietnamese/Latin diacritics when the user explicitly types accented characters
 *   (so "ghế" matches chairs, not "Ghẹ", and "bàn" matches tables, not "Bánh").
 * - Automatically folds diacritics when the user types plain ASCII (so "ca chua" matches "Cà Chua"
 *   and "go thong" matches "Gỗ Thông Sương Giá").
 * - Folds Japanese Hiragana/Katakana so "とまと" matches "トマト".
 * - Supports multi-word token matching (all whitespace-separated terms must match).
 */
export function matchesLocalizedText(text: string | undefined | null, query: string, language: string): boolean {
  if (!text) return false;
  const trimmed = query.trim();
  if (!trimmed) return true;
  const locale = resolveMarketLocale(language);
  const exactText = normalizeExactText(text);
  const exactQuery = normalizeExactText(trimmed);
  if (exactText.includes(exactQuery)) return true;

  const foldedText = normalizeSearchToken(text, locale);
  const foldedQuery = normalizeSearchToken(trimmed, locale);
  if (!foldedQuery) return false;

  const exactTokens = exactQuery.split(' ').filter(Boolean);
  if (exactTokens.length === 0) return false;
  if (exactTokens.length === 1) {
    if (locale !== 'ja' && queryHasLatinDiacritics(exactTokens[0])) {
      return false;
    }
    return foldedText.includes(foldedQuery);
  }

  return matchesAllTokens(exactText, foldedText, exactTokens, locale);
}

type SearchEntry = { zh: string; lower: string; norm: string };
const searchIndexByLocale = new Map<HandbookPackLocale, SearchEntry[]>();
function getLocaleSearchIndex(locale: HandbookPackLocale): SearchEntry[] {
  let index = searchIndexByLocale.get(locale);
  if (!index) {
    const entries: SearchEntry[] = [];
    const seen = new Set<string>();
    const addTable = (table: Readonly<Record<string, string | undefined>>) => {
      for (const [zh, localized] of Object.entries(table)) {
        if (!localized || seen.has(zh)) continue;
        const lower = normalizeExactText(localized);
        const norm = normalizeSearchToken(localized, locale);
        if (!norm) continue;
        seen.add(zh);
        entries.push({ zh, lower, norm });
      }
    };
    addTable(ALIASES_BY_LOCALE[locale]);
    addTable(getHandbookPackNames(locale));
    addTable(MARKET_LOCALE_NAMES[locale]);
    // Prefer shorter/base names first within the same match tier so e.g. "Gỗ Lửa" ranks ahead of long compounds.
    entries.sort((a, b) => a.lower.length - b.lower.length || a.zh.length - b.zh.length);
    index = entries;
    searchIndexByLocale.set(locale, index);
  }
  return index;
}

export interface LocalizedSearchResolution {
  exact: string[];
  partialCount: number;
  uniquePartial: string | null;
}

/**
 * Classifies a localized market search query against the active locale dictionary.
 * Used to distinguish an unambiguous exact item lookup (e.g. "Đèn Cho Người Đi Bộ", "Traffic Light")
 * from a broad category search (e.g. "ghế", "áo", "bàn", "chair") on Glenn's Goods.
 */
export function resolveLocalizedMarketSearch(query: string, language: string): LocalizedSearchResolution {
  const trimmed = query.trim();
  const locale = resolveMarketLocale(language);
  if (!trimmed || !locale) return { exact: [], partialCount: 0, uniquePartial: null };
  const exactQuery = normalizeExactText(trimmed);
  const foldedQuery = normalizeSearchToken(trimmed, locale);
  if (!foldedQuery) return { exact: [], partialCount: 0, uniquePartial: null };
  const strictDiacritics = locale !== 'ja' && queryHasLatinDiacritics(trimmed);
  const exactTokens = exactQuery.split(' ').filter(Boolean);

  const exact: string[] = [];
  let partialCount = 0;
  let firstPartial: string | null = null;
  for (const entry of getLocaleSearchIndex(locale)) {
    if (entry.lower === exactQuery || (!strictDiacritics && entry.norm === foldedQuery)) {
      exact.push(entry.zh);
    } else if (
      entry.lower.includes(exactQuery)
      || (!strictDiacritics && entry.norm.includes(foldedQuery))
      || (exactTokens.length > 1 && matchesAllTokens(entry.lower, entry.norm, exactTokens, locale))
    ) {
      if (partialCount === 0) firstPartial = entry.zh;
      partialCount += 1;
    }
  }
  return { exact, partialCount, uniquePartial: partialCount === 1 ? firstPartial : null };
}

/**
 * Returns the best single canonical Simplified Chinese item name when a non-zh-CN user searches
 * by an exact or uniquely identifying localized item name (for single-term backends like the CN aggregator).
 */
export function resolvePrimaryChineseSearch(query: string, language: string): string | null {
  const { exact, uniquePartial } = resolveLocalizedMarketSearch(query, language);
  return exact[0] ?? uniquePartial ?? null;
}

/**
 * Searches the active non-zh-CN market dictionary for autocomplete suggestions using
 * Vietnamese diacritic awareness, multi-word token matching, and Japanese kana folding.
 * Returns canonical Simplified Chinese item names ranked exact -> prefix -> substring -> tokens.
 */
export function searchLocalizedMarketCatalog(
  query: string,
  language: string,
  limit = 10,
): string[] {
  const trimmed = query.trim();
  const locale = resolveMarketLocale(language);
  if (!trimmed || !locale || limit <= 0) return [];
  const exactQuery = normalizeExactText(trimmed);
  const foldedQuery = normalizeSearchToken(trimmed, locale);
  if (!foldedQuery) return [];
  const strictDiacritics = locale !== 'ja' && queryHasLatinDiacritics(trimmed);
  const exactTokens = exactQuery.split(' ').filter(Boolean);

  const tiers: string[][] = [[], [], [], [], [], [], []];
  for (const entry of getLocaleSearchIndex(locale)) {
    if (entry.lower === exactQuery) {
      tiers[0].push(entry.zh);
    } else if (!strictDiacritics && entry.norm === foldedQuery) {
      tiers[1].push(entry.zh);
    } else if (entry.lower.startsWith(exactQuery)) {
      if (tiers[2].length < limit) tiers[2].push(entry.zh);
    } else if (!strictDiacritics && entry.norm.startsWith(foldedQuery)) {
      if (tiers[3].length < limit) tiers[3].push(entry.zh);
    } else if (entry.lower.includes(exactQuery)) {
      if (tiers[4].length < limit) tiers[4].push(entry.zh);
    } else if (!strictDiacritics && entry.norm.includes(foldedQuery)) {
      if (tiers[5].length < limit) tiers[5].push(entry.zh);
    } else if (
      exactTokens.length > 1
      && tiers[6].length < limit
      && matchesAllTokens(entry.lower, entry.norm, exactTokens, locale)
    ) {
      tiers[6].push(entry.zh);
    }
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const tier of tiers) {
    for (const zh of tier) {
      if (seen.has(zh)) continue;
      seen.add(zh);
      out.push(zh);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/**
 * Expands a localized market search term (EN / zh-TW / JA / KO / VI) into matching canonical
 * Simplified Chinese item names joined with `|` (bounded to 64 chars) so the gameta backend
 * can match queries in any supported UI language.
 */
export function expandLocalizedMarketSearch(query: string, language: string): string {
  const trimmed = query.trim();
  const locale = resolveMarketLocale(language);
  if (!trimmed || !locale) return trimmed;
  const exactQuery = normalizeExactText(trimmed);
  const foldedQuery = normalizeSearchToken(trimmed, locale);
  if (!foldedQuery) return trimmed;
  const strictDiacritics = locale !== 'ja' && queryHasLatinDiacritics(trimmed);
  const exactTokens = exactQuery.split(' ').filter(Boolean);

  const tiers: string[][] = [[], [], [], [], [], [], []];
  for (const entry of getLocaleSearchIndex(locale)) {
    if (entry.lower === exactQuery) {
      tiers[0].push(entry.zh);
    } else if (!strictDiacritics && entry.norm === foldedQuery) {
      tiers[1].push(entry.zh);
    } else if (entry.lower.startsWith(exactQuery)) {
      if (tiers[2].length < 8) tiers[2].push(entry.zh);
    } else if (!strictDiacritics && entry.norm.startsWith(foldedQuery)) {
      if (tiers[3].length < 8) tiers[3].push(entry.zh);
    } else if (entry.lower.includes(exactQuery)) {
      if (tiers[4].length < 8) tiers[4].push(entry.zh);
    } else if (!strictDiacritics && entry.norm.includes(foldedQuery)) {
      if (tiers[5].length < 8) tiers[5].push(entry.zh);
    } else if (
      exactTokens.length > 1
      && tiers[6].length < 8
      && matchesAllTokens(entry.lower, entry.norm, exactTokens, locale)
    ) {
      tiers[6].push(entry.zh);
    }
  }

  const exactMatches = [...tiers[0], ...tiers[1]];
  const matches = exactMatches.length > 0 ? exactMatches.slice(0, 6) : tiers.flat().slice(0, 8);
  if (matches.length === 0) return trimmed;

  // Put canonical Chinese matches first so long localized names (e.g. 30+ char Vietnamese furniture)
  // are never truncated away by the 64-character backend search bound.
  const included = new Set<string>();
  let combined = '';
  for (const zh of matches) {
    const next = combined ? `${combined}|${zh}` : zh;
    if (Array.from(next).length > 64) break;
    combined = next;
    included.add(zh);
  }
  if (!combined) return trimmed;
  if (included.has(trimmed)) return combined;
  const withOriginal = `${combined}|${trimmed}`;
  if (Array.from(withOriginal).length <= 64) return withOriginal;
  return combined;
}

/** Translates a shop catalog filter tag for display only; unknown tags pass through unchanged. */
export function catalogAttributeLabel(group: ShopFilterGroupKey, tag: string, t: TFunction): string {
  if (group === 'categories') {
    const key = CATALOG_CATEGORY_KEYS[tag];
    return key ? t(`aggregator.catalogCategory.${key}`) : tag;
  }
  if (group === 'qualities') {
    const key = CATALOG_QUALITY_KEYS[tag];
    return key ? t(`aggregator.catalogQuality.${key}`) : tag;
  }
  if (group === 'subcategories') {
    const key = CATALOG_SUBCATEGORY_KEYS[tag];
    return key ? t(`aggregator.catalogSubcategory.${key}`) : tag;
  }
  if (group === 'colors') {
    const key = CATALOG_COLOR_KEYS[tag];
    return key ? t(`aggregator.catalogColor.${key}`) : tag;
  }
  if (group === 'materials') {
    const key = CATALOG_MATERIAL_KEYS[tag];
    return key ? t(`aggregator.catalogMaterial.${key}`) : tag;
  }
  if (group === 'styles') {
    const key = CATALOG_STYLE_KEYS[tag];
    return key ? t(`aggregator.catalogStyle.${key}`) : tag;
  }
  return tag;
}
