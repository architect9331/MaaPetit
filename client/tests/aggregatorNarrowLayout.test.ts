import i18n from '@/i18n';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ShoppingList } from '../src/components/aggregator/ShoppingList';
import AggregatorPage from '../src/components/AggregatorPage';
import { aggregatorWindowKey } from '../src/services/aggregatorService';
import type { AggregatorChannel, AggregatorItem } from '../src/market/contract';

const fixture = vi.hoisted(() => ({
  channel: 'shop' as AggregatorChannel,
  activePanel: 'channel' as 'channel' | 'shoppingList',
  view: 'card' as 'card' | 'list',
  isMobile: true,
  isBelowLg: true,
  response: null as unknown,
  owners: {} as Record<string, string>,
  offers: [] as string[],
  shoppingList: [] as { itemName: string; catalogCategory?: string; catalogQuality?: string; quantity: number }[],
  now: Date.parse('2026-12-14T14:00:00+08:00'),
}));

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (initial === 'shop') return [fixture.channel, vi.fn()];
      if (initial === 'channel') return [fixture.activePanel, vi.fn()];
      return actual.useState(initial as never);
    },
  };
});


vi.mock('../src/hooks/useIsMobile', () => ({
  useIsMobile: () => fixture.isMobile,
  useMediaQuery: () => fixture.isBelowLg,
}));

vi.mock('../src/components/aggregator/useAggregatorFeed', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/components/aggregator/useAggregatorFeed')>();
  return {
    ...actual,
    useAggregatorFeed: () => ({
      response: fixture.response,
      aggregated: fixture.channel === 'vegetable_price',
      loading: false,
      error: '',
      reset: false,
      now: fixture.now,
      status: null,
      crops: ['番茄', '辣椒', '小麦'],
      load: vi.fn(),
      updateItem: vi.fn(),
      resetPending: false,
    }),
  };
});

vi.mock('../src/services/aggregatorService', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/services/aggregatorService')>();
  return {
    ...actual,
    getAggregatorOwnerTokens: () => fixture.owners,
  };
});

vi.mock('../src/components/aggregator/aggregatorUtils', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/components/aggregator/aggregatorUtils')>();
  return {
    ...actual,
    loadSavedViewMode: () => fixture.view,
    getMyWantedOfferIds: () => fixture.offers,
  };
});

vi.mock('@/aggregator/shoppingList', async importOriginal => {
  const actual = await importOriginal<typeof import('@/aggregator/shoppingList')>();
  return {
    ...actual,
    loadShoppingList: () => fixture.shoppingList,
  };
});

function makeResponse(endpoint: string, items: AggregatorItem[]) {
  return {
    endpoint,
    windowKey: aggregatorWindowKey(endpoint as 'shop_items', fixture.now),
    cooldownUntil: 0,
    source: 'network_fresh',
    stale: false,
    data: { items, pagination: { total: items.length } },
  };
}

beforeEach(() => {
  fixture.channel = 'shop';
  fixture.activePanel = 'channel';
  fixture.view = 'card';
  fixture.isMobile = true;
  fixture.isBelowLg = true;
  fixture.response = null;
  fixture.owners = {};
  fixture.offers = [];
  fixture.shoppingList = [];
});

describe('Issue #535 narrow-screen aggregator card density and hierarchy', () => {
  it('uses container-query grid breakpoints, compact shop cart/owner buttons, and hides empty mobile placeholders', () => {
    fixture.channel = 'shop';
    fixture.owners = { 'shop-1': 'tok-shop-1' };
    fixture.response = makeResponse('shop_items', [
      {
        id: 'shop-1',
        item_name: '复古绿色风衣（长款双排扣配金色徽章限定典藏版）',
        item_count: 2,
        price: 1280,
        catalog_category: '服饰',
        catalog_quality: '稀有',
        notes: '岛上一直开着，来之前可以点个赞，商店在广场右边第二排。',
        author_name: '星谷旅人超长昵称测试截断效果',
        star_code: 'AB12CD34',
        author_uid: '123456789',
        likes: 12,
        created_at: '2026-12-14T13:55:00+08:00',
      },
      {
        id: 'shop-empty-icon',
        item_name: '纯文字自定义未收录杂项测试商品',
        item_count: 1,
        price: 300,
        star_code: 'ZX98CV76',
        created_at: '2026-12-14T13:50:00+08:00',
      },
    ]);

    const html = renderToStaticMarkup(createElement(AggregatorPage));

    expect(html).toContain('@container');
    expect(html).toContain('data-item-visual="list"');
    expect(html).not.toContain('data-item-visual-empty="true"');

    // Card structure keeps price badge prominent, author+time aligned, and shop like+cart+close using compact buttons
    expect(html).toContain('data-aggregator-card="shop"');
    expect(html).toContain(i18n.t('aggregator.price'));
    expect(html).toContain('1280');
    expect(html).toContain(i18n.t('aggregator.addShoppingItem'));
    expect(html).toContain(i18n.t('aggregator.closePost'));
    expect(html).toContain('mp-btn mp-btn-sm');
    expect(html).toContain('line-clamp-2 lg:line-clamp-3');
    expect(html).toContain('<time');
  });

  it('edits the shared shopping quantity instead of the seller stock on each matching row', () => {
    fixture.channel = 'shop';
    fixture.shoppingList = [{ itemName: '复古绿色风衣', quantity: 17 }];
    fixture.response = makeResponse('shop_items', [
      { id: 'first', item_name: '复古绿色风衣', item_count: 2, price: 100 },
      { id: 'second', item_name: '复古绿色风衣', item_count: 7, price: 100 },
      { id: 'other', item_name: '玻璃花瓶', item_count: 3, price: 120 },
    ]);
    const html = renderToStaticMarkup(createElement(AggregatorPage));
    expect(html.match(/value="17"/g)).toHaveLength(2);
    expect(html).toContain(i18n.t('aggregator.addShoppingItem'));
  });

  it('shows quantities and actions for saved and custom shopping list items', () => {
    fixture.activePanel = 'shoppingList';
    fixture.shoppingList = [
      { itemName: '复古绿色风衣', catalogCategory: '服饰', catalogQuality: '稀有', quantity: 3 },
      { itemName: '纯文字自定义未收录收藏项', quantity: 3 },
    ];

    const html = renderToStaticMarkup(createElement(AggregatorPage));
    expect(html).toContain('value="3"');
    expect(html).toContain(i18n.t('aggregator.viewSellers'));
    expect(html).toContain(i18n.t('aggregator.removeShoppingItem'));
    expect(html).toContain(i18n.t('aggregator.quantity'));
  });

  it('shows pending counts on cart items and limits the separate panel to the selected product', () => {
    const render = (panelOpen: boolean) => renderToStaticMarkup(createElement(ShoppingList, {
      shopWindow: 0,
      selected: panelOpen ? '蓝莓' : null, closePanel: vi.fn(), notificationConfigured: true, onOpenNotificationSettings: vi.fn(),
      items: [{ itemName: '蓝莓', quantity: 4 }],
      nameOf: name => name, source: 'cn', onQuantity: vi.fn(), renderCode: vi.fn(),
      onReminder: vi.fn(), onSaveReminders: () => true,
      reminders: [
        { id: 'a', itemName: '蓝莓', remindAt: fixture.now },
        { id: 'b', itemName: ' 蓝莓 ', remindAt: fixture.now + 1000, sentAt: fixture.now },
        { id: 'c', itemName: '小麦', remindAt: fixture.now },
      ],
    }));
    const cart = render(false);
    expect(cart.match(/<article/g)).toHaveLength(1);
    expect(cart).toContain(i18n.t('aggregator.subscriptions.title') + ' 蓝莓 (1)');
    expect(cart).not.toContain('小麦');
    expect(cart).not.toContain('<time ');
    const html = render(true);
    const [items, reminders] = html.split('<aside');
    expect(items).not.toContain('<time ');
    expect(reminders).not.toContain('小麦');
    expect(reminders.match(/<time /g)).toHaveLength(2);
    expect(items.match(/<input /g)).toHaveLength(1);
    expect(items).toContain(i18n.t('aggregator.subscriptions.title') + ' 蓝莓 (1)');
    expect(items).not.toContain(i18n.t('aggregator.subscriptions.add'));
    expect(reminders).toContain(i18n.t('aggregator.subscriptions.add') + ' 蓝莓');
    expect(reminders).not.toContain(i18n.t('aggregator.subscriptions.itemPlaceholder'));
    expect(reminders).not.toContain('<h3');
    expect(html).toContain(i18n.t('aggregator.subscriptions.sent'));
    expect(html).toContain(i18n.t('aggregator.subscriptions.pending'));
    expect(reminders).not.toContain(i18n.t('aggregator.addShoppingItem'));
  });

  it('keeps multi-button consignment and wanted cards wrapped cleanly with header status badges', () => {
    fixture.channel = 'consignment';
    fixture.owners = { 'cons-own': 'tok-1' };
    fixture.response = makeResponse('consignment_items', [
      {
        id: 'cons-own',
        item_name: '草莓奶油蛋糕礼盒豪华限定款',
        item_count: 5,
        price: 980,
        status: 'active',
        star_code: 'CD56EF78',
        author_uid: '987654321',
        likes: 4,
        created_at: '2026-12-14T13:45:00+08:00',
      },
      {
        id: 'cons-closed',
        item_name: '原木桌椅套装',
        item_count: 1,
        price: 260,
        status: 'sold_out',
        star_code: 'GH90IJ12',
        created_at: '2026-12-14T13:40:00+08:00',
      },
    ]);

    const consHtml = renderToStaticMarkup(createElement(AggregatorPage));
    expect(consHtml).toContain('data-aggregator-card="consignment"');
    expect(consHtml).toContain(i18n.t('aggregator.mine'));
    const [activeCard, closedCard] = consHtml.split('</article>');
    for (const key of ['aggregator.soldOut', 'aggregator.soldOutRule'] as const) {
      expect(activeCard).toContain(i18n.t(key));
      expect(closedCard).not.toContain(i18n.t(key));
    }
    expect(consHtml).toContain(i18n.t('common.delete'));
    // Closed card surfaces status pill in header cleanly without duplicating completed text inline
    const completed = i18n.t('aggregator.completed').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    expect(consHtml.match(new RegExp(completed, 'g'))).toHaveLength(1);

    fixture.channel = 'wanted';
    fixture.owners = { 'want-own': 'tok-2' };
    fixture.offers = ['want-offered'];
    fixture.response = makeResponse('wanted_items', [
      {
        id: 'want-own',
        item_name: '急求石英、碎木与优质小麦种子',
        item_count: 10,
        price: 450,
        offer_count: 3,
        star_code: 'MN34OP56',
        created_at: '2026-12-14T13:30:00+08:00',
      },
      {
        id: 'want-offered',
        item_name: '求购番茄和辣椒若干',
        item_count: 6,
        star_code: 'QR78ST90',
        created_at: '2026-12-14T13:20:00+08:00',
      },
    ]);

    const wantedHtml = renderToStaticMarkup(createElement(AggregatorPage));
    expect(wantedHtml).toContain('data-aggregator-card="wanted"');
    expect(wantedHtml).toContain(i18n.t('aggregator.viewHelpers'));
    expect(wantedHtml).toContain(i18n.t('aggregator.offered'));
    expect(wantedHtml).toContain(i18n.t('aggregator.withdraw'));
  });

  it('omits empty footer action divider on closed featured_flower cards', () => {
    fixture.channel = 'featured_flower';
    fixture.response = makeResponse('featured_flowers', [
      {
        id: 'flower-closed',
        flower: '红帝王花',
        status: 'closed',
        author_name: '花房主理人',
        star_code: 'FL12AB34',
        created_at: '2026-12-14T13:10:00+08:00',
      },
    ]);

    const cardHtml = renderToStaticMarkup(createElement(AggregatorPage));
    expect(cardHtml).toContain('data-aggregator-card="featured_flower"');
    expect(cardHtml).toContain(i18n.t('aggregator.completed'));
    expect(cardHtml).not.toContain('pt-[9px] border-t border-border/60 min-w-0');

    fixture.view = 'list';
    const listHtml = renderToStaticMarkup(createElement(AggregatorPage));
    expect(listHtml).toContain('data-aggregator-list-row="featured_flower"');
    expect(listHtml).not.toContain('pt-[9px] border-t border-border/60 min-w-0');
  });

  it('uses stacked list rows below lg (mobile & 768-1023px) and keeps desktop table at lg+', () => {
    fixture.channel = 'vegetable_price';
    fixture.response = makeResponse('vegetable_prices', [
      {
        id: 'veg-1',
        author_name: '菜市场大户',
        star_code: 'VEG12345',
        author_uid: '345678901',
        crops_data: '番茄:48',
        likes: 15,
        created_at: '2026-12-14T13:58:00+08:00',
      },
      {
        id: 'veg-2',
        author_name: '菜市场大户',
        star_code: 'VEG12345',
        author_uid: '345678901',
        crops_data: '辣椒:27',
        likes: 4,
        created_at: '2026-12-14T13:56:00+08:00',
      },
    ]);

    const cardHtml = renderToStaticMarkup(createElement(AggregatorPage));
    expect(cardHtml).toContain('data-aggregator-card="vegetable_price"');
    expect(cardHtml).toContain('data-vegetable-record="veg-1"');
    expect(cardHtml).toContain('data-vegetable-record="veg-2"');
    expect(cardHtml).toContain(i18n.t('aggregator.reportRiskAction'));

    // The crop list adapts to its container at every viewport size.
    fixture.view = 'list';
    const listHtml = renderToStaticMarkup(createElement(AggregatorPage));
    expect(listHtml).toContain('data-aggregator-list-row="vegetable_price"');
    expect(listHtml).toContain('data-vegetable-record="veg-1"');
    expect(listHtml).toContain('data-vegetable-record="veg-2"');
    expect(listHtml).toContain(i18n.t('aggregator.reportRiskAction'));
    expect(listHtml).not.toContain('<table');
  });

  it('keeps mobile search bar full-width on row 1 and aligns 768px wrapped toolbar to top', () => {
    fixture.channel = 'shop';
    fixture.response = makeResponse('shop_items', [{ id: 's1', item_name: '小麦', price: 100 }]);

    fixture.isMobile = true;
    fixture.isBelowLg = true;
    const mobileHtml = renderToStaticMarkup(createElement(AggregatorPage));
    expect(mobileHtml).toContain('role="search" class="relative flex-1 min-w-0"');
    expect(mobileHtml).toContain('aria-label="' + i18n.t('aggregator.catalogSort') + '"');

    fixture.isMobile = false;
    fixture.isBelowLg = true;
    const desktopHtml = renderToStaticMarkup(createElement(AggregatorPage));
    expect(desktopHtml).toContain('flex-wrap lg:flex-nowrap items-start lg:items-center');
    expect(desktopHtml).toContain(`aria-label="${i18n.t('aggregator.identityTitle')}"`);
    expect(desktopHtml).toContain('aria-haspopup="menu"');
    expect(desktopHtml).toContain('mp-action');
    expect(desktopHtml).not.toContain('mp-header-action');
  });

  it('drops the 375px shell min-width floor when rendering the aggregator page so 320px viewports stay overflow-free', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const shellSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/shell/DesktopAppShell.tsx'),
      'utf8',
    );
    expect(shellSource).toContain("currentPage === 'aggregator' ? 'min-w-0' : 'min-w-[375px] md:min-w-0'");
  });
});
