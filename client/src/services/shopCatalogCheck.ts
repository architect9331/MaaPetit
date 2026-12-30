import { searchShopItemCatalog } from '@/services/aggregatorService';
import type { ShopItemCatalogEntry } from './aggregatorContract';

export interface CatalogItemCheckResult {
  input: string;
  status: 'valid' | 'invalid' | 'error';
  suggestions: string[];
}

export type ShopCatalogSearcher = (
  keyword: string,
  limit?: number,
) => Promise<ShopItemCatalogEntry[]>;

const DEFAULT_SUGGESTION_LIMIT = 5;
const DEFAULT_CONCURRENCY = 3;

/** Evaluate whether an item name exactly matches the upstream shop catalog. */
export function evaluateCatalogMatch(
  rawInput: string,
  entries: readonly ShopItemCatalogEntry[],
  maxSuggestions = DEFAULT_SUGGESTION_LIMIT,
): CatalogItemCheckResult {
  const input = rawInput.trim();
  const seen = new Set<string>();
  const names: string[] = [];
  for (const entry of entries) {
    const name = typeof entry?.itemName === 'string' ? entry.itemName.trim() : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  if (input && seen.has(input)) {
    return { input, status: 'valid', suggestions: [] };
  }
  return {
    input,
    status: 'invalid',
    suggestions: names.slice(0, Math.max(1, maxSuggestions)),
  };
}

/**
 * Validate a batch of item names against the upstream shop catalog with bounded
 * concurrency and optional per-session caching. Network failures degrade to
 * `status: 'error'` rather than falsely marking names invalid.
 */
export async function checkShopItemNames(
  names: readonly string[],
  searcher: ShopCatalogSearcher = searchShopItemCatalog,
  options: {
    cache?: Map<string, CatalogItemCheckResult>;
    concurrency?: number;
    limit?: number;
  } = {},
): Promise<CatalogItemCheckResult[]> {
  const uniqueNames = [...new Set(names.map(name => name.trim()).filter(Boolean))];
  if (uniqueNames.length === 0) return [];

  const cache = options.cache;
  const limit = options.limit ?? 8;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? DEFAULT_CONCURRENCY, uniqueNames.length));
  const results = new Array<CatalogItemCheckResult>(uniqueNames.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < uniqueNames.length) {
      const index = cursor++;
      const name = uniqueNames[index];
      const cached = cache?.get(name);
      if (cached && cached.status !== 'error') {
        results[index] = cached;
        continue;
      }
      try {
        const entries = await searcher(name, limit);
        const evaluated = evaluateCatalogMatch(name, entries);
        cache?.set(name, evaluated);
        results[index] = evaluated;
      } catch {
        results[index] = { input: name, status: 'error', suggestions: [] };
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}
