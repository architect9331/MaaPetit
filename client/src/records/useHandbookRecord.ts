import { useEffect, useRef, useState } from 'react';
import { readKnownProgress } from '@/catalog/handbook';
import { WORKBENCH_PROGRESS_RELOAD_EVENT } from '@/hooks/useSaveWorkbenchProgress';

/**
 * 只读另一本图鉴的收集记录，比如星海页读生物的收集记录。别的页面改了、或者同步万象收藏写进来，
 * 这里跟着变；页面重新打开时也重读一次。这个钩子从不写回，记录只由它自己那本图鉴保存。
 */
export function useHandbookRecord(key: string, ids: ReadonlySet<string>, open: boolean): ReadonlySet<string> {
  const [record, setRecord] = useState(() => readKnownProgress(key, ids));
  // 挂载时 useState 已经读过一次；只在之后重新打开（或换了记录）时再读
  const mounted = useRef(false);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (open) setRecord(readKnownProgress(key, ids));
  }, [open, key, ids]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const reload = () => setRecord(readKnownProgress(key, ids));
    const handleReload = (event: Event) => {
      if ((event as CustomEvent<string>).detail === key) reload();
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === key) reload();
    };
    window.addEventListener(WORKBENCH_PROGRESS_RELOAD_EVENT, handleReload);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(WORKBENCH_PROGRESS_RELOAD_EVENT, handleReload);
      window.removeEventListener('storage', handleStorage);
    };
  }, [key, ids]);

  return record;
}
