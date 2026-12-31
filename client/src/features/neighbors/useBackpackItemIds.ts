import { useEffect, useState } from 'react';
import { loadBackpackItemIds, type BackpackItemIds } from '@/catalog/backpackItemIds';
import { loggers } from '@/utils/logger';

/** 物品中文名 → 背包记录里的 id。`wanted` 以后才去读，读到以前是 null */
export function useBackpackItemIds(wanted: boolean): BackpackItemIds | null {
  const [ids, setIds] = useState<BackpackItemIds | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    loadBackpackItemIds().then((loaded) => {
      if (!cancelled) setIds(loaded);
    }, (error: unknown) => loggers.app.warn('读取背包物品名单失败:', error));
    return () => { cancelled = true; };
  }, [wanted]);
  return ids;
}
