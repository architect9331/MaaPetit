import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import clsx from 'clsx';
import { Backpack, Play, RefreshCw, Square } from 'lucide-react';
import { presetBagSection, startBagScan, stopBagScan, toggleBagSection, useBag } from '@/services/bagService';
import { BAG_SECTIONS, findInBag, type BagEntry, type BagSectionId, type BagShelf, type BagShelves } from '@/utils/bagLiving';
import { Button } from '../ui/Button';
import { DialogFrame } from '../ui/DialogFrame';
import { LivingIconDownloads } from './LivingIconDownloads';

/** 按游戏背包的页签叫：那里是「服装」，图鉴和万象收藏里是「服饰」 */
export const SECTION_LABELS: Readonly<Record<keyof BagShelves, string>> = {
  ingredients: 'bag.ingredients',
  consumables: 'bag.tabConsumables',
  planting: 'bag.tabPlanting',
  creatures: 'bag.tabCreatures',
  clothing: 'bag.tabClothing',
  furniture: 'bag.tabFurniture',
  others: 'bag.tabOthers',
};

/** 背包里有就在图鉴标为已收集的页签 */
const COLLECTED_SECTIONS: readonly BagSectionId[] = ['creatures', 'clothing', 'furniture'];
/** 有食材的页签 */
const INGREDIENT_SECTIONS: readonly BagSectionId[] = ['planting', 'creatures'];

/** 一个页签上次扫描的结果，写成一行 */
function LastScan({ section, shelf }: { section: keyof BagShelves; shelf: BagShelf }) {
  const { t, i18n } = useTranslation();
  const counts = Object.values(shelf.counts);
  const unread = counts.filter((count) => count === null).length;
  const carried = Object.keys(shelf.carried?.counts ?? {}).length;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2" data-bag-summary={section}>
      <span className="font-medium text-text-primary">{t('bag.found', { section: t(SECTION_LABELS[section]), count: counts.length })}</span>
      {shelf.unknown > 0 && <span className="text-warning">{t('bag.unknown', { count: shelf.unknown })}</span>}
      {unread > 0 && <span className="text-text-secondary">{t('bag.unread', { count: unread })}</span>}
      {carried > 0 && <span className="text-text-secondary" data-mp-tooltip={t('bag.carriedNote')}>{t('bag.carried', { count: carried })}</span>}
      <span className="ml-auto tabular-nums text-text-muted">{bagTime(shelf.at, i18n.language)}</span>
    </div>
  );
}

/** 「扫描背包」按钮和窗口；`section` 是所在的页面要看的页签，默认只扫这些 */
export function BagControls({ section }: { section: BagSectionId | readonly BagSectionId[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { busy, stopping, sections, lines, shelves, loadFailed } = useBag();
  const label = t(busy ? 'bag.running' : 'bag.trigger');

  /** 选了会读到食材的页签，食材记在料理「库存」 */
  const readsIngredients = sections.some((key) => INGREDIENT_SECTIONS.includes(key));
  const rows: (keyof BagShelves)[] = [...(readsIngredients ? ['ingredients'] as const : []), ...sections];
  // 食材也可能是扫描库存读到的；扫过背包才列在这里
  const everScanned = BAG_SECTIONS.some((key) => shelves[key] && !shelves[key].manual);
  const last = everScanned ? rows.flatMap((key) => {
    const shelf = shelves[key];
    return shelf && !shelf.manual ? [<LastScan key={key} section={key} shelf={shelf} />] : [];
  }) : [];

  return (
    <>
      <Button
        variant="quiet"
        data-testid="bag-scan-trigger"
        className={clsx(busy && '!text-accent')}
        tooltip={t('bag.tip')}
        ariaLabel={label}
        icon={busy
          ? <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
          : <Backpack className="w-3.5 h-3.5 shrink-0 text-accent" />}
        collapseLabel
        onClick={() => {
          presetBagSection(section);
          setOpen(true);
        }}
      >
        {label}
      </Button>

      <DialogFrame
        open={open}
        onClose={() => setOpen(false)}
        title={t('bag.title')}
        description={t('bag.instructions')}
        width={520}
        closeLabel={t('common.close')}
        testId="bag-scan-dialog"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            {busy ? (
              <button
                type="button"
                className="mp-btn mp-btn-sm border-error/40 text-error hover:bg-error/10"
                disabled={stopping}
                onClick={stopBagScan}
              >
                <Square className="w-3.5 h-3.5" />
                <span>{t(stopping ? 'album.stopping' : 'album.stop')}</span>
              </button>
            ) : (
              <button type="button" data-testid="bag-scan-start" className="mp-btn mp-btn-sm mp-btn-primary" onClick={() => void startBagScan()}>
                <Play className="w-3.5 h-3.5" />
                <span>{t('bag.start')}</span>
              </button>
            )}
            <button type="button" className="mp-btn mp-btn-sm" onClick={() => setOpen(false)}>{t('common.close')}</button>
          </div>
        }
      >
        <div className="space-y-4 text-xs text-text-primary">
          <div className="space-y-1.5">
            <div className="font-medium text-text-secondary">{t('bag.scopeLabel')}</div>
            <div className="flex flex-wrap gap-2">
              {BAG_SECTIONS.map((key) => {
                const selected = sections.includes(key);
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={selected}
                    disabled={busy}
                    onClick={() => toggleBagSection(key)}
                    className={clsx('mp-btn mp-btn-sm transition-colors', selected ? 'mp-btn-selected' : 'text-text-secondary')}
                  >
                    {t(SECTION_LABELS[key])}
                  </button>
                );
              })}
            </div>
          </div>
          <ul className="list-disc space-y-1 pl-4 leading-relaxed text-text-secondary">
            <li>{t('bag.iconNote')}</li>
            {sections.some((key) => COLLECTED_SECTIONS.includes(key)) && <li>{t('bag.collectNote')}</li>}
            {readsIngredients && <li>{t('bag.ingredientNote')}</li>}
          </ul>
          <LivingIconDownloads />
          {loadFailed && <p className="text-error" data-bag-load-failed>{t('bag.loadFailed')}</p>}
          {last.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-medium text-text-secondary">{t('bag.lastScan')}</div>
              <div className="space-y-1.5 rounded-md border border-border bg-bg-canvas px-3 py-2.5">{last}</div>
            </div>
          )}
          <span className="sr-only" aria-live="polite">{lines[lines.length - 1] ?? ''}</span>
          {lines.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-medium text-text-secondary">{t('album.logs')}</div>
              <pre className="max-h-32 overflow-auto rounded-md border border-border bg-bg-canvas p-2.5 font-mono text-caption leading-5 text-text-secondary whitespace-pre-wrap break-words" data-bag-log>
                {[...lines].reverse().join('\n')}
              </pre>
            </div>
          )}
        </div>
      </DialogFrame>
    </>
  );
}

export function bagTime(at: number, language: string): string {
  return new Date(at).toLocaleString(language, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** 「背包 ×2」；没看清数量时只说在背包里，沿用的旧数后面标明 */
function bagCountText({ count, old }: BagEntry, t: TFunction): string {
  if (count === null) return t(old ? 'bag.inBagOld' : 'bag.inBag');
  return t(old ? 'bag.countOld' : 'bag.count', { count });
}

function readAt({ at, edited }: BagEntry, language: string, t: TFunction): string {
  return t(edited ? 'bag.editedAt' : 'bag.scannedAt', { time: bagTime(at, language) });
}

/** 卡片上的件数；不在背包里什么都不显示。`compact` 用在窄的清单里，只写「×2」，整句放在提示里 */
export function BagCount({ entry, compact = false }: { entry: BagEntry | null; compact?: boolean }) {
  const { t } = useTranslation();
  if (!entry) return null;
  const text = bagCountText(entry, t);
  return (
    <span
      data-bag-count={entry.count ?? ''}
      className={clsx('mp-pill mp-pill-sm shrink-0 tabular-nums', entry.old ? 'mp-pill-neutral' : 'mp-pill-accent')}
      {...(compact ? { 'data-mp-tooltip': text, 'aria-label': text } : {})}
    >
      {compact ? `×${entry.count ?? '?'}` : text}
    </span>
  );
}

/** 图标右下角标上背包里的件数；没看清数量写「×?」，沿用的旧数用虚线框。不在背包里只显示图标 */
export function BagBadge({ entry, children }: { entry: BagEntry | null; children: ReactNode }) {
  const { t, i18n } = useTranslation();
  return (
    <span className="relative inline-flex shrink-0">
      {children}
      {entry && (
        <span
          data-bag-count={entry.count ?? ''}
          data-mp-tooltip={`${bagCountText(entry, t)} · ${readAt(entry, i18n.resolvedLanguage ?? i18n.language, t)}`}
          className={clsx('mp-icon-count z-20', entry.old && 'border-dashed text-text-muted')}
        >
          {`×${entry.count ?? '?'}`}
        </span>
      )}
    </span>
  );
}

/** 详情里的一行：角标上的件数是什么时候读到的，沿用旧数时说明原因 */
export function BagLine({ entry }: { entry: BagEntry | null }) {
  const { t, i18n } = useTranslation();
  if (!entry) return null;
  return (
    <p className="text-xs text-text-secondary" data-living-bag>
      {`${t(entry.count === null ? 'bag.unreadLine' : 'bag.countLine')} · ${readAt(entry, i18n.resolvedLanguage ?? i18n.language, t)}`}
      {entry.old && <span className="block">{t('bag.oldNote')}</span>}
    </p>
  );
}

/** 按物品 id 在整个背包里找。页面打开时要先 `loadBagShelves` */
export function useBagEntry(id: string | null): BagEntry | null {
  const shelves = useBag((state) => state.shelves);
  return id === null ? null : findInBag(shelves, id);
}
