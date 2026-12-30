import { useState } from 'react';
import { useSaveWorkbenchProgress } from '@/hooks/useSaveWorkbenchProgress';
import { CROP_OWNED_KEY, CROP_META_KEY, KNOWN_FRUIT_IDS, loadCropMeta, loadOwnedFruits } from '@/features/crop/progress';
import { CROP_CATALOG } from '@/utils/cropPlanting';

export function useCropProgress(open: boolean) {
  const [codexPanel, setCodexPanel] = useState<'forms' | 'levels' | null>(null);
  const [ownedFruits, setOwnedFruits] = useState(loadOwnedFruits);
  const [confirmedClear, setConfirmedClear] = useState<Set<number> | null>(null);
  const [meta, setMeta] = useState(loadCropMeta);
  const saveFailed = useSaveWorkbenchProgress(CROP_OWNED_KEY, ownedFruits, open, undefined, {
    load: loadOwnedFruits,
    apply: setOwnedFruits,
  });
  const metaSaveFailed = useSaveWorkbenchProgress(CROP_META_KEY, meta, open, JSON.stringify, {
    load: loadCropMeta,
    apply: setMeta,
  });
  const toggleOwnedFruit = (fruitId: number) => {
    setOwnedFruits((prev) => {
      const next = new Set(prev);
      if (next.has(fruitId)) next.delete(fruitId);
      else next.add(fruitId);
      return next;
    });
  };

  const toggleWholeCropOwned = (seedId: number, markAll: boolean) => {
    const crop = CROP_CATALOG.find(c => c.seedId === seedId);
    if (!crop) return;
    setOwnedFruits((prev) => {
      const next = new Set(prev);
      for (const f of crop.fruits) {
        if (markAll) next.add(f.id);
        else next.delete(f.id);
      }
      return next;
    });
  };

  // 只有已确认的清空写入失败后才能直接重试。勾选、取消或重新加载都会换成新集合。
  const canRetryClear = saveFailed && ownedFruits === confirmedClear;
  const clearOwned = () => {
    const empty = new Set<number>();
    setConfirmedClear(empty);
    setOwnedFruits(empty);
  };

  return {
    codexPanel,
    togglePanel: (id: 'forms' | 'levels') => setCodexPanel(panel => panel === id ? null : id),
    ownedFruits,
    totalFruitsCount: KNOWN_FRUIT_IDS.size,
    plantingLevel: meta.plantingLevel,
    pityCount: meta.pityCount,
    saveFailed: saveFailed || metaSaveFailed,
    toggleOwnedFruit,
    toggleWholeCropOwned,
    clearOwned: ownedFruits.size > 0 || canRetryClear ? clearOwned : undefined,
    setLevel: (plantingLevel: number) => setMeta(prev => ({ ...prev, plantingLevel })),
    setPity: (pityCount: number) => setMeta(prev => ({ ...prev, pityCount })),
  };
}
