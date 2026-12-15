import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

import enUS from '@/i18n/locales/en-US';
import zhCN from '@/i18n/locales/zh-CN';

/**
 * Guards the gap that let 19 keys ship with only an inline Chinese fallback:
 * `i18nLocales.test.ts` compares dictionaries against each other, so a key that
 * exists in no dictionary at all stays invisible until a user sees raw Chinese
 * in an English UI. This test compares call sites against the dictionaries.
 */

const SRC_DIR = new URL('../src/', import.meta.url).pathname;

/** `t('a.b', '中文兜底')` — the pattern that hides missing keys. */
const CALL_RE = /\b(?:i18n\.)?t\(\s*'([a-zA-Z0-9_.]+)'/g;

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function resolveKey(locale: unknown, key: string): unknown {
  return key.split('.').reduce<unknown>((node, part) => {
    if (node && typeof node === 'object' && part in node) {
      return (node as Record<string, unknown>)[part];
    }
    return undefined;
  }, locale);
}

function collectUsedKeys(): Map<string, string[]> {
  const used = new Map<string, string[]>();
  for (const file of listSourceFiles(SRC_DIR)) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(CALL_RE)) {
      const key = match[1];
      // Fragments such as `t('feedback.' + key)` and `t(\`logs.messages.${x}\`)`
      // are prefixes, not keys. Every concrete variant those build must still
      // resolve, so skipping the prefix here loses no coverage.
      if (key.endsWith('.')) continue;
      const origin = relative(SRC_DIR, file);
      used.set(key, [...(used.get(key) ?? []), origin]);
    }
  }
  return used;
}

describe('t() call sites resolve in every shipped dictionary', () => {
  const used = collectUsedKeys();

  it('scans a meaningful number of call sites', () => {
    // Cheap tripwire: if the regex or the directory walk breaks, fail loudly
    // instead of silently passing with zero keys.
    expect(used.size).toBeGreaterThan(1500);
  });

  it('finds every static key in zh-CN and en-US', () => {
    const unresolved: string[] = [];
    for (const [key, origins] of used) {
      const inZh = resolveKey(zhCN, key);
      const inEn = resolveKey(enUS, key);
      // Some keys resolve to string arrays (e.g. schedule.weekdays) that are
      // read with `returnObjects: true`; treat any non-empty value as present.
      const present = (value: unknown) =>
        typeof value === 'string'
          ? value.trim().length > 0
          : Array.isArray(value) && value.length > 0;
      if (!present(inZh) && !present(inEn)) {
        unresolved.push(`${key} (used in ${origins[0]})`);
      }
    }
    expect(unresolved.sort()).toEqual([]);
  });

  it('keeps zh-CN and en-US at the same set of keys', () => {
    const flatten = (value: unknown, prefix = ''): string[] => {
      if (!value || typeof value !== 'object') return [prefix];
      return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
        flatten(child, prefix ? `${prefix}.${key}` : key),
      );
    };
    expect(flatten(enUS).sort()).toEqual(flatten(zhCN).sort());
  });
});
