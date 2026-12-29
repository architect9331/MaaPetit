import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';
import type { TFunction } from 'i18next';
import { normalizeStarCode } from '@/services/aggregatorService';
import { mergeShopNames, type MarketImportIdentity, type MarketImportVegRow } from '@/services/marketImport';
import type { AggregatorIdentity } from '@/market/contract';
import type { VegetableRowInput } from './aggregatorUtils';

let nextFormRowSeq = 0;
export const nextRowId = () => `row-${++nextFormRowSeq}`;
export const withRowId = <T extends object>(row: T): T & { rowId: string } => ({ ...row, rowId: nextRowId() });

export type KeyedVegetableRow = VegetableRowInput & { rowId: string };

/**
 * Shop merge + 50-entry capacity plan: lines past 50 are dropped (counted
 * post-dedup), success counts only real additions, and a full list flags
 * capacityFull instead of pretending entries landed.
 */
export function planShopFill(existingRaw: string, incoming: readonly string[]): {
  next: string; added: number; duplicates: number; dropped: number; capacityFull: boolean;
} {
  const res = mergeShopNames(existingRaw, incoming);
  const lines = res.next.split('\n');
  const beforeCount = lines.length - res.added;
  const dropped = Math.max(lines.length - 50, 0);
  return {
    next: dropped ? lines.slice(0, 50).join('\n') : res.next,
    added: Math.max(Math.min(res.added, 50 - beforeCount), 0),
    duplicates: res.duplicates,
    dropped,
    capacityFull: beforeCount >= 50 && res.added > 0,
  };
}

/**
 * Capacity/unedited-starter plan shared by the fill callback and its unit
 * tests. "Untouched starter" mirrors the changed-row test in aggregatorDraft:
 * one row, default crop, empty price/note, and identity equal to the saved one.
 */
export function planVegetableFill(prev: readonly KeyedVegetableRow[], rows: readonly MarketImportVegRow[], starter: AggregatorIdentity): {
  base: KeyedVegetableRow[]; filled: MarketImportVegRow[]; added: number; dropped: number;
} {
  const untouched = prev.length === 1
    && !prev[0].price.trim() && !prev[0].note.trim() && prev[0].cropName === '小麦'
    && prev[0].starCode === starter.starCode && prev[0].authorName === starter.authorName && prev[0].gameUid === starter.authorUid;
  const base = untouched ? [] : [...prev];
  const added = Math.max(Math.min(rows.length, 50 - base.length), 0);
  return { base, filled: rows.slice(0, added), added, dropped: rows.length - added };
}

/**
 * Fill callbacks shared by both MarketImageImport dialogs: identity lands only
 * into empty fields, shop names merge through the same dedupe helper the
 * clipboard-era flow used, and vegetable rows prepend onto a blank starter row.
 */
export function useMarketImportFill({ t, setIdentity, setNames, namesRef, setVegetables, vegetables, starterIdentity }: {
  t: TFunction;
  setIdentity: Dispatch<SetStateAction<AggregatorIdentity>>;
  setNames: Dispatch<SetStateAction<string>>;
  namesRef: { current: string };
  setVegetables: Dispatch<SetStateAction<KeyedVegetableRow[]>>;
  vegetables: readonly KeyedVegetableRow[];
  starterIdentity: AggregatorIdentity;
}) {
  const fillIdentityIfEmpty = useCallback((id: MarketImportIdentity) => {
    setIdentity(prev => ({
      starCode: prev.starCode || normalizeStarCode(id.starCode),
      authorName: prev.authorName || Array.from(id.nickname.trim()).slice(0, 15).join(''),
      authorUid: prev.authorUid || id.uid.trim(),
    }));
  }, [setIdentity]);

  const onNames = useCallback((names: string[], identity: MarketImportIdentity) => {
    const plan = planShopFill(namesRef.current, names);
    namesRef.current = plan.next;
    setNames(plan.next);
    fillIdentityIfEmpty(identity);
    if (plan.capacityFull) toast.warning(t('aggregator.marketImage.capacityFull'));
    if (plan.added) toast.success(t('aggregator.marketImage.copiedShop', { count: plan.added }));
    if (plan.duplicates) toast.info(t('aggregator.marketImage.duplicates', { count: plan.duplicates }));
    if (plan.dropped) toast.warning(t('aggregator.marketImage.capacityTruncated', { count: plan.dropped }));
  }, [namesRef, setNames, fillIdentityIfEmpty, t]);

  const fillToastRef = useRef<{ added: number; dropped: number } | null>(null);
  const onRows = useCallback((rows: MarketImportVegRow[], identity: MarketImportIdentity) => {
    // Latest-prev fill: the plan runs inside the functional updater against the
    // freshest state (deterministic values, safe under StrictMode double-run);
    // toasts are emitted after commit from the ref, never inside the updater.
    setVegetables(prev => {
      const plan = planVegetableFill(prev, rows, starterIdentity);
      fillToastRef.current = { added: plan.added, dropped: plan.dropped };
      if (!plan.added) return prev;
      const starCode = normalizeStarCode(identity.starCode);
      const authorName = Array.from(identity.nickname.trim()).slice(0, 15).join('');
      const gameUid = identity.uid.trim();
      const filled = plan.filled.map(r => withRowId({
        starCode: starCode || plan.base[0]?.starCode || starterIdentity.starCode || '',
        authorName: authorName || plan.base[0]?.authorName || starterIdentity.authorName || '',
        gameUid: gameUid || plan.base[0]?.gameUid || starterIdentity.authorUid || '',
        cropName: r.cropName,
        price: r.price,
        note: '',
      }));
      return [...plan.base, ...filled];
    });
  }, [starterIdentity, setVegetables]);

  useEffect(() => {
    const st = fillToastRef.current;
    if (!st) return;
    fillToastRef.current = null;
    if (st.added === 0) toast.warning(t('aggregator.marketImage.capacityFull'));
    else {
      if (st.dropped) toast.warning(t('aggregator.marketImage.capacityTruncated', { count: st.dropped }));
      toast.success(t('aggregator.marketImage.copiedVegetable', { count: st.added }));
    }
  }, [vegetables, t]);

  return { onNames, onRows };
}
