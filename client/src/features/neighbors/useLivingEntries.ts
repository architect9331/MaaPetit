import { useEffect, useState } from 'react';
import { loadLivingEntries, type LivingEntries } from '@/catalog/livingLookup';

const NONE: LivingEntries = new Map();

/** `active` 为真时开始加载；加载完之前是空表。没加载完或加载失败时，名字照常显示，只是不能点开 */
export function useLivingEntries(active: boolean): LivingEntries {
  const [entries, setEntries] = useState(NONE);
  useEffect(() => {
    if (!active || entries !== NONE) return;
    let stale = false;
    loadLivingEntries().then((loaded) => { if (!stale) setEntries(loaded); }, () => {});
    return () => { stale = true; };
  }, [active, entries]);
  return entries;
}
