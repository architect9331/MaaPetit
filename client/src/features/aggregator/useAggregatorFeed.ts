import { useCallback, useEffect, useRef, useState } from 'react';
import { aggregatorFetch, aggregatorClearCache, aggregatorWindowJitter, clearAggregatorOwnerTokens } from '@/services/aggregatorService';
import { aggregatorWindowKey, getItemStarCode, type AggregatorItem, type AggregatorListData } from '@/catalog/listing';
import type { AggregatorFetchRequest, AggregatorFetchResponse, VegetablePresetData } from '@/services/aggregatorContract';
import { isGametaSource } from '@/catalog/aggregatorSource';
import { scheduleResetReload } from './resetScheduler';

import { LOCAL_SEARCH_MAX_PAGES, fetchAggregatedPages, responseBelongsToWindow } from '@/services/aggregatorPages';
export { LOCAL_SEARCH_PAGE_LIMIT, LOCAL_SEARCH_MAX_PAGES, fetchAggregatedPages, responseBelongsToWindow } from '@/services/aggregatorPages';

export interface UseAggregatorFeedOptions {
  /** Aggregate upstream pages for client-side search/filtering & re-pagination. */
  aggregateAllPages?: boolean;
  /** Upper bound on upstream pages scanned when `aggregateAllPages` is enabled. */
  maxPages?: number;
  /** Keep `request.search` when scanning pages (for server-searchable endpoints combined with client filters). */
  preserveSearch?: boolean;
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
  const key = (item: AggregatorItem) => batch.data.grouped ? item.item_name : JSON.stringify([item.id, getItemStarCode(item), item.item_name]);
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
  const [loading, setLoading] = useState(true), [reset, setReset] = useState(false);
  const [failure, setFailure] = useState<{ reason: string; cached: boolean; append: boolean } | null>(null);
  const error = failure && !failure.cached ? failure.reason : '';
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
          if (!cancelled && responseBelongsToWindow(r, Date.now(), request.source)) setCrops(r.data.crops ?? []);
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
    const id = ++sequence.current; inFlight.current = true; setLoading(true); setFailure(null);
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
      if (!batch || isCancelled() || !responseBelongsToWindow(batch, Date.now(), request.source)) return;
      if (previous && (batch.windowKey !== previous.windowKey || batch.endpoint !== previous.endpoint
        || Boolean(batch.data.grouped) !== Boolean(previous.data.grouped)
        || Number(batch.data.pagination.page) !== next?.page)) {
        throw new Error('Unexpected listing page');
      }
      if (batch.stale) setFailure({ reason: batch.degradedReason || 'NETWORK_CONNECT', cached: true, append });
      const r = previous ? appendPage(current.current ?? previous, batch) : batch;
      setNow(Date.now());
      setResponse(r); setResponseAggregated(aggregateAllPages); setResponseRequestKey(requestKey); setReset(false); resetEndpoint.current = null; current.current = r;
    } catch (cause) {
      if (!isCancelled()) {
        const reason = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause
          : JSON.stringify(cause) || 'Unknown error';
        setFailure({ reason, cached: false, append });
      }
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
    if (changed) { current.current = null; setResponse(null); setResponseAggregated(false); setResponseRequestKey(''); setFailure(null); }
    const scope = (request.source ?? 'cn') + ':' + request.endpoint;
    const key = aggregatorWindowKey(request.endpoint, Date.now(), request.source);
    if (!visible) { setLoading(false); return; }
    const rolled = windows.current.has(scope) && windows.current.get(scope) !== key && Boolean(key);
    windows.current.set(scope, key);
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
      sequence.current++; inFlight.current = false; current.current = null; setResponse(null); setResponseAggregated(false); setResponseRequestKey(''); setCrops(null); setLoading(false); setFailure(null); setReset(true);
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
      const next = aggregatorWindowKey(request.endpoint, time, request.source);
      if (next !== windows.current.get(scope)) { setNow(time); windows.current.set(scope, next); clearReset(time); return; }
      // The shop reset label ticks independently. Keep ticking the page through
      // the last cooldown second so its refresh action becomes available.
      const until = current.current?.cooldownUntil ?? 0;
      setNow(previous => request.endpoint !== 'shop_items' || previous < until ? time : previous);
    }, 1000);
    return () => { cancelled = true; sequence.current++; inFlight.current = false; cancelReload(); window.clearInterval(timer); };
  }, [load, request.endpoint, request.source, visible]);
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
    && responseBelongsToWindow(saved.response, time, request.source) ? saved.response : null;
  return {
    failure: switching ? null : failure, hasNextPage, response: matches ? response : preview, responseMatchesRequest: matches || Boolean(preview),
    aggregated: preview ? aggregateAllPages : Boolean(matches && response && responseAggregated),
    loading: switching || loading, error: switching ? '' : error, reset: switching ? false : reset,
    now: switching ? time : now, crops, load, updateItem, visible,
    resetPending: pendingReset.current?.endpoint === request.endpoint,
  };
}
