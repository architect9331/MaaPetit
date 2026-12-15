import { describe, expect, it } from 'vitest';

import enUS from '@/i18n/locales/en-US';
import zhCN from '@/i18n/locales/zh-CN';
import zhTW from '@/i18n/locales/zh-TW';

/**
 * Shared UI copy punctuation rules for the Chinese dictionaries.
 *
 * These are asserted on the parsed dictionary rather than the file text so the
 * rules apply to user-visible copy only: comments, key names and the like never
 * reach the screen and are free to use ASCII punctuation.
 *
 * The conventions themselves are documented in
 * `docs/zh-cn/develop/documentation-guidelines.md` (UI 文案标点规范).
 */

type Locale = { [key: string]: string | string[] | Locale };

const CJK = '\\u4e00-\\u9fff';
const INTERPOLATION_RE = /\{\{[^{}]*\}\}|\{[^{}]*\}/g;

/**
 * Product names stay glued to the surrounding Chinese, because inserting a
 * space would visibly split the brand: "Mirror 酱" / "MaaPetit 敬上" read wrong
 * when the brand itself is the Latin run.
 */
const GLUED_BRANDS = ['Mirror酱', 'Mirror醬', 'Mirror醤', 'MaaPetit'];

function collectStrings(locale: Locale, prefix = ''): Array<[string, string]> {
  return Object.entries(locale).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') return [[path, value]];
    if (Array.isArray(value))
      return value.map((item, i) => [`${path}[${i}]`, item] as [string, string]);
    return collectStrings(value as Locale, path);
  });
}

/** Replace interpolations and glued brands with neutral characters so they cannot trigger a rule. */
function maskPlaceholders(text: string): string {
  let masked = text.replace(INTERPOLATION_RE, ' ');
  for (const brand of GLUED_BRANDS) {
    masked = masked.split(brand).join(' '.repeat(brand.length));
  }
  return masked;
}

const dictionaries: Array<[string, Locale]> = [
  ['zh-CN', zhCN as Locale],
  ['zh-TW', zhTW as Locale],
];

describe.each(dictionaries)('%s UI copy punctuation', (_language, locale) => {
  const entries = collectStrings(locale);

  it('scans a meaningful number of strings', () => {
    expect(entries.length).toBeGreaterThan(1000);
  });

  it('uses the single-character ellipsis instead of three ASCII dots', () => {
    const offenders = entries
      .filter(([, value]) => value.includes('...'))
      .map(([key, value]) => `${key}: ${value}`);
    expect(offenders).toEqual([]);
  });

  it('wraps Chinese in fullwidth parentheses', () => {
    const offenders = entries
      .filter(([, value]) => new RegExp(`\\([^)]*[${CJK}][^)]*\\)`).test(value))
      .map(([key, value]) => `${key}: ${value}`);
    expect(offenders).toEqual([]);
  });

  it('does not put an ASCII colon next to Chinese text', () => {
    const nextToCjk = new RegExp(`[${CJK}]:\\s|:\\s[${CJK}]`);
    const offenders = entries
      .filter(([, value]) => nextToCjk.test(value))
      .map(([key, value]) => `${key}: ${value}`);
    expect(offenders).toEqual([]);
  });

  it('separates Chinese and Latin letters with a space', () => {
    const glued = new RegExp(`[${CJK}][A-Za-z]|[A-Za-z][${CJK}]`);
    const offenders = entries
      .filter(([, value]) => glued.test(maskPlaceholders(value)))
      .map(([key, value]) => `${key}: ${value}`);
    expect(offenders).toEqual([]);
  });
});

describe('Chinese and English dictionaries stay structurally parallel', () => {
  it('holds the same key set in zh-CN and en-US', () => {
    const flatten = (value: unknown, prefix = ''): string[] => {
      if (!value || typeof value !== 'object') return [prefix];
      return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
        flatten(child, prefix ? `${prefix}.${key}` : key),
      );
    };
    expect(flatten(enUS).sort()).toEqual(flatten(zhCN).sort());
  });
});
