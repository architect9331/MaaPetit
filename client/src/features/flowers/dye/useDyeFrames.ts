import { useLayoutEffect, useRef } from 'react';
import { motionAllowed } from '@/utils/controlMotion';
import { getSelectionIndicatorTransforms, type SelectionIndicatorPose } from '@/utils/interfaceMotion';
import type { DyeColor } from '@/catalog/dyeLookup';

// Measure within the scrolling content so horizontal scrolling moves the frames and cells together.
export function useDyeFrames(cell: string, filter: DyeColor | null) {
  const layer = useRef<HTMLDivElement>(null);
  const previousFilter = useRef<DyeColor | null>(null);
  const selector = filter ? 'td [data-match="true"]' : `td [data-cell="${cell}"]`;

  useLayoutEffect(() => {
    const overlay = layer.current;
    const table = overlay?.parentElement?.querySelector('table');
    if (!overlay || !table || typeof ResizeObserver === 'undefined') return;

    const targets = Array.from(table.querySelectorAll<HTMLElement>(selector));
    const changed = previousFilter.current !== filter;
    previousFilter.current = filter;

    const position = (animate: boolean) => {
      const bounds = overlay.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const zoom = overlay.currentCSSZoom || 1;
      const measure = (el: Element): SelectionIndicatorPose => {
        const rect = el.getBoundingClientRect();
        return {
          x: (rect.left - bounds.left) / zoom, y: (rect.top - bounds.top) / zoom,
          width: rect.width / zoom, height: rect.height / zoom,
        };
      };

      // Read the live poses before interrupting a glide or a split, including rapid filter changes.
      const from = animate && motionAllowed()
        ? Array.from(overlay.children).filter(frame => !frame.hasAttribute('data-retiring')).map(measure)
        : [];
      const to = targets.map(measure);
      if (!to.length) return;
      const frames = Array.from({ length: Math.max(from.length, to.length) }, (_, i) => {
        const frame = document.createElement('span');
        const next = to[i % to.length];
        const start = from[i] ?? from[0];
        const { from: origin, to: destination } = getSelectionIndicatorTransforms(start ?? next, next);
        frame.style.width = `${next.width}px`;
        frame.style.height = `${next.height}px`;
        frame.style.transform = destination;
        if (start) {
          const retire = i >= to.length;
          const animation = frame.animate([
            { transform: origin, opacity: i < from.length ? 1 : 0.55 },
            { transform: destination, opacity: retire ? 0 : 1 },
          ], {
            duration: changed ? (filter ? 410 : 290) : 180,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          });
          if (retire) {
            frame.setAttribute('data-retiring', '');
            animation.onfinish = () => frame.remove();
          }
        }
        return frame;
      });
      overlay.replaceChildren(...frames);
    };

    position(true);
    // The first ResizeObserver delivery must not interrupt a newly started animation.
    const initial = table.getBoundingClientRect();
    let width = initial.width;
    let height = initial.height;
    const observer = new ResizeObserver(() => {
      const rect = table.getBoundingClientRect();
      if (width === rect.width && height === rect.height) return;
      width = rect.width;
      height = rect.height;
      position(false);
    });
    observer.observe(table);
    return () => observer.disconnect();
  }, [selector, filter]);

  return layer;
}
