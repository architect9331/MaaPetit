import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Store, Search, RefreshCw, Plus, ExternalLink, LayoutGrid, List, UserRound, Heart, Copy, ChevronLeft, ChevronRight, PackageOpen, Download, X, HandHeart, EyeOff, Check } from 'lucide-react';
import { aggregatorFetch, aggregatorMutate, aggregatorWindowKey, getAggregatorClientToken, getAggregatorIdentity, getAggregatorOwnerTokens, setAggregatorOwnerToken, getHiddenConsignmentIds, setConsignmentHidden, parseCropsData, type CropPrice } from '@/services/aggregatorService';
import type { AggregatorChannel, AggregatorFetchRequest, AggregatorItem, AggregatorMutateRequest, WantedOffersData } from '@/types/aggregator';
import { AGGREGATOR_CHANNELS, CHANNEL_ENDPOINT_MAP, CHANNEL_OWNER_ENDPOINT, CHANNEL_SITE_URLS, FEATURED_FLOWER_TYPES, PAGE_SIZE_OPTIONS, buildAggregatorPageView, isLocalSearchChannel, formatCountdownHMS, formatItemTimestamp, getItemAuthorName, getItemAuthorUid, getItemStarCode, getItemLikes, getItemOfferCount, getItemDisplayPrice, nextChannelResetMs, loadSavedViewMode, saveViewMode, copyTextToClipboard, openExternalUrl, getMyWantedOfferIds, setMyWantedOfferId, validateIdentityInput, type AggregatorViewMode, type LocalItemOrder } from './aggregator/aggregatorUtils';
import { AggregatorDialog, Field, inputClass, buttonClass, primaryClass } from './aggregator/AggregatorDialog';
import { IdentityDialog, IdentityFields, PublishDialog } from './aggregator/AggregatorForms';
import { LOCAL_SEARCH_PAGE_LIMIT, useAggregatorFeed, responseBelongsToWindow } from './aggregator/useAggregatorFeed';
import { resolveAggregatorItemIcons } from './aggregator/aggregatorIcons';
import { AggregatorItemVisual } from './aggregator/AggregatorItemVisual';
import { getAggregatorErrorKey } from './aggregator/aggregatorUtils';

type Overlay = { type: 'identity' } | { type: 'publish' } | { type: 'confirm'; item: AggregatorItem; action: AggregatorMutateRequest } | { type: 'help'; item: AggregatorItem } | { type: 'offers'; item: AggregatorItem } | { type: 'matches'; items: AggregatorItem[] } | null;
const activeStatus = (item: AggregatorItem) => !['closed', 'fulfilled', 'sold_out', 'sold', 'completed'].includes(String(item.status ?? 'active'));

export default function AggregatorPage() {
  const { t } = useTranslation();
  const [channel, setChannel] = useState<AggregatorChannel>('shop'), [search, setSearch] = useState(''), [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1), [limit, setLimit] = useState(24), [crop, setCrop] = useState(''), [flower, setFlower] = useState(''), [habitat, setHabitat] = useState(false), [order, setOrder] = useState<'asc' | 'desc'>('desc');
  const [view, setView] = useState<AggregatorViewMode>(loadSavedViewMode), [hiddenIds, setHiddenIds] = useState(getHiddenConsignmentIds), [offerIds, setOfferIds] = useState(getMyWantedOfferIds);
  const [overlay, setOverlay] = useState<Overlay>(null), [busyKeys, setBusyKeys] = useState<string[]>([]);
  const [localOrder, setLocalOrder] = useState<LocalItemOrder>('recent');
  const pending = useRef(new Set<string>()), liked = useRef(new Set<string>());
  const searchTimer = useRef<number | null>(null);
  const cancelSearchDebounce = () => { if (searchTimer.current !== null) { window.clearTimeout(searchTimer.current); searchTimer.current = null; } };
  const applySearchImmediate = (next: string) => { cancelSearchDebounce(); setSearch(next); setDebounced(next.trim()); setPage(1); };
  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed === debounced) return;
    searchTimer.current = window.setTimeout(() => { searchTimer.current = null; setDebounced(trimmed); setPage(1); }, 350);
    return cancelSearchDebounce;
  }, [search, debounced]);
  const localSearchActive = isLocalSearchChannel(channel) && Boolean(debounced);
  const fetchPage = localSearchActive ? 1 : page;
  const fetchLimit = localSearchActive ? LOCAL_SEARCH_PAGE_LIMIT : limit;
  const fetchSearch = ['shop', 'consignment', 'wanted'].includes(channel) ? debounced : '';
  const query = useMemo<AggregatorFetchRequest>(() => ({
    endpoint: CHANNEL_ENDPOINT_MAP[channel],
    page: fetchPage,
    limit: fetchLimit,
    ...(['shop', 'consignment', 'wanted'].includes(channel) ? { search: fetchSearch } : {}),
    ...(channel === 'shop' ? { habitat } : {}),
    ...(channel === 'vegetable_price' ? { crop, sort: 'price' as const, order } : {}),
    ...(channel === 'featured_flower' ? { flower } : {}),
  }), [channel, fetchPage, fetchLimit, fetchSearch, habitat, crop, order, flower]);
  const feed = useAggregatorFeed(query, { aggregateAllPages: localSearchActive });
  const response = feed.response && feed.response.endpoint === query.endpoint && (!localSearchActive || feed.aggregated === true) && responseBelongsToWindow(feed.response, feed.now) ? feed.response : null;
  const hiddenSet = useMemo(() => new Set(hiddenIds), [hiddenIds]);
  const { items, listings, total, totalPages, page: effectivePage } = useMemo(
    () => buildAggregatorPageView(channel, response, {
      search: localSearchActive ? (search.trim() || debounced) : '',
      hiddenConsignmentIds: hiddenSet,
      localOrder,
      page,
      limit,
      localSearchPaginated: localSearchActive,
      now: feed.now,
    }),
    [channel, response, localSearchActive, search, debounced, hiddenSet, localOrder, page, limit, feed.now],
  );
  useEffect(() => { if (response && page > totalPages) setPage(totalPages); }, [response, page, totalPages]);
  const owners = getAggregatorOwnerTokens(CHANNEL_OWNER_ENDPOINT[channel], feed.now);
  const cooldown = Math.max(0, Math.ceil(((response?.cooldownUntil ?? 0) - feed.now) / 1000));
  const nextReset = nextChannelResetMs(channel, feed.now);
  const switchChannel = (next: AggregatorChannel) => { cancelSearchDebounce(); setChannel(next); setPage(1); setSearch(''); setDebounced(''); setCrop(''); setFlower(''); setLocalOrder('recent'); setOverlay(null); };
  const copy = async (value: string) => { if (await copyTextToClipboard(value)) toast.success(t('aggregator.copied')); else toast.error(t('aggregator.copyFailed')); };
  const run = useCallback(async (key: string, request: AggregatorMutateRequest, refresh = true) => {
    if (pending.current.has(key)) return false;
    pending.current.add(key); setBusyKeys([...pending.current]);
    try { await aggregatorMutate(request); if (refresh) await feed.load(true); return true; }
    catch (cause) { toast.error(t(getAggregatorErrorKey(cause))); return false; }
    finally { pending.current.delete(key); setBusyKeys([...pending.current]); }
  }, [feed.load, t]);
  const like = async (item: AggregatorItem) => {
    const id = String(item.id), key = `like:${channel}:${id}`;
    if (liked.current.has(key) || pending.current.has(key)) return;
    liked.current.add(key); feed.updateItem(id, old => ({ ...old, likes: getItemLikes(old) + 1 }));
    const ok = await run(key, { action: 'like_item', id, data: { targetType: channel === 'vegetable_price' ? 'vegetable_price' : channel, likerToken: getAggregatorClientToken() } }, false);
    if (!ok) { liked.current.delete(key); feed.updateItem(id, old => ({ ...old, likes: Math.max(0, getItemLikes(old) - 1) })); }
  };
  const exportPrices = async () => {
    const key = 'export'; if (pending.current.has(key)) return;
    pending.current.add(key); setBusyKeys([...pending.current]);
    try { const r = await aggregatorFetch<{ text: string }>({ endpoint: 'vegetable_export' }); if (responseBelongsToWindow(r, Date.now())) await copy(r.data.text); else toast.info(t('aggregator.resetNotice')); }
    catch { toast.error(t('aggregator.exportFailed')); }
    finally { pending.current.delete(key); setBusyKeys([...pending.current]); }
  };
  const searchSubmit = (event: React.FormEvent) => {
    event.preventDefault(); applySearchImmediate(search);
    if (channel === 'shop' && search.trim()) void aggregatorMutate({ action: 'track_shop_hot_keyword', data: { keyword: search.trim(), type: 'search' } }).catch(() => {});
  };
  const published = (matches: AggregatorItem[]) => { setOverlay(matches.length ? { type: 'matches', items: matches } : null); void feed.load(true); };
  const itemActions = (item: AggregatorItem) => {
    const id = String(item.id), ownerToken = owners[id], isBusy = busyKeys.some(key => key.endsWith(`:${id}`));
    const closeAction = channel === 'shop' ? 'close_shop_item' : channel === 'vegetable_price' ? 'delete_vegetable_price' : channel === 'consignment' ? 'delete_consignment_item' : 'close_wanted_item';
    return <div className="flex flex-wrap items-center gap-1.5">
      {channel !== 'featured_flower' && <button type="button" className={`${buttonClass} !px-2 !py-1 !min-h-8 text-xs`} disabled={isBusy || liked.current.has(`like:${channel}:${id}`)} onClick={() => void like(item)} aria-label={`${t('aggregator.like')} ${String(item.item_name ?? item.title ?? '')}`}><Heart className="w-3.5 h-3.5" />{getItemLikes(item)}</button>}
      {ownerToken && channel !== 'featured_flower' && activeStatus(item) && <button className={`${buttonClass} !px-2 !py-1 !min-h-8 text-xs`} onClick={() => setOverlay({ type: 'confirm', item, action: { action: closeAction, id, data: { ownerToken } } })}>{channel === 'vegetable_price' || channel === 'consignment' ? t('common.delete') : t('aggregator.closePost')}</button>}
      {channel === 'consignment' && <>
        {activeStatus(item) && <button disabled={isBusy} className={`${buttonClass} !px-2 !py-1 !min-h-8 text-xs`} onClick={() => setOverlay({ type: 'confirm', item, action: { action: 'mark_consignment_sold_out', id, data: { clientToken: getAggregatorClientToken() } } })}>{t('aggregator.soldOut')}</button>}
        <button className={`${buttonClass} !px-2 !py-1 !min-h-8 text-xs`} onClick={() => { setConsignmentHidden(id, true); setHiddenIds(getHiddenConsignmentIds()); }} title={t('aggregator.hide')} aria-label={t('aggregator.hide')}><EyeOff className="w-3.5 h-3.5" /></button>
      </>}
      {channel === 'wanted' && <>
        {ownerToken ? <button className={`${buttonClass} !px-2 !py-1 !min-h-8 text-xs`} onClick={() => setOverlay({ type: 'offers', item })}>{t('aggregator.viewHelpers')} · {getItemOfferCount(item)}</button>
          : activeStatus(item) && (offerIds.includes(id) ? <button disabled={isBusy} className={`${buttonClass} !px-2 !py-1 !min-h-8 text-xs`} onClick={async () => { if (await run(`withdraw:${id}`, { action: 'withdraw_wanted_offer', id, data: { clientToken: getAggregatorClientToken() } })) setOfferIds(setMyWantedOfferId(id, false)); }}>{t('aggregator.withdraw')}</button>
            : <button className={`${buttonClass} !px-2 !py-1 !min-h-8 text-xs text-accent`} onClick={() => setOverlay({ type: 'help', item })}><HandHeart className="w-3.5 h-3.5" />{t('aggregator.offerHelp')}</button>)}
      </>}
      {!activeStatus(item) && <span className="text-xs text-text-muted">{t('aggregator.completed')}</span>}
    </div>;
  };
  const itemName = (item: AggregatorItem) => String(item.item_name ?? item.flower ?? item.title ?? t('aggregator.unnamed'));
  const details = (item: AggregatorItem, crops: CropPrice[] | null) => <>
    {crops && <div className="flex flex-wrap gap-2">{crops.map(price => <span key={price.crop} className="text-sm text-accent font-semibold">{price.crop} <span className="text-lg tabular-nums">{price.price}</span> <span className="text-xs font-normal text-text-muted">{t('aggregator.currency')}</span></span>)}</div>}
    {channel !== 'vegetable_price' && <p className="text-xs text-text-secondary">{t('aggregator.quantity')}: <span className="font-medium text-text-primary">{String(item.item_count ?? 1)}</span>{getItemDisplayPrice(item) !== null && <> · {t('aggregator.price')}: {getItemDisplayPrice(item)} {t('aggregator.currency')}</>}</p>}
    {channel === 'shop' && (item.catalog_category || item.catalog_quality) && <div className="flex flex-wrap gap-1.5">{[item.catalog_category, item.catalog_quality].filter(Boolean).map((tag, index) => <span key={index} className="rounded-md px-2 py-0.5 text-xs text-text-secondary bg-bg-tertiary">{tag}</span>)}</div>}
    {(item.notes || item.description || item.content) && <p className="text-xs text-text-muted whitespace-pre-wrap break-words line-clamp-3" title={String(item.notes ?? item.description ?? item.content)}>{String(item.notes ?? item.description ?? item.content)}</p>}
  </>;
  const identity = (item: AggregatorItem) => {
    const code = getItemStarCode(item), uid = getItemAuthorUid(item);
    return <div className="space-y-1 min-w-0"><span className="text-xs text-text-secondary truncate block">{getItemAuthorName(item) || t('aggregator.anonymous')}</span><div className="flex flex-wrap gap-1.5">{code || uid ? <button className="inline-flex items-center gap-1.5 text-sm font-mono text-accent hover:underline min-h-7" onClick={() => void copy(code || uid)} title={t('aggregator.copyIdentity')}><Copy className="w-3 h-3" />{code || uid}</button> : <span className="text-xs text-text-muted">{t('aggregator.noCode')}</span>}{code && uid && <button className="text-xs text-text-muted hover:text-accent min-h-7" onClick={() => void copy(uid)}>UID {uid}</button>}</div></div>;
  };
  const listingActions = (records: AggregatorItem[]) => channel === 'vegetable_price'
    ? <div className="space-y-2">{records.map(record => <div key={String(record.id)} data-vegetable-record={String(record.id)} className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-text-secondary">{parseCropsData(record.crops_data).map(price => price.crop).join(' / ') || String(record.related_name ?? record.title ?? '')}</span>{itemActions(record)}</div>)}</div>
    : itemActions(records[0]);

  return <section className="aggregator-surface flex-1 min-h-0 flex flex-col w-full bg-bg-primary text-text-primary overflow-hidden" aria-label={t('aggregator.tabTitle')} data-testid="aggregator-page">
    <header className="shrink-0 border-b border-border bg-bg-secondary px-4 py-2 flex flex-wrap items-center justify-between gap-2">
      <div role="tablist" aria-label={t('aggregator.channelsLabel')} className="flex flex-wrap gap-1">
        {AGGREGATOR_CHANNELS.map((name, i) => <button key={name} id={`aggregator-tab-${name}`} role="tab" aria-selected={channel === name} aria-controls="aggregator-panel" tabIndex={channel === name ? 0 : -1} className={`${buttonClass} ${channel === name ? 'aggregator-primary' : '!bg-transparent'}`} onClick={() => switchChannel(name)} onKeyDown={event => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? 4 : (i + (event.key === 'ArrowRight' ? 1 : 4)) % 5; switchChannel(AGGREGATOR_CHANNELS[next]); document.getElementById(`aggregator-tab-${AGGREGATOR_CHANNELS[next]}`)?.focus(); }}>{t(`aggregator.channels.${name}`)}</button>)}
      </div>
      <div className="flex flex-wrap gap-1.5 items-center">
        {nextReset && <span className="text-xs text-text-muted tabular-nums px-2" title={channel === 'shop' ? t('aggregator.shopReset') : t('aggregator.vegetableReset')}>{channel === 'shop' ? '06:00' : '12:00 / 20:00'} · {formatCountdownHMS(nextReset - feed.now)}</span>}
        <span className={`text-xs rounded-full px-2.5 py-1 ${response?.stale ? 'bg-warning/10 text-warning' : 'bg-accent/10 text-accent'}`} title={response?.degradedReason ?? undefined}>{t(`aggregator.sync.${response?.source ?? 'loading'}`)}</span>
        <div className="flex rounded-lg bg-bg-tertiary p-0.5">{(['card', 'list'] as const).map(mode => <button key={mode} title={t(`aggregator.${mode}View`)} aria-label={t(`aggregator.${mode}View`)} aria-pressed={view === mode} className={`p-2 rounded-md ${view === mode ? 'bg-bg-primary text-accent' : 'text-text-muted hover:text-text-primary'}`} onClick={() => { setView(mode); saveViewMode(mode); }}>{mode === 'card' ? <LayoutGrid className="w-4 h-4" /> : <List className="w-4 h-4" />}</button>)}</div>
        <button className={buttonClass} disabled={feed.loading || cooldown > 0 || feed.resetPending} onClick={() => void feed.load(true)} title={t('aggregator.refresh')}><RefreshCw className={`w-4 h-4 ${feed.loading ? 'animate-spin' : ''}`} /><span>{cooldown ? `${cooldown}s` : t('aggregator.refresh')}</span></button>
        <button className={buttonClass} onClick={() => setOverlay({ type: 'identity' })} title={t('aggregator.identityTitle')} aria-label={t('aggregator.identityTitle')}><UserRound className="w-4 h-4" /></button>
        <button className={primaryClass} onClick={() => setOverlay({ type: 'publish' })}><Plus className="w-4 h-4" />{t('aggregator.publish')}</button>
        <button className={buttonClass} title={t('aggregator.openSite')} aria-label={t('aggregator.openSite')} onClick={() => void openExternalUrl(CHANNEL_SITE_URLS[channel]).catch(() => toast.error(t('aggregator.operationFailed')))}><ExternalLink className="w-4 h-4" /></button>
      </div>
    </header>
    <div className="shrink-0 border-b border-border/70 bg-bg-primary/60 px-4 py-2 flex flex-wrap items-center gap-2">
      <form role="search" onSubmit={searchSubmit} className="relative flex-1 min-w-[160px] max-w-sm"><Search className="w-4 h-4 absolute left-3 top-2.5 text-text-muted" /><input type="search" aria-label={t('aggregator.search')} placeholder={t('aggregator.searchHint')} value={search} onChange={e => { setSearch(e.target.value); if (localSearchActive) setPage(1); }} className={`${inputClass} !pl-9 !pr-8`} />{search && <button type="button" className="absolute right-2 top-2 p-0.5 text-text-muted" aria-label={t('aggregator.clearFilters')} onClick={() => applySearchImmediate('')}><X className="w-4 h-4" /></button>}</form>
      {channel === 'shop' && <><label className="flex gap-2 items-center text-xs text-text-secondary px-2 min-h-9"><input type="checkbox" checked={habitat} onChange={e => { setHabitat(e.target.checked); setPage(1); }} className="accent-accent" />{t('aggregator.habitatOnly')}</label>{feed.hot.map(word => <button key={word} className="px-2 py-1.5 text-xs rounded-full bg-bg-secondary text-text-secondary hover:text-accent" onClick={() => applySearchImmediate(word)}>{word}</button>)}</>}
      {channel === 'vegetable_price' && <><button className={`${buttonClass} !py-1 !min-h-8 ${!crop ? 'text-accent' : ''}`} onClick={() => { setCrop(''); setPage(1); }}>{t('aggregator.all')}</button>{feed.crops.map(c => <button key={c} className={`${buttonClass} !py-1 !min-h-8 ${crop === c ? 'text-accent !bg-accent/10' : ''}`} onClick={() => { setCrop(c); setPage(1); }}>{c}</button>)}<select className={`${inputClass} !w-auto`} aria-label={t('aggregator.sort')} value={order} onChange={e => { setOrder(e.target.value as 'asc' | 'desc'); setPage(1); }}><option value="desc">{t('aggregator.priceDesc')}</option><option value="asc">{t('aggregator.priceAsc')}</option></select><button className={buttonClass} disabled={busyKeys.includes('export') || feed.resetPending} onClick={() => void exportPrices()}><Download className="w-4 h-4" />{t('aggregator.export')}</button></>}
      {channel === 'featured_flower' && <><button className={`${buttonClass} !py-1 !min-h-8 ${!flower ? 'text-accent' : ''}`} onClick={() => { setFlower(''); setPage(1); }}>{t('aggregator.all')}</button>{FEATURED_FLOWER_TYPES.map(f => <button key={f} className={`${buttonClass} !py-1 !min-h-8 ${flower === f ? 'text-accent !bg-accent/10' : ''}`} onClick={() => { setFlower(f); setPage(1); }}>{f}</button>)}</>}
      {channel !== 'vegetable_price' && <select className={`${inputClass} !w-auto`} aria-label={t('aggregator.pageSort')} value={localOrder} onChange={e => setLocalOrder(e.target.value as LocalItemOrder)}>{(['recent', 'oldest', 'name', 'likes'] as const).map(option => <option key={option} value={option}>{t(`aggregator.localSort.${option}`)}</option>)}</select>}
      <span className="ml-auto text-xs text-text-muted whitespace-nowrap">{t('aggregator.total', { count: total })}</span>
      {channel === 'consignment' && hiddenIds.length > 0 && <button className="text-xs text-accent min-h-8" onClick={() => { hiddenIds.forEach(id => setConsignmentHidden(id, false)); setHiddenIds([]); }}>{t('aggregator.restoreHidden', { count: hiddenIds.length })}</button>}
      <button className="text-xs text-text-muted hover:text-accent min-h-8" onClick={() => { applySearchImmediate(''); setCrop(''); setFlower(''); setHabitat(false); }}>{t('aggregator.clearFilters')}</button>
    </div>
    {((feed.reset && items.length > 0) || feed.error || response?.stale) && <div role={feed.error ? 'alert' : 'status'} className="shrink-0 px-4 py-2 text-xs border-b border-border bg-bg-secondary text-text-secondary">{feed.reset ? t('aggregator.resetNotice') : ''}{feed.error ? ` ${t('aggregator.loadFailed')} ${t(getAggregatorErrorKey(feed.error))}` : ''}{response?.stale ? ` ${t('aggregator.staleHint')}` : ''}</div>}
    <div id="aggregator-panel" role="tabpanel" aria-labelledby={`aggregator-tab-${channel}`} aria-busy={feed.loading} className="flex-1 min-h-0 overflow-y-auto px-4 py-3 flex flex-col">
      {feed.loading && !response ? <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,270px),1fr))] gap-3 content-start" aria-label={t('common.loading')}>{Array.from({ length: 12 }, (_, i) => <div key={i} className="rounded-xl border border-border bg-bg-secondary p-4 h-44 animate-pulse space-y-4"><div className="h-4 w-2/3 rounded bg-bg-tertiary" /><div className="h-8 rounded bg-bg-tertiary" /><div className="h-3 w-1/2 rounded bg-bg-tertiary" /><div className="h-6 w-1/3 rounded bg-bg-tertiary" /></div>)}</div>
        : !items.length ? <div className="flex-1 min-h-56 flex flex-col items-center justify-center text-center gap-3 py-10"><PackageOpen className="w-12 h-12 text-text-muted" strokeWidth={1} /><h2 className="text-lg font-medium">{feed.error ? t('aggregator.loadFailed') : t('aggregator.emptyTitle')}</h2><p role={feed.reset ? 'status' : undefined} className="text-sm text-text-muted max-w-md">{feed.reset && !feed.error && !response?.stale ? t('aggregator.resetNotice') : t('aggregator.emptyHint')}</p><div className="flex gap-2 pt-2"><button className={primaryClass} onClick={() => setOverlay({ type: 'publish' })}><Plus className="w-4 h-4" />{t('aggregator.publishFirst')}</button><button className={buttonClass} disabled={feed.loading || feed.resetPending} onClick={() => void feed.load(true)}>{t('aggregator.refresh')}</button></div></div>
          : view === 'card' ? <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,270px),1fr))] gap-3 content-start">{listings.map(({ key, item, records, crops }) => <article key={key} className="rounded-xl border border-border bg-bg-secondary p-3.5 flex flex-col justify-between gap-3 min-w-0">
            <div className="flex items-start justify-between gap-3 min-w-0"><div className="flex-1 min-w-0 space-y-3"><div className="space-y-2"><div className="flex flex-wrap justify-between gap-2 items-start"><h3 className="font-semibold text-sm break-words">{crops ? getItemAuthorName(item) || t('aggregator.anonymous') : itemName(item)}</h3>{records.some(record => owners[String(record.id)]) && <span className="text-xs shrink-0 text-accent">{t('aggregator.mine')}</span>}</div>{details(item, crops)}</div>{identity(item)}</div><AggregatorItemVisual icons={resolveAggregatorItemIcons(channel, crops ? { crops } : item)} /></div>
            <div className="pt-2 border-t border-border/70 space-y-2">{listingActions(records)}<time className="block text-[11px] text-text-muted">{formatItemTimestamp(item.published_at ?? item.created_at, feed.now)}</time></div></article>)}</div>
            : <div className="w-full overflow-x-auto"><table className="w-full text-left text-sm border-collapse"><thead className="text-xs text-text-muted bg-bg-secondary"><tr><th className="px-3 py-3">{t('aggregator.itemName')}</th><th className="px-3 py-3">{t('aggregator.publisher')}</th><th className="px-3 py-3">{t('aggregator.details')}</th><th className="px-3 py-3">{t('aggregator.actions')}</th></tr></thead><tbody>{listings.map(({ key, item, records, crops }) => <tr key={key} className="border-b border-border bg-bg-secondary/40 hover:bg-bg-hover"><td className="px-3 py-3 font-medium min-w-32"><div className="flex items-center gap-2 min-w-0"><AggregatorItemVisual variant="list" icons={resolveAggregatorItemIcons(channel, crops ? { crops } : item)} /><div className="min-w-0 break-words">{crops ? crops.map(price => price.crop).join(' / ') : itemName(item)}<time className="block text-xs font-normal text-text-muted mt-1">{formatItemTimestamp(item.published_at ?? item.created_at, feed.now)}</time></div></div></td><td className="px-3 py-3 min-w-36">{identity(item)}</td><td className="px-3 py-3 min-w-48 space-y-1">{details(item, crops)}</td><td className="px-3 py-3 min-w-48">{listingActions(records)}</td></tr>)}</tbody></table></div>}
    </div>
    <footer className="shrink-0 border-t border-border bg-bg-secondary px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary">
      <div className="flex items-center gap-2 flex-wrap"><Store className="w-3.5 h-3.5 text-accent" /><span>{t('aggregator.total', { count: total })}</span><span className="text-text-muted">{response?.windowKey || aggregatorWindowKey(query.endpoint, feed.now) || t('aggregator.rolling')}</span>{feed.status && <span className="text-text-muted">{t('aggregator.cacheStats', { hits: feed.status.totalCacheHits, requests: feed.status.totalUpstreamRequests })}</span>}</div>
      <div className="flex items-center gap-2"><select className={`${inputClass} !w-auto !py-1 text-xs`} aria-label={t('aggregator.pageSize')} value={limit} onChange={e => { setLimit(Number(e.target.value)); setPage(1); }}>{PAGE_SIZE_OPTIONS.map(n => <option key={n} value={n}>{t('aggregator.perPage', { count: n })}</option>)}</select><button className={`${buttonClass} !p-1.5 !min-h-8`} aria-label={t('aggregator.previousPage')} disabled={effectivePage <= 1 || feed.loading} onClick={() => setPage(Math.max(1, effectivePage - 1))}><ChevronLeft className="w-4 h-4" /></button><span className="tabular-nums">{effectivePage} / {totalPages}</span><button className={`${buttonClass} !p-1.5 !min-h-8`} aria-label={t('aggregator.nextPage')} disabled={effectivePage >= totalPages || feed.loading} onClick={() => setPage(Math.min(totalPages, effectivePage + 1))}><ChevronRight className="w-4 h-4" /></button></div>
    </footer>
    {overlay?.type === 'identity' && <IdentityDialog onClose={() => setOverlay(null)} />}
    {overlay?.type === 'publish' && <PublishDialog key={channel} channel={channel} onClose={() => setOverlay(null)} onPublished={published} />}
    {overlay?.type === 'confirm' && <AggregatorDialog title={t('aggregator.confirmTitle')} busy={busyKeys.length > 0} onClose={() => setOverlay(null)} footer={<><button className={buttonClass} disabled={busyKeys.length > 0} onClick={() => setOverlay(null)}>{t('common.cancel')}</button><button className={primaryClass} disabled={busyKeys.length > 0} onClick={async () => { const id = String(overlay.item.id); if (await run(`confirm:${id}`, overlay.action)) { if (overlay.action.action !== 'mark_consignment_sold_out') setAggregatorOwnerToken(CHANNEL_OWNER_ENDPOINT[channel], id, null); setOverlay(null); } }}>{t('common.confirm')}</button></>}><p className="text-sm text-text-secondary">{t('aggregator.confirmMessage', { name: itemName(overlay.item) })}</p></AggregatorDialog>}
    {overlay?.type === 'help' && <HelpDialog item={overlay.item} onClose={() => setOverlay(null)} onSuccess={id => { setOfferIds(setMyWantedOfferId(id, true)); setOverlay(null); void feed.load(true); }} />}
    {overlay?.type === 'offers' && <OffersDialog item={overlay.item} ownerToken={owners[String(overlay.item.id)]} onClose={() => setOverlay(null)} onClaimed={() => { setOverlay(null); void feed.load(true); }} />}
    {overlay?.type === 'matches' && <AggregatorDialog title={t('aggregator.matchesTitle')} onClose={() => setOverlay(null)}><p className="text-sm text-text-secondary">{t('aggregator.matchesHint')}</p>{overlay.items.map(item => <div key={String(item.id)} className="py-3 border-b border-border flex items-center justify-between gap-3"><span className="text-sm">{itemName(item)}</span><button className={buttonClass} onClick={() => void copy(getItemStarCode(item) || getItemAuthorUid(item))}><Copy className="w-3.5 h-3.5" />{getItemStarCode(item) || getItemAuthorUid(item) || t('aggregator.noCode')}</button></div>)}</AggregatorDialog>}
  </section>;
}

function HelpDialog({ item, onClose, onSuccess }: { item: AggregatorItem; onClose: () => void; onSuccess: (id: string) => void }) {
  const { t } = useTranslation(); const [identity, setIdentity] = useState(getAggregatorIdentity), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''); const lock = useRef(false);
  const offer = async () => {
    if (lock.current) return; const issue = validateIdentityInput({ ...identity, requireStarCode: true }); if (issue) { setError(t(`aggregator.validation.${issue.code}`)); return; }
    lock.current = true; setBusy(true); setError('');
    try { await aggregatorMutate({ action: 'offer_wanted_help', id: String(item.id), data: { starCode: identity.starCode, uid: identity.authorUid, name: identity.authorName, note, clientToken: getAggregatorClientToken() } }); onSuccess(String(item.id)); }
    catch (cause) { setError(t(getAggregatorErrorKey(cause))); }
    finally { lock.current = false; setBusy(false); }
  };
  return <AggregatorDialog title={t('aggregator.offerHelp')} onClose={onClose} busy={busy} closeOnBackdrop={!note.trim()} footer={<button className={primaryClass} disabled={busy} onClick={() => void offer()}>{busy ? t('common.loading') : t('aggregator.offerHelp')}</button>}><IdentityFields value={identity} onChange={setIdentity} /><Field label={t('aggregator.note')}><textarea className={inputClass} value={note} maxLength={500} onChange={e => setNote(e.target.value)} /></Field>{error && <p role="alert" className="text-error text-sm">{error}</p>}</AggregatorDialog>;
}
function OffersDialog({ item, ownerToken, onClose, onClaimed }: { item: AggregatorItem; ownerToken?: string; onClose: () => void; onClaimed: () => void }) {
  const { t } = useTranslation(); const [offers, setOffers] = useState<Record<string, unknown>[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState(''), [claimId, setClaimId] = useState<string | null>(null), [busy, setBusy] = useState(false); const lock = useRef(false);
  useEffect(() => { let ignore = false; if (!ownerToken) { setLoading(false); setError(t('aggregator.noOwnerToken')); return; } void aggregatorFetch<WantedOffersData>({ endpoint: 'wanted_offers', id: String(item.id), ownerToken }).then(r => { if (!ignore) setOffers(r.data.offers ?? []); }).catch(() => { if (!ignore) setError(t('aggregator.loadFailed')); }).finally(() => { if (!ignore) setLoading(false); }); return () => { ignore = true; }; }, [item.id, ownerToken, t]);
  const claim = async () => { if (!claimId || !ownerToken || lock.current) return; lock.current = true; setBusy(true); try { await aggregatorMutate({ action: 'claim_wanted_offer', id: String(item.id), data: { ownerToken, offerId: claimId } }); onClaimed(); } catch (cause) { setError(t(getAggregatorErrorKey(cause))); } finally { lock.current = false; setBusy(false); } };
  return <AggregatorDialog title={t('aggregator.viewHelpers')} onClose={onClose} busy={busy} footer={claimId ? <><button className={buttonClass} disabled={busy} onClick={() => setClaimId(null)}>{t('common.cancel')}</button><button className={primaryClass} disabled={busy} onClick={() => void claim()}><Check className="w-4 h-4" />{t('aggregator.confirmHelper')}</button></> : undefined}>
    {loading ? <p role="status">{t('common.loading')}</p> : !offers.length ? <p className="text-sm text-text-muted">{t('aggregator.noHelpers')}</p> : offers.map(offer => <label key={String(offer.id)} className="flex gap-3 items-start border-b border-border py-3 cursor-pointer"><input type="radio" name="helper" checked={claimId === String(offer.id)} onChange={() => setClaimId(String(offer.id))} className="mt-1 accent-accent" /><div className="min-w-0"><p className="text-sm font-medium">{String(offer.name ?? offer.author_name ?? t('aggregator.anonymous'))}</p><p className="font-mono text-sm text-accent">{String(offer.star_code ?? offer.starCode ?? offer.uid ?? '')}</p><p className="text-xs text-text-secondary break-words">{String(offer.note ?? '')}</p></div></label>)}
    {claimId && <p className="text-sm text-text-secondary">{t('aggregator.confirmHelperHint')}</p>}{error && <p role="alert" className="text-error text-sm">{error}</p>}
  </AggregatorDialog>;
}
