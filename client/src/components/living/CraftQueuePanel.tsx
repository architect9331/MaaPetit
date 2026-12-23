/** 家具页的「自动制作」页签：要做的家具排成队列，在游戏的手工图桌前从上往下做 */
import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, Hammer, Heart, Minus, Plus, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useBag } from '@/services/bagService';
import { dismissCraftRun, startCraftQueue, stopCraftQueue, useCraftRun } from '@/services/craftQueueService';
import { useCraftQueueStore } from '@/stores/craftQueueStore';
import { useWishlistStore } from '@/stores/wishlistStore';
import {
  craftWishes,
  estimateCrafts,
  MAX_CRAFT_COUNT,
  MAX_CRAFT_KINDS,
  type CraftEntry,
  type CraftLine,
  type CraftState,
} from '@/utils/craftQueue';
import { bagEntry } from '@/utils/bagLiving';
import { CRAFT_WAY, DEFAULT_LIVING_FILTERS, filterLiving, livingItemName, livingMaterialName, type LivingCatalog } from '@/utils/livingCatalog';
import { EMPTY_NEIGHBOR_GIFT_FILTER } from '@/utils/neighborGifts';
import { NumberInput } from '../FormControls';
import { HandbookItemIcon } from '../handbook/HandbookItemIcon';
import { HandbookSection } from '../handbook/HandbookUI';
import { SearchInput } from '../ui/SearchInput';
import { BagCount, bagTime } from './BagControls';

const STEP_CLASS =
  'rounded p-1 text-text-secondary hover:bg-bg-hover disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent';
const NOT_OWNED: ReadonlySet<string> = new Set();
const STATE_CLASS: Readonly<Record<CraftState, string>> = {
  waiting: 'mp-pill-neutral',
  working: 'mp-pill-accent',
  done: 'mp-pill-ok',
  short: 'mp-pill-warn',
  missing: 'mp-pill-warn',
  failed: 'mp-pill-danger',
  unknown: 'mp-pill-danger',
};

export function CraftQueuePanel({ catalog, onOpen }: {
  catalog: LivingCatalog;
  /** 打开一件物品的详情 */
  onOpen: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const { entries, add, move, setCount, remove, clear } = useCraftQueueStore();
  const { busy, stopping, lines, progress, collected } = useCraftRun();
  const wishes = useWishlistStore((state) => state.wishes);
  const shelves = useBag((state) => state.shelves);
  const wanted = useMemo(() => craftWishes(catalog, wishes, entries), [catalog, wishes, entries]);
  const estimate = useMemo(() => estimateCrafts(catalog, entries, shelves), [catalog, entries, shelves]);
  /** 扫描过「种植及材料」；只手动填过几种的不算 */
  const scanned = shelves.planting?.manual ? undefined : shelves.planting;
  /** 手头有几件至少知道一种：扫描过，或者手动填过、在料理「库存」里有 */
  const known = Boolean(scanned) || estimate.materials.some(({ have }) => have !== null);
  const nameOf = (id: string, fallback = id) => {
    const item = catalog.byId.get(id);
    return item ? livingItemName(item, language) : fallback;
  };

  const row = ({ id, count }: CraftEntry, index: number) => {
    const name = nameOf(id);
    const possible = estimate.possible.get(id) ?? null;
    return (
      <li key={id} data-craft-row={id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
        <span className="w-5 text-center text-caption tabular-nums text-text-muted">{index + 1}</span>
        <HandbookItemIcon name={catalog.byId.get(id)?.name ?? ''} size={40} />
        <div className="min-w-[180px] flex-1">
          <div className="flex flex-wrap items-center gap-x-2">
            <button type="button" onClick={() => onOpen(id)} className="text-left text-body font-bold text-text-primary hover:text-accent">
              {name}
            </button>
            {possible !== null && (
              <span
                data-craft-possible={possible}
                className={clsx('mp-pill mp-pill-sm tabular-nums', possible >= count ? 'mp-pill-neutral' : 'mp-pill-warn')}
              >
                {possible >= count ? t('craftQueue.enough') : possible ? t('craftQueue.enoughFor', { count: possible }) : t('craftQueue.notEnough')}
              </span>
            )}
            <BagCount entry={bagEntry(shelves.furniture, id)} />
          </div>
          <p className="text-caption text-text-secondary">
            {Object.entries(catalog.byId.get(id)?.craft ?? {})
              .map(([material, each]) => `${livingMaterialName(catalog.materialName(material), language)} ×${each * count}`)
              .join(' · ')}
          </p>
        </div>
        <div className="inline-flex items-center gap-1">
          <button type="button" className={STEP_CLASS} disabled={busy || count <= 1} onClick={() => setCount(id, count - 1)}
            aria-label={t('cropWorkbench.decreaseCount', { name })}>
            <Minus className="h-3.5 w-3.5" />
          </button>
          <label>
            <span className="sr-only">{`${t('craftQueue.howMany')} · ${name}`}</span>
            <NumberInput value={count} min={1} max={MAX_CRAFT_COUNT} disabled={busy} className="!w-14 !px-1 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none" onChange={(next) => setCount(id, next)} />
          </label>
          <button type="button" className={STEP_CLASS} disabled={busy || count >= MAX_CRAFT_COUNT} onClick={() => setCount(id, count + 1)}
            aria-label={t('cropWorkbench.increaseCount', { name })}>
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={STEP_CLASS} disabled={busy || index === 0} onClick={() => move(id, -1)}
            aria-label={`${t('cookingWorkbench.autoCookMoveUp')} · ${name}`}>
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={STEP_CLASS} disabled={busy || index === entries.length - 1} onClick={() => move(id, 1)}
            aria-label={`${t('cookingWorkbench.autoCookMoveDown')} · ${name}`}>
            <ArrowDown className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={STEP_CLASS} disabled={busy} onClick={() => remove(id)}
            data-mp-tooltip={t('craftQueue.remove')} aria-label={`${t('craftQueue.remove')} · ${name}`}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </li>
    );
  };

  return (
    <div className="flex flex-1 flex-col gap-3" data-craft-queue>
      <div className="flex flex-wrap items-center gap-2">
        <CraftSearch catalog={catalog} entries={entries} disabled={busy} onAdd={(id) => add([{ id, count: 1 }])} />
        <button type="button" className="mp-btn mp-btn-sm" disabled={busy || !wanted.length || entries.length >= MAX_CRAFT_KINDS}
          onClick={() => add(wanted)} data-craft-from-wishes>
          <Heart className="h-3.5 w-3.5 shrink-0" />
          {t('craftQueue.fromWishlist', { count: wanted.length })}
        </button>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {entries.length > 0 && !busy && (
            <button type="button" className="mp-btn mp-btn-sm mp-btn-ghost mp-btn-destructive" onClick={clear}>{t('craftQueue.clear')}</button>
          )}
          {busy ? (
            <button type="button" className="mp-btn mp-btn-sm mp-btn-danger" disabled={stopping} onClick={stopCraftQueue} data-craft-run="running">
              <Square className="h-3.5 w-3.5 shrink-0" />
              {t(stopping ? 'craftQueue.stopping' : 'craftQueue.stop')}
            </button>
          ) : (
            <button type="button" className="mp-btn mp-btn-sm mp-btn-primary" disabled={!entries.length} onClick={() => void startCraftQueue(catalog)} data-craft-run>
              <Hammer className="h-3.5 w-3.5 shrink-0" />
              {t('craftQueue.start')}
            </button>
          )}
        </div>
      </div>
      <ul className="list-disc space-y-1 pl-4 text-caption leading-relaxed text-text-secondary">
        <li>{t('craftQueue.noteStart')}</li>
        <li>{t('craftQueue.noteOrder')}</li>
        <li>{t('craftQueue.noteConfirm')}</li>
      </ul>

      {lines.length > 0 && (
        <CraftProgress lines={lines} progress={progress} collected={collected} busy={busy} nameOf={nameOf} language={language} />
      )}

      {entries.length > 0 ? (
        <>
          <HandbookSection title={t('handbook.living.wishMaterials')}>
            <ul className="flex flex-wrap gap-2" data-craft-materials>
              {estimate.materials.map(({ name, need, have }) => {
                const short = have !== null && have < need;
                return (
                  <li key={name} data-craft-short={short || undefined}
                    className={clsx('inline-flex items-center gap-1.5 rounded-md border bg-bg-elevated px-2 py-1 text-xs',
                      short ? 'border-warning/50' : 'border-border')}>
                    <HandbookItemIcon name={name} size={22} />
                    <span className="text-text-primary">{livingMaterialName(name, language)}</span>
                    <span className={clsx('tabular-nums', short ? 'font-semibold text-warning' : 'text-text-secondary')}>
                      {have === null && !known ? `×${need}` : `${have ?? '?'} / ${need}`}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="text-caption text-text-secondary">
              {scanned && t('craftQueue.scanned', { time: bagTime(scanned.at, language) })}
              {!known && t('craftQueue.notScanned')}
              {known && estimate.materials.some(({ have }) => have === null) && ` ${t('craftQueue.unsure')}`}
            </p>
          </HandbookSection>
          <HandbookSection title={t('craftQueue.queue')}>
            <ul className="divide-y divide-border/60">{entries.map(row)}</ul>
          </HandbookSection>
        </>
      ) : !busy && (
        <div data-craft-empty className="flex min-h-[160px] flex-1 items-center justify-center rounded-md border border-dashed border-border bg-bg-elevated px-4 text-center text-sm text-text-secondary">
          {t('craftQueue.empty')}
        </div>
      )}
    </div>
  );
}

/** 这一次做得怎样；做完以后留着，可以收起 */
function CraftProgress({ lines, progress, collected, busy, nameOf, language }: {
  lines: readonly string[];
  progress: readonly CraftLine[];
  collected: number;
  busy: boolean;
  nameOf: (id: string, fallback: string) => string;
  language: string;
}) {
  const { t } = useTranslation();
  return (
    <HandbookSection title={t(busy ? 'craftQueue.running' : 'craftQueue.last')}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm text-text-primary" role="status" data-craft-line>{lines[lines.length - 1]}</p>
        {!busy && (
          <button type="button" className={STEP_CLASS} onClick={dismissCraftRun} aria-label={t('craftQueue.dismiss')} data-mp-tooltip={t('craftQueue.dismiss')}>
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {progress.length > 0 && (
        <ul className="divide-y divide-border/60">
          {progress.map(({ id, name, count, made, state, lacking }) => {
            const missing = Object.entries(lacking);
            return (
              <li key={id} data-craft-progress={state} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-xs">
                <HandbookItemIcon name={name} size={26} />
                <span className="font-semibold text-text-primary">{nameOf(id, name)}</span>
                <span className="tabular-nums text-text-secondary">{t('craftQueue.made', { made, count })}</span>
                <span className={clsx('mp-pill mp-pill-sm', STATE_CLASS[state])}>{t(`craftQueue.states.${state}`)}</span>
                {missing.length > 0 && (
                  <span className="text-text-secondary">
                    {t('craftQueue.lacking', {
                      materials: missing.map(([material, more]) => `${livingMaterialName(material, language)} ×${more}`).join(' · '),
                    })}
                  </span>
                )}
                {state === 'unknown' && <span className="basis-full text-error">{t('craftQueue.unknownNote')}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {collected > 0 && (
        <p className="text-caption text-text-secondary" data-craft-collected={collected}>{t('craftQueue.collected', { count: collected })}</p>
      )}
    </HandbookSection>
  );
}

/** 搜索能自己做的家具，点一下加到队列最后 */
function CraftSearch({ catalog, entries, disabled, onAdd }: {
  catalog: LivingCatalog;
  entries: readonly CraftEntry[];
  disabled: boolean;
  onAdd: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const full = entries.length >= MAX_CRAFT_KINDS;
  const found = useMemo(() => {
    const queued = new Set(entries.map(({ id }) => id));
    return filterLiving(catalog, { ...DEFAULT_LIVING_FILTERS, way: CRAFT_WAY, query }, NOT_OWNED, language, EMPTY_NEIGHBOR_GIFT_FILTER)
      .filter(({ id }) => !queued.has(String(id)));
  }, [catalog, entries, query, language]);
  // 点到外面就收起；列表里的按钮不抢搜索框的焦点，用 Tab 离开也会收起
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node | null)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  return (
    <div
      ref={box}
      className="relative w-full sm:w-[300px]"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <SearchInput
        type="text"
        value={query}
        disabled={disabled || full}
        onFocus={() => setOpen(true)}
        onChange={(value) => {
          setQuery(value);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setOpen(false);
        }}
        placeholder={full ? t('craftQueue.full', { count: MAX_CRAFT_KINDS }) : t('craftQueue.search')}
        clear={{ label: t('cookingWorkbench.clearSearch'), onClick: () => setQuery('') }}
        data-craft-search
      />
      {open && !disabled && !full && (
        <div className="absolute left-0 right-0 top-9 z-20 max-h-[360px] overflow-auto rounded-md border border-border bg-bg-elevated py-1 shadow-lg">
          {found.length === 0 && <p className="px-3 py-2 text-xs text-text-secondary">{t('craftQueue.noMatch')}</p>}
          {found.map((item) => (
            <button
              key={item.id}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onAdd(String(item.id));
                setQuery('');
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-bg-hover"
              data-craft-result={item.id}
            >
              <HandbookItemIcon name={item.name} size={22} />
              <span className="min-w-0 flex-1 truncate font-semibold text-text-primary">{livingItemName(item, language)}</span>
              <Plus className="h-3.5 w-3.5 shrink-0 text-accent" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
