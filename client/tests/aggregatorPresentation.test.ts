import type { AggregatorSource } from '@/types/config';
import { catalogTagLabel } from '@/i18n/catalogLabels';
import i18n from '@/i18n';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AggregatorPage, { WantedMatchesDialog } from '../src/components/AggregatorPage';
vi.mock('@/components/ui/Modal', () => ({ ModalPortal: ({ children }: { children: unknown }) => children, useModalFocusTrap: vi.fn() }));
import { marketItemName } from '../src/components/aggregator/aggregatorLocale';
import { aggregatorWindowKey } from '../src/services/aggregatorService';
import { getItemDisplayPrice, getVegetableReportTarget } from '../src/components/aggregator/aggregatorUtils';
import { mergeVegetablePlayers } from '../src/services/aggregatorService';
import type { AggregatorItem } from '../src/market/contract';

const htmlText = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const fixture = vi.hoisted(() => ({ shell: null as Record<string, unknown> | null, channel: 'shop', view: 'card', source: 'cn' as AggregatorSource, reset: false, response: null as unknown, owners: {} as Record<string, string>, now: Date.parse('2026-12-08T12:00:00+08:00') }));
vi.mock('../src/components/shell/ShellContext', async importOriginal => ({
  ...await importOriginal<typeof import('../src/components/shell/ShellContext')>(),
  useOptionalShell: () => fixture.shell,
}));
vi.mock('../src/stores/appStore', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/stores/appStore')>();
  const mockStore = Object.assign(
    (selector?: (state: Record<string, unknown>) => unknown) => {
      const state = { ...actual.useAppStore.getState(), gameServer: fixture.source?.replace("gameta_", "") };
      return selector ? selector(state) : state;
    },
    actual.useAppStore,
  );
  return { ...actual, useAppStore: mockStore };
});
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useState: (initial: unknown) => {
    if (initial === 'shop') return [fixture.channel, vi.fn()];
    return actual.useState(initial as never);
  } };
});
vi.mock('../src/components/aggregator/useAggregatorFeed', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/components/aggregator/useAggregatorFeed')>();
  return { ...actual, useAggregatorFeed: () => ({ response: fixture.response, aggregated: fixture.channel === 'vegetable_price' || fixture.source !== 'cn', loading: false, error: '', reset: fixture.reset, now: fixture.now, status: null, crops: [], hot: [], load: vi.fn(), updateItem: vi.fn(), resetPending: fixture.reset }) };
});
vi.mock('../src/services/aggregatorService', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/services/aggregatorService')>();
  return { ...actual, getAggregatorOwnerTokens: () => fixture.owners };
});
vi.mock('../src/components/aggregator/aggregatorUtils', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/components/aggregator/aggregatorUtils')>();
  return { ...actual, loadSavedViewMode: () => fixture.view };
});
function response(endpoint: string, items: AggregatorItem[]) {
  return { endpoint, windowKey: aggregatorWindowKey(endpoint as 'shop_items', fixture.now, fixture.source), cooldownUntil: 0, source: 'network_fresh', stale: false, data: { items, pagination: { total: items.length } } };
}
beforeEach(() => { fixture.shell = null; fixture.channel = 'shop'; fixture.view = 'card'; fixture.source = 'cn'; fixture.reset = false; fixture.response = null; fixture.owners = {}; });
describe('F-01 reset wording', () => {
  it('renders one reset notice without exposing the internal cache window', () => {
    fixture.channel = 'vegetable_price'; fixture.reset = true;
    const html = renderToStaticMarkup(createElement(AggregatorPage));
    const resetNotice = i18n.t('aggregator.resetNotice').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    expect(html.match(new RegExp(resetNotice, 'g'))).toHaveLength(1);
    expect(html).not.toContain('2026-12-08#12');
  });
  it('shows the accepted current-window data without the reset notice', () => {
    fixture.channel = 'vegetable_price'; fixture.response = response('vegetable_prices', [{ id: 'new', crops_data: '小麦:24' }]);
    const html = renderToStaticMarkup(createElement(AggregatorPage));
    expect(html).toContain(marketItemName('小麦', i18n.language)); expect(html).not.toContain(i18n.t('aggregator.resetNotice'));
  });
});
describe('F-02 catalog price and metadata', () => {
  it.each(['card', 'list'])('renders catalog fallback and category in %s without null or fabricated zero', view => {
    fixture.view = view; fixture.response = response('shop_items', [{ id: 'catalog', item_name: 'fixture', price: null, catalog_price: 540, catalog_category: '家具', notes: null }]);
    const html = renderToStaticMarkup(createElement(AggregatorPage));
    expect(html).toContain('540'); expect(html).toContain(i18n.t('aggregator.currency')); expect(html).toContain(catalogTagLabel('家具', i18n.language)); expect(html).not.toContain('null');
    fixture.response = response('shop_items', [{ id: 'no-price', item_name: 'fixture', price: null, catalog_price: null, notes: null }]);
    expect(renderToStaticMarkup(createElement(AggregatorPage))).not.toContain(i18n.t('aggregator.price'));
  });
  it('preserves explicit zero, prefers item price and rejects absent/invalid prices', () => {
    expect(getItemDisplayPrice({ id: 1, price: 0, catalog_price: 540 })).toBe(0);
    expect(getItemDisplayPrice({ id: 1, price: '100', catalog_price: 540 })).toBe(100);
    for (const item of [{ id: 1 }, { id: 1, price: null }, { id: 1, price: '' }, { id: 1, price: ' ' }, { id: 1, price: 'NaN' }]) expect(getItemDisplayPrice(item)).toBeNull();
  });
  it('renders the shop multi-condition filter bar and item attribute chips only on the shop channel', () => {
    fixture.channel = 'shop';
    fixture.response = response('shop_items', [{
      id: 'item-1',
      item_name: '冬日雪宴发饰',
      catalog_category: '服饰',
      catalog_subcategory: '饰品',
      catalog_item_type: '头饰',
      catalog_colors: '|蓝色|粉色|',
      catalog_materials: '|布艺|',
      catalog_style: '浪漫',
      catalog_quality: '紫色',
    }]);
    const shopHtml = renderToStaticMarkup(createElement(AggregatorPage));
    expect(shopHtml).toContain('data-testid="aggregator-shop-filter-bar"');
    expect(shopHtml).toContain('data-testid="shop-filter-uncollected"');
    expect(shopHtml).toContain('data-testid="shop-filter-clear-all"');
    expect(shopHtml).toContain(catalogTagLabel('服饰', i18n.language));
    expect(shopHtml).toContain('data-shop-item-attrs="true"');
    expect(shopHtml).toContain(catalogTagLabel('蓝色', i18n.language));
    expect(shopHtml).toContain(catalogTagLabel('粉色', i18n.language));
    expect(shopHtml).toContain(catalogTagLabel('布艺', i18n.language));
    expect(shopHtml).toContain(catalogTagLabel('浪漫', i18n.language));

    fixture.channel = 'wanted';
    fixture.response = response('wanted_items', [{ id: 'w-1', item_name: '求购木材' }]);
    const wantedHtml = renderToStaticMarkup(createElement(AggregatorPage));
    expect(wantedHtml).not.toContain('data-testid="aggregator-shop-filter-bar"');
  });
});
describe('a search handed over by a handbook', () => {
  it.each([['consignment', false], ['shop', true]] as const)('opens in the %s channel', (channel, shop) => {
    fixture.shell = { aggregatorInitialSearch: '苹果', aggregatorInitialChannel: channel };
    const html = renderToStaticMarkup(createElement(AggregatorPage));
    expect(html).toContain(`value="${htmlText(marketItemName('苹果', i18n.language))}"`);
    expect(html.includes('data-testid="aggregator-shop-filter-bar"')).toBe(shop);
  });
});
describe('F-03 player grouping retains all original interactions', () => {
  const rows = [{ id: 'a', author_uid: '123456789', star_code: 'AB12CD34', crops_data: '小麦:24', likes: 2 }, { id: 'b', author_uid: '123456789', star_code: 'AB12CD34', crops_data: '辣椒:19', likes: 3 }, { id: 'c', star_code: 'CD34EF56', crops_data: '水稻:6' }];
  it.each(['card', 'list'])('merges the same player in %s and keeps both per-item likes and own deletes', view => {
    fixture.channel = 'vegetable_price'; fixture.view = view; fixture.owners = { a: 'fixture-a', b: 'fixture-b' }; fixture.response = response('vegetable_prices', rows);
    const html = renderToStaticMarkup(createElement(AggregatorPage));
    expect(html.match(/<article/g)).toHaveLength(2);
    expect(html).toContain(marketItemName('小麦', i18n.language));
    expect(html).toContain(marketItemName('辣椒', i18n.language));
    expect(html).toContain(marketItemName('水稻', i18n.language));
    expect(html).toContain('data-vegetable-record="a"'); expect(html).toContain('data-vegetable-record="b"');
    const deleteLabel = i18n.t('common.delete').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const likeLabel = i18n.t('aggregator.like').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    expect(html.match(new RegExp(deleteLabel, 'g'))).toHaveLength(2);
    expect(html.match(new RegExp(`aria-label="${likeLabel}`, 'g'))).toHaveLength(3);
    expect(html).not.toContain('fixture-a'); expect(html).not.toContain('fixture-b');
  });
  it('keeps each repeated price next to its own ticket actions', () => {
    fixture.channel = 'vegetable_price';
    fixture.response = response('vegetable_prices', [
      { id: 'first', star_code: 'AB12CD34', crops_data: '辣椒:9' },
      { id: 'second', star_code: 'AB12CD34', crops_data: '辣椒:8' },
    ]);
    const html = renderToStaticMarkup(createElement(AggregatorPage));
    expect(html).toContain('>9</strong><div data-vegetable-record="first"');
    expect(html).toContain('>8</strong><div data-vegetable-record="second"');
  });
  it.each(['card', 'list'])('keeps the same crop price layout for both sources in %s', view => {
    fixture.channel = 'vegetable_price';
    fixture.view = view;
    fixture.response = response('vegetable_prices', rows);
    const domestic = renderToStaticMarkup(createElement(AggregatorPage));
    fixture.source = 'gameta_asia';
    const international = renderToStaticMarkup(createElement(AggregatorPage));
    // Compare crop labels and prices independently of CN-only action controls.
    const prices = (html: string) => Array.from(html.matchAll(/<dl[^>]*>(.*?)<\/dl>/g),
      ([, content]) => content.match(/<dt[^>]*>.*?<\/dt><dd[^>]*>.*?<\/dd>/g));
    const columns = prices(domestic);
    expect(columns).toHaveLength(2);
    expect(columns[0]).toHaveLength(3);
    expect(columns[1]).toHaveLength(3);
    expect(prices(international)).toEqual(columns);
    expect(international).not.toContain('data-vegetable-record=');
  });
  it('preserves server order and all original record IDs after filtering/grouping', () => {
    const groups = mergeVegetablePlayers([...rows].reverse());
    expect(groups.map(g => g.key)).toEqual(['star:CD34EF56', 'uid:123456789']);
    expect(groups[1].items.map(i => i.id)).toEqual(['b', 'a']);
    expect(groups[1].crops.map(c => c.price)).toEqual([19, 24]);
  });
  it('keeps each market percentage with its own price and omits absent percentages', () => {
    fixture.channel = 'vegetable_price';
    fixture.source = 'gameta_us';
    fixture.response = response('vegetable_prices', [{
      id: 'us', star_code: 'USA-ABCD1234', crops_data: JSON.stringify([
        { crop: '土豆', price: 40, pct: 67 }, { crop: '辣椒', price: 6, pct: -50 }, { crop: '草莓', price: 31 },
      ]),
    }]);
    const html = renderToStaticMarkup(createElement(AggregatorPage));
    const prices = Array.from(html.matchAll(/<dd[^>]*>(.*?)<\/dd>/g), match => ({
      price: match[1].match(/<strong[^>]*>(\d+)/)?.[1],
      pct: match[1].match(/[+-]?\d+%/)?.[0],
    }));
    expect(prices).toEqual([
      { price: '40', pct: '+67%' },
      { price: '6', pct: '-50%' },
      { price: '31', pct: undefined },
    ]);
  });
  it('pairs crop names with prices and hides redundant upstream star-code/UID content notes', () => {
    fixture.channel = 'vegetable_price';
    fixture.view = 'card';
    fixture.response = response('vegetable_prices', [
      { id: 'v5', star_code: 'ABCD1235', crops_data: '土豆:42', content: '星空码: ABCD1235 | UID: 100123456' },
      { id: 'v3', star_code: 'ABCD1234', crops_data: '辣椒:35', content: '辣椒：35' },
      { id: 'v4', star_code: 'ABCD1235', crops_data: '辣椒:36', content: '今日菜价' },
      { id: 'v1', author_name: 'Millet', star_code: 'NQHY2P8G', crops_data: '辣椒:24', content: '星空码: NQHY2P8G' },
      { id: 'v2', author_name: 'Alice', star_code: 'AB12CD34', crops_data: '番茄:46', content: '开岛到晚市前' },
    ]);
    const html = renderToStaticMarkup(createElement(AggregatorPage));
    expect(html).toMatch(new RegExp(`<span[^>]*>${marketItemName('辣椒', i18n.language)}</span>`));
    expect(html).toMatch(new RegExp(`<span[^>]*>${marketItemName('番茄', i18n.language)}</span>`));
    expect(html).not.toContain('星空码: NQHY2P8G');
    expect(html).not.toContain('星空码: ABCD1235 | UID: 100123456');
    expect(html).not.toContain('辣椒：35');
    expect(html).not.toContain('今日菜价');
    expect(html).toContain('开岛到晚市前');
  });
});
describe('Market theme integration', () => {
  it('uses the shared primary button and preserves channel actions', async () => {
    const prevLang = i18n.language;
    const html = renderToStaticMarkup(createElement(AggregatorPage));
    expect(html).toContain('mp-action mp-action-primary');
    expect(html).not.toContain('!bg-accent !text-on-accent');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('data-testid="aggregator-tab-rail"');
    expect(html).toContain(i18n.t('aggregator.channels.featured_flower'));
    expect(html).toContain(`aria-label="${i18n.t('aggregator.identityTitle')}"`);
    fixture.source = 'gameta_asia';
    fixture.response = response('shop_items', [
      { id: 'glenn-cat-30161', item_name: '苹果', price: 120, item_count: 14, gameta_catalog_item: true },
    ]);
    try {
      const externalHtml = renderToStaticMarkup(createElement(AggregatorPage));
      expect(externalHtml).not.toContain(i18n.t('aggregator.openSite'));
      expect(externalHtml).not.toContain(i18n.t('aggregator.channels.featured_flower'));
      expect(externalHtml).not.toContain('06:00 ·');
      expect(externalHtml).toContain(htmlText(i18n.t('aggregator.publishExternalHint')));
      expect(externalHtml).toContain(htmlText(i18n.t('aggregator.planetCount', { count: 14 })));
      expect(externalHtml).toContain(htmlText(i18n.t('aggregator.viewSellers')));
      expect(externalHtml).not.toContain(htmlText(i18n.t('aggregator.noCode')));

      fixture.channel = 'vegetable_price';
      fixture.response = response('vegetable_prices', [
        { id: 'gm-p1', star_code: 'AA11BB22', crops_data: '番茄:45' },
      ]);
      const externalVegHtml = renderToStaticMarkup(createElement(AggregatorPage));
      expect(externalVegHtml).not.toContain(htmlText(i18n.t('aggregator.reportPriceCheck')));
      fixture.source = 'cn';
      const cnVegHtml = renderToStaticMarkup(createElement(AggregatorPage));
      expect(cnVegHtml).not.toContain(htmlText(i18n.t('aggregator.reportPriceCheck')));

      // Non-zh-CN locales must localize both crop titles and swap notes (e.g. "丰硕玉米 ×1").
      fixture.source = 'gameta_asia';
      fixture.channel = 'wanted';
      await i18n.changeLanguage('vi-VN');
      fixture.response = response('wanted_items', [
        { id: 'req-1', item_name: '奇异玉米', item_count: 1, notes: '丰硕玉米 ×1, 奇异甜瓜 ×1' },
      ]);
      const viWantedHtml = renderToStaticMarkup(createElement(AggregatorPage));
      expect(viWantedHtml).toContain('Ngô Kỳ Dị');
      expect(viWantedHtml).toContain('Ngô Tươi Tốt ×1, Dưa Lưới Kỳ Dị ×1');
      expect(viWantedHtml).not.toContain('丰硕玉米');

      fixture.channel = 'vegetable_price';
      await i18n.changeLanguage('en-US');
      fixture.response = response('vegetable_prices', [
        { id: 'gm-p2', star_code: 'AA11BB22', crops_data: '小麦:6,番茄:20,胡萝卜:48' },
      ]);
      const enVegHtml = renderToStaticMarkup(createElement(AggregatorPage));
      expect(enVegHtml).toMatch(/>Wheat<\/span>.*?<dd[^>]*><strong[^>]*>6<\/strong>.*>Tomato<\/span>.*?<dd[^>]*><strong[^>]*>20<\/strong>.*>Carrot<\/span>.*?<dd[^>]*><strong[^>]*>48<\/strong>/);
      expect(enVegHtml).not.toContain('小麦');

      await i18n.changeLanguage('ja-JP');
      const jaVegHtml = renderToStaticMarkup(createElement(AggregatorPage));
      expect(jaVegHtml).toMatch(/>小麦<\/span>.*?<dd[^>]*><strong[^>]*>6<\/strong>.*>トマト<\/span>.*?<dd[^>]*><strong[^>]*>20<\/strong>.*>ニンジン<\/span>.*?<dd[^>]*><strong[^>]*>48<\/strong>/);
      expect(jaVegHtml).not.toContain('番茄');
      expect(jaVegHtml).not.toContain('胡萝卜');

      await i18n.changeLanguage('ko-KR');
      const koVegHtml = renderToStaticMarkup(createElement(AggregatorPage));
      expect(koVegHtml).toMatch(/>밀<\/span>.*?<dd[^>]*><strong[^>]*>6<\/strong>.*>토마토<\/span>.*?<dd[^>]*><strong[^>]*>20<\/strong>.*>당근<\/span>.*?<dd[^>]*><strong[^>]*>48<\/strong>/);
      expect(koVegHtml).not.toContain('小麦');
      expect(koVegHtml).not.toContain('番茄');
      expect(koVegHtml).not.toContain('胡萝卜');
    } finally {
      fixture.channel = 'shop';
      fixture.source = 'cn';
      fixture.response = null;
      await i18n.changeLanguage(prevLang);
    }
  });
});

describe('wanted matches dialog', () => {
  const renderDialog = (items: AggregatorItem[]) => renderToStaticMarkup(createElement(WantedMatchesDialog, {
    items,
    onClose: () => {},
    itemName: item => String(item.item_name ?? ''),
    renderCode: (code, options) => createElement('button', { type: 'button', 'data-testid': 'match-code', 'data-active': String(options.active ?? true) }, code),
    renderUid: uid => createElement('span', { 'data-testid': 'match-uid' }, `UID ${uid}`),
    onOpenInChannel: () => {},
  }));

  it('shows match summary and channel jump actions when upstream matches omit star codes', async () => {
    const prevLang = i18n.language;
    try {
      await i18n.changeLanguage('zh-CN');
      const html = renderDialog([
        { id: 1, item_name: '苹果', author_name: 'Alice', author_uid: '10001', price: 120, sourceType: 'shop' },
        { id: 2, item_name: '草莓', author_name: 'Bob', author_uid: '10002', price: 80, sourceType: 'consignment' },
      ]);
      expect(html).toContain(i18n.t('aggregator.matchesSearchHint'));
      expect(html).not.toContain(i18n.t('aggregator.matchesHint'));
      expect(html).toContain('格连商店');
      expect(html).toContain('寄售物品');
      expect(html).toContain('Alice');
      expect(html).toContain(`120 ${i18n.t('aggregator.currency')}`);
      expect(html).toContain('Bob');
      expect(html).toContain(`80 ${i18n.t('aggregator.currency')}`);
      expect(html).toContain('去格连商店查看');
      expect(html).toContain('去寄售物品查看');
      expect(html).toContain('UID 10001');
      expect(html).toContain('UID 10002');
      expect(html).not.toContain(i18n.t('aggregator.noCode'));
    } finally {
      await i18n.changeLanguage(prevLang);
    }
  });

  it('shows matchesHint and star-code controls when a match carries starCode', async () => {
    const prevLang = i18n.language;
    try {
      await i18n.changeLanguage('zh-CN');
      const html = renderDialog([
        { id: 3, item_name: '苹果', author_name: 'Carol', price: 90, sourceType: 'shop', star_code: '', starCode: 'AB12CD34' },
      ]);
      expect(html).toContain(i18n.t('aggregator.matchesHint'));
      expect(html).not.toContain(i18n.t('aggregator.matchesSearchHint'));
      expect(html).toContain('AB12CD34');
      expect(html).toContain('data-testid="match-code"');
      expect(html).not.toContain('去格连商店查看');
    } finally {
      await i18n.changeLanguage(prevLang);
    }
  });
});

it('names vegetable listings using crops_data with related_name and caller fallback', () => {
  expect(getVegetableReportTarget({ id: '1', crops_data: '[{"crop":"草莓","price":150},{"crop":"水稻","price":10}]' }, '未命名')).toBe('草莓 150、水稻 10');
  expect(getVegetableReportTarget({ id: '2', related_name: '胡萝卜' }, '未命名')).toBe('胡萝卜');
  expect(getVegetableReportTarget({ id: '3', crops_data: 'invalid' }, '未命名')).toBe('未命名');
});
