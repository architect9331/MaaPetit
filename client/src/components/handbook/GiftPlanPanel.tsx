/**
 * 友邻手册「礼物推荐」：今天给每位已入住、还没送过的友邻送什么。怎么挑在 `utils/giftPlan`，手头有什么在 `utils/giftSupply`。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Check, RefreshCw } from 'lucide-react';
import { useHandbookProgress } from '@/hooks/useHandbookProgress';
import { loadBagShelves, useBag } from '@/services/bagService';
import { markGiven, undoGiven } from '@/services/giftGivenService';
import { purchasesLeft, useWishShops } from '@/services/wishShopsService';
import { petitServerDayKey } from '@/stores/accountStateStore';
import { useAppStore } from '@/stores/appStore';
import { useCuisineRecordStore } from '@/stores/cuisineRecordStore';
import { skippedToday, useGiftPlanStore } from '@/stores/giftPlanStore';
import { useNeighborRecord } from '@/stores/neighborRecordStore';
import { loadBagItemIds, type BagItemIds } from '@/utils/bagItemIds';
import type { BagShelves } from '@/utils/bagLiving';
import { dislikeTests, planGifts, type GiftChoice, type GiftGoal, type GiftSupply, type Receiver } from '@/utils/giftPlan';
import { giftReceiver, giftSupply, outfitsToPrepare } from '@/utils/giftSupply';
import { readKnownProgress } from '@/utils/handbook';
import { plannable } from '@/utils/cookingAutoCookPlan';
import { cuisineByName } from '@/utils/handbookCooking';
import type { neighbors } from '@/utils/handbookNeighbors';
import type { LivingCatalog, LivingItem } from '@/utils/livingCatalog';
import type { LivingEntries } from '@/utils/livingLookup';
import { loggers } from '@/utils/logger';
import { foundCount } from '@/utils/neighborRecord';
import { PlanButton } from '../CookingAutoCookPanel';
import { ShopSearchButton, type SearchMarket } from '../aggregator/ShopSearchButton';
import { CraftButton } from '../living/CraftButton';
import { livingButton } from '../living/livingCardInfo';
import { HandbookItemIcon } from './HandbookItemIcon';

type Neighbor = (typeof neighbors)[number];
const GOALS: readonly GiftGoal[] = ['cost', 'visits'];
const NO_SHELVES: BagShelves = {};
/** 每行一样的几列，各栏各行之间都对齐：友邻、东西、怎么弄到、操作。窄的时候叠起来 */
const COLUMNS = '@3xl:grid @3xl:grid-cols-[auto_minmax(0,1fr)_auto_auto] @3xl:gap-x-5';
const LIST = 'mp-surface overflow-hidden @3xl:col-span-full @3xl:grid @3xl:grid-cols-subgrid';
const ROW = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-t border-border px-4 py-3 first:border-t-0 @3xl:col-span-full @3xl:grid-cols-subgrid @3xl:gap-x-5';
/** 今天要送的每行一样高，不管那一格放的是按钮还是字 */
const TODAY = clsx(ROW, '@3xl:min-h-[4.5rem]');
/** 一位友邻的几样东西：先试的反感在上，今天的礼物在下，每样占一条，和各行的列对齐 */
const LINES = 'col-span-2 grid gap-y-3 @3xl:col-span-3 @3xl:grid-cols-subgrid';
const LINE = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 @3xl:col-span-full @3xl:grid-cols-subgrid @3xl:gap-x-5';
/** 窄的时候独占一行的一格 */
const WIDE = 'col-span-2 @3xl:col-span-1';

/** 游戏里的今天，过了刷新时间自动换 */
function useGameDay(): string {
  const server = useAppStore((state) => state.gameServer);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  return petitServerDayKey(now, server);
}

const catalogOf = (living: LivingEntries, id: 'furniture' | 'clothing') => [...living.values()].find((entry) => entry.catalog.id === id)?.catalog;

interface Props {
  /** 已结识的友邻 */
  met: readonly Neighbor[];
  /** 家具和服饰的资料；加载完之前是空的 */
  living: LivingEntries;
  neighborLabel: (neighbor: Neighbor) => string;
  tagLabel: (name: string) => string;
  itemLabel: (name: string) => string;
  /** 点开一样东西；没有资料可看的返回 undefined */
  opener: (name: string) => (() => void) | undefined;
  onSearch?: SearchMarket;
}

export function GiftPlanPanel({ met, living, ...labels }: Props) {
  const { t } = useTranslation();
  const day = useGameDay();
  const { accountKey, found, settled, sent, change } = useNeighborRecord();
  const { goal, giveLast, skipped, choose } = useGiftPlanStore();
  // 几份记录各认各的账号，不是同一个的不能一起算：分不清当前账号，或者料理工作台里选了别的账号时会这样
  const bag = useBag();
  const ownBag = bag.account === accountKey;
  const shelves = ownBag ? bag.shelves : NO_SHELVES;
  const ingredients = ownBag ? bag.ingredients : null;
  const cooking = useCuisineRecordStore((state) => state.view);
  const record = cooking?.selected_key === accountKey ? cooking.record : null;
  const others = (bag.account !== null && !ownBag) || (cooking !== null && record === null);
  const purchases = purchasesLeft(useWishShops());
  const [ids, setIds] = useState<BagItemIds | null>(null);
  useEffect(() => {
    void loadBagShelves();
    const cooking = useCuisineRecordStore.getState();
    if (!cooking.view && !cooking.loading) cooking.load().catch(() => undefined);
    loadBagItemIds().then(setIds, (error: unknown) => loggers.app.warn('读取背包物品名单失败:', error));
  }, []);

  const [housed, waiting, given, away] = useMemo(() => {
    const housed = met.filter(({ id }) => settled[id] !== false);
    const done = ({ id }: Neighbor) => sent[id]?.day === day;
    return [housed, housed.filter((neighbor) => !done(neighbor)), housed.filter(done), met.filter(({ id }) => settled[id] === false)];
  }, [met, settled, sent, day]);
  const [furniture, clothing] = useMemo(() => [catalogOf(living, 'furniture'), catalogOf(living, 'clothing')], [living]);
  // 打开的卡片里也能改，所以每次都看存着的有没有变
  const madeBefore = furniture ? localStorage.getItem(furniture.progressKey) : null;
  const supply = useMemo(() => (ids && living.size ? giftSupply({
    living, ids, shelves, giveLast, purchases,
    // 库存以背包记录里的为准，和料理「库存」是同一份
    record: record && { ...record, inventory: ingredients ?? record.inventory },
    collected: furniture ? readKnownProgress(furniture.progressKey, furniture.ids) : new Set(),
  }) : null), [living, furniture, madeBefore, ids, shelves, ingredients, record, giveLast, purchases]);
  const receivers = useMemo(() => new Map<string, Receiver>(housed.map((neighbor) => [
    neighbor.id, giftReceiver(neighbor, found[neighbor.id], living, new Set(skippedToday({ skipped }, day, neighbor.id))),
  ])), [housed, found, living, skipped, day]);
  const plan = useMemo(() => supply && planGifts(waiting.map(({ id }) => receivers.get(id)!), supply, goal), [waiting, receivers, supply, goal]);

  if (!met.length) return <Empty>{t('giftPlan.empty')}</Empty>;
  if (!supply || !plan) return <Empty>{t('giftPlan.loading')}</Empty>;
  const fresh = [...plan.gifts.values()].filter((gift) => gift.fresh && !gift.doubtful).length;
  return (
    <div className="flex flex-col gap-3" data-gift-plan>
      <div className="mp-surface flex flex-wrap items-center gap-2 px-3.5 py-3">
        <span className="text-caption text-text-secondary">{t('giftPlan.first')}</span>
        {GOALS.map((id) => (
          <button key={id} type="button" aria-pressed={goal === id} data-gift-goal={id} onClick={() => choose({ goal: id })} className={clsx('mp-btn mp-btn-sm', goal === id && 'mp-btn-selected')}>
            {t(`giftPlan.goals.${id}`)}
          </button>
        ))}
        <span className="mx-1 hidden h-5 border-l border-border sm:block" aria-hidden="true" />
        <button type="button" aria-pressed={giveLast} data-gift-last onClick={() => choose({ giveLast: !giveLast })} className={clsx('mp-btn mp-btn-sm', giveLast && 'mp-btn-selected')}>
          {t('giftPlan.giveLast')}
        </button>
        {waiting.length > 0 && (
          <span className="ml-auto text-caption tabular-nums text-text-secondary" data-gift-summary>
            {[t('giftPlan.left', { count: waiting.length }), t('giftPlan.fresh', { count: fresh }),
              plan.visits ? t('giftPlan.visits', { count: plan.visits }) : t('giftPlan.noVisits'),
              t('giftPlan.total', { price: t('handbook.coinsAmount', { price: plan.cost }) })].join(' · ')}
          </span>
        )}
      </div>
      {others ? <p className="text-caption text-warning" data-gift-other-account>{t('giftPlan.otherAccount')}</p>
        : !Object.keys(shelves).length && <p className="text-caption text-text-secondary" data-gift-no-bag>{t('giftPlan.noBag')}</p>}
      {away.length > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-caption text-text-secondary" data-gift-away>
          {t('giftPlan.away')}
          {away.map((neighbor) => (
            <button key={neighbor.id} type="button" onClick={() => void change({ settled: { [neighbor.id]: true } })} className="mp-btn mp-btn-xs" data-mp-tooltip={t('giftPlan.markSettled')}>
              {labels.neighborLabel(neighbor)}
            </button>
          ))}
        </p>
      )}
      <div className="@container"><div className={COLUMNS}>
        <div className={LIST}>
          {waiting.map((neighbor) => (
            <WaitingRow
              key={neighbor.id}
              neighbor={neighbor}
              gift={plan.gifts.get(neighbor.id) ?? null}
              bag={supply.bag}
              tests={found[neighbor.id] ? dislikeTests(receivers.get(neighbor.id)!, supply) : []}
              living={living}
              day={day}
              {...labels}
            />
          ))}
          {given.map((neighbor) => {
            const gift = sent[neighbor.id].gift;
            return (
              <article key={neighbor.id} className={TODAY} data-gift-given={neighbor.id}>
                <Face neighbor={neighbor} label={labels.neighborLabel(neighbor)} />
                <p className="flex min-w-0 items-center gap-3 text-body text-text-secondary @3xl:col-span-2">
                  <Check className="mx-2.5 h-5 w-5 shrink-0 text-success" />
                  {gift ? t('giftPlan.sentToday', { gift: labels.itemLabel(gift) }) : t('giftPlan.sentOther')}
                </p>
                <div className="flex justify-end"><button type="button" onClick={() => void undoGiven(neighbor.id)} className="mp-btn mp-btn-sm">{t('common.undo')}</button></div>
              </article>
            );
          })}
        </div>
        {clothing && <LaterList neighbors={housed.filter(({ id }) => found[id])} receivers={receivers} supply={supply} living={living} catalog={clothing} {...labels} />}
      </div></div>
    </div>
  );
}

type LaterProps = Pick<Props, 'living' | 'neighborLabel' | 'tagLabel' | 'itemLabel' | 'opener' | 'onSearch'> & {
  neighbors: readonly Neighbor[];
  receivers: ReadonlyMap<string, Receiver>;
  supply: GiftSupply;
  /** 服饰图鉴：普通款有没有，就是图鉴里收集了没有 */
  catalog: LivingCatalog;
};

/** 只有友邻服饰能解锁的喜好：先要有哪件普通款，有没有可以直接在这里标 */
function LaterList({ neighbors: housed, receivers, supply, living, catalog, neighborLabel, tagLabel, itemLabel, opener, onSearch }: LaterProps) {
  const { t } = useTranslation();
  const { owned: outfits, saveFailed, toggle } = useHandbookProgress(catalog.progressKey, catalog.ids, true);
  // 列出来的那件不变：取消标记后不换成另一件已有的，下次打开再重新挑
  const listed = useRef(new Map<string, LivingItem>());
  const later = housed.flatMap((neighbor) => outfitsToPrepare(receivers.get(neighbor.id)!, supply, living, outfits).map(({ gift, item: picked }) => {
    const key = `${neighbor.id}:${gift}`;
    const item = listed.current.get(key) ?? picked;
    listed.current.set(key, item);
    return { key, neighbor, gift, item, owned: outfits.has(String(item.id)) };
  }));
  if (!later.length) return null;
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-2 pb-2 pt-5 @3xl:col-span-full">
        <h3 className="text-heading font-bold text-text-primary">{t('giftPlan.later')}</h3>
        <p className="text-caption text-text-secondary">{t('giftPlan.laterTip')}</p>
        {saveFailed && <p role="alert" className="text-caption text-warning">{t('common.workbenchSaveFailed')}</p>}
      </div>
      <div className={LIST}>
        {later.map(({ key, neighbor, gift, item, owned }) => {
          const label = itemLabel(item.name);
          const state = t(owned ? 'giftPlan.laterOwned' : 'giftPlan.laterNotOwned');
          return (
            <article key={key} className={ROW} data-gift-later={gift}>
              <Face neighbor={neighbor} label={neighborLabel(neighbor)} small />
              <Item name={item.name} label={label} onOpen={opener(item.name)} size={32}>
                <p className="truncate tabular-nums text-text-secondary">
                  {t('giftPlan.laterMissing', { tag: tagLabel(gift) })}
                  {item.neighborPrice !== undefined && ` · ${t('giftPlan.laterPrice', { price: t('handbook.coinsAmount', { price: item.neighborPrice }) })}`}
                </p>
              </Item>
              <div className="flex flex-wrap items-center justify-end gap-1.5 @3xl:col-span-2">
                {!owned && item.glenn !== undefined && onSearch && <ShopSearchButton name={item.name} onSearch={onSearch} />}
                <button type="button" aria-pressed={owned} aria-label={`${state} · ${label}`} data-gift-own={String(item.id)} onClick={() => toggle(String(item.id), label)} className={livingButton(owned)}>
                  {owned && <Check className="h-3 w-3 shrink-0" />}
                  {state}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-[200px] items-center justify-center rounded-md border border-dashed border-border bg-bg-elevated p-4 text-sm text-text-secondary" data-gift-plan-empty>
      {children}
    </div>
  );
}

function Face({ neighbor, label, small = false, children }: { neighbor: Neighbor; label: string; small?: boolean; children?: ReactNode }) {
  const { t } = useTranslation();
  const counted = foundCount(neighbor, useNeighborRecord((state) => state.found[neighbor.id]));
  return (
    <div className={clsx(WIDE, 'flex min-w-0 items-center gap-3')}>
      <span className={clsx('inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-border/70 bg-bg-panel p-0.5', small ? 'mx-1.5 h-8 w-8' : 'h-11 w-11')}>
        <HandbookItemIcon name={neighbor.names['zh-CN']} size={small ? 28 : 40} rounded />
      </span>
      <div className="min-w-0">
        <p className={clsx('truncate font-bold text-text-primary', small ? 'text-body' : 'text-heading')}>{label}</p>
        {!small && (
          <p className="flex gap-2 whitespace-nowrap text-caption tabular-nums text-text-secondary">
            <span>{counted ? t('handbook.giftsFound', counted) : t('giftPlan.noRecord')}</span>
            {children}
          </p>
        )}
      </div>
    </div>
  );
}

function Item({ name, label, onOpen, size, children }: { name: string; label: string; onOpen: (() => void) | undefined; size: number; children?: ReactNode }) {
  const className = 'block max-w-full truncate text-left text-body font-bold text-text-primary';
  return (
    <div className="flex min-w-0 items-center gap-3">
      <HandbookItemIcon name={name} size={size} className={clsx(size < 40 && 'mx-1')} />
      <div className="min-w-0 text-caption">
        {onOpen ? <button type="button" onClick={onOpen} className={clsx(className, 'hover:text-accent')}>{label} ›</button> : <p className={className}>{label}</p>}
        {children}
      </div>
    </div>
  );
}

type RowProps = Pick<Props, 'living' | 'neighborLabel' | 'tagLabel' | 'itemLabel' | 'opener' | 'onSearch'> & {
  neighbor: Neighbor;
  gift: GiftChoice | null;
  bag: ReadonlyMap<string, { id: string; count: number }>;
  /** 没解锁的反感，拿背包里的哪件试 */
  tests: readonly { name: string; item: string }[];
  day: string;
};

function WaitingRow({ neighbor, gift, bag, tests, living, day, neighborLabel, tagLabel, itemLabel, opener, onSearch }: RowProps) {
  const { t } = useTranslation();
  const { settled, change } = useNeighborRecord();
  const skip = useGiftPlanStore((state) => state.skip);
  const held = gift ? bag.get(gift.name) : undefined;
  return (
    <article className={TODAY} data-gift-for={neighbor.id}>
      <Face neighbor={neighbor} label={neighborLabel(neighbor)}>
        {settled[neighbor.id] === undefined && (
          <button type="button" data-gift-not-settled onClick={() => void change({ settled: { [neighbor.id]: false } })} className="underline decoration-dotted underline-offset-2 hover:text-accent" data-mp-tooltip={t('giftPlan.notSettledTip')}>
            {t('giftPlan.notSettled')}
          </button>
        )}
      </Face>
      <div className={LINES}>
        {tests.map(({ name, item }) => (
          <div key={name} className={LINE} data-gift-test={name}>
            <Item name={item} label={itemLabel(item)} onOpen={opener(item)} size={40}>
              <p className="truncate text-text-secondary">{t('giftPlan.tests')} · {item === name ? itemLabel(name) : tagLabel(name)}</p>
            </Item>
            <p className="hidden text-caption tabular-nums text-text-secondary @3xl:block">{t('bag.count', { count: bag.get(item)?.count ?? 1 })}</p>
            <div className="flex justify-end @3xl:justify-start">
              <button type="button" data-gift-tried onClick={() => void change({ found: { [neighbor.id]: { dislike: { [name]: true } } } })} data-mp-tooltip={t('giftPlan.triedTip')} className="mp-btn mp-btn-sm">
                <Check className="h-3.5 w-3.5" />
                {t('giftPlan.tried')}
              </button>
            </div>
          </div>
        ))}
        <div className={LINE}>
          {gift ? (
            <div className="contents" data-gift={gift.name}>
              <Item name={gift.name} label={itemLabel(gift.name)} onOpen={opener(gift.name)} size={40}>
                <p className={clsx('truncate', gift.fresh ? 'font-semibold text-accent' : 'text-text-secondary')}>
                  {t(gift.fresh ? (gift.doubtful ? 'giftPlan.maybeNew' : 'giftPlan.new') : `handbook.${gift.match.reaction}`)} · {gift.match.items.size === 1 ? itemLabel(gift.match.name) : tagLabel(gift.match.name)}
                </p>
              </Item>
            </div>
          ) : <p className="text-body text-text-secondary" data-gift-none>{t('giftPlan.none')}</p>}
          <div className="flex flex-col items-end gap-0.5 text-caption tabular-nums text-text-secondary @3xl:items-start @3xl:whitespace-nowrap" data-gift-from={gift?.source}>
            {gift && (
              <>
                {gift.source === 'bag' ? <p>{t('bag.count', { count: held?.count ?? 1 })}</p> : <Source gift={gift} living={living} label={itemLabel(gift.name)} onSearch={onSearch} />}
                <p>{gift.cost === null ? t('giftPlan.noPrice') : t('handbook.coinsAmount', { price: gift.cost })}</p>
                {gift.untried && <p>{t('giftPlan.untried')}</p>}
              </>
            )}
          </div>
          <div className={clsx(WIDE, 'flex flex-wrap items-center justify-end gap-1.5')}>
            {gift && (
              <>
                <button type="button" data-gift-give onClick={() => void markGiven(neighbor.id, day, gift, gift.source === 'bag' && held ? held.id : null)} className="mp-btn mp-btn-sm">
                  <Check className="h-3.5 w-3.5" />
                  {t('giftPlan.give')}
                </button>
                <button type="button" data-gift-another onClick={() => skip(day, neighbor.id, gift.name)} className="mp-btn mp-btn-sm">
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('giftPlan.another')}
                </button>
              </>
            )}
            <button type="button" data-gift-sent onClick={() => void markGiven(neighbor.id, day, null, null)} data-mp-tooltip={t('giftPlan.sentTip')} className="mp-btn mp-btn-sm">
              {t('giftPlan.sent')}
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

/** 怎么弄到这件：加进自动做菜或自动制作，或者去聚合站找；没有按钮可放的写出来 */
function Source({ gift: { name, source }, living, label, onSearch }: { gift: GiftChoice; living: LivingEntries; label: string; onSearch: SearchMarket | undefined }) {
  const { t } = useTranslation();
  const recipe = cuisineByName.get(name);
  if (source === 'cook' && recipe && plannable(recipe)) return <PlanButton recipe={recipe} look={livingButton} />;
  const entry = living.get(name);
  if (source === 'craft' && entry?.item.craft) return <CraftButton item={entry.item} name={label} />;
  if (source === 'shop' && onSearch) return <ShopSearchButton name={name} onSearch={onSearch} />;
  return <p>{t(source === 'cook' ? 'giftPlan.cook' : source === 'craft' ? 'giftPlan.craft' : 'handbook.living.glenn')}</p>;
}
