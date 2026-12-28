import { useCallback, type Dispatch, type SetStateAction } from 'react';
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
 * Fill callbacks shared by both MarketImageImport dialogs: identity lands only
 * into empty fields, shop names merge through the same dedupe helper the
 * clipboard-era flow used, and vegetable rows prepend onto a blank starter row.
 */
export function useMarketImportFill({ t, setIdentity, setNames, namesRef, setVegetables }: {
  t: TFunction;
  setIdentity: Dispatch<SetStateAction<AggregatorIdentity>>;
  setNames: Dispatch<SetStateAction<string>>;
  namesRef: { current: string };
  setVegetables: Dispatch<SetStateAction<KeyedVegetableRow[]>>;
}) {
  const fillIdentityIfEmpty = useCallback((id: MarketImportIdentity) => {
    setIdentity(prev => ({
      starCode: prev.starCode || normalizeStarCode(id.starCode),
      authorName: prev.authorName || Array.from(id.nickname.trim()).slice(0, 15).join(''),
      authorUid: prev.authorUid || id.uid.trim(),
    }));
  }, [setIdentity]);

  const onNames = useCallback((names: string[], identity: MarketImportIdentity) => {
    const res = mergeShopNames(namesRef.current, names);
    namesRef.current = res.next;
    setNames(res.next);
    fillIdentityIfEmpty(identity);
    toast.success(t('aggregator.marketImage.copiedShop', { count: res.added }));
    if (res.duplicates) toast.info(t('aggregator.marketImage.duplicates', { count: res.duplicates }));
  }, [namesRef, setNames, fillIdentityIfEmpty, t]);

  const onRows = useCallback((rows: MarketImportVegRow[], identity: MarketImportIdentity) => {
    const starCode = normalizeStarCode(identity.starCode);
    const authorName = Array.from(identity.nickname.trim()).slice(0, 15).join('');
    const gameUid = identity.uid.trim();
    setVegetables(prev => {
      const base = prev.length === 1 && prev[0].price === '' ? [] : prev;
      const filled = rows.map(r => withRowId({
        starCode: starCode || prev[0]?.starCode || '',
        authorName: authorName || prev[0]?.authorName || '',
        gameUid: gameUid || prev[0]?.gameUid || '',
        cropName: r.cropName,
        price: r.price,
        note: '',
      }));
      return [...base, ...filled].slice(0, 50);
    });
    toast.success(t('aggregator.marketImage.copiedVegetable', { count: rows.length }));
  }, [setVegetables, t]);

  return { onNames, onRows };
}
