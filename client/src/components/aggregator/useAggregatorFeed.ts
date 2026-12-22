import { useCallback, useEffect, useRef, useState } from 'react';
import { aggregatorFetch, aggregatorClearCache, aggregatorWindowKey, aggregatorWindowJitter, clearAggregatorOwnerTokens } from '@/services/aggregatorService';
import type { AggregatorFetchRequest, AggregatorFetchResponse, AggregatorListData, AggregatorItem, VegetablePresetData } from '@/market/contract';
import { isGametaSource } from './aggregatorUtils';
import { scheduleResetReload } from './resetScheduler';

export const LOCAL_SEARCH_PAGE_LIMIT = 50;
export const LOCAL_SEARCH_MAX_PAGES = 20;

export interface UseAggregatorFeedOptions {
  /** Aggregate upstream pages for client-side search/filtering & re-pagination. */
  aggregateAllPages?: boolean;
  /** Upper bound on upstream pages scanned when `aggregateAllPages` is enabled. */
  maxPages?: number;
  /** Keep `request.search` when scanning pages (for server-searchable endpoints combined with client filters). */
  preserveSearch?: boolean;
}

export function responseBelongsToWindow(response: AggregatorFetchResponse, now: number) {
  return response.windowKey === aggregatorWindowKey(response.endpoint, now);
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
  const pageSize = (request.endpoint === 'shop_items' || request.endpoint === 'vegetable_prices') && isGametaSource(request.source) ? 1000
    : request.shop?.kind === 'products' || request.endpoint === 'vegetable_prices' ? 100 : LOCAL_SEARCH_PAGE_LIMIT;
  const first = await aggregatorFetch<AggregatorListData>({
    ...base,
    page: 1,
    limit: pageSize,
    forceRefresh,
  });
  if (isCancelled() || !responseBelongsToWindow(first, Date.now())) return null;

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
    if (isCancelled() || !responseBelongsToWindow(next, Date.now())) return null;
    if (next.windowKey !== first.windowKey) return null;

    responses.push(next);
    const pageItems = Array.isArray(next.data?.items) ? next.data.items : [];
    appendUnique(pageItems);

    const nextReportedPages = Number(next.data?.pagination?.totalPages ?? 0);
    const nextReportedTotal = Number(next.data?.pagination?.total ?? 0);
    const nextReportedLimit = Number(next.data?.pagination?.limit ?? 0);
    const nextPageSize = nextReportedLimit > 0 ? nextReportedLimit : effectivePageSize;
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

type ListingBatch = AggregatorFetchResponse<AggregatorListData>;

function nextBatch(batch: ListingBatch | null) {
  if (!batch?.data.pagination || !batch.data.items.length) return;
  const { page, limit, total, totalPages } = batch.data.pagination;
  if (!(limit > 0 && page > 0 && page < (totalPages || Math.ceil(total / limit)))) return;
  // Increase only at aligned offsets so changing page size neither skips nor repeats rows.
  const offset = Number(page) * Number(limit);
  const grow = batch.data.grouped && (limit === 25 || limit === 50);
  const size = grow && offset % 100 === 0 ? 100 : grow && offset % 50 === 0 ? 50 : limit;
  return { page: offset / size + 1, limit: size };
}

function appendPage(previous: ListingBatch, batch: ListingBatch): ListingBatch {
  const key = (item: AggregatorItem) => batch.data.grouped ? item.item_name : JSON.stringify([item.id, item.star_code, item.item_name]);
  const seen = new Set(previous.data.items.map(key));
  const items = [...previous.data.items];
  for (const item of batch.data.items) {
    if (seen.has(key(item))) continue;
    items.push(item);
    seen.add(key(item));
  }
  return {
    ...previous,
    expiresAt: Math.min(previous.expiresAt, batch.expiresAt),
    cooldownUntil: Math.max(previous.cooldownUntil, batch.cooldownUntil),
    stale: previous.stale || batch.stale,
    degradedReason: previous.degradedReason ?? batch.degradedReason,
    data: { ...batch.data, items, pagination: batch.data.items.length ? batch.data.pagination
      : { ...batch.data.pagination, totalPages: batch.data.pagination.page } },
  };
}

export function useAggregatorFeed(request: AggregatorFetchRequest, options: UseAggregatorFeedOptions = {}) {
  const aggregateAllPages = Boolean(options.aggregateAllPages);
  const maxPages = options.maxPages ?? LOCAL_SEARCH_MAX_PAGES;
  const preserveSearch = Boolean(options.preserveSearch);
  const [response, setResponse] = useState<AggregatorFetchResponse<AggregatorListData> | null>(null);
  const [responseAggregated, setResponseAggregated] = useState(false);
  const [responseRequestKey, setResponseRequestKey] = useState('');
  const requestKey = JSON.stringify({ request, aggregateAllPages, maxPages, preserveSearch });
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [reset, setReset] = useState(false);
  const [now, setNow] = useState(Date.now()), [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  const [crops, setCrops] = useState<string[] | null>(null);
  const sequence = useRef(0), inFlight = useRef(false), alive = useRef(true);
  const [metadataReset, setMetadataReset] = useState(0);
  // Keep one exact result per channel for the first frame of a return visit.
  // The normal fetch still revalidates it, including after mutations.
  const previews = useRef(new Map<string, { key: string; response: ListingBatch }>());
  useEffect(() => {
    if (response && responseRequestKey === requestKey && !response.stale && !error) {
      previews.current.set(request.endpoint, { key: requestKey, response });
    }
  }, [request.endpoint, requestKey, response, responseRequestKey, error]);
  const lastQuery = useRef('');
  const lastMetadataEndpoint = useRef('');
  const windows = useRef(new Map<string, string>()), current = useRef(response);
  const pendingReset = useRef<{ endpoint: string; targetAt: number; cleared: Promise<unknown> } | null>(null);
  const resetEndpoint = useRef<string | null>(null);
  current.current = response;
  const latestRequest = useRef(request); latestRequest.current = request;
  const latestAggregate = useRef(aggregateAllPages); latestAggregate.current = aggregateAllPages;
  const latestMaxPages = useRef(maxPages); latestMaxPages.current = maxPages;
  const latestPreserveSearch = useRef(preserveSearch); latestPreserveSearch.current = preserveSearch;
  useEffect(() => { alive.current = true; return () => { alive.current = false; sequence.current++; }; }, []);
  useEffect(() => {
    const metaKey = `${request.source ?? 'cn'}:${request.endpoint}`;
    if (lastMetadataEndpoint.current !== metaKey) {
      lastMetadataEndpoint.current = metaKey;
      setCrops(null);
    }
    if (!visible) return;
    let cancelled = false;
    void (async () => {
      try {
        if (request.endpoint === 'vegetable_prices') {
          const r = await aggregatorFetch<VegetablePresetData>({
            endpoint: 'vegetable_preset',
            ...(request.source && request.source !== 'cn' ? { source: request.source } : {}),
          });
          if (!cancelled && responseBelongsToWindow(r, Date.now())) setCrops(r.data.crops ?? []);
        }
      } catch {
        if (!cancelled && request.endpoint === 'vegetable_prices') setCrops([]);
      }
    })();
    return () => { cancelled = true; };
  }, [request.endpoint, request.source, visible, metadataReset]);
  const load = useCallback(async (forceRefresh = false, append = false) => {
    const previous = append ? current.current : null;
    const next = nextBatch(previous);
    if (append && (!next || aggregateAllPages || inFlight.current)) return;
    if (
      !alive.current
      || latestRequest.current !== request
      || latestAggregate.current !== aggregateAllPages
      || latestMaxPages.current !== maxPages
      || latestPreserveSearch.current !== preserveSearch
      || document.visibilityState === 'hidden'
      || pendingReset.current?.endpoint === request.endpoint
    ) return;
    if (forceRefresh) previews.current.delete(request.endpoint);
    const id = ++sequence.current; inFlight.current = true; setLoading(true); setError('');
    const isCancelled = () => (
      !alive.current
      || latestRequest.current !== request
      || latestAggregate.current !== aggregateAllPages
      || latestMaxPages.current !== maxPages
      || latestPreserveSearch.current !== preserveSearch
      || id !== sequence.current
    );
    try {
      const batch = aggregateAllPages
        ? await fetchAggregatedPages(request, forceRefresh, isCancelled, maxPages, preserveSearch)
        : await aggregatorFetch<AggregatorListData>({ ...request, ...next, forceRefresh });
      if (!batch || isCancelled() || !responseBelongsToWindow(batch, Date.now())) return;
      if (previous && (batch.windowKey !== previous.windowKey || batch.endpoint !== previous.endpoint
        || Boolean(batch.data.grouped) !== Boolean(previous.data.grouped)
        || Number(batch.data.pagination.page) !== next?.page)) {
        throw new Error('Unexpected listing page');
      }
      const r = previous ? appendPage(current.current ?? previous, batch) : batch;
      setNow(Date.now());
      setResponse(r); setResponseAggregated(aggregateAllPages); setResponseRequestKey(requestKey); setReset(false); resetEndpoint.current = null; current.current = r;
    } catch (cause) {
      if (alive.current && id === sequence.current) { setError(cause instanceof Error ? cause.message : String(cause)); }
    } finally { if (alive.current && id === sequence.current) { inFlight.current = false; setLoading(false); } }
  }, [request, aggregateAllPages, maxPages, preserveSearch, requestKey]);
  useEffect(() => {
    const visibility = () => { setVisible(document.visibilityState !== 'hidden'); setNow(Date.now()); };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);
  useEffect(() => {
    sequence.current++; inFlight.current = false;
    const queryKey = requestKey, changed = lastQuery.current !== queryKey;
    lastQuery.current = queryKey;
    if (changed) setNow(Date.now());
    if (changed) { current.current = null; setResponse(null); setResponseAggregated(false); setResponseRequestKey(''); setError(''); }
    const key = aggregatorWindowKey(request.endpoint);
    if (!visible) { setLoading(false); return; }
    const rolled = windows.current.has(request.endpoint) && windows.current.get(request.endpoint) !== key && Boolean(key);
    windows.current.set(request.endpoint, key);
    let cancelled = false;
    let cancelReload = () => {};
    const armResetReload = () => {
      cancelReload();
      const pending = pendingReset.current;
      if (!pending || pending.endpoint !== request.endpoint) return;
      cancelReload = scheduleResetReload(pending.targetAt, pending.cleared, () => {
        if (cancelled || document.visibilityState === 'hidden' || pendingReset.current !== pending) return;
        pendingReset.current = null;
        setMetadataReset(value => value + 1); void load();
      });
    };
    const clearReset = (detectedAt: number) => {
      sequence.current++; inFlight.current = false; current.current = null; setResponse(null); setResponseAggregated(false); setResponseRequestKey(''); setCrops(null); setLoading(false); setError(''); setReset(true);
      const e = request.endpoint;
      previews.current.delete(e);
      resetEndpoint.current = e;
      const targetAt = detectedAt + aggregatorWindowJitter();
      if (!isGametaSource(request.source)) {
        clearAggregatorOwnerTokens(e as 'shop_items' | 'vegetable_prices', detectedAt);
      }
      const endpoints = e === 'vegetable_prices' ? ['vegetable_prices', 'vegetable_preset', 'vegetable_export'] as const : ['shop_items'] as const;
      pendingReset.current = { endpoint: e, targetAt, cleared: Promise.allSettled(endpoints.map(endpoint => aggregatorClearCache(endpoint))) };
      armResetReload();
    };
    if (rolled) clearReset(Date.now()); else if (pendingReset.current?.endpoint === request.endpoint) {
      setReset(true); setLoading(false); armResetReload();
    } else {
      setReset(resetEndpoint.current === request.endpoint);
      if (changed || !current.current || Date.now() >= current.current.expiresAt) void load();
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const time = Date.now();
      const next = aggregatorWindowKey(request.endpoint, time);
      if (next !== windows.current.get(request.endpoint)) { setNow(time); windows.current.set(request.endpoint, next); clearReset(time); return; }
      // The shop reset label ticks independently. Keep ticking the page through
      // the last cooldown second so its refresh action becomes available.
      const until = current.current?.cooldownUntil ?? 0;
      setNow(previous => request.endpoint !== 'shop_items' || previous < until ? time : previous);
    }, 1000);
    return () => { cancelled = true; sequence.current++; inFlight.current = false; cancelReload(); window.clearInterval(timer); };
  }, [load, request.endpoint, visible]);
  const updateItem = (id: string, update: (item: AggregatorItem) => AggregatorItem) => setResponse(r => r && r.endpoint === request.endpoint ? { ...r, data: { ...r.data, items: (r.data.items ?? []).map(item => String(item.id) === id ? update(item) : item) } } : r);
  const scrollable = request.shop?.kind === 'products' || request.endpoint === 'featured_flowers'
    || request.endpoint === 'consignment_items' || request.endpoint === 'wanted_items';
  const hasNextPage = scrollable && !aggregateAllPages && responseRequestKey === requestKey
    && nextBatch(response) !== undefined;
  const switching = lastQuery.current !== requestKey;
  const matches = responseRequestKey === requestKey;
  const saved = !matches && (switching || loading) ? previews.current.get(request.endpoint) : undefined;
  const time = Date.now();
  const preview = saved?.key === requestKey && saved.response.expiresAt > time
    && responseBelongsToWindow(saved.response, time) ? saved.response : null;
  return {
    hasNextPage, response: matches ? response : preview, responseMatchesRequest: matches || Boolean(preview),
    aggregated: preview ? aggregateAllPages : Boolean(matches && response && responseAggregated),
    loading: switching || loading, error: switching ? '' : error, reset: switching ? false : reset,
    now: switching ? time : now, crops, load, updateItem, visible,
    resetPending: pendingReset.current?.endpoint === request.endpoint,
  };
}
