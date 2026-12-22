import { useLayoutEffect, useRef } from 'react';
import { useAppStore } from '@/stores/appStore';
import { playInterfaceEntry } from '@/utils/interfaceMotion';

/** Animate the incoming tab body only. Keep the header and the panel's state intact. */
export function useTabEntry(key: string | undefined) {
  const body = useRef<HTMLDivElement>(null);
  const previous = useRef(key);
  const enabled = useAppStore(state => state.interfaceMotionEnabled);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = key;
    if (from === undefined || key === undefined || from === key) return;
    // Starting below the viewport inflates scrollHeight while the scrollbar is measured.
    const animation = playInterfaceEntry(body.current, enabled, -4);
    return () => animation?.cancel();
  }, [key, enabled]);
  return body;
}
