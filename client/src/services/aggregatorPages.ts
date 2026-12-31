import { aggregatorFetch } from '@/services/aggregatorService';
import { aggregatorWindowKey, type AggregatorItem, type AggregatorListData } from '@/catalog/listing';
import type { AggregatorFetchRequest, AggregatorFetchResponse } from './aggregatorContract';

export const LOCAL_SEARCH_PAGE_LIMIT = 50;
export const LOCAL_SEARCH_MAX_PAGES = 20;

export function pricePageBudget(source: AggregatorFetchRequest['source']) {
  return source && source !== 'cn' ? 80 : 40;
}

export function responseBelongsToWindow(response: AggregatorFetchResponse, now: number, source?: AggregatorFetchRequest['source']) {
  return response.windowKey === aggregatorWindowKey(response.endpoint, now, source);
}

export async function fetchAggregatedPages(
  request: AggregatorFetchRequest,
  forceRefresh: boolean,
  isCancelled: () => boolean,
  maxPages: number,
  preserveSearch: boolean,
): Promise<AggregatorFetchResponse<AggregatorListData> | null> {
  const safeMaxPages = Math.max(1, Math.trunc(maxPages) || LOCAL_SEARCH_MAX_PAGES);
  const { page: _ignoredPage, limit: _ignoredLimit, search: requestSearch, ...rest } = request;
  const base = preserveSearch && requestSearch ? { ...rest, search: requestSearch } : rest;
  const pageSize = (request.endpoint === 'shop_items' || request.endpoint === 'vegetable_prices') && (request.source && request.source !== 'cn') ? 1000
    : request.shop?.kind === 'products' || request.endpoint === 'vegetable_prices' ? 100 : LOCAL_SEARCH_PAGE_LIMIT;
  const first = await aggregatorFetch<AggregatorListData>({
    ...base,
    page: 1,
    limit: pageSize,
    forceRefresh,
  });
  if (isCancelled() || !responseBelongsToWindow(first, Date.now(), request.source)) return null;

  const firstItems = Array.isArray(first.data?.items) ? first.data.items : [];
  const reportedTotal = Number(first.data?.pagination?.total ?? firstItems.length);
  const reportedPages = Number(first.data?.pagination?.totalPages ?? 0);
  const reportedLimit = Number(first.data?.pagination?.limit ?? 0);
  const effectivePageSize = reportedLimit > 0
    ? reportedLimit
    : firstItems.length > 0 && reportedTotal > firstItems.length
      ? firstItems.length
      : pageSize;
  const inferredPages = reportedPages > 0
    ? reportedPages
    : reportedTotal > 0
      ? Math.ceil(reportedTotal / effectivePageSize)
      : 1;
  let truncated = inferredPages > safeMaxPages;
  let targetPages = Math.min(
    safeMaxPages,
    Math.max(1, inferredPages, first.data?.hasMore ? 2 : 1),
  );

  const responses: AggregatorFetchResponse<AggregatorListData>[] = [first];
  const seen = new Set<string>();
  const items: AggregatorItem[] = [];
  const appendUnique = (batch: AggregatorItem[]) => {
    for (const item of batch) {
      const key = first.data.grouped ? String(item.item_name) : String(item.id);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
  };
  appendUnique(firstItems);

  for (let currentPage = 2; currentPage <= targetPages; currentPage++) {
    if (isCancelled()) return null;
    const next = await aggregatorFetch<AggregatorListData>({
      ...base,
      page: currentPage,
      limit: pageSize,
      forceRefresh,
    });
    if (isCancelled() || !responseBelongsToWindow(next, Date.now(), request.source)) return null;
    if (next.windowKey !== first.windowKey) return null;

    responses.push(next);
    const pageItems = Array.isArray(next.data?.items) ? next.data.items : [];
    appendUnique(pageItems);

    const nextReportedPages = Number(next.data?.pagination?.totalPages ?? 0);
    const nextReportedTotal = Number(next.data?.pagination?.total ?? 0);
    const nextReportedLimit = Number(next.data?.pagination?.limit ?? 0);
    const nextPageSize = nextReportedLimit > 0 ? nextReportedLimit : effectivePageSize;
    if (nextReportedPages > safeMaxPages || nextReportedTotal > safeMaxPages * nextPageSize) truncated = true;
    if (nextReportedPages > targetPages) {
      targetPages = Math.min(safeMaxPages, nextReportedPages);
    } else if (nextReportedTotal > 0) {
      const pagesFromTotal = Math.ceil(nextReportedTotal / nextPageSize);
      if (pagesFromTotal > targetPages) {
        targetPages = Math.min(safeMaxPages, pagesFromTotal);
      }
    } else if (next.data?.hasMore && currentPage === targetPages && targetPages < safeMaxPages) {
      targetPages = currentPage + 1;
    }

    if (pageItems.length === 0 && !next.data?.hasMore && currentPage >= inferredPages) break;
  }

  const expiresValues = responses.map(r => r.expiresAt).filter(Number.isFinite);
  const cooldownValues = responses.map(r => r.cooldownUntil).filter(Number.isFinite);
  const expiresAt = expiresValues.length ? Math.min(...expiresValues) : first.expiresAt;
  const cooldownUntil = cooldownValues.length ? Math.max(...cooldownValues) : first.cooldownUntil;
  const stale = responses.some(r => r.stale);
  const degradedReason = responses.find(r => r.degradedReason)?.degradedReason ?? null;
  const source = stale
    ? 'stale_fallback'
    : responses.some(r => r.source === 'network_fresh')
      ? 'network_fresh'
      : first.source;

  return {
    ...first,
    source,
    stale,
    degradedReason,
    expiresAt,
    cooldownUntil,
    data: {
      ...first.data,
      items,
      hasMore: truncated || Boolean(responses[responses.length - 1].data.hasMore),
      pagination: {
        page: 1,
        limit: pageSize,
        total: items.length,
        totalPages: 1,
        upstreamTotal: Number.isFinite(reportedTotal) ? Math.max(items.length, reportedTotal) : items.length,
      },
    },
  };
}
