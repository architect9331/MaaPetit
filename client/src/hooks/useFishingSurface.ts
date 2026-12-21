import { useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useOverlayWindowSync } from '@/hooks/useOverlayWindowSync';

export function useFishingSurface(layoutKey: string, fallbackHeaderHeight: number) {
  const rootRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const { fitTransformStyle, requestResync } = useOverlayWindowSync({
    rootRef,
    headerRef,
    sizeCommand: 'fishing_overlay_set_size',
    layoutEvent: 'fishing-overlay-layout',
    fallbackHeaderHeight,
    layoutKey,
  });

  const startOverlayDrag = useCallback(async () => {
    draggingRef.current = true;
    try {
      await invoke('fishing_overlay_begin_drag');
      await getCurrentWindow().startDragging();
    } catch {
      // 忽略取消拖动异常
    } finally {
      draggingRef.current = false;
      await invoke('fishing_overlay_finish_drag').catch(() => {});
      requestResync({ resetCalibration: false });
    }
  }, [requestResync]);

  return { rootRef, headerRef, draggingRef, fitTransformStyle, startOverlayDrag };
}
