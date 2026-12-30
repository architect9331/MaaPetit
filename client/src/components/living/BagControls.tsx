import { useState } from 'react';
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
const SECTION_LABELS: Readonly<Record<keyof BagShelves, string>> = {
  ingredients: 'bag.ingredients',
  consumables: 'bag.tabConsumables',
  planting: 'bag.tabPlanting',
  creatures: 'bag.tabCreatures',
  clothing: 'bag.tabClothing',
  furniture: 'bag.tabFurniture',
  others: 'bag.tabOthers',
};

/** 「扫描背包」按钮和窗口；`section` 是所在的页面，默认只扫那一类 */
export function BagControls({ section }: { section: BagSectionId }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const { busy, stopping, sections, lines, shelves, loadFailed } = useBag();
  const label = t(busy ? 'bag.running' : 'bag.trigger');

  const summary = (key: keyof BagShelves, shelf: BagShelf) => {
    const counts = Object.values(shelf.counts);
    const unread = counts.filter((count) => count === null).length;
    const carried = Object.keys(shelf.carried?.counts ?? {}).length;
    return (
      <div key={key} className="space-y-0.5" data-bag-summary={key}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-medium text-text-primary">
            {t('bag.found', { section: t(SECTION_LABELS[key]), count: counts.length })}
          </span>
          <span className="tabular-nums text-text-muted">{t('bag.scannedAt', { time: bagTime(shelf.at, i18n.language) })}</span>
        </div>
        {shelf.unknown > 0 && <p className="text-warning">{t('bag.unknown', { count: shelf.unknown })}</p>}
        {unread > 0 && <p className="text-text-secondary">{t('bag.unread', { count: unread })}</p>}
        {carried > 0 && <p className="text-text-secondary">{t('bag.carried', { count: carried })}</p>}
      </div>
    );
  };
  const scanned = BAG_SECTIONS.flatMap((key) => (shelves[key] ? [summary(key, shelves[key])] : []));
  // 食材也可能是扫描库存读到的；扫过背包才列在这里
  if (scanned.length && shelves.ingredients) scanned.unshift(summary('ingredients', shelves.ingredients));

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
            <li>{t('bag.countNote')}</li>
            <li>{t('bag.ingredientNote')}</li>
          </ul>
          <LivingIconDownloads />
          {loadFailed && <p className="text-error" data-bag-load-failed>{t('bag.loadFailed')}</p>}
          {scanned.length > 0 && (
            <div className="rounded-md border border-border bg-bg-canvas p-3 space-y-2">{scanned}</div>
          )}
          <div className="space-y-1.5">
            <div className="font-medium text-text-secondary">{t('album.logs')}</div>
            <span className="sr-only" aria-live="polite">{lines[lines.length - 1] ?? ''}</span>
            <pre className="max-h-32 overflow-auto rounded-md border border-border bg-bg-canvas p-2.5 font-mono text-caption leading-5 text-text-secondary whitespace-pre-wrap break-words">
              {lines.length ? [...lines].reverse().join('\n') : t('bag.idle')}
            </pre>
          </div>
        </div>
      </DialogFrame>
    </>
  );
}

export function bagTime(at: number, language: string): string {
  return new Date(at).toLocaleString(language, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** 「背包 ×2」；没看清数量时只说在背包里，沿用的旧数后面标明 */
export function bagCountText({ count, old }: Pick<BagEntry, 'count' | 'old'>, t: TFunction): string {
  if (count === null) return t(old ? 'bag.inBagOld' : 'bag.inBag');
  return t(old ? 'bag.countOld' : 'bag.count', { count });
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

/** 详情里的一行：件数、什么时候读到的，沿用旧数时说明原因 */
export function BagLine({ entry }: { entry: BagEntry | null }) {
  const { t, i18n } = useTranslation();
  if (!entry) return null;
  return (
    <p className="text-xs text-text-secondary" data-living-bag>
      {`${bagCountText(entry, t)} · ${t('bag.scannedAt', { time: bagTime(entry.at, i18n.resolvedLanguage ?? i18n.language) })}`}
      {entry.old && <span className="block">{t('bag.oldNote')}</span>}
    </p>
  );
}

/** 按物品 id 在整个背包里找。页面打开时要先 `loadBagShelves` */
export function useBagEntry(id: string | null): BagEntry | null {
  const shelves = useBag((state) => state.shelves);
  return id === null ? null : findInBag(shelves, id);
}
