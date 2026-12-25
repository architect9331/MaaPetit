/**
 * 家具和服饰两个页面共用的骨架：页头、图鉴页签（搜索、筛选、卡片、详情）和愿望单页签。
 *
 * 两边只传自己的资料和名字（FurnitureWorkbenchModal、ClothingWorkbenchModal）。以后某一边单独加的页签
 * 通过 `extraTabs` 传进来，不影响另一边。
 */
import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useHandbookProgress } from '@/hooks/useHandbookProgress';
import { loadBagShelves, useBag } from '@/services/bagService';
import { useWishlistStore } from '@/stores/wishlistStore';
import type { BagSectionId, BagShelf } from '@/utils/bagLiving';
import { neighbors } from '@/utils/handbookNeighbors';
import { countGifts, EMPTY_NEIGHBOR_GIFT_FILTER, type NeighborGiftFilter } from '@/utils/neighborGifts';
import {
  ANY,
  countLiving,
  DEFAULT_LIVING_FILTERS,
  filterLiving,
  livingGiftReactions,
  livingItemName,
  livingLabel,
  livingSorts,
  livingWays,
  showsNeighborVersion,
  type LivingCatalog,
  type LivingFilters,
  type LivingSort,
} from '@/utils/livingCatalog';
import { DialogFrame } from '../ui/DialogFrame';
import { PageHeaderTabs } from '../ui/PageFrame';
import { SelectDropdown } from '../ui/SelectDropdown';
import { AlbumControls } from '../handbook/AlbumControls';
import { HandbookBatchMarkButton } from '../handbook/HandbookBatchMarkButton';
import { NeighborGiftFilterRow } from '../handbook/NeighborGiftFilterRow';
import {
  HandbookChoice,
  HandbookFilterToggle,
  HandbookLayoutToggle,
  HandbookModal,
  HandbookProgressPill,
  HandbookSearch,
  HandbookTabLabel,
  handbookControl,
  type HandbookLayout,
} from '../handbook/HandbookUI';
import { BagControls } from './BagControls';
import { LivingCard, LivingListHead } from './LivingCard';
import { LivingDetail } from './LivingDetail';
import { livingWayLabel, pressed } from './livingCardInfo';
import { Wishlist } from './Wishlist';

const PAGE_SIZE = 48;
const SELECT_CLASS =
  'h-8 rounded-md border border-border bg-bg-elevated px-2.5 text-xs text-text-primary hover:border-border-strong transition-colors';
const SORT_KEYS: Readonly<Record<LivingSort, string>> = {
  default: 'handbook.sortDefault',
  missingFirst: 'handbook.sortMissingFirst',
  qualityDesc: 'handbook.living.sortQualityDesc',
  priceAsc: 'handbook.living.sortPriceAsc',
  profitDesc: 'handbook.living.sortProfitDesc',
};

export interface LivingPageProps {
  open: boolean;
  onClose: () => void;
  navigationBack?: () => void;
  variant?: 'modal' | 'page';
  backBanner?: ReactNode;
  onSearchAggregator?: (query: string) => void;
  onJumpToNeighbor?: (id: string) => void;
}

export interface LivingTab {
  id: string;
  label: string;
  /** 名字后面的小数字，0 不显示 */
  count?: number;
  /** `onOpen` 打开一件物品的详情 */
  content: (onOpen: (id: string) => void) => ReactNode;
  /** 排在愿望单前面 */
  beforeWishlist?: boolean;
  /** 在这个页签里点「扫描背包」时默认扫哪几个页签；不写时是页面自己的那一类 */
  bagSections?: readonly BagSectionId[];
}

const BROWSE = 'browse';
const WISHLIST = 'wishlist';

export function LivingHandbook({
  catalog, title, browseLabel, pillLabel, extraTabs = [],
  open, onClose, navigationBack, variant = 'modal', backBanner, onSearchAggregator, onJumpToNeighbor,
}: LivingPageProps & {
  catalog: LivingCatalog;
  /** 页面名，和侧边栏一致 */
  title: string;
  /** 第一个页签的名字 */
  browseLabel: string;
  pillLabel: string;
  extraTabs?: readonly LivingTab[];
}) {
  const { t } = useTranslation();
  const isPage = variant === 'page';
  const { owned, saveFailed, toggle, mark } = useHandbookProgress(catalog.progressKey, catalog.ids, open);
  const bag = useBag(({ shelves }) => shelves[catalog.id]);
  useEffect(() => {
    if (open) void loadBagShelves();
  }, [open]);
  const [tab, setTab] = useState<string>(BROWSE);
  const [view, setView] = useState<LivingView>(START_VIEW);
  const [itemId, setItemId] = useState<string | null>(null);
  const item = itemId ? catalog.byId.get(itemId) ?? null : null;
  const { wishes, failed: wishesFailed, load: loadWishes } = useWishlistStore();
  useEffect(() => {
    if (open) void loadWishes();
  }, [open, loadWishes]);
  const wanted = Object.keys(wishes).filter((id) => catalog.ids.has(id)).length;
  const tabs: readonly Pick<LivingTab, 'id' | 'label' | 'count'>[] = [
    { id: BROWSE, label: browseLabel },
    ...extraTabs.filter(({ beforeWishlist }) => beforeWishlist),
    { id: WISHLIST, label: t('handbook.living.wishTab'), count: wanted },
    ...extraTabs.filter(({ beforeWishlist }) => !beforeWishlist),
  ];
  const extraTab = extraTabs.find(({ id }) => id === tab);
  const detail = item && (
    <LivingDetail
      catalog={catalog}
      item={item}
      named={isPage}
      owned={owned}
      bag={bag}
      onToggle={toggle}
      onOpen={setItemId}
      onSearchAggregator={onSearchAggregator}
      onJumpToNeighbor={onJumpToNeighbor}
    />
  );
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;

  return (
    <HandbookModal
      open={open}
      onClose={onClose}
      variant={variant}
      backBanner={backBanner}
      navigationBack={navigationBack}
      onBack={!isPage && item ? () => setItemId(null) : undefined}
      title={title}
      saveFailed={saveFailed || wishesFailed}
      tabKey={tab}
      navigation={isPage ? (
        <PageHeaderTabs
          overflowLabel={t('common.more')}
          ariaLabel={title}
          activeId={tab}
          items={tabs.map(({ id, label, count }) => ({ id, content: <HandbookTabLabel label={label} count={count} /> }))}
          layoutKey={tabs.map(({ label, count }) => `${label}${count ?? ''}`).join('|')}
          onSelect={setTab}
        />
      ) : undefined}
      context={isPage ? (
        <HandbookProgressPill label={pillLabel} current={owned.size} total={catalog.items.length} />
      ) : undefined}
      actions={isPage ? <><BagControls section={extraTab?.bagSections ?? catalog.id} /><AlbumControls section={catalog.id} /></> : undefined}
    >
      {!isPage && detail ? detail : tab === WISHLIST ? (
        <Wishlist
          catalog={catalog}
          browseLabel={browseLabel}
          owned={owned}
          onOpen={setItemId}
          onSearchAggregator={onSearchAggregator}
        />
      ) : (
        extraTab?.content(setItemId) ?? (
          <LivingBrowser
            catalog={catalog}
            view={view}
            onView={(change) => setView((previous) => ({ ...previous, ...change }))}
            owned={owned}
            bag={bag}
            onToggle={toggle}
            onMark={mark}
            onOpen={setItemId}
            onSearchAggregator={onSearchAggregator}
          />
        )
      )}
      {isPage && item && (
        <DialogFrame open onClose={() => setItemId(null)} title={livingItemName(item, language)} width={760} closeLabel={t('common.close')}>
          {detail}
        </DialogFrame>
      )}
    </HandbookModal>
  );
}

/** 图鉴页签看到哪里了：切到别的页签再回来时保持原样 */
interface LivingView {
  filters: LivingFilters;
  gifts: NeighborGiftFilter;
  layout: HandbookLayout;
  page: number;
  /** 「高级筛选」展开着 */
  moreOpen: boolean;
}
/** 收进「高级筛选」的几项，另外还有友邻 */
const MORE_FILTERS = ['set', 'color', 'style', 'quality'] as const satisfies readonly (keyof LivingFilters)[];
const START_VIEW: LivingView = {
  filters: DEFAULT_LIVING_FILTERS, gifts: EMPTY_NEIGHBOR_GIFT_FILTER, layout: 'grid', page: 0, moreOpen: false,
};

/** 图鉴页签：搜索和筛选、卡片、翻页 */
function LivingBrowser({ catalog, view, onView, owned, bag, onToggle, onMark, onOpen, onSearchAggregator }: {
  catalog: LivingCatalog;
  view: LivingView;
  onView: (change: Partial<LivingView>) => void;
  owned: ReadonlySet<string>;
  bag: BagShelf | undefined;
  onToggle: (id: string) => void;
  onMark: (ids: readonly string[], checked: boolean) => void;
  onOpen: (id: string) => void;
  onSearchAggregator?: (query: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const { filters, gifts, layout, page, moreOpen } = view;
  const query = useDeferredValue(filters.query);
  const text = (value: string) => livingLabel(value, language);

  function change<K extends keyof LivingFilters>(key: K, value: LivingFilters[K]) {
    // 换大类时，不属于它的分类不再生效
    onView({ filters: { ...filters, ...(key === 'group' ? { kind: ANY } : {}), [key]: value }, page: 0 });
  }

  // 换到没扫描过背包的账号时，「背包里有」没有意义，当作不筛选
  const progress = filters.progress === 'bag' && !bag ? 'all' : filters.progress;
  const visible = useMemo(
    () => filterLiving(catalog, { ...filters, progress, query }, owned, language, gifts, { ...bag?.carried?.counts, ...bag?.counts }),
    [catalog, filters, progress, query, owned, language, gifts, bag],
  );
  const options = useMemo(() => {
    const group = catalog.groups.find(({ id }) => id === filters.group);
    const inGroup = group ? catalog.items.filter((item) => group.kinds.includes(item.kind)) : catalog.items;
    return {
      kind: countLiving(inGroup, (item) => [item.kind]),
      way: countLiving(catalog.items, livingWays),
      color: countLiving(catalog.items, (item) => item.colors ?? []),
      style: countLiving(catalog.items, (item) => item.styles ?? []),
      quality: countLiving(catalog.items, (item) => [String(item.quality)]).sort((a, b) => Number(a[0]) - Number(b[0])),
    };
  }, [catalog, filters.group]);
  const giftCounts = useMemo(
    () => countGifts(catalog.items, neighbors.map(({ id }) => id), (item, neighborId) => livingGiftReactions(catalog, item, neighborId)),
    [catalog],
  );
  const neighborVersion = showsNeighborVersion(catalog, filters, gifts);
  const maxPage = Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1);
  const shownPage = Math.min(page, maxPage);

  const missing = visible.reduce((sum, item) => sum + Number(!owned.has(String(item.id))), 0);
  const moreCount = Number(gifts.neighbor !== null)
    + MORE_FILTERS.filter((key) => filters[key] !== DEFAULT_LIVING_FILTERS[key]).length;
  const changed = gifts.neighbor !== null
    || (Object.keys(filters) as (keyof LivingFilters)[]).some((key) => filters[key] !== DEFAULT_LIVING_FILTERS[key]);
  const select = <K extends 'kind' | 'way' | 'color' | 'style' | 'quality'>(key: K, name: (value: string) => string) =>
    options[key].length > 1 && (
      <SelectDropdown
        ariaLabel={t(`handbook.living.${key}`)}
        value={filters[key]}
        onChange={(value) => change(key, value as LivingFilters[K])}
        align="start"
        minMenuWidth={150}
        triggerClassName={SELECT_CLASS}
        options={[
          { value: ANY, label: `${t(`handbook.living.${key}`)}：${t('handbook.labels.any')}` },
          ...options[key].map(([value, count]) => ({ value, label: `${name(value)} (${count})` })),
        ]}
      />
    );

  return (
    <div className="flex flex-1 flex-col gap-3" data-living-browser={catalog.id}>
      <div className="mp-surface space-y-2.5 px-3.5 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <HandbookSearch
            value={filters.query}
            onChange={(value) => change('query', value)}
            placeholder={t('handbook.living.searchPlaceholder')}
          />
          <HandbookChoice
            value={filters.group}
            onChange={(value) => change('group', value)}
            label={t('handbook.category')}
            collapse
            options={[
              { id: ANY, label: t('handbook.labels.all') },
              ...catalog.groups.map(({ id }) => ({
                id,
                label: catalog.id === 'clothing' ? t(`handbook.living.groups.${id}`) : text(id),
              })),
            ]}
          />
          <div className="ml-auto flex items-center gap-2">
            <HandbookBatchMarkButton
              ids={visible.map((item) => String(item.id))}
              owned={owned}
              onApply={onMark}
              pending={query !== filters.query}
            />
            <HandbookLayoutToggle value={layout} onChange={(next) => onView({ layout: next })} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5">
          {select('kind', (value) => text(catalog.kindName(value)))}
          {select('way', (value) => livingWayLabel(value, language, t))}
          <SelectDropdown
            ariaLabel={t('handbook.progress')}
            value={progress}
            onChange={(value) => change('progress', value as LivingFilters['progress'])}
            align="start"
            minMenuWidth={132}
            triggerClassName={SELECT_CLASS}
            options={[
              { value: 'all', label: `${t('handbook.progress')}：${t('handbook.labels.all')}` },
              { value: 'missing', label: t('handbook.labels.missing') },
              { value: 'owned', label: t('handbook.labels.owned') },
              // 扫描过背包才有这一项
              ...(bag ? [{ value: 'bag', label: t('bag.inBag') }] : []),
            ]}
          />
          {catalog.id === 'clothing' && (
            <button
              type="button"
              aria-pressed={filters.neighborOnly}
              onClick={() => change('neighborOnly', !filters.neighborOnly)}
              className={clsx('mp-btn mp-btn-sm', pressed(filters.neighborOnly))}
              data-neighbor-version-filter
            >
              {t('handbook.living.neighborOutfits')}
            </button>
          )}
          <HandbookFilterToggle open={moreOpen} count={moreCount} onToggle={() => onView({ moreOpen: !moreOpen })} data-living-filters-toggle />
          <SelectDropdown
            ariaLabel={t('handbook.sortBy')}
            value={filters.sortBy}
            onChange={(value) => change('sortBy', value as LivingSort)}
            align="start"
            minMenuWidth={150}
            triggerClassName={SELECT_CLASS}
            options={livingSorts(catalog).map((value) => ({ value, label: t(SORT_KEYS[value]) }))}
          />
          {changed && (
            <button
              type="button"
              className="mp-btn mp-btn-sm"
              onClick={() => onView({ filters: DEFAULT_LIVING_FILTERS, gifts: EMPTY_NEIGHBOR_GIFT_FILTER, page: 0 })}
            >
              <RotateCcw size={13} />
              <span>{t('handbook.resetFilters')}</span>
            </button>
          )}
          <p className="ml-auto flex flex-wrap gap-x-3 text-caption tabular-nums text-text-secondary">
            {visible.length < catalog.items.length && (
              <span data-living-found>{t('handbook.living.summary', { total: visible.length, missing })}</span>
            )}
            <span data-collect-icon-hint>{t('handbook.collectIconHint', { state: t('handbook.labels.owned') })}</span>
          </p>
        </div>
        {moreOpen && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5">
            <SelectDropdown
              ariaLabel={t('handbook.living.set')}
              value={filters.set}
              onChange={(value) => change('set', value)}
              align="start"
              minMenuWidth={180}
              triggerClassName={SELECT_CLASS}
              options={[
                { value: ANY, label: `${t('handbook.living.set')}：${t('handbook.labels.any')}` },
                ...[...catalog.sets].map(([name, items]) => ({
                  value: name,
                  label: `${text(name)} (${items.filter((item) => owned.has(String(item.id))).length}/${items.length})`,
                })),
              ]}
            />
            {select('color', text)}
            {select('style', text)}
            {select('quality', (value) => t(`handbook.living.qualities.${value}`))}
          </div>
        )}
        {moreOpen && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-border pt-2.5 text-xs">
            <NeighborGiftFilterRow value={gifts} counts={giftCounts} onChange={(next) => onView({ gifts: next, page: 0 })} />
          </div>
        )}
      </div>

      {neighborVersion && (
        <p className="text-caption text-text-secondary" data-neighbor-note>
          {t(onSearchAggregator ? 'handbook.living.neighborMarket' : 'handbook.living.neighborFirst')}
        </p>
      )}

      {visible.length ? (
        <div className={layout === 'grid' ? 'grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-3' : '@container flex flex-col gap-2'}>
          {layout === 'list' && <LivingListHead />}
          {visible.slice(shownPage * PAGE_SIZE, (shownPage + 1) * PAGE_SIZE).map((item) => (
            <LivingCard
              key={item.id}
              catalog={catalog}
              item={item}
              checked={owned.has(String(item.id))}
              bag={bag}
              layout={layout}
              onOpen={onOpen}
              onToggle={onToggle}
              onSearchAggregator={onSearchAggregator}
              neighborVersion={neighborVersion}
            />
          ))}
        </div>
      ) : (
        <div className="flex min-h-[200px] flex-1 items-center justify-center rounded-md border border-dashed border-border bg-bg-elevated text-sm text-text-secondary">
          {t('handbook.noResults')}
        </div>
      )}

      {maxPage > 0 && (
        <nav
          aria-label={t('handbook.pagination')}
          className="mt-auto flex flex-wrap items-center justify-center gap-3 border-t border-border pt-3 text-sm"
        >
          <button className={clsx(handbookControl, 'disabled:opacity-40')} type="button" disabled={shownPage === 0} onClick={() => onView({ page: shownPage - 1 })}>
            {t('handbook.previous')}
          </button>
          <span aria-live="polite" className="text-xs tabular-nums text-text-secondary">{shownPage + 1} / {maxPage + 1}</span>
          <button className={clsx(handbookControl, 'disabled:opacity-40')} type="button" disabled={shownPage >= maxPage} onClick={() => onView({ page: shownPage + 1 })}>
            {t('handbook.next')}
          </button>
        </nav>
      )}
      <p className="text-center text-caption text-text-muted">{t('handbook.living.dataNote')}</p>
    </div>
  );
}
