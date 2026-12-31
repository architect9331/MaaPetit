import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AggregatorFetchRequest, AggregatorFetchResponse } from '../src/services/aggregatorContract';

// A small hook adapter runs this hook's asynchronous state/effects in Node, with
// the same stable refs, dependency comparison and cleanup on each render. The
// request/clock behavior under test is the real useAggregatorFeed implementation.
const harness = vi.hoisted(() => {
  let cursor = 0, scheduled = false;
  const slots: { value?: unknown; deps?: unknown[]; cleanup?: () => void }[] = [];
  const effects: (() => void)[] = [];
  const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const h = {
    render: () => {},
    begin() { cursor = 0; },
    flush() { while (effects.length) effects.shift()!(); },
    clear() { for (const s of slots) s.cleanup?.(); slots.length = 0; effects.length = 0; scheduled = false; },
    useState(initial: unknown) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
      return [slots[index].value, (next: unknown) => {
        const current = slots[index].value;
        const value = typeof next === 'function' ? next(current) : next;
        if (Object.is(current, value)) return;
        slots[index].value = value;
        if (!scheduled) { scheduled = true; queueMicrotask(() => { scheduled = false; h.render(); }); }
      }];
    },
    useRef(value: unknown) { const index = cursor++; slots[index] ??= { value: { current: value } }; return slots[index].value; },
    useCallback(value: unknown, deps: unknown[]) { const index = cursor++; if (!slots[index] || !same(slots[index].deps, deps)) slots[index] = { value, deps }; return slots[index].value; },
    useEffect(effect: () => (() => void) | undefined, deps: unknown[]) {
      const index = cursor++;
      if (!slots[index] || !same(slots[index].deps, deps)) {
        const previous = slots[index]?.cleanup; slots[index] = { deps };
        effects.push(() => { previous?.(); slots[index].cleanup = effect(); });
      }
    },
  };
  return h;
});
const network = vi.hoisted(() => ({ fetch: vi.fn(), clear: vi.fn(), owners: vi.fn() }));
vi.mock('react', () => ({ useState: harness.useState, useRef: harness.useRef, useCallback: harness.useCallback, useEffect: harness.useEffect }));
vi.mock('../src/services/aggregatorService', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/services/aggregatorService')>();
  return { ...actual, aggregatorFetch: network.fetch, aggregatorClearCache: network.clear, clearAggregatorOwnerTokens: network.owners, aggregatorWindowJitter: () => 3000 };
});
import { LOCAL_SEARCH_PAGE_LIMIT, fetchAggregatedPages, useAggregatorFeed } from '../src/features/aggregator/useAggregatorFeed';
import { aggregatorWindowKey, type AggregatorListData } from '@/catalog/listing';
afterEach(() => { harness.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('F-01 real feed reset acceptance', () => {
  it('keeps reset through failed load/query change and clears it only on accepted new-window data', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(Date.parse('2026-12-08T11:59:59+08:00'));
    vi.stubGlobal('window', { setTimeout, clearTimeout, setInterval, clearInterval });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
    let fail = false;
    network.fetch.mockImplementation(async (request: AggregatorFetchRequest) => {
      if (request.endpoint === 'vegetable_preset') return { endpoint: request.endpoint, windowKey: aggregatorWindowKey(request.endpoint), data: { crops: [] } };
      if (fail) throw new Error('fixture new-window failure');
      return { endpoint: request.endpoint, windowKey: aggregatorWindowKey(request.endpoint), expiresAt: Date.now() + 60_000, data: { items: [], pagination: { total: 0 } } } as unknown as AggregatorFetchResponse<AggregatorListData>;
    });
    network.clear.mockResolvedValue({});
    let request: AggregatorFetchRequest = { endpoint: 'vegetable_prices' };
    let feed!: ReturnType<typeof useAggregatorFeed>;
    harness.render = () => { harness.begin(); feed = useAggregatorFeed(request); harness.flush(); };
    harness.render(); await vi.advanceTimersByTimeAsync(0); expect(feed.reset).toBe(false);
    fail = true; await vi.advanceTimersByTimeAsync(1000); expect(feed.reset).toBe(true); expect(feed.response).toBeNull();
    await vi.advanceTimersByTimeAsync(3000); expect(feed.error).toContain('fixture'); expect(feed.reset).toBe(true);
    request = { endpoint: 'vegetable_prices', order: 'asc' }; harness.render(); await vi.advanceTimersByTimeAsync(0);
    expect(feed.reset).toBe(true);
    fail = false; await feed.load(true); await vi.advanceTimersByTimeAsync(0);
    expect(feed.response?.windowKey).toBe('2026-12-08#12'); expect(feed.reset).toBe(false); expect(feed.error).toBe('');
  });
  it('does not auto-poll while idle and does not re-fetch metadata when paging or searching', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(Date.parse('2026-12-08T09:00:00+08:00'));
    vi.stubGlobal('window', { setTimeout, clearTimeout, setInterval, clearInterval });
    let visibilityState: DocumentVisibilityState = 'visible';
    let onVisibilityChange: (() => void) | undefined;
    vi.stubGlobal('document', {
      get visibilityState() { return visibilityState; },
      addEventListener: (_: string, handler: () => void) => { onVisibilityChange = handler; },
      removeEventListener: vi.fn(),
    });
    network.fetch.mockImplementation(async (req: AggregatorFetchRequest) => {
      return { endpoint: req.endpoint, windowKey: aggregatorWindowKey(req.endpoint), expiresAt: Date.now() + 120_000, data: { items: [], pagination: { total: 0 } } } as unknown as AggregatorFetchResponse<AggregatorListData>;
    });
    network.clear.mockResolvedValue({});
    let request: AggregatorFetchRequest = { endpoint: 'shop_items', page: 1 };
    let feed!: ReturnType<typeof useAggregatorFeed>;
    harness.render = () => { harness.begin(); feed = useAggregatorFeed(request); harness.flush(); };
    harness.render(); await vi.advanceTimersByTimeAsync(0);
    const shopCalls = () => network.fetch.mock.calls.filter(c => c[0].endpoint === 'shop_items').length;
    const hotCalls = () => network.fetch.mock.calls.filter(c => c[0].endpoint === 'shop_hot').length;
    expect(hotCalls()).toBe(0); expect(shopCalls()).toBe(1);
    // Sitting idle for 5 minutes (past 120s TTL) must trigger 0 background upstream fetches!
    await vi.advanceTimersByTimeAsync(300_000);
    expect(shopCalls()).toBe(1); expect(hotCalls()).toBe(0);
    // Paging and searching do not request the removed hotword metadata.
    request = { endpoint: 'shop_items', page: 2 }; harness.render(); await vi.advanceTimersByTimeAsync(0);
    request = { endpoint: 'shop_items', page: 1, search: '电话亭' }; harness.render(); await vi.advanceTimersByTimeAsync(0);
    expect(shopCalls()).toBe(3); expect(hotCalls()).toBe(0);
    // Hiding & returning while unexpired triggers 0 shop_items fetches; returning after expiry triggers 1.
    visibilityState = 'hidden'; onVisibilityChange?.(); await vi.advanceTimersByTimeAsync(0);
    visibilityState = 'visible'; onVisibilityChange?.(); await vi.advanceTimersByTimeAsync(0);
    expect(shopCalls()).toBe(3);
    visibilityState = 'hidden'; onVisibilityChange?.(); await vi.advanceTimersByTimeAsync(150_000);
    visibilityState = 'visible'; onVisibilityChange?.(); await vi.advanceTimersByTimeAsync(0);
    expect(shopCalls()).toBe(4);
    expect(feed.response?.windowKey).toBe('2026-12-08');
  });
});

describe('#261 cross-page aggregation for local-search channels', () => {
  it('fetches all upstream pages with deduplication, respects server-clamped page sizes, and exposes aggregated flag', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(Date.parse('2026-12-08T13:00:00+08:00'));
    vi.stubGlobal('window', { setTimeout, clearTimeout, setInterval, clearInterval });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });

    const pageItems: Record<number, { id: string; crops_data: string; star_code: string }[]> = {
      1: [
        { id: 'p1-1', crops_data: '小麦:20', star_code: 'AA11BB22' },
        { id: 'p1-2', crops_data: '小麦:18', star_code: 'CC33DD44' },
      ],
      2: [
        // Simulate page drift duplicate ('p1-2') plus a target match on page 2.
        { id: 'p1-2', crops_data: '小麦:18', star_code: 'CC33DD44' },
        { id: 'p2-1', crops_data: '草莓:46', star_code: 'EE55FF66' },
      ],
      3: [
        { id: 'p3-1', crops_data: '草莓:42', star_code: 'GG77HH88' },
      ],
    };

    network.fetch.mockImplementation(async (req: AggregatorFetchRequest) => {
      if (req.endpoint === 'vegetable_preset') {
        return { endpoint: req.endpoint, windowKey: aggregatorWindowKey(req.endpoint), data: { crops: ['小麦', '草莓'] } };
      }
      const p = req.page ?? 1;
      // Server clamps the requested limit to 2.
      return {
        endpoint: req.endpoint,
        cacheKey: `${req.endpoint}:${p}`,
        source: p === 2 ? 'network_fresh' : 'memory_cache',
        stale: false,
        degradedReason: null,
        fetchedAt: Date.now(),
        expiresAt: Date.now() + (p === 2 ? 30_000 : 90_000),
        cooldownUntil: Date.now() + p * 1000,
        etag: null,
        upstreamStatus: 200,
        windowKey: aggregatorWindowKey(req.endpoint),
        data: { items: pageItems[p] ?? [], pagination: { page: p, limit: 2, total: 5 } },
      } as AggregatorFetchResponse<AggregatorListData>;
    });
    network.clear.mockResolvedValue({});

    let request: AggregatorFetchRequest = { endpoint: 'vegetable_prices', page: 1, limit: LOCAL_SEARCH_PAGE_LIMIT, sort: 'price', order: 'desc' };
    let aggregateAllPages = true;
    let feed!: ReturnType<typeof useAggregatorFeed>;
    harness.render = () => { harness.begin(); feed = useAggregatorFeed(request, { aggregateAllPages }); harness.flush(); };

    harness.render();
    await vi.advanceTimersByTimeAsync(0);

    const vegCalls = network.fetch.mock.calls.filter(c => c[0].endpoint === 'vegetable_prices');
    expect(vegCalls.map(c => ({ page: c[0].page, limit: c[0].limit }))).toEqual([
      { page: 1, limit: 100 },
      { page: 2, limit: 100 },
      { page: 3, limit: 100 },
    ]);
    expect(feed.aggregated).toBe(true);
    expect(feed.response?.data.items.map(item => item.id)).toEqual(['p1-1', 'p1-2', 'p2-1', 'p3-1']);
    expect(feed.response?.source).toBe('network_fresh');
    expect(feed.response?.expiresAt).toBe(Date.now() + 30_000);
    expect(feed.response?.cooldownUntil).toBe(Date.now() + 3000);

    // Switching back to single-page mode clears aggregated flag and fetches only the requested page.
    aggregateAllPages = false;
    request = { endpoint: 'vegetable_prices', page: 1, limit: 24, sort: 'price', order: 'desc' };
    harness.render();
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.aggregated).toBe(false);
    expect(feed.response?.data.items.map(item => item.id)).toEqual(['p1-1', 'p1-2']);
  });

  it('aborts remaining page fetches when the request changes mid-aggregation', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(Date.parse('2026-12-08T13:00:00+08:00'));
    vi.stubGlobal('window', { setTimeout, clearTimeout, setInterval, clearInterval });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });

    let resolvePage1!: (value: AggregatorFetchResponse<AggregatorListData>) => void;
    network.fetch.mockImplementation((req: AggregatorFetchRequest) => {
      if (req.endpoint === 'featured_flowers' && req.page === 1) {
        return new Promise<AggregatorFetchResponse<AggregatorListData>>(resolve => { resolvePage1 = resolve; });
      }
      return Promise.resolve({
        endpoint: req.endpoint,
        windowKey: aggregatorWindowKey(req.endpoint),
        expiresAt: Date.now() + 60_000,
        data: { items: [{ id: `other-${req.page ?? 1}` }], pagination: { page: 1, limit: 24, total: 1 } },
      } as AggregatorFetchResponse<AggregatorListData>);
    });
    network.clear.mockResolvedValue({});

    let request: AggregatorFetchRequest = { endpoint: 'featured_flowers', page: 1, limit: LOCAL_SEARCH_PAGE_LIMIT };
    let aggregateAllPages = true;
    let feed!: ReturnType<typeof useAggregatorFeed>;
    harness.render = () => { harness.begin(); feed = useAggregatorFeed(request, { aggregateAllPages }); harness.flush(); };

    harness.render();
    await vi.advanceTimersByTimeAsync(0);

    // Switch channel before page 1 resolves.
    request = { endpoint: 'wanted_items', page: 1, limit: 24 };
    aggregateAllPages = false;
    harness.render();
    await vi.advanceTimersByTimeAsync(0);

    // Resolving stale page 1 (which advertises 3 pages) must NOT fetch page 2 or overwrite wanted_items.
    resolvePage1({
      endpoint: 'featured_flowers',
      cacheKey: 'featured_flowers:1',
      source: 'network_fresh',
      stale: false,
      degradedReason: null,
      fetchedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      cooldownUntil: 0,
      etag: null,
      upstreamStatus: 200,
      windowKey: '',
      data: { items: [{ id: 'stale-1' }], pagination: { page: 1, limit: 1, total: 3, totalPages: 3 } },
    });
    await vi.advanceTimersByTimeAsync(0);

    const flowerCalls = network.fetch.mock.calls.filter(c => c[0].endpoint === 'featured_flowers');
    expect(flowerCalls).toHaveLength(1);
    expect(feed.response?.endpoint).toBe('wanted_items');
    expect(feed.aggregated).toBe(false);
  });

  it('discards cross-window aggregated responses when a reset boundary occurs mid-scan', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(Date.parse('2026-12-08T19:59:59+08:00'));
    vi.stubGlobal('window', { setTimeout, clearTimeout, setInterval, clearInterval });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });

    network.fetch.mockImplementation(async (req: AggregatorFetchRequest) => {
      if (req.endpoint === 'vegetable_preset') {
        return { endpoint: req.endpoint, windowKey: aggregatorWindowKey(req.endpoint), data: { crops: [] } };
      }
      if (req.page === 1) {
        return {
          endpoint: req.endpoint,
          windowKey: '2026-12-08#12',
          expiresAt: Date.now() + 60_000,
          data: { items: [{ id: 'old-win' }], pagination: { page: 1, limit: 1, total: 2, totalPages: 2 } },
        } as AggregatorFetchResponse<AggregatorListData>;
      }
      // Window rolls over to #20 before page 2 returns.
      vi.setSystemTime(Date.parse('2026-12-08T20:00:00+08:00'));
      return {
        endpoint: req.endpoint,
        windowKey: '2026-12-08#20',
        expiresAt: Date.now() + 60_000,
        data: { items: [{ id: 'new-win' }], pagination: { page: 2, limit: 1, total: 2, totalPages: 2 } },
      } as AggregatorFetchResponse<AggregatorListData>;
    });
    network.clear.mockResolvedValue({});

    const request: AggregatorFetchRequest = { endpoint: 'vegetable_prices', page: 1, limit: LOCAL_SEARCH_PAGE_LIMIT };
    let feed!: ReturnType<typeof useAggregatorFeed>;
    harness.render = () => { harness.begin(); feed = useAggregatorFeed(request, { aggregateAllPages: true }); harness.flush(); };

    harness.render();
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.response).toBeNull();
    expect(feed.aggregated).toBe(false);
  });

  it('respects maxPages cap and preserves search query when preserveSearch is enabled for shop filtering', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(Date.parse('2026-12-16T10:00:00+08:00'));
    vi.stubGlobal('window', { setTimeout, clearTimeout, setInterval, clearInterval });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });

    network.fetch.mockImplementation(async (req: AggregatorFetchRequest) => {
      const p = req.page ?? 1;
      return {
        endpoint: req.endpoint,
        cacheKey: `${req.endpoint}:${p}`,
        source: 'network_fresh',
        stale: false,
        degradedReason: null,
        fetchedAt: Date.now(),
        expiresAt: Date.now() + 120_000,
        cooldownUntil: 0,
        etag: null,
        upstreamStatus: 200,
        windowKey: aggregatorWindowKey(req.endpoint),
        data: {
          items: [{ id: `s-${p}`, item_name: `冬日发饰-${p}`, catalog_category: '服饰' }],
          pagination: { page: p, limit: 50, total: 1000, totalPages: 20 },
        },
      } as AggregatorFetchResponse<AggregatorListData>;
    });
    network.clear.mockResolvedValue({});

    const request: AggregatorFetchRequest = { endpoint: 'shop_items', page: 1, limit: LOCAL_SEARCH_PAGE_LIMIT, search: '冬日' };
    let feed!: ReturnType<typeof useAggregatorFeed>;
    harness.render = () => {
      harness.begin();
      feed = useAggregatorFeed(request, { aggregateAllPages: true, maxPages: 3, preserveSearch: true });
      harness.flush();
    };

    harness.render();
    await vi.advanceTimersByTimeAsync(0);

    const shopCalls = network.fetch.mock.calls.filter(c => c[0].endpoint === 'shop_items');
    expect(shopCalls.map(c => ({ page: c[0].page, search: c[0].search }))).toEqual([
      { page: 1, search: '冬日' },
      { page: 2, search: '冬日' },
      { page: 3, search: '冬日' },
    ]);
    expect(feed.aggregated).toBe(true);
    expect(feed.response?.data.items.map(i => i.id)).toEqual(['s-1', 's-2', 's-3']);
    expect(feed.response?.data.pagination.upstreamTotal).toBe(1000);
  });
});

it('keeps distinct products without record IDs across overlapping shop pages', async () => {
  network.fetch.mockImplementation(async ({ page }) => ({
    endpoint: 'shop_items', windowKey: aggregatorWindowKey('shop_items'),
    data: {
      grouped: true, pagination: { page, total: 3, totalPages: 2, limit: 2 },
      items: (page === 1 ? ['灯', '椅'] : ['椅', '桌']).map(item_name => ({ item_name, codes: [] })),
    },
  }));
  const result = await fetchAggregatedPages({
    endpoint: 'shop_items', shop: { kind: 'products' },
  }, false, () => false, 2, false);
  expect(result?.data.items.map(i => i.item_name)).toEqual(['灯', '椅', '桌']);
});

it('appends CN products once per page and ignores a late batch after search changes', async () => {
  vi.stubGlobal('window', { setInterval, clearInterval });
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
  let request: AggregatorFetchRequest = { endpoint: 'shop_items', shop: { kind: 'products' }, page: 1 };
  let finish!: () => void;
  network.fetch.mockImplementation(async ({ page, search }) => {
    if (page === 3) await new Promise<void>(resolve => { finish = resolve; });
    return { endpoint: 'shop_items', windowKey: aggregatorWindowKey('shop_items'), data: {
      grouped: true, pagination: { page, limit: 2, total: search ? 1 : 6 },
      items: (search ? [search] : [page, page + 1]).map(item_name => ({ item_name })),
    } };
  });
  let feed!: ReturnType<typeof useAggregatorFeed>;
  harness.render = () => { harness.begin(); feed = useAggregatorFeed(request); harness.flush(); };
  harness.render();
  await vi.waitFor(() => expect(feed.hasNextPage).toBe(true));
  await Promise.all([feed.load(false, true), feed.load(false, true)]);
  expect(network.fetch).toHaveBeenCalledTimes(2);
  expect(feed.response?.data.items.map(item => item.item_name)).toEqual([1, 2, 3]);
  const pending = feed.load(false, true);
  request = { ...request, search: '星球' };
  harness.render();
  finish();
  await pending;
  await vi.waitFor(() => expect(feed.response?.data.items).toEqual([{ item_name: '星球' }]));
  expect(feed.hasNextPage).toBe(false);
});

it('switches directly to loading or a fresh matching channel without painting a false empty state', async () => {
  vi.stubGlobal('window', { setInterval, clearInterval });
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
  network.fetch.mockImplementation(async ({ endpoint }) => ({
    endpoint, windowKey: aggregatorWindowKey(endpoint), expiresAt: Date.now() + 60_000,
    data: { items: [{ id: endpoint }] },
  }));
  let request: AggregatorFetchRequest = { endpoint: 'wanted_items' };
  let feed!: ReturnType<typeof useAggregatorFeed>;
  harness.render = () => { harness.begin(); feed = useAggregatorFeed(request); harness.flush(); };
  harness.render();
  await vi.waitFor(() => expect(feed.loading).toBe(false));
  request = { endpoint: 'consignment_items' };
  harness.render();
  expect(feed.loading).toBe(true);
  expect(feed.response).toBeNull();
  await vi.waitFor(() => expect(feed.loading).toBe(false));
  request = { endpoint: 'wanted_items' };
  harness.render();
  expect(feed.response?.data.items[0].id).toBe('wanted_items');
  await vi.waitFor(() => expect(feed.loading).toBe(false));
  request = { endpoint: 'consignment_items', source: 'gameta_asia' };
  harness.render();
  expect(feed.response).toBeNull();
  await vi.waitFor(() => expect(feed.loading).toBe(false));
});

it('grows product batches at aligned offsets until the catalog ends', async () => {
  vi.stubGlobal('window', { setInterval, clearInterval });
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
  const request: AggregatorFetchRequest = { endpoint: 'shop_items', shop: { kind: 'products' }, page: 1, limit: 25 };
  network.fetch.mockImplementation(async ({ page, limit }) => {
    const start = (page - 1) * limit;
    return { endpoint: 'shop_items', windowKey: aggregatorWindowKey('shop_items'), data: {
      grouped: true, pagination: { page, limit, total: 211 },
      items: Array.from({ length: Math.min(limit, 211 - start) }, (_, i) => ({ item_name: String(start + i) })),
    } };
  });
  let feed!: ReturnType<typeof useAggregatorFeed>;
  harness.render = () => { harness.begin(); feed = useAggregatorFeed(request); harness.flush(); };
  harness.render();
  await vi.waitFor(() => expect(feed.hasNextPage).toBe(true));
  for (let i = 0; i < 4; i++) await feed.load(false, true);
  expect(network.fetch.mock.calls.map(([q]) => [q.page, q.limit])).toEqual([[1, 25], [2, 25], [2, 50], [2, 100], [3, 100]]);
  expect(feed.response?.data.items.map(item => item.item_name)).toEqual(Array.from({ length: 211 }, (_, i) => String(i)));
  expect(feed.hasNextPage).toBe(false);
});

it('keeps different products on one rack while dropping overlaps between trading batches', async () => {
  vi.stubGlobal('window', { setInterval, clearInterval });
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
  const request: AggregatorFetchRequest = { endpoint: 'consignment_items', page: 1, limit: 2 };
  network.fetch.mockImplementation(async ({ page }) => ({
    endpoint: request.endpoint, windowKey: aggregatorWindowKey(request.endpoint), data: {
      pagination: { page, limit: 2, total: 4 },
      items: (page === 1 ? ['苹果', '蓝莓'] : ['蓝莓', '菠萝']).map(item_name => ({ id: 'rack', item_name })),
    },
  }));
  let feed!: ReturnType<typeof useAggregatorFeed>;
  harness.render = () => { harness.begin(); feed = useAggregatorFeed(request); harness.flush(); };
  harness.render();
  await vi.waitFor(() => expect(feed.hasNextPage).toBe(true));
  await feed.load(false, true);
  expect(feed.response?.data.items.map(item => item.item_name)).toEqual(['苹果', '蓝莓', '菠萝']);
  expect(feed.hasNextPage).toBe(false);
});
