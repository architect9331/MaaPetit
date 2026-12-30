import { beforeEach, expect, it, vi } from 'vitest';
import { fetchSellers } from '@/components/aggregator/shopSellers';
import { sortClientItems } from '@/components/aggregator/aggregatorUtils';
import { fetchAggregatedPages } from '@/market/listingPages';

vi.mock('@/market/listingPages', async importOriginal => ({
  ...await importOriginal<typeof import('@/market/listingPages')>(),
  fetchAggregatedPages: vi.fn(),
}));

const fetchPages = vi.mocked(fetchAggregatedPages);
beforeEach(() => { fetchPages.mockReset(); });

function listings(product: number, count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: 'glenn-' + product + '-' + index, item_name: '沁爽空调', star_code: product + 'X' + index,
  }));
}
function page(items: ReturnType<typeof listings>, windowKey = 'today') {
  return { data: { items }, windowKey } as Awaited<ReturnType<typeof fetchAggregatedPages>>;
}
const lookup = (name = '沁爽空调') => fetchSellers(undefined, name, 'gameta_us', 'en-US', 0, () => false);

it('retains both same-name products when only their combined count reaches 30', async () => {
  const rows = [...listings(1167, 16), ...listings(9901, 14)];
  fetchPages.mockResolvedValueOnce(page(rows));
  expect((await lookup()).rows).toEqual(rows);
  expect(fetchPages).toHaveBeenCalledOnce();
});

it('expands only capped products and matches a localized reminder against canonical names', async () => {
  const second = listings(9901, 3);
  fetchPages.mockResolvedValueOnce(page([...listings(1167, 30), ...second]))
    .mockResolvedValueOnce(page(listings(1167, 43)));
  expect((await lookup('Coolbreeze AC')).rows).toEqual([...listings(1167, 43), ...second]);
  expect(fetchPages.mock.calls.map(([request]) => request.search)).toEqual([expect.stringContaining('沁爽空调'), '#1167']);
});

it('keeps an expired lookup retryable, including a reset between preview and detail', async () => {
  fetchPages.mockResolvedValueOnce(null).mockResolvedValueOnce(page(listings(1167, 30)))
    .mockResolvedValueOnce(page(listings(1167, 32), 'tomorrow')).mockResolvedValueOnce(page([]));
  await expect(lookup()).rejects.toMatchObject({ code: 'WINDOW_RESET' });
  await expect(lookup()).rejects.toMatchObject({ code: 'WINDOW_RESET' });
  await expect(lookup()).resolves.toEqual({ rows: [], nextOffset: null });
});

it('keeps missing prices last while sorting zero and catalog prices numerically', () => {
  const items = [{ id: 'unknown' }, { id: 'zero', price: 0 }, { id: 'catalog', catalog_price: 7 }];
  expect(sortClientItems(items, 'priceAsc').map(row => row.id)).toEqual(['zero', 'catalog', 'unknown']);
  expect(sortClientItems(items, 'priceDesc').map(row => row.id)).toEqual(['catalog', 'zero', 'unknown']);
});
