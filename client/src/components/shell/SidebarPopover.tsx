import { autoUpdate } from '@floating-ui/dom';
import { useCallback } from 'react';
import { AnchoredPopover, type AnchoredPopoverProps } from '../ui/AnchoredPopover';
export { popoverSurface as sidebarSurface } from '../ui/AnchoredPopover';
import { computeAnchoredPopoverStyle } from '@/components/ui/popoverPosition';

export function positionSidebarPopover(anchor: HTMLElement, panel: HTMLElement, collapsed: boolean) {
  const sidebar = anchor.closest('#desktop-sidebar');
  return autoUpdate(anchor, panel, () => {
    const rect = anchor.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const left = (sidebar?.getBoundingClientRect().right ?? rect.right) + 8;
    panel.style.inset = 'auto';
    if (collapsed && left + width <= window.innerWidth - 8) {
      const center = (rect.top + rect.bottom) / 2;
      panel.style.left = `${left}px`;
      panel.style.top = `${Math.max(8, Math.min(center - height / 2, window.innerHeight - height - 8))}px`;
    } else {
      const style = computeAnchoredPopoverStyle(rect, { panelWidth: width, estimatedHeight: height, margin: 8 });
      for (const [key, value] of Object.entries(style)) panel.style.setProperty(key, `${value}px`);
    }
  });
}

export function SidebarPopover({ collapsed, ...props }: Omit<AnchoredPopoverProps, 'position'> & { collapsed: boolean }) {
  const position = useCallback((anchor: HTMLElement, panel: HTMLElement) =>
    positionSidebarPopover(anchor, panel, collapsed), [collapsed]);
  return <AnchoredPopover {...props} position={position} />;
}
