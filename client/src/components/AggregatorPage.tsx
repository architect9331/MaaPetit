import { AGGREGATOR_SOURCES, type AggregatorSource } from '@/types/config';
import { aggregatorWindowStartMs } from '@/market/listingRules';
import { SortControl, selectedSort, type SortField } from './ui/SortControl';
import { CropPriceListings, cropLayout } from './aggregator/CropPriceListings';
import { VirtualMarketRows } from './aggregator/VirtualMarketRows';
import { GlennShop, shopLayout } from './aggregator/GlennShop';
import { preparePublicationStore } from '@/services/publicationStore';
import { SearchInput } from '@/components/ui/SearchInput';
import { Segmented } from './ui/Segmented';
import { PageFrame, PageHeader, PageHeaderTabs } from '@/components/ui/PageFrame';
import { ActionMenu, type ActionMenuItem } from './ui/ActionMenu';
import { Button } from './ui/Button';
import { useOptionalShell, type ShellContextValue } from './shell/ShellContext';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { flushSaveConfigAsync, useAppStore } from '@/stores/appStore';
import { invoke } from '@tauri-apps/api/core';
import { useWeixinSession } from '@/utils/weixinSession';
import { isTauri } from '@/utils/paths';
import { maskUid } from '@/utils/uid';
import { Clock, FunnelX, RefreshCw, Plus, ExternalLink, LayoutGrid, List, UserRound, Heart, ShoppingCart, Copy, ChevronLeft, ChevronRight, HandHeart, Check, PackageX, Flag, BellRing, ClipboardList, TrendingUp, House, Navigation, Loader2, Globe } from 'lucide-react';
import { useIsMobile, useMediaQuery } from '@/hooks/useIsMobile';
import { aggregatorFetch, aggregatorMutate, getAggregatorClientToken, getAggregatorIdentity, getAggregatorIdentityStore, getAggregatorOwnerTokens, setAggregatorOwnerToken, vegetablePrices, type CropPrice } from '@/services/aggregatorService';
import type { AggregatorChannel, AggregatorFetchResponse, AggregatorItem, AggregatorListData, AggregatorMutateRequest, WantedOffersData } from '@/market/contract';
import { marketCardGrid, shopCardGrid, CHANNEL_OWNER_ENDPOINT, FEATURED_FLOWER_TYPES, PAGE_SIZE_OPTIONS, buildAggregatorPageView, formatPagePrices, resetDuration, formatItemTimestamp, getChannelSiteUrl, getItemAuthorName, getItemAuthorUid, getItemStarCode, getItemLikes, getItemOfferCount, getItemDisplayPrice, nextChannelResetMs, loadSavedViewMode, saveViewMode, copyTextToClipboard, openExternalUrl, getMyWantedOfferIds, setMyWantedOfferId, validateIdentityInput, type AggregatorViewMode, type LocalItemOrder } from './aggregator/aggregatorUtils';
import { AggregatorDialog, Field, inputClass, buttonClass, primaryClass } from './aggregator/AggregatorDialog';
import { IdentityDialog, IdentityFields, IdentitySwitcher, PublishDialog } from './aggregator/AggregatorForms';
import { MyPostsDialog } from './aggregator/MyPostsDialog';
import { responseBelongsToWindow } from './aggregator/useAggregatorFeed';
import { resolveAggregatorItemIcons } from './aggregator/aggregatorIcons';
import { AggregatorItemVisual } from './aggregator/AggregatorItemVisual';
import type { TabRailItem } from './ui/TabRail';
import { catalogAttributeLabel, catalogTagLabel, marketItemName } from './aggregator/aggregatorLocale';
import { shopCatalogItems } from './aggregator/shopCatalogFallback';
import { AggregatorShopFilterBar } from './aggregator/AggregatorShopFilterBar';
import {
  clearShopFilterGroup,
  collectAggregatorShopFacets,
  CORE_SHOP_CATEGORIES,
  EMPTY_SHOP_FACETS,
  EMPTY_SHOP_FILTERS,
  extractShopItemMetadata,
  formatShopClassificationBadge,
  hasActiveShopFilters,
  removeShopFilterChip,
  SHOP_COLOR_SWATCHES,
  toggleShopFilterValue,
  type AggregatorShopFilters,
  type ShopFilterGroupKey,
} from './aggregator/aggregatorShopFilters';
import { loadShoppingList, MAX_SHOPPING_ITEMS, normalizeShoppingName, saveShoppingList, setShoppingQuantity, type ShoppingItem } from '@/aggregator/shoppingList';
import { QuantityControl, ReminderBadge, ShoppingList } from './aggregator/ShoppingList';
import { aggregatorLikeKey, loadAggregatorLikes, optimisticAggregatorLikeCount, rollbackAggregatorLikeCount, saveAggregatorLikes, setAggregatorLikeState } from './aggregator/aggregatorLikes';
import { ShoppingReminderDialog } from './aggregator/ShoppingReminderDialog';
import {
  AGGREGATOR_ITEM_SUBSCRIPTIONS_UPDATED,
  loadAggregatorItemSubscriptions,
  saveAggregatorItemSubscriptions,
} from '@/aggregator/aggregatorItemSubscriptions';
import type { AggregatorItemSubscription } from '@/aggregator/aggregatorItemSubscriptions';
import { AggregatorVegetablePriceSubscriptionsPanel } from './aggregator/AggregatorVegetablePriceSubscriptionsPanel';
import { AGGREGATOR_VEGETABLE_PRICE_SUBSCRIPTIONS_UPDATED, loadAggregatorVegetablePriceSubscriptions, saveAggregatorVegetablePriceSubscriptions } from '@/aggregator/aggregatorVegetablePriceSubscriptions';
import type { AggregatorVegetablePriceSubscription } from '@/aggregator/aggregatorVegetablePriceSubscriptions';
import clsx from 'clsx';
import { SelectDropdown } from './ui/SelectDropdown';
import { getAggregatorErrorKey, getVegetableReportTarget } from './aggregator/aggregatorUtils';
import { marketFor, useMarketFeed } from './aggregator/useMarketFeed';
import {
  getStarVisitAvailability,
  getStarVisitUnavailableHintKey,
  normalizeVisitStarCode,
  startOneClickStarVisit,
  stopStarVisit,
  useStarVisitStore,
  type StarVisitAvailability,
  type StarVisitState,
} from '@/services/starVisitService';

type Overlay = { type: 'reminder'; name: string } | { type: 'identity' } | { type: 'my_posts' } | { type: 'publish' } | { type: 'confirm'; item: AggregatorItem; action: AggregatorMutateRequest } | { type: 'help'; item: AggregatorItem } | { type: 'offers'; item: AggregatorItem } | { type: 'matches'; items: AggregatorItem[] } | { type: 'report_risk'; item: AggregatorItem } | null;
type AggregatorPanel = 'channel' | 'shoppingList' | 'priceSubscriptions';
const codeActionClass = 'inline-flex items-center justify-center gap-1 h-7 px-2 text-xs font-semibold hover:bg-[var(--mp-accent-soft)] transition-colors whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed';
const activeStatus = (item: AggregatorItem) => !['closed', 'fulfilled', 'sold_out', 'sold', 'completed'].includes(String(item.status ?? 'active'));
const EMPTY_OWNERS: Record<string, string> = {};

const tradeCardLayout = 'mp-card min-w-0 p-3 flex flex-col gap-2';
const tradeItemLayout = 'flex items-center gap-2 min-w-0 @min-[480px]:@max-[680px]:col-span-full';
const flowerLayout = 'flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0';
const flowerCardLayout = `mp-card p-3 ${flowerLayout}`;
const flowerRowLayout = `px-3 py-1.5 ${flowerLayout}`;
const tradeRowLayout = 'grid items-center gap-x-3 gap-y-1 min-w-0 px-3 py-1.5 @min-[480px]:grid-cols-[minmax(0,1fr)_156px] @min-[680px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_156px]';

function MarketSkeleton({ view, channel, writable, count }: {
  channel: AggregatorChannel;
  view: AggregatorViewMode;
  writable: boolean;
  count: number;
}) {
  const { t } = useTranslation();
  const card = view === 'card';
  const shop = channel === 'shop';
  const crops = channel === 'vegetable_price';
  const flowers = channel === 'featured_flower';
  const container = card ? (shop ? shopCardGrid : marketCardGrid) : 'mp-card divide-y divide-border shrink-0 @container';
  const layout = shop ? shopLayout(view) : crops ? cropLayout(view, writable)
    : flowers ? (card ? flowerCardLayout : flowerRowLayout)
    : card ? tradeCardLayout : tradeRowLayout;
  const bar = 'rounded bg-text-muted/15';
  return <div className={container} aria-label={t('common.loading')}>
    {Array.from({ length: count }, (_, i) => (
      <div key={i} aria-hidden="true" className={`${layout} animate-pulse`}>
        {flowers ? <>
          <div className={`${bar} size-9`} /><div className={`${bar} h-4 w-16`} />
          <div className={`${bar} h-7 w-28 ms-auto`} />
        </> : !shop && !crops ? <>
          <div className={tradeItemLayout}><div className={`${bar} size-9`} /><div className={`${bar} w-1/2 h-4`} /></div>
          <div className={`${bar} h-4 w-1/2`} />
          <div className={`${bar} h-7 w-28 justify-self-end`} />
        </> : crops ? <>
          <div className={`grid grid-cols-3 items-center justify-items-center ${card ? 'flex-1' : 'h-8'}`}>
            {[0, 1, 2].map(index => <div key={index} className={`${bar} w-2/3 max-w-20 ${card ? 'h-9' : 'h-4'}`} />)}
          </div>
          <div className="flex items-center justify-end h-8"><div className={`${bar} w-32 h-6`} /></div>
        </> : <>
          <div className={`flex items-center gap-2 ${card ? 'flex-1 min-h-[50px]' : 'flex-[1_1_220px] min-h-9'}`}>
            <div className={`${bar} ${card ? 'size-[50px]' : 'size-9'}`} />
            <div className={`${bar} h-4 w-1/2`} />
          </div>
          <div className={`flex items-center justify-between h-9 ${card ? '' : 'w-[458px] max-w-full ms-auto'}`}>
            <div className={`${bar} w-1/3 h-6`} /><div className={`${bar} w-12 h-4`} />
          </div>
        </>}
      </div>
    ))}
  </div>;
}

function ResetCountdown({ resetAt, hint }: { resetAt: number; hint: string }) {
  const { t, i18n } = useTranslation();
  const [now, setNow] = useState(Date.now);
  const remaining = resetAt - now;
  useEffect(() => {
    if (remaining <= 0) return;
    const step = remaining > 60_000 ? 60_000 : 1000;
    const timer = window.setTimeout(() => setNow(Date.now()), remaining % step + 1);
    return () => window.clearTimeout(timer);
  }, [remaining]);
  const duration = useMemo(() => resetDuration(remaining, i18n.language), [remaining, i18n.language]);
  return <span className="hidden xl:inline-flex items-center gap-1 text-xs text-text-muted tabular-nums whitespace-nowrap" data-mp-tooltip={hint}>
    <Clock size={14} aria-hidden />{t('aggregator.resetRemaining', { duration })}
  </span>;
}

export function AggregatorRoute() {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let active = true;
    preparePublicationStore().catch(() => {
      if (active) toast.error(tRef.current('aggregator.publicationUnavailable'));
    }).finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, []);
  return ready ? <AggregatorPage /> : null;
}

export default function AggregatorPage() {
  const shell = useOptionalShell();
  return <MarketContent initialSearch={shell?.aggregatorInitialSearch ?? ''}
    initialPanel={shell?.aggregatorInitialPanel} clearInitialSearch={shell?.clearAggregatorInitialSearch} />;
}

// Keep shell-only changes (especially automatic sidebar collapse) out of the catalog.
const MarketContent = memo(function MarketContent({ initialSearch, initialPanel, clearInitialSearch }: {
  initialSearch: string;
  initialPanel?: ShellContextValue['aggregatorInitialPanel'];
  clearInitialSearch?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const isMobile = useIsMobile();
  const isDesktopRuntime = isTauri();
  const externalNotification = useAppStore((state) => state.externalNotification);
  const aggregatorSource = useAppStore((state) => state.aggregatorSource ?? 'cn');
  const market = marketFor(aggregatorSource);
  const visibleChannels = market.channels;
  const publishIcon = market.canPost ? <Plus className="size-4" /> : <ExternalLink className="size-4" />;
  const { canReceiveAutomatically } = useWeixinSession();
  const [notificationConfigured, setNotificationConfigured] = useState<boolean | null>(null);
  const backendOS = useAppStore((state) => state.backendOS);
  const projectInterface = useAppStore((state) => state.projectInterface);
  const hasRunningInstance = useAppStore((state) => state.instances.some((inst) => inst.isRunning));
  const preferredControllerName = useAppStore((state) => {
    const active = state.instances.find((inst) => inst.id === state.activeInstanceId);
    return (state.activeInstanceId ? state.selectedController[state.activeInstanceId] : undefined) || active?.controllerName;
  });
  const starVisit = useStarVisitStore();
  const starVisitAvailability = useMemo(
    () =>
      getStarVisitAvailability({
        isDesktopRuntime,
        backendOS,
        projectInterface,
        preferredControllerName,
        hasRunningInstance,
        visitPhase: starVisit.phase,
      }),
    [isDesktopRuntime, backendOS, projectInterface, preferredControllerName, hasRunningInstance, starVisit.phase],
  );
  // 从花朵图鉴「去聚合站搜」跳来时，格连商店频道直接带着种子名搜索
  const initialQuery = initialSearch ? marketItemName(initialSearch, i18n.language) : '';
  const [channel, setChannel] = useState<AggregatorChannel>('shop'), [search, setSearch] = useState(initialQuery), [debounced, setDebounced] = useState(initialQuery);
  const [exactShopTarget, setExactShopTarget] = useState<{ display: string; canonical: string } | null>(null);
  const currentSiteUrl = getChannelSiteUrl(channel, aggregatorSource, i18n.language);
  const handlePublishClick = () => {
    if (!market.canPost) {
      void openExternalUrl(currentSiteUrl).catch(() => toast.error(t('aggregator.operationFailed')));
      return;
    }
    setOverlay({ type: 'publish' });
  };
  const [serverSearchFallback, setServerSearchFallback] = useState(false);
  const [page, setPage] = useState(1), [limit, setLimit] = useState(24), [flower, setFlower] = useState(''), [habitat, setHabitat] = useState(false);
  const [priceSort, setPriceSort] = useState('');
  const [shopFilters, setShopFilters] = useState<AggregatorShopFilters>(EMPTY_SHOP_FILTERS);
  const [shopFilterOpen, setShopFilterOpen] = useState(false);
  const [view, setView] = useState<AggregatorViewMode>(loadSavedViewMode), [offerIds, setOfferIds] = useState(getMyWantedOfferIds);
  const [overlay, setOverlay] = useState<Overlay>(null), [busyKeys, setBusyKeys] = useState<string[]>([]);
  const addingReminder = overlay?.type === 'reminder';
  const [shoppingList, setShoppingList] = useState(loadShoppingList), [activePanel, setActivePanel] = useState<AggregatorPanel>(isDesktopRuntime && initialPanel ? initialPanel : 'channel');
  useEffect(() => {
    if (!isDesktopRuntime || (!addingReminder && activePanel !== 'shoppingList' && activePanel !== 'priceSubscriptions')) return;
    let active = true;
    setNotificationConfigured(null);
    void flushSaveConfigAsync().then(async () => {
      if (active) return invoke<boolean>('subscription_notification_available');
    }).then(
      available => { if (active && available !== undefined) setNotificationConfigured(available); },
      () => { if (active) setNotificationConfigured(false); },
    );
    return () => { active = false; };
  }, [addingReminder, activePanel, isDesktopRuntime, externalNotification, canReceiveAutomatically]);
  const [subscriptions, setSubscriptions] = useState(loadAggregatorItemSubscriptions);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const pendingReminders = subscriptions.filter(item => !item.sentAt).length;
  const [priceSubscriptions, setPriceSubscriptions] = useState(loadAggregatorVegetablePriceSubscriptions);
  const [selectedOrder, setLocalOrder] = useState<LocalItemOrder>('recent');
  const prevSourceRef = useRef(aggregatorSource);
  const resetForSource = useCallback((source: AggregatorSource) => {
    prevSourceRef.current = source;
    setPage(1);
    setPriceSort('');
    setFlower('');
    setHabitat(false);
    setShopFilters(EMPTY_SHOP_FILTERS);
    setShopFilterOpen(false);
    setExactShopTarget(null);
    setServerSearchFallback(false);
    setOverlay(null);
    setChannel(current => marketFor(source).channels.includes(current) ? current : 'shop');
  }, []);
  useEffect(() => {
    if (prevSourceRef.current !== aggregatorSource) resetForSource(aggregatorSource);
  }, [aggregatorSource, resetForSource]);
  const switchSource = (source: AggregatorSource) => {
    if (source === aggregatorSource) return;
    resetForSource(source);
    useAppStore.getState().setAggregatorSource(source);
  };
  const trade = channel === 'consignment' || channel === 'wanted' || channel === 'featured_flower';
  const useShopCatalog = channel === 'shop';
  const hasShopFilters = useShopCatalog && hasActiveShopFilters(shopFilters);
  const byName: SortField<LocalItemOrder> = {
    label: t('sorting.name'), value: 'name', direction: 'asc', reverse: 'nameDesc',
  };
  const fields: SortField<LocalItemOrder>[] = [];
  if (useShopCatalog) {
    fields.push({ label: t('aggregator.catalogPlanets'), value: 'planetsDesc', direction: 'desc', reverse: 'planetsAsc' });
    fields.push(byName, { label: t('aggregator.price'), value: 'priceAsc', direction: 'asc', reverse: 'priceDesc' });
  } else {
    fields.push({ label: t('sorting.published'), value: 'recent', direction: 'desc', reverse: 'oldest' }, byName);
    if (market.canPost) fields.push({ label: t('sorting.likes'), value: 'likes', direction: 'desc', reverse: 'likesAsc' });
  }
  const localOrder = selectedSort(fields, selectedOrder) ? selectedOrder : fields[0].value;
  const pending = useRef(new Set<string>());
  const [clientToken] = useState(getAggregatorClientToken);
  const [initialLikes] = useState(() => loadAggregatorLikes(clientToken));
  const likedItems = useRef(initialLikes);
  const confirmedLikes = useRef(new Set(initialLikes));
  const [liked, setLiked] = useState(() => new Set(initialLikes));
  const searchTimer = useRef<number | null>(null);
  const cancelSearchDebounce = () => { if (searchTimer.current !== null) { window.clearTimeout(searchTimer.current); searchTimer.current = null; } };
  const applySearchImmediate = (next: string, exactCanonical?: string) => {
    cancelSearchDebounce();
    const trimmed = next.trim();
    if (trimmed !== debounced) setServerSearchFallback(false);
    setExactShopTarget(exactCanonical && trimmed ? { display: trimmed, canonical: exactCanonical } : null);
    setSearch(next);
    setDebounced(trimmed);
    setPage(1);
  };
  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed === debounced) return;
    searchTimer.current = window.setTimeout(() => { searchTimer.current = null; setDebounced(trimmed); setPage(1); }, 350);
    return cancelSearchDebounce;
  }, [search, debounced]);
  const { query, feed, localFilters, aggregateAllPages, localSearchActive, localPinyinSearch, habitatLocalPinyin, clientSearch } = useMarketFeed({
    source: aggregatorSource, channel, language: i18n.language, search: debounced,
    exact: exactShopTarget?.display === debounced ? exactShopTarget.canonical : null,
    serverSearchFallback, filters: shopFilters, fullShop: selectedOrder !== 'recent',
    habitat, flower,
  });
  const response = feed.response && feed.responseMatchesRequest !== false && feed.response.endpoint === query.endpoint && (!aggregateAllPages || feed.aggregated === true) && responseBelongsToWindow(feed.response, feed.now) ? feed.response : null;
  const shopScopeKey = JSON.stringify([aggregatorSource, channel, debounced, habitat, shopFilters]);
  const [shopSnapshot, setShopSnapshot] = useState<{
    scopeKey: string;
    response: AggregatorFetchResponse<AggregatorListData> | null;
    items: AggregatorItem[];
    aggregated: boolean;
  }>({ scopeKey: '', response: null, items: [], aggregated: false });
  const keepShopDisplayDuringScan = channel === 'shop'
    && !response
    && !hasShopFilters
    && !feed.error
    && !feed.reset
    && shopSnapshot.scopeKey === shopScopeKey
    && shopSnapshot.response !== null
    && responseBelongsToWindow(shopSnapshot.response, feed.now);
  const displayResponse = response ?? (keepShopDisplayDuringScan ? shopSnapshot.response : null);
  const effectiveLocalSearchPaginated = keepShopDisplayDuringScan ? shopSnapshot.aggregated : aggregateAllPages;
  const season = useMemo(() => {
    if (channel !== 'vegetable_price') return [];
    if (feed.crops?.length) return feed.crops;
    return [...new Set(displayResponse?.data.items.flatMap(item => vegetablePrices(item).map(row => row.crop)))];
  }, [channel, feed.crops, displayResponse]);
  const priceFields = season.map(crop => ({
    crop, label: marketItemName(crop, i18n.language),
    value: `desc:${crop}`, reverse: `asc:${crop}`, direction: 'desc' as const,
  }));
  const activePrice = priceFields.find(field => field.value === priceSort || field.reverse === priceSort) ?? priceFields[0];
  const sortCrop = activePrice?.crop;
  const ascending = activePrice?.reverse === priceSort;
  // Rebuild the catalog on window rollover, not on every countdown tick.
  const windowStart = aggregatorWindowStartMs(query.endpoint, feed.now);
  const { isProductCatalog, baseItems, items, listings, total, totalPages, page: effectivePage } = useMemo(
    () => buildAggregatorPageView(channel, displayResponse, {
      search: clientSearch,
      shopFilters: useShopCatalog ? localFilters : undefined,
      localOrder,
      cropOrder: sortCrop ? { crop: sortCrop, ascending } : undefined,
      page,
      limit,
      localSearchPaginated: effectiveLocalSearchPaginated,
      continuous: trade,
      now: windowStart,
      language: i18n.language,
    }),
    [channel, displayResponse, clientSearch, useShopCatalog, localFilters, localOrder, sortCrop, ascending, page, limit, trade, effectiveLocalSearchPaginated, windowStart, i18n.language],
  );
  // Only the generic listing table switches to a compact view at this width.
  const isCompactList = useMediaQuery(view === 'list' && !trade && !isProductCatalog ? '(max-width: 1023px)' : 'not all');
  useEffect(() => {
    if (channel !== 'shop') {
      setShopSnapshot(prev => (prev.scopeKey === '' && prev.response === null && prev.items.length === 0
        ? prev
        : { scopeKey: '', response: null, items: [], aggregated: false }));
      return;
    }
    if (response) {
      setShopSnapshot({ scopeKey: shopScopeKey, response, items: baseItems, aggregated: Boolean(feed.aggregated) });
    } else {
      setShopSnapshot(prev => (prev.scopeKey === shopScopeKey
        ? prev
        : { scopeKey: shopScopeKey, response: null, items: [], aggregated: false }));
    }
  }, [channel, shopScopeKey, response, baseItems, feed.aggregated]);
  const facetSourceItems = useMemo(() => {
    if (!useShopCatalog) return [];
    const loaded = response ? baseItems : shopSnapshot.scopeKey === shopScopeKey ? shopSnapshot.items : [];
    if (!market.groupedProducts) return loaded;
    return loaded.concat(shopCatalogItems);
  }, [useShopCatalog, market, response, baseItems, shopSnapshot, shopScopeKey]);
  const shopFacets = useMemo(
    () => (useShopCatalog
      ? collectAggregatorShopFacets(facetSourceItems, shopFilters, {
        defaultCategories: !debounced && !habitat && !(response && feed.aggregated) ? CORE_SHOP_CATEGORIES : undefined,
      })
      : EMPTY_SHOP_FACETS),
    [useShopCatalog, facetSourceItems, shopFilters, debounced, habitat, response, feed.aggregated],
  );
  const appendPage = useCallback(() => { void feed.load(false, true); }, [feed.load]);
  const shopScannedCount = response?.data.items?.length ?? 0;
  const shopUpstreamTotal = Number(response?.data.pagination?.upstreamTotal ?? response?.data.pagination?.total ?? shopScannedCount);
  const toggleShopFilter = (group: ShopFilterGroupKey, value: string) => {
    const normalized = value.trim();
    if (!normalized) return;
    setShopFilters(current => toggleShopFilterValue(current, group, normalized, facetSourceItems));
    setPage(1);
  };
  const clearShopGroup = (group: ShopFilterGroupKey) => {
    setShopFilters(current => clearShopFilterGroup(current, group, facetSourceItems));
    setPage(1);
  };
  const removeShopChip = (group: ShopFilterGroupKey, value: string) => {
    setShopFilters(current => removeShopFilterChip(current, group, value, facetSourceItems));
    setPage(1);
  };
  const clearShopFiltersOnly = () => {
    setShopFilters(EMPTY_SHOP_FILTERS);
    setPage(1);
  };
  useEffect(() => { if (response && page > totalPages) setPage(totalPages); }, [response, page, totalPages]);
  const owners = market.canPost ? getAggregatorOwnerTokens(CHANNEL_OWNER_ENDPOINT[channel], feed.now) : EMPTY_OWNERS;
  const cooldown = Math.max(0, Math.ceil(((response?.cooldownUntil ?? 0) - feed.now) / 1000));
  const nextReset = market.hasResetSchedule ? nextChannelResetMs(channel, feed.now) : null;
  const switchChannel = (next: AggregatorChannel) => {
    if (next === channel) { setActivePanel('channel'); return; }
    cancelSearchDebounce(); setChannel(next); setActivePanel('channel'); setPage(1); setSearch(''); setDebounced(''); setExactShopTarget(null); setServerSearchFallback(false); setPriceSort(''); setFlower(''); setHabitat(false); setShopFilters(EMPTY_SHOP_FILTERS); setShopFilterOpen(false); setLocalOrder('recent'); setOverlay(null);
  };
  const updateSearch = (value: string) => { setSearch(value); setExactShopTarget(null); setServerSearchFallback(false); if (localSearchActive) setPage(1); };
  useEffect(() => {
    const refreshSubscriptions = () => setSubscriptions(loadAggregatorItemSubscriptions());
    window.addEventListener(AGGREGATOR_ITEM_SUBSCRIPTIONS_UPDATED, refreshSubscriptions);
    return () => window.removeEventListener(AGGREGATOR_ITEM_SUBSCRIPTIONS_UPDATED, refreshSubscriptions);
  }, []);
  useEffect(() => {
    const refreshSubscriptions = () => setPriceSubscriptions(loadAggregatorVegetablePriceSubscriptions());
    window.addEventListener(AGGREGATOR_VEGETABLE_PRICE_SUBSCRIPTIONS_UPDATED, refreshSubscriptions);
    return () => window.removeEventListener(AGGREGATOR_VEGETABLE_PRICE_SUBSCRIPTIONS_UPDATED, refreshSubscriptions);
  }, []);
  const saveSubscriptions = (next: AggregatorItemSubscription[]) => {
    if (!saveAggregatorItemSubscriptions(next)) return false;
    setSubscriptions(next);
    return true;
  };
  const savePriceSubscriptions = (next: AggregatorVegetablePriceSubscription[]) => {
    if (!saveAggregatorVegetablePriceSubscriptions(next)) return false;
    setPriceSubscriptions(next);
    return true;
  };
  const copy = useCallback(async (value: string) => {
    if (await copyTextToClipboard(value)) toast.success(t('aggregator.copied'));
    else toast.error(t('aggregator.copyFailed'));
  }, [t]);
  const quantities = useMemo(() => new Map(shoppingList.map(item =>
    [normalizeShoppingName(item.itemName), item.quantity])), [shoppingList]);
  const totalQuantity = shoppingList.reduce((total, item) => total + item.quantity, 0);
  const changeQuantity = (product: Omit<ShoppingItem, 'quantity'>, quantity: number) => {
    if (!quantities.has(normalizeShoppingName(product.itemName)) && shoppingList.length >= MAX_SHOPPING_ITEMS) {
      toast.info(t('aggregator.shoppingLimit', { count: MAX_SHOPPING_ITEMS }));
      return;
    }
    const next = setShoppingQuantity(shoppingList, product, quantity);
    setShoppingList(next);
    saveShoppingList(next);
  };
  const openNotificationSettings = () => {
    const store = useAppStore.getState();
    store.setSettingsTargetSection('notification');
    store.setCurrentPage('settings');
  };
  // 页面已经开着时也要换到格连商店频道搜：每次跳来都按当前语言的物品名精确搜这种种子
  useEffect(() => {
    if (!initialSearch) return;
    switchChannel('shop');
    setHabitat(false);
    clearShopFiltersOnly();
    setShopFilterOpen(false);
    applySearchImmediate(initialQuery, initialSearch);
    clearInitialSearch?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSearch, clearInitialSearch]);
  const desktopTabs = useMemo<TabRailItem<string>[]>(() => {
    return [
      {
        id: 'shoppingList',
        domId: 'aggregator-tab-shopping-list',
        content: (
          <>
            <ShoppingCart className="size-4 shrink-0" />
            <span className="sr-only">{t('aggregator.shoppingList')}</span>
            <span className="tabular-nums">{totalQuantity}</span>
          </>
        ),
        title: t('aggregator.shoppingList'),
        ariaLabel: t('aggregator.shoppingList') + ' · ' + totalQuantity,
        controls: 'aggregator-panel',
      },
      ...(isDesktopRuntime ? [
        {
          id: 'priceSubscriptions',
          domId: 'aggregator-tab-price-subscriptions',
          content: (
            <>
              <TrendingUp className="size-4 shrink-0" />
              <span className="sr-only">{t('aggregator.priceSubscriptions.tabTitle')}</span>
              <span className="tabular-nums">{priceSubscriptions.length}</span>
            </>
          ),
          title: t('aggregator.priceSubscriptions.tabTitle'),
          ariaLabel: t('aggregator.priceSubscriptions.tabTitle') + ' · ' + priceSubscriptions.length,
          controls: 'aggregator-panel',
        },
      ] : []),
      ...visibleChannels.map((name) => {
        const label = t(`aggregator.channels.${name}`);
        return {
          id: `channel:${name}`,
          domId: `aggregator-tab-${name}`,
          content: label,
          ariaLabel: label,
          controls: 'aggregator-panel',
        };
      }),
    ];
  }, [visibleChannels, t, totalQuantity, isDesktopRuntime, priceSubscriptions.length]);
  const selectedPanelValue = activePanel === 'channel' ? `channel:${channel}` : activePanel;
  const handlePanelChange = (nextValue: string) => {
    if (nextValue === 'shoppingList') {
      setActivePanel('shoppingList');
    } else if (nextValue === 'priceSubscriptions') {
      setActivePanel('priceSubscriptions');
    } else if (nextValue.startsWith('channel:')) {
      switchChannel(nextValue.slice('channel:'.length) as AggregatorChannel);
    }
  };
  const run = useCallback(async (key: string, request: AggregatorMutateRequest, refresh = true) => {
    if (pending.current.has(key)) return false;
    pending.current.add(key); setBusyKeys([...pending.current]);
    try { await aggregatorMutate(request); if (refresh) await feed.load(true); return true; }
    catch (cause) { toast.error(t(getAggregatorErrorKey(cause))); return false; }
    finally { pending.current.delete(key); setBusyKeys([...pending.current]); }
  }, [feed.load, t]);
  const like = async (item: AggregatorItem, updateSeller?: (delta: number) => void) => {
    const id = String(item.id), key = `like:${channel}:${id}`;
    if (pending.current.has(key)) return;
    const itemLikeKey = aggregatorLikeKey(channel, id);
    const wasLiked = likedItems.current.has(itemLikeKey), nextLiked = setAggregatorLikeState(likedItems.current, itemLikeKey, !wasLiked);
    likedItems.current = nextLiked; setLiked(nextLiked);
    const countChange = optimisticAggregatorLikeCount(getItemLikes(item), wasLiked);
    if (updateSeller) updateSeller(countChange.appliedDelta);
    else feed.updateItem(id, old => ({ ...old, likes: countChange.next }));
    const ok = await run(key, { action: 'like_item', id, data: { targetType: channel === 'vegetable_price' ? 'vegetable_price' : channel, likerToken: clientToken } }, false);
    if (ok) {
      confirmedLikes.current = setAggregatorLikeState(confirmedLikes.current, itemLikeKey, !wasLiked);
      saveAggregatorLikes(clientToken, confirmedLikes.current);
      return;
    }
    const rolledBack = setAggregatorLikeState(likedItems.current, itemLikeKey, wasLiked);
    likedItems.current = rolledBack; setLiked(rolledBack);
    saveAggregatorLikes(clientToken, confirmedLikes.current);
    if (updateSeller) updateSeller(-countChange.appliedDelta);
    else feed.updateItem(id, old => ({ ...old, likes: rollbackAggregatorLikeCount(getItemLikes(old), countChange.appliedDelta) }));
  };
  const searchSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const preserved = exactShopTarget && search.trim() === exactShopTarget.display ? exactShopTarget.canonical : undefined;
    applySearchImmediate(search, preserved);
  };
  const published = (matches: AggregatorItem[]) => { setOverlay(matches.length ? { type: 'matches', items: matches } : null); void feed.load(true); };
  const markingSoldOut = overlay?.type === 'confirm' && overlay.action.action === 'mark_consignment_sold_out';
  const compactBtn = `${buttonClass} ${trade ? 'mp-btn-xs' : 'mp-btn-sm'}`;
  const itemActions = (item: AggregatorItem, showCompletedInline = true, updateSeller?: (delta: number) => void) => {
    const id = String(item.id), ownerToken = owners[id], isBusy = busyKeys.some(key => key.endsWith(`:${id}`));
    const closeAction = channel === 'shop' ? 'close_shop_item' : channel === 'vegetable_price' ? 'delete_vegetable_price' : channel === 'consignment' ? 'delete_consignment_item' : 'close_wanted_item';
    const actions: ReactNode[] = [];
    const writable = market.canPost && channel !== 'featured_flower' && !item.codes;
    if (writable) {
      const isLiked = liked.has(aggregatorLikeKey(channel, id));
      const itemLabel = String(item.item_name ?? item.title ?? '');
      actions.push(
        <button key="like" type="button" className={`mp-btn ${channel === 'vegetable_price' || trade ? 'mp-btn-xs px-1' : 'mp-btn-sm'} mp-btn-ghost mp-heart-btn ${isLiked ? 'is-liked' : ''} font-semibold tabular-nums`} disabled={isBusy} onClick={() => void like(item, updateSeller)} aria-label={`${t(isLiked ? 'aggregator.unlike' : 'aggregator.like')} ${itemLabel}`} aria-pressed={isLiked} data-mp-tooltip={t(isLiked ? 'aggregator.unlike' : 'aggregator.like')}><Heart className={`w-3.5 h-3.5 ${isLiked ? 'fill-rose-500 text-rose-500' : ''}`} />{getItemLikes(item)}</button>,
      );
    }
    if (channel === 'shop' && !updateSeller) {
      const name = String(item.item_name ?? '').trim();
      if (name) {
        const quantity = quantities.get(normalizeShoppingName(name)) ?? 0;
        const product = {
          itemName: name,
          catalogCategory: typeof item.catalog_category === 'string' ? item.catalog_category : undefined,
          catalogQuality: typeof item.catalog_quality === 'string' ? item.catalog_quality : undefined,
        };
        const add = t('aggregator.addShoppingItem');
        actions.push(
          <div key="cart" className={view === 'list' ? 'flex w-[94px] justify-center' : 'flex'}>
            {quantity > 0
              ? <QuantityControl item={{ ...product, quantity }} allowRemoval
                  onChange={value => changeQuantity(product, value)} />
              : <Button variant="quiet" iconOnly icon={<ShoppingCart size={16} />}
                  ariaLabel={add} tooltip={add} onClick={() => changeQuantity(product, 1)} />}
          </div>,
        );
      }
    }
    if (writable && channel === 'vegetable_price' && !ownerToken && activeStatus(item)) {
      actions.push(
        <Button key="report-risk" variant="quiet" size="sm" iconOnly icon={<Flag size={15} />}
          ariaLabel={t('aggregator.reportRiskAction')} tooltip={t('aggregator.reportRiskAction')}
          onClick={() => setOverlay({ type: 'report_risk', item })} />,
      );
    }
    if (writable && ownerToken && activeStatus(item)) {
      actions.push(
        <button key="close" type="button" className={compactBtn} onClick={() => setOverlay({ type: 'confirm', item, action: { action: closeAction, id, data: { ownerToken } } })}>{channel === 'vegetable_price' || channel === 'consignment' ? t('common.delete') : t('aggregator.closePost')}</button>,
      );
    }
    if (writable && channel === 'consignment' && activeStatus(item)) {
      const ruleId = `consignment-sold-out-${id}`;
      actions.push(
        <button
          key="sold-out"
          type="button"
          disabled={isBusy}
          className="mp-btn mp-btn-xs mp-btn-ghost aspect-square px-0"
          aria-label={t('aggregator.soldOut')}
          data-mp-tooltip={`${t('aggregator.soldOut')}\n${t('aggregator.soldOutRule')}`}
          aria-describedby={ruleId}
          onClick={() => setOverlay({ type: 'confirm', item, action: { action: 'mark_consignment_sold_out', id, data: { clientToken: getAggregatorClientToken() } } })}
        ><PackageX size={16} aria-hidden /></button>,
        <p key="sold-out-rule" id={ruleId} className="sr-only">
          {t('aggregator.soldOutRule')}
        </p>,
      );
    }
    if (writable && channel === 'wanted') {
      if (ownerToken) {
        actions.push(
          <button key="offers" type="button" className={`${compactBtn} mp-btn-selected`} onClick={() => setOverlay({ type: 'offers', item })}>{t('aggregator.viewHelpers')} ({getItemOfferCount(item)})</button>,
        );
      } else if (activeStatus(item)) {
        if (offerIds.includes(id)) {
          actions.push(
            <span key="offered" className="inline-flex items-center gap-1 min-h-8 px-2 sm:px-2.5 rounded-md border border-success/35 bg-success/12 text-xs font-medium text-success whitespace-nowrap"><Check className="w-3.5 h-3.5" />{t('aggregator.offered')}</span>,
            <button key="withdraw" type="button" disabled={isBusy} className={compactBtn} onClick={async () => { if (await run(`withdraw:${id}`, { action: 'withdraw_wanted_offer', id, data: { clientToken: getAggregatorClientToken() } })) setOfferIds(setMyWantedOfferId(id, false)); }}>{t('aggregator.withdraw')}</button>,
          );
        } else {
          actions.push(
            <button key="help" type="button" className={`${compactBtn} mp-btn-selected`} onClick={() => setOverlay({ type: 'help', item })}><HandHeart className="w-3.5 h-3.5" />{t('aggregator.offerHelp')}</button>,
          );
        }
      }
    }
    if (showCompletedInline && !activeStatus(item)) {
      actions.push(<span key="completed" className="text-xs text-text-muted">{t('aggregator.completed')}</span>);
    }
    if (!actions.length) return null;
    return <div className={channel === 'vegetable_price' ? 'flex flex-wrap justify-center items-center' : 'flex flex-wrap items-center gap-1.5 min-w-0'}>{actions}</div>;
  };
  const localName = (name: string) => marketItemName(name, i18n.language);
  const itemName = (item: AggregatorItem) => {
    const raw = item.item_name ?? item.flower ?? item.title;
    return raw == null ? t('aggregator.unnamed') : localName(String(raw));
  };
  const meaningfulNote = (item: AggregatorItem, crops: CropPrice[] | null) => {
    const raw = String(item.notes ?? item.description ?? item.content ?? '').trim();
    if (!raw) return '';
    // 今日菜价上游在未填备注时会自动把 content 填成「星空码: XXX」或「UID: XXX」，与下方身份栏重复
    if (channel === 'vegetable_price' && /^(?:星空码|UID)\s*[:：]\s*[A-Za-z0-9]+$/i.test(raw)) return '';
    if (channel === 'vegetable_price') {
      if (raw === '今日菜价' || /^星空码\s*[:：]\s*[A-Za-z0-9-]+\s*\|\s*UID\s*[:：]\s*\d+$/i.test(raw)) return '';
      // Ignore generated price summaries only when every pair is already visible.
      const summary = raw.split(/[,，、;；\n]+/).every(part => {
        const pair = /^(.+?)\s*[:：]\s*(\d+)\s*(?:碎钱)?$/.exec(part.trim());
        return pair && crops?.some(row => row.crop === pair[1].trim() && row.price === Number(pair[2]));
      });
      if (summary) return '';
    }
    return localName(raw);
  };
  const details = (item: AggregatorItem, mode: AggregatorViewMode = view) => {
    const note = meaningfulNote(item, null);
    const displayPrice = getItemDisplayPrice(item);
    const shopTags = channel === 'shop' ? [item.catalog_category, item.catalog_quality].filter(Boolean) : [];
    const shopMeta = channel === 'shop' ? extractShopItemMetadata(item) : null;
    const classificationParts = shopMeta ? formatShopClassificationBadge(shopMeta) : [];
    const classificationText = shopMeta && classificationParts.length > 0
      ? classificationParts
        .map((part, idx) => catalogAttributeLabel(idx === 0 && shopMeta.subcategory ? 'subcategories' : 'itemTypes', part, t))
        .join(' · ')
      : '';
    const hasShopAttrs = Boolean(
      shopMeta && (shopMeta.colors.length > 0 || shopMeta.materials.length > 0 || shopMeta.styles.length > 0),
    );
    return <>
      <div className="flex flex-wrap items-baseline gap-[5px] min-w-0">
        {displayPrice !== null && <span className="inline-flex items-baseline gap-1 mr-2 text-body tabular-nums"><span className="text-text-secondary">{t('aggregator.price')}</span><strong className={mode === 'card' ? 'text-title font-bold text-accent' : 'text-reading font-bold text-accent'}>{displayPrice}</strong><span className="text-caption text-text-muted">{t('aggregator.currency')}</span></span>}
        <span className="inline-flex items-baseline gap-1 text-body text-text-secondary tabular-nums">{t('aggregator.quantity')}: <strong className="font-semibold text-text-primary">{String(item.item_count ?? 1)}</strong></span>
        {(shopTags.length > 0 || classificationText) && <div className="flex flex-wrap gap-1 basis-full">
          {shopTags.map((tag, index) => <span key={index} className="mp-badge mp-badge-neutral">{catalogTagLabel(String(tag), t)}</span>)}
          {classificationText && <span className="mp-badge mp-badge-neutral">{classificationText}</span>}
        </div>}
      </div>
      {hasShopAttrs && shopMeta && (
        <div data-shop-item-attrs="true" className="flex flex-wrap items-center gap-1 min-w-0">
          {shopMeta.colors.map(color => {
            const active = shopFilters.colors.includes(color);
            const swatch = SHOP_COLOR_SWATCHES[color];
            return (
              <button
                key={`c:${color}`}
                type="button"
                aria-pressed={active}
                onClick={() => toggleShopFilter('colors', color)}
                className={`inline-flex items-center gap-1 h-5 px-1.5 rounded-xs border text-caption transition-colors cursor-pointer ${active ? 'border-accent bg-[var(--mp-accent-soft)] text-accent font-medium' : 'border-border/80 bg-bg-canvas text-text-muted hover:text-text-primary hover:border-border-strong'}`}
              >
                {swatch && <span aria-hidden="true" className={`w-2 h-2 rounded-full shrink-0 ${color === '白色' || color === '银色' ? 'ring-1 ring-border-strong' : 'ring-1 ring-black/15 dark:ring-white/20'}`} style={{ background: swatch }} />}
                <span>{catalogAttributeLabel('colors', color, t)}</span>
              </button>
            );
          })}
          {shopMeta.materials.map(material => {
            const active = shopFilters.materials.includes(material);
            return (
              <button
                key={`m:${material}`}
                type="button"
                aria-pressed={active}
                onClick={() => toggleShopFilter('materials', material)}
                className={`inline-flex items-center h-5 px-1.5 rounded-xs border text-caption transition-colors cursor-pointer ${active ? 'border-accent bg-[var(--mp-accent-soft)] text-accent font-medium' : 'border-border/80 bg-bg-canvas text-text-muted hover:text-text-primary hover:border-border-strong'}`}
              >
                {catalogAttributeLabel('materials', material, t)}
              </button>
            );
          })}
          {shopMeta.styles.map(style => {
            const active = shopFilters.styles.includes(style);
            return (
              <button
                key={`s:${style}`}
                type="button"
                aria-pressed={active}
                onClick={() => toggleShopFilter('styles', style)}
                className={`inline-flex items-center h-5 px-1.5 rounded-xs border text-caption transition-colors cursor-pointer ${active ? 'border-accent bg-[var(--mp-accent-soft)] text-accent font-medium' : 'border-border/80 bg-bg-canvas text-text-muted hover:text-text-primary hover:border-border-strong'}`}
              >
                {catalogAttributeLabel('styles', style, t)}
              </button>
            );
          })}
        </div>
      )}
      {note && <p className="text-xs leading-relaxed text-text-muted whitespace-pre-wrap break-words line-clamp-2 lg:line-clamp-3">{note}</p>}
    </>;
  };
  const codeControl = useCallback((code: string, { targetLabel, active = true }: { targetLabel?: string; active?: boolean } = {}) => (
    <span className="inline-flex items-center max-w-full rounded-md bg-[var(--mp-accent-soft)] text-accent overflow-hidden">
      <button type="button" className={codeActionClass + ' min-w-0 tabular-nums'}
        data-mp-tooltip={t('aggregator.copyIdentity')} onClick={() => void copy(code)}>
        <Copy className="size-3 shrink-0" /><span className="font-mono truncate">{code}</span>
      </button>
      <StarVisitButton rawCode={code} targetLabel={targetLabel} active={active}
        starVisit={starVisit} availability={starVisitAvailability} />
    </span>
  ), [copy, t, starVisit, starVisitAvailability]);
  const copyUid = (uid: string) => (
    <button type="button" className="text-xs font-mono text-text-muted hover:text-accent transition-colors"
      data-mp-tooltip={t('aggregator.copyUid')} onClick={() => void copy(uid)}>UID {maskUid(uid)}</button>
  );
  const identity = (item: AggregatorItem, timestamp?: string, canVisit = activeStatus(item), cardActions?: ReactNode) => {
    const code = getItemStarCode(item), uid = getItemAuthorUid(item);
    const author = getItemAuthorName(item);
    const showAuthor = author ? author !== code && author !== uid : !code && !uid;
    if (channel === 'vegetable_price' || (trade && view === 'list')) {
      return <div className="flex items-center gap-2 min-w-0">
        <div className="flex-1 min-w-0 text-caption text-text-secondary">
          <div className="flex items-center gap-1">
            {showAuthor && <span className="truncate" data-mp-tooltip={author}>{author || t('aggregator.anonymous')}</span>}
            {timestamp && <time className="text-text-muted tabular-nums">{timestamp}</time>}
          </div>
          {uid && copyUid(uid)}
        </div>
        {code ? codeControl(code, { targetLabel: author || itemName(item), active: canVisit })
          : !uid && <span className="text-xs text-text-muted">{t('aggregator.noCode')}</span>}
      </div>;
    }
    const stacked = view === 'card' && channel !== 'shop';
    return <div className={stacked ? 'w-full min-w-0 space-y-2' : 'flex items-center flex-wrap gap-x-2 gap-y-1 min-w-0'}>
      {(showAuthor || timestamp || (stacked && code && uid)) && (
        <div className="flex items-center gap-2 min-w-0 text-body text-text-secondary">
          {showAuthor && <span className="font-medium truncate">{author || t('aggregator.anonymous')}</span>}
          {timestamp && <time className="text-xs text-text-muted tabular-nums shrink-0">{timestamp}</time>}
          {stacked && code && uid && <span className="ms-auto shrink-0">{copyUid(uid)}</span>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 min-w-0 min-h-[var(--mp-control-sm)]">
        {code ? codeControl(code, { targetLabel: author || itemName(item), active: canVisit })
          : uid ? copyUid(uid) : <span className="text-xs text-text-muted">{t('aggregator.noCode')}</span>}
        {!stacked && code && uid && copyUid(uid)}
        {cardActions && <div className="ms-auto min-w-0">{cardActions}</div>}
      </div>
    </div>;
  };
  const tableActions = view === 'list' && !isCompactList && !trade && channel !== 'vegetable_price'
    ? listings.map(({ records }) => itemActions(records[0])) : [];
  const showActionColumn = tableActions.some(Boolean);
  const clearAllFilters = () => { applySearchImmediate(''); setServerSearchFallback(false); setFlower(''); setHabitat(false); setShopFilters(EMPTY_SHOP_FILTERS); };
  const hasActiveFilters = Boolean(search.trim() || debounced.trim() || flower || habitat || hasShopFilters);

  const isCropChannel = channel === 'vegetable_price';
  const copyPricesButton = isCropChannel && (
    <Button variant="quiet" iconOnly icon={<Copy size={16} />}
      ariaLabel={t('aggregator.copyPagePrices')} tooltip={t('aggregator.copyPagePrices')}
      disabled={!listings.length || feed.loading || feed.resetPending || search.trim() !== debounced}
      onClick={async () => {
        if (!response || !responseBelongsToWindow(response, Date.now())) return toast.info(t('aggregator.resetNotice'));
        const rows = formatPagePrices(listings, localName);
        if (rows.length && await copyTextToClipboard(rows.join('\n'))) {
          toast.success(t('aggregator.pricesCopied', { count: rows.length }));
        } else {
          toast.error(t('aggregator.copyFailed'));
        }
      }} />
  );
  const sortControl = isCropChannel ? (
    <SortControl
      ariaLabel={t('aggregator.sort')}
      value={ascending ? activePrice.reverse : activePrice?.value ?? ''}
      options={priceFields}
      onChange={next => { setPriceSort(next); setPage(1); }}
    />
  ) : (
    <SortControl ariaLabel={t(useShopCatalog ? 'aggregator.catalogSort' : 'aggregator.pageSort')} value={localOrder}
      options={fields} onChange={next => { setLocalOrder(next); if (useShopCatalog) setPage(1); }} />
  );
  const habitatFilter = market.groupedProducts && channel === 'shop' && (
    <button type="button" className="mp-dex-chip shrink-0" aria-pressed={habitat}
      data-mp-tooltip={t('aggregator.habitatHint')}
      onClick={() => { setHabitat(value => !value); setPage(1); }}>
      <House size={14} />{t('aggregator.habitatOnly')}
    </button>
  );
  const flowerFilters = channel === 'featured_flower' && <>
    <Button variant="quiet" size="sm" iconOnly icon={<ExternalLink size={15} />}
      tooltip={t('aggregator.openSite')}
      onClick={() => void openExternalUrl(currentSiteUrl).catch(() => toast.error(t('aggregator.operationFailed')))} />
    {['', ...FEATURED_FLOWER_TYPES].map(value => (
      <button key={value} type="button" className="mp-dex-chip shrink-0"
        aria-pressed={flower === value}
        onClick={() => { setFlower(value); setPage(1); }}>
        {value ? localName(value) : t('aggregator.all')}
      </button>
    ))}
  </>;
  const clearFiltersButton = (
    <Button variant="quiet" iconOnly icon={<FunnelX size={16} />}
      ariaLabel={t('aggregator.clearFilters')} tooltip={t('aggregator.clearFilters')}
      disabled={!hasActiveFilters} onClick={clearAllFilters} />
  );
  const searchInput = (
    <SearchInput
      aria-label={t('aggregator.search')}
      placeholder={t('aggregator.searchHint')}
      value={search}
      onChange={updateSearch}
      clear={{ label: t('aggregator.clearFilters'), onClick: () => applySearchImmediate('') }}
    />
  );

  const viewModeControl = (
    <Segmented
      semantic="toggle"
      size="sm"
      ariaLabel={`${t('aggregator.cardView')} / ${t('aggregator.listView')}`}
      value={view}
      onChange={(mode) => {
        setView(mode);
        saveViewMode(mode);
      }}
      options={[
        {
          value: 'card',
          label: <LayoutGrid className="w-3.5 h-3.5" />,
          title: t('aggregator.cardView'),
          ariaLabel: t('aggregator.cardView'),
        },
        {
          value: 'list',
          label: <List className="w-3.5 h-3.5" />,
          title: t('aggregator.listView'),
          ariaLabel: t('aggregator.listView'),
        },
      ]}
    />
  );
  const sourceLabel = t(`settings.aggregatorSource.short.${aggregatorSource}`);
  const accountMenuItems: ActionMenuItem[] = [
    ...(market.canPost
      ? [
          {
            label: t('aggregator.identityTitle'),
            icon: <UserRound className="size-4" />,
            onSelect: () => setOverlay({ type: 'identity' }),
          },
          {
            label: t('aggregator.myPosts.title'),
            icon: <ClipboardList className="size-4" />,
            onSelect: () => setOverlay({ type: 'my_posts' }),
          },
        ]
      : []),
    {
      label: t('aggregator.openSite'),
      icon: <ExternalLink className="size-4" />,
      onSelect: () => {
        void openExternalUrl(currentSiteUrl).catch(() => toast.error(t('aggregator.operationFailed')));
      },
      separatorBefore: market.canPost,
    },
  ];

  const scrollKey = useShopCatalog
    ? JSON.stringify([activePanel, shopScopeKey, selectedOrder, view])
    : JSON.stringify([activePanel, channel, aggregatorSource, page, flower, debounced, localOrder, view]);
  const loadMore = feed.hasNextPage && !feed.loading && !feed.error && feed.visible ? appendPage : undefined;
  return <PageFrame as="section" split={activePanel === 'shoppingList'} scrollKey={scrollKey} className="aggregator-surface w-full" aria-label={t('aggregator.tabTitle')} data-testid="aggregator-page">
    <PageHeader
      title={t('aggregator.tabTitle')}
      navigation={
        <PageHeaderTabs
          overflowLabel={t('aggregator.moreTabs')}
          items={desktopTabs}
          activeId={selectedPanelValue}
          onSelect={handlePanelChange}
          ariaLabel={t('aggregator.channelsLabel')}
          testId="aggregator-tab-rail"
        />
      }
      context={
        <ActionMenu
          label={sourceLabel}
          icon={<Globe className="size-4 text-accent" />}
          showLabel
          collapseLabel
          tooltip={t('settings.aggregatorSource.switchTooltip')}
          items={AGGREGATOR_SOURCES.map(source => ({
            id: source,
            label: t(`settings.aggregatorSource.short.${source}`),
            checked: source === aggregatorSource,
            onSelect: () => switchSource(source),
          }))}
        />
      }
      actions={
        <>
          <ActionMenu
            label={t('aggregator.identityTitle')}
            icon={<UserRound className="size-4" />}
            items={accountMenuItems}
          />
          {activePanel === 'shoppingList' && isDesktopRuntime ? (
            <>
              <Button iconOnly className="relative" icon={<BellRing size={16} className={remindersOpen ? 'text-accent' : ''} />}
                trailing={<ReminderBadge count={pendingReminders} />}
                aria-expanded={remindersOpen} aria-controls={remindersOpen ? 'shopping-reminders' : undefined}
                ariaLabel={t('aggregator.subscriptions.title') + ' (' + pendingReminders + ')'}
                tooltip={t('aggregator.subscriptions.title')} onClick={() => setRemindersOpen(open => !open)} />
              <Button variant="primary" iconOnly icon={<Plus size={16} />}
                ariaLabel={t('aggregator.subscriptions.add')} tooltip={t('aggregator.subscriptions.add')}
                onClick={() => setOverlay({ type: 'reminder', name: '' })} />
            </>
          ) : (
            <Button
              variant="primary"
              icon={publishIcon}
              collapseLabel
              tooltip={market.canPost ? t('aggregator.publish') : t('aggregator.publishExternalHint')}
              onClick={handlePublishClick}
              className="aggregator-primary"
            >
              {t('aggregator.publish')}
            </Button>
          )}
        </>
      }
    />
    <div id="aggregator-panel" aria-label={t('aggregator.channelsLabel')} aria-busy={activePanel === 'channel' && feed.loading} className={activePanel === 'shoppingList'
      ? '@container flex min-h-0 flex-1 flex-col' : '@container grow shrink-0 px-[var(--mp-page-gutter)] py-3 md:py-4 flex flex-col gap-3'}>
      {activePanel === 'priceSubscriptions' ? <AggregatorVegetablePriceSubscriptionsPanel subscriptions={priceSubscriptions} onChange={savePriceSubscriptions} notificationConfigured={notificationConfigured} onOpenNotificationSettings={openNotificationSettings} /> : activePanel === 'shoppingList' ? (
        <ShoppingList items={shoppingList} nameOf={localName} onQuantity={changeQuantity}
          source={aggregatorSource}
          renderCode={codeControl} reminders={isDesktopRuntime ? subscriptions : []}
          panelOpen={remindersOpen && isDesktopRuntime} closePanel={() => setRemindersOpen(false)}
          onSaveReminders={saveSubscriptions}
          onReminder={isDesktopRuntime ? name => setOverlay({ type: 'reminder', name }) : undefined} />
      ) : (
      <>
      <div className={clsx('shrink-0 flex flex-col gap-2 min-w-0', (!isMobile || useShopCatalog) && 'rounded-panel border border-border bg-bg-elevated px-3.5 py-2.5 shadow-[var(--mp-card-shadow)]')}>
      {isMobile ? (
        <div className="shrink-0 flex flex-col gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <form role="search" onSubmit={searchSubmit} className="relative flex-1 min-w-0">{searchInput}</form>
            {viewModeControl}
            <Button
              variant="quiet"
              size="sm"
              iconOnly
              icon={<RefreshCw className={clsx('size-4', feed.loading && 'animate-spin')} />}
              ariaLabel={t('aggregator.refresh')}
              tooltip={cooldown ? `${cooldown}s` : t('aggregator.refresh')}
              disabled={activePanel !== 'channel' || feed.loading || cooldown > 0 || feed.resetPending}
              onClick={() => void feed.load(true)}
            />
          </div>
          <div className="flex items-center gap-1.5 min-w-0">
            {sortControl}
            <div data-tab-wheel-scroll="true" className="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto overflow-y-hidden overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {habitatFilter}
              {copyPricesButton}
              {flowerFilters}
              {hasActiveFilters && clearFiltersButton}
            </div>
          </div>
        </div>
      ) : (
      <div className="flex flex-wrap lg:flex-nowrap items-start lg:items-center justify-between gap-2 min-w-0">
        <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 min-w-0 flex-1">
          <form role="search" onSubmit={searchSubmit} className="relative flex-1 min-w-[160px] max-w-[268px] lg:flex-none lg:w-[210px] xl:w-[248px] shrink-0">{searchInput}</form>
          {habitatFilter}
          {channel === 'featured_flower' && <div data-tab-wheel-scroll="true" className="flex items-center gap-1.5 min-w-0 overflow-x-auto overflow-y-hidden overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">{flowerFilters}</div>}
          {sortControl}
          {copyPricesButton}
          {clearFiltersButton}
        </div>
        <div className="flex items-center gap-2 shrink-0 ml-auto">
          {nextReset && <ResetCountdown key={nextReset} resetAt={nextReset}
            hint={t(channel === 'shop' ? 'aggregator.shopReset' : 'aggregator.vegetableReset')} />}
          {viewModeControl}
          <Button
            variant="quiet"
            size="sm"
            iconOnly
            icon={<RefreshCw className={clsx('size-4', feed.loading && 'animate-spin')} />}
            ariaLabel={t('aggregator.refresh')}
            tooltip={cooldown ? `${cooldown}s` : t('aggregator.refresh')}
            disabled={activePanel !== 'channel' || feed.loading || cooldown > 0 || feed.resetPending}
            onClick={() => void feed.load(true)}
          />
        </div>
      </div>
      )}

      {useShopCatalog && (
        <AggregatorShopFilterBar
          filters={shopFilters}
          facets={shopFacets}
          expanded={shopFilterOpen}
          isMobile={isMobile}
          loading={aggregateAllPages && (feed.loading || !feed.aggregated)}
          aggregated={Boolean(response && feed.aggregated)}
          scannedCount={shopScannedCount}
          upstreamTotal={shopUpstreamTotal}
          matchedCount={total}
          onToggleExpanded={() => setShopFilterOpen(open => !open)}
          onToggleTag={toggleShopFilter}
          onClearGroup={clearShopGroup}
          onRemoveChip={removeShopChip}
          extraChips={[
            ...(habitat ? [{ key: 'habitat', label: t('aggregator.habitatOnly'), remove: () => { setHabitat(false); setPage(1); } }] : []),
            ...(debounced.trim() ? [{ key: 'search', label: debounced.trim(), remove: () => applySearchImmediate('') }] : []),
          ]}
        />
      )}
      </div>

      {localPinyinSearch && <div role="note" className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-md border border-border bg-bg-elevated text-xs text-text-secondary">
        <span>{habitatLocalPinyin ? t('aggregator.pinyinSearchHabitatHint') : t('aggregator.pinyinSearchPageHint')}</span>
        {!habitatLocalPinyin && <button type="button" className="mp-btn mp-btn-sm mp-btn-ghost shrink-0" onClick={() => { setPage(1); setServerSearchFallback(true); }}>{t('aggregator.searchTextFallback')}</button>}
      </div>}

      {((feed.reset && items.length > 0) || feed.error || response?.stale) && (
        <div role={feed.error ? 'alert' : 'status'} className="shrink-0 flex items-center justify-between gap-3 px-3 py-2 rounded-md border border-warning/35 bg-warning/10 text-warning text-xs font-medium">
          <span className="min-w-0">
            {feed.reset ? t('aggregator.resetNotice') : ''}
            {feed.error ? ` ${t('aggregator.loadFailed')} ${t(getAggregatorErrorKey(feed.error))}` : ''}
            {response?.stale ? ` ${t('aggregator.staleHint')}` : ''}
          </span>
          {(feed.error || response?.stale) && (
            <button type="button" disabled={feed.loading || cooldown > 0} onClick={() => void feed.load(true)} className="mp-btn mp-btn-sm shrink-0">
              {t('aggregator.retrySync')}
            </button>
          )}
        </div>
      )}

      {(feed.loading || (aggregateAllPages && !feed.aggregated && !feed.error && !feed.reset)) && !displayResponse ? (
        <MarketSkeleton view={view} channel={channel} writable={market.canPost} count={limit} />
      )
        : !items.length ? (
          feed.error && !response ? (
            <section className="flex-1 min-h-56 rounded-md border border-dashed border-error/40 bg-bg-elevated flex flex-col items-center justify-center text-center gap-3 p-8">
              <h2 className="text-base font-bold text-text-primary">{t('aggregator.loadFailed')}</h2>
              <p role="alert" className="text-reading text-text-muted max-w-md">{t(getAggregatorErrorKey(feed.error))}</p>
              <div className="flex items-center gap-2 pt-1">
                <button type="button" className="mp-btn mp-btn-sm mp-btn-primary" disabled={feed.loading || cooldown > 0} onClick={() => void feed.load(true)}>
                  {t('aggregator.retrySync')}
                </button>
              </div>
            </section>
          ) : hasActiveFilters ? (
            <section className="flex-1 min-h-56 rounded-md border border-dashed border-border-strong bg-bg-elevated flex flex-col items-center justify-center text-center gap-3 p-8">
              <h2 className="text-base font-bold text-text-primary">{t('aggregator.emptyTitle')}</h2>
              <p className="text-reading text-text-muted max-w-md">{t('aggregator.emptyHint')}</p>
              <div className="flex items-center gap-2 pt-1">
                {clearFiltersButton}
              </div>
            </section>
          ) : (
            <section className="flex-1 min-h-56 rounded-md border border-dashed border-border-strong bg-bg-elevated flex flex-col items-center justify-center text-center gap-3 p-8">
              <h2 className="text-base font-bold text-text-primary">{t('aggregator.emptyTitle')}</h2>
              <p role={feed.reset ? 'status' : undefined} className="text-reading text-text-muted max-w-md">{feed.reset && !feed.error && !response?.stale ? t('aggregator.resetNotice') : t('aggregator.emptyHint')}</p>
              <div className="flex items-center gap-2 pt-1">
                <button type="button" className="mp-btn mp-btn-sm mp-btn-primary" onClick={handlePublishClick}>{publishIcon}{t('aggregator.publishFirst')}</button>
              </div>
            </section>
          )
        )
          : isCropChannel ? (
            <CropPriceListings season={season} listings={listings} view={view} note={meaningfulNote}
              seller={({ item, records }) => identity(item, formatItemTimestamp(item.published_at ?? item.created_at, feed.now),
                records.some(activeStatus))}
              writable={market.canPost} actions={record => itemActions(record, false)}
            />
          )
          : isProductCatalog ? <>
            <GlennShop items={items}
              loadMore={loadMore}
              key={`${shopScopeKey}:${displayResponse?.fetchedAt}`} renderSeller={(seller, update) => <>
                <div className="min-w-0">
                  {identity(seller)}
                  {seller.notes && <p className="text-xs text-text-secondary break-words">{seller.notes}</p>}
                </div>
                {itemActions(seller, false, update)}
              </>} source={aggregatorSource} view={view}
              nameOf={itemName} actions={itemActions}
              renderCode={codeControl} />
          </>
          : trade ? <VirtualMarketRows key={channel} items={listings} card={view === 'card'} gridClass={marketCardGrid}
            cardHeight={channel === 'featured_flower' ? 66 : 128} loadMore={loadMore}
            render={({ key, item, records }) => {
              const flower = channel === 'featured_flower';
              const card = view === 'card';
              const name = itemName(item);
              const price = getItemDisplayPrice(item);
              const note = meaningfulNote(item, null);
              const actions = itemActions(records[0], false);
              const timestamp = formatItemTimestamp(item.published_at ?? item.created_at, feed.now);
              return <article key={key} data-aggregator-card={card ? channel : undefined}
                data-aggregator-list-row={!card ? channel : undefined} className={flower
                  ? (card ? flowerCardLayout : flowerRowLayout)
                  : (card ? tradeCardLayout : tradeRowLayout)}>
                <div className={flower ? 'flex items-center gap-2 min-w-0 flex-1' : tradeItemLayout}>
                  <AggregatorItemVisual variant="compact" icons={resolveAggregatorItemIcons(channel, item)} language={i18n.language} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <h3 className="font-semibold break-words min-w-0 line-clamp-2" data-mp-tooltip={name}>{name}</h3>
                      {(!flower || Number(item.item_count) > 1) && <span className="font-medium text-accent tabular-nums"><span className="sr-only">{t('aggregator.quantity')}</span>×{item.item_count ?? 1}</span>}
                      {price !== null && <span className="text-caption tabular-nums text-text-secondary"><strong className="text-accent">{price}</strong> {t('aggregator.currency')}</span>}
                      {records.some(record => owners[String(record.id)]) && <span className="mp-pill mp-pill-accent">{t('aggregator.mine')}</span>}
                      {!activeStatus(item) && <span className="mp-pill mp-pill-neutral">{t('aggregator.completed')}</span>}
                    </div>
                    {flower && card && <time className="block text-caption text-text-muted tabular-nums">{timestamp}</time>}
                    {note && <p data-mp-tooltip={note} className="line-clamp-2 break-words text-caption text-text-secondary">{note}</p>}
                  </div>
                </div>
                <div className={flower ? (card ? 'max-w-full ms-auto' : 'min-w-0 flex-[1_1_210px]') : card ? 'mt-auto min-w-0' : 'min-w-0'}>
                  {identity(item, flower && card ? undefined : timestamp, records.some(activeStatus), card ? actions : undefined)}
                </div>
                {!card && actions && <div className="min-w-0 justify-self-end [&>div]:justify-end">{actions}</div>}
              </article>;
            }} />
          : view === 'card' ? <div className={marketCardGrid}>{listings.map(({ key, item, records }) => {
            const isMine = records.some(record => owners[String(record.id)]);
            const isSingleClosed = !activeStatus(item);
            const timestamp = formatItemTimestamp(item.published_at ?? item.created_at, feed.now);
            const actionsNode = itemActions(records[0], false);
            return <article key={key} data-aggregator-card={channel} className="mp-card @container mp-card-panel flex flex-col min-w-0 hover:border-border-strong transition-colors">
              <div className="flex-1 min-w-0 p-3 flex flex-col gap-2">
                <div className="flex items-start gap-3 min-w-0">
                  <AggregatorItemVisual variant="list" icons={resolveAggregatorItemIcons(channel, item)} language={i18n.language} />
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-start justify-between gap-1.5 min-w-0">
                      <h3 className="font-semibold break-words line-clamp-2 lg:line-clamp-3 min-w-0 flex-1">{itemName(item)}</h3>
                      {(isMine || isSingleClosed) && <div className="flex items-center gap-1 shrink-0">{isMine && <span className="mp-pill mp-pill-accent">{t('aggregator.mine')}</span>}{isSingleClosed && <span className="mp-pill mp-pill-neutral">{t('aggregator.completed')}</span>}</div>}
                    </div>
                    {details(item, 'card')}
                  </div>
                </div>
                <div className="mt-auto flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                  {identity(item, timestamp, records.some(activeStatus), actionsNode)}
                </div>
              </div>
            </article>;
          })}</div>
            : isCompactList ? <div data-aggregator-mobile-list="true" data-aggregator-compact-list="true" className="mp-card mp-card-panel w-full min-w-0 shrink-0 divide-y divide-border overflow-hidden">{listings.map(({ key, item, records }) => {
              const isMine = records.some(record => owners[String(record.id)]);
              const isSingleClosed = !activeStatus(item);
              const timestamp = formatItemTimestamp(item.published_at ?? item.created_at, feed.now);
              const actionsNode = itemActions(records[0], false);
              return <div key={key} data-aggregator-list-row={channel} className="py-2 px-3 flex flex-col gap-1.5 min-w-0">
                <div className="flex items-start gap-3 min-w-0">
                  <AggregatorItemVisual variant="list" icons={resolveAggregatorItemIcons(channel, item)} language={i18n.language} />
                  <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                    <div className="flex items-start justify-between gap-1.5 min-w-0">
                      <h3 className="font-bold text-heading leading-5 text-text-primary break-words line-clamp-2 min-w-0 flex-1">{itemName(item)}</h3>
                      {(isMine || isSingleClosed) && <div className="flex items-center gap-1 shrink-0">{isMine && <span className="mp-pill mp-pill-accent">{t('aggregator.mine')}</span>}{isSingleClosed && <span className="mp-pill mp-pill-neutral">{t('aggregator.completed')}</span>}</div>}
                    </div>
                    {details(item, 'list')}
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  {identity(item, timestamp, records.some(activeStatus))}
                  {actionsNode}
                </div>
              </div>;
            })}</div>
              : <div className="mp-card mp-card-panel w-full min-w-0 shrink-0 overflow-x-auto"><table className="mp-table table-fixed w-full min-w-[720px]"><colgroup><col className="w-[26%]" /><col className="w-[22%]" /><col />{showActionColumn && <col className="w-[22%]" />}</colgroup><thead><tr><th className="!pl-4">{t('aggregator.itemName')}</th><th>{t('aggregator.publisher')}</th><th>{t('aggregator.details')}</th>{showActionColumn && <th className="r !pr-4">{t('aggregator.actions')}</th>}</tr></thead><tbody>{listings.map(({ key, item, records }, index) => <tr key={key} className="transition-colors"><td className="font-medium !pl-4 !py-1.5"><div className="flex items-start gap-3 min-w-0"><AggregatorItemVisual variant="list" icons={resolveAggregatorItemIcons(channel, item)} language={i18n.language} /><div className="min-w-0 break-words pt-0.5"><div className="text-heading font-bold leading-5 text-text-primary">{itemName(item)}</div><time className="block text-xs font-normal text-text-muted mt-1 tabular-nums">{formatItemTimestamp(item.published_at ?? item.created_at, feed.now)}</time></div></div></td><td className="!py-1.5">{identity(item, undefined, records.some(activeStatus))}</td><td className="space-y-1 !py-1.5">{details(item, 'list')}</td>{showActionColumn && <td className="!pr-4 !py-1.5"><div className="flex justify-end">{tableActions[index]}</div></td>}</tr>)}</tbody></table></div>}
      {feed.hasNextPage && (feed.loading || feed.error) && (
        <div role="status" className="shrink-0 text-center text-caption text-text-muted">
          {feed.loading ? t('common.loading') : <button type="button" className={compactBtn} onClick={appendPage}>
            {t('aggregator.retrySync')}
          </button>}
        </div>
      )}
      </>
      )}
    </div>
    <footer className="min-h-12 shrink-0 border-t border-border bg-bg-canvas px-3 py-1.5 md:px-6 flex items-center justify-between gap-2 md:gap-3 text-xs text-text-muted">
      <div className="flex items-center gap-2 min-w-0 truncate">
        {activePanel === 'priceSubscriptions' ? <>
          <Clock size={14} className="shrink-0" />
          <span className="whitespace-normal">{t('aggregator.priceSubscriptions.refreshHint')}</span>
        </> : activePanel === 'shoppingList' ? <><span className="mp-pill mp-pill-accent">{t('aggregator.shoppingList')}</span><span className="tabular-nums font-medium text-text-secondary shrink-0">{t('aggregator.shoppingCount', { count: totalQuantity })}</span></> : <>
        {response?.stale && <span className="mp-pill mp-pill-warn shrink-0" data-mp-tooltip={response.degradedReason ?? undefined}>{t('aggregator.sync.stale_fallback')}</span>}
        <span className="tabular-nums font-medium text-text-secondary shrink-0">{t('aggregator.total', { count: total })}</span>
        </>}
      </div>
      {activePanel === 'channel' && isCropChannel && <div className="flex items-center gap-1.5 md:gap-2 shrink-0"><SelectDropdown ariaLabel={t('aggregator.pageSize')} value={String(limit)} onChange={val => { setLimit(Number(val)); setPage(1); }} className="hidden sm:block min-w-[112px] shrink-0" triggerClassName="mp-control-xs whitespace-nowrap" minMenuWidth={124} options={PAGE_SIZE_OPTIONS.map(n => ({ value: String(n), label: t('aggregator.perPage', { count: n }) }))} /><button className="mp-icon-btn mp-icon-btn-xs" aria-label={t('aggregator.previousPage')} disabled={effectivePage <= 1 || feed.loading} onClick={() => setPage(Math.max(1, effectivePage - 1))}><ChevronLeft className="w-3.5 h-3.5" /></button><span className="tabular-nums text-text-primary font-medium">{effectivePage} / {totalPages}</span><button className="mp-icon-btn mp-icon-btn-xs" aria-label={t('aggregator.nextPage')} disabled={effectivePage >= totalPages || feed.loading} onClick={() => setPage(Math.min(totalPages, effectivePage + 1))}><ChevronRight className="w-3.5 h-3.5" /></button></div>}
    </footer>
    {overlay?.type === 'identity' && <IdentityDialog onClose={() => setOverlay(null)} />}
    {overlay?.type === 'my_posts' && <MyPostsDialog onClose={() => setOverlay(null)} onChanged={changed => { if (activePanel === 'channel' && changed === channel) void feed.load(true); }} />}
    {overlay?.type === 'publish' && <PublishDialog key={channel} channel={channel} onClose={() => setOverlay(null)} onPublished={published} />}
    {overlay?.type === 'reminder' && (
      <ShoppingReminderDialog name={overlay.name} displayName={localName(overlay.name)} source={aggregatorSource}
        subscriptions={subscriptions} onChange={next => {
          if (!saveSubscriptions(next)) return false;
          setRemindersOpen(true);
          return true;
        }} onClose={() => setOverlay(null)}
        notificationConfigured={notificationConfigured !== false} onOpenNotificationSettings={openNotificationSettings} />
    )}
    {overlay?.type === 'report_risk' && (
      <AggregatorDialog
        title={t('aggregator.reportRiskAction')}
        busy={false}
        onClose={() => setOverlay(null)}
        footer={
          <>
            <button type="button" className={buttonClass} onClick={() => setOverlay(null)}>{t('common.cancel')}</button>
            <button
              type="button"
              className="mp-btn mp-btn-sm mp-btn-primary font-semibold"
              onClick={() => {
                setOverlay(null);
                void openExternalUrl(getChannelSiteUrl('vegetable_price', aggregatorSource, i18n.language)).catch(() => toast.error(t('aggregator.operationFailed')));
              }}
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{t('aggregator.reportRiskOpenSite')}</span>
            </button>
          </>
        }
      >
        <div className="space-y-3 text-body">
          <div className="flex items-center gap-2 flex-wrap">
            <strong>{getVegetableReportTarget(overlay.item, itemName(overlay.item), localName)}</strong>
            <span className="text-text-secondary">{getItemAuthorName(overlay.item)}</span>
            {getItemStarCode(overlay.item) && (
              <button type="button" className="mp-btn mp-btn-sm font-mono" data-mp-tooltip={t('aggregator.copyIdentity')}
                onClick={() => void copy(getItemStarCode(overlay.item))}>
                <Copy size={14} />{getItemStarCode(overlay.item)}
              </button>
            )}
          </div>
          <p>{t('aggregator.reportRiskDialogBody')}</p>
          <p className="text-text-secondary">{t('aggregator.reportPriceCheck')}</p>
        </div>
      </AggregatorDialog>
    )}
    {overlay?.type === 'confirm' && (
      <AggregatorDialog
        title={markingSoldOut ? t('aggregator.soldOut') : t('aggregator.confirmTitle')}
        busy={busyKeys.length > 0}
        onClose={() => setOverlay(null)}
        footer={<>
          <button className={buttonClass} disabled={busyKeys.length > 0} onClick={() => setOverlay(null)}>{t('common.cancel')}</button>
          <button className={primaryClass} disabled={busyKeys.length > 0} onClick={async () => {
            const id = String(overlay.item.id);
            if (await run(`confirm:${id}`, overlay.action)) {
              if (!markingSoldOut) setAggregatorOwnerToken(CHANNEL_OWNER_ENDPOINT[channel], id, null);
              setOverlay(null);
            }
          }}>{t('common.confirm')}</button>
        </>}
      >
        <p className="text-sm text-text-secondary break-words">
          {t(markingSoldOut ? 'aggregator.confirmSoldOut' : 'aggregator.confirmMessage', { name: itemName(overlay.item) })}
        </p>
        {markingSoldOut && <p className="text-sm text-text-secondary">{t('aggregator.soldOutRule')}</p>}
      </AggregatorDialog>
    )}
    {overlay?.type === 'help' && <HelpDialog item={overlay.item} onClose={() => setOverlay(null)} onSuccess={id => { setOfferIds(setMyWantedOfferId(id, true)); setOverlay(null); void feed.load(true); }} />}
    {overlay?.type === 'offers' && <OffersDialog item={overlay.item} ownerToken={owners[String(overlay.item.id)]} starVisit={starVisit} starVisitAvailability={starVisitAvailability} onClose={() => setOverlay(null)} onClaimed={() => { setOverlay(null); void feed.load(true); }} />}
    {overlay?.type === 'matches' && <AggregatorDialog title={t('aggregator.matchesTitle')} onClose={() => setOverlay(null)}><p className="text-sm text-text-secondary">{t('aggregator.matchesHint')}</p>{overlay.items.map(item => <div key={String(item.id)} className="py-3 border-b border-border flex items-center justify-between gap-3"><span className="text-sm min-w-0 truncate">{itemName(item)}</span><div className="flex items-center gap-1.5 shrink-0">{getItemStarCode(item) ? codeControl(getItemStarCode(item), { targetLabel: getItemAuthorName(item) || itemName(item), active: activeStatus(item) }) : getItemAuthorUid(item) ? copyUid(getItemAuthorUid(item)) : t('aggregator.noCode')}</div></div>)}</AggregatorDialog>}
  </PageFrame>;
});

function HelpDialog({ item, onClose, onSuccess }: { item: AggregatorItem; onClose: () => void; onSuccess: (id: string) => void }) {
  const { t } = useTranslation(); const [identityStore] = useState(getAggregatorIdentityStore); const [identity, setIdentity] = useState(getAggregatorIdentity), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''); const lock = useRef(false);
  const offer = async () => {
    if (lock.current) return; const issue = validateIdentityInput({ ...identity, requireStarCode: true }); if (issue) { setError(t(`aggregator.validation.${issue.code}`)); return; }
    lock.current = true; setBusy(true); setError('');
    try { await aggregatorMutate({ action: 'offer_wanted_help', id: String(item.id), data: { starCode: identity.starCode, uid: identity.authorUid, name: identity.authorName, note, clientToken: getAggregatorClientToken() } }); onSuccess(String(item.id)); }
    catch (cause) { setError(t(getAggregatorErrorKey(cause))); }
    finally { lock.current = false; setBusy(false); }
  };
  return <AggregatorDialog title={t('aggregator.offerHelp')} onClose={onClose} busy={busy} closeOnBackdrop={!note.trim()} footer={<button className={primaryClass} disabled={busy} onClick={() => void offer()}>{busy ? t('common.loading') : t('aggregator.offerHelp')}</button>}><IdentitySwitcher profiles={identityStore.profiles} defaultId={identityStore.defaultId} value={identity} onSelect={setIdentity} disabled={busy} /><IdentityFields value={identity} onChange={setIdentity} /><Field label={t('aggregator.note')}><textarea className={inputClass} value={note} maxLength={500} onChange={e => setNote(e.target.value)} /></Field>{error && <p role="alert" className="text-error text-sm">{error}</p>}</AggregatorDialog>;
}
export function StarVisitButton({
  rawCode,
  targetLabel,
  active = true,
  starVisit,
  availability,
  stopPropagation = false,
}: {
  rawCode: unknown;
  targetLabel?: string;
  active?: boolean;
  starVisit: StarVisitState;
  availability: StarVisitAvailability;
  stopPropagation?: boolean;
}) {
  const { t } = useTranslation();
  if (!active) return null;
  const visitCode = normalizeVisitStarCode(rawCode);
  if (!visitCode) return null;
  const isVisitingThis = starVisit.phase !== 'idle' && starVisit.targetCode === visitCode;
  const isStoppingThis = isVisitingThis && starVisit.phase === 'stopping';
  const disabled = isVisitingThis ? isStoppingThis : !availability.available;
  const title = isVisitingThis
    ? (isStoppingThis ? t('aggregator.starVisit.statusStopping') : t('aggregator.starVisit.cancelAction'))
    : availability.available
      ? t('aggregator.starVisit.buttonTitle')
      : t(getStarVisitUnavailableHintKey(availability.reason));
  const label = isVisitingThis
    ? (starVisit.phase === 'waiting_response' ? t('aggregator.starVisit.waitingShort') : starVisit.phase === 'stopping' ? t('aggregator.starVisit.stoppingShort') : t('aggregator.starVisit.visitingShort'))
    : t('aggregator.starVisit.action');
  return (
    <button
      type="button"
      data-aggregator-visit-btn={visitCode}
      disabled={disabled}
      onClick={(event) => {
        if (stopPropagation) {
          event.preventDefault();
          event.stopPropagation();
        }
        if (isVisitingThis) stopStarVisit();
        else void startOneClickStarVisit(visitCode, targetLabel);
      }}
      data-mp-tooltip={title}
      aria-label={`${label} ${visitCode}`}
      className={codeActionClass + ' shrink-0 min-w-7 border-s border-[var(--mp-selected-border)]'}
    >
      {isVisitingThis ? <Loader2 className="w-3 h-3 shrink-0 animate-spin" /> : <Navigation className="size-3.5 shrink-0" />}
    </button>
  );
}

function OffersDialog({ item, ownerToken, starVisit, starVisitAvailability, onClose, onClaimed }: { item: AggregatorItem; ownerToken?: string; starVisit: StarVisitState; starVisitAvailability: StarVisitAvailability; onClose: () => void; onClaimed: () => void }) {
  const { t } = useTranslation(); const [offers, setOffers] = useState<Record<string, unknown>[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState(''), [claimId, setClaimId] = useState<string | null>(null), [busy, setBusy] = useState(false); const lock = useRef(false);
  useEffect(() => { let ignore = false; if (!ownerToken) { setLoading(false); setError(t('aggregator.noOwnerToken')); return; } void aggregatorFetch<WantedOffersData>({ endpoint: 'wanted_offers', id: String(item.id), ownerToken }).then(r => { if (!ignore) setOffers(r.data.offers ?? []); }).catch(() => { if (!ignore) setError(t('aggregator.loadFailed')); }).finally(() => { if (!ignore) setLoading(false); }); return () => { ignore = true; }; }, [item.id, ownerToken, t]);
  const claim = async () => { if (!claimId || !ownerToken || lock.current) return; lock.current = true; setBusy(true); try { await aggregatorMutate({ action: 'claim_wanted_offer', id: String(item.id), data: { ownerToken, offerId: claimId } }); onClaimed(); } catch (cause) { setError(t(getAggregatorErrorKey(cause))); } finally { lock.current = false; setBusy(false); } };
  return <AggregatorDialog title={t('aggregator.viewHelpers')} onClose={onClose} busy={busy} footer={claimId ? <><button className={buttonClass} disabled={busy} onClick={() => setClaimId(null)}>{t('common.cancel')}</button><button className={primaryClass} disabled={busy} onClick={() => void claim()}><Check className="w-4 h-4" />{t('aggregator.confirmHelper')}</button></> : undefined}>
    {loading ? <p role="status">{t('common.loading')}</p> : !offers.length ? <p className="text-sm text-text-muted">{t('aggregator.noHelpers')}</p> : offers.map(offer => {
      const offerName = String(offer.name ?? offer.author_name ?? t('aggregator.anonymous'));
      return <label key={String(offer.id)} className="flex gap-3 items-start border-b border-border py-3 cursor-pointer"><input type="radio" name="helper" checked={claimId === String(offer.id)} onChange={() => setClaimId(String(offer.id))} className="mt-1" /><div className="min-w-0 flex-1"><p className="text-sm font-medium">{offerName}</p><div className="flex flex-wrap items-center gap-1.5 mt-0.5"><span className="font-mono text-sm text-accent">{String(offer.star_code ?? offer.starCode ?? '').trim() || maskUid(String(offer.uid ?? ''))}</span><StarVisitButton rawCode={offer.star_code ?? offer.starCode} targetLabel={offerName} starVisit={starVisit} availability={starVisitAvailability} stopPropagation /></div><p className="text-xs text-text-secondary break-words">{String(offer.note ?? '')}</p></div></label>;
    })}
    {claimId && <p className="text-sm text-text-secondary">{t('aggregator.confirmHelperHint')}</p>}{error && <p role="alert" className="text-error text-sm">{error}</p>}
  </AggregatorDialog>;
}
