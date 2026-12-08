import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { useShell } from './ShellContext';
import { computeAnchoredPopoverStyle } from './popoverPosition';

export function ConnectPopover() {
  const { t } = useTranslation();
  const {
    connectPopoverOpen,
    setConnectPopoverOpen,
    connectAnchorRef,
    setConnectionSlotEl,
  } = useShell();
  const panelRef = useRef<HTMLDivElement>(null);
  const [positionStyle, setPositionStyle] = useState<CSSProperties>({ bottom: 40, left: 16 });

  useEffect(() => {
    if (!connectPopoverOpen) {
      setConnectionSlotEl(null);
      return;
    }

    const updatePosition = () => {
      if (connectAnchorRef.current) {
        const rect = connectAnchorRef.current.getBoundingClientRect();
        setPositionStyle(
          computeAnchoredPopoverStyle(rect, { panelWidth: 380, estimatedHeight: 360 }),
        );
      }
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [connectPopoverOpen, connectAnchorRef, setConnectionSlotEl]);

  useEffect(() => {
    if (!connectPopoverOpen) return;

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && panelRef.current?.contains(target)) return;
      if (target && connectAnchorRef.current?.contains(target)) return;
      if (target?.closest?.('[data-connect-trigger="true"], [data-connection-dropdown="true"]')) {
        return;
      }
      setConnectPopoverOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setConnectPopoverOpen(false);
    };

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [connectPopoverOpen, connectAnchorRef, setConnectPopoverOpen]);

  if (!connectPopoverOpen) return null;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={t('connection.title')}
      style={positionStyle}
      className="mxu-overlay-surface fixed z-40 w-[min(380px,calc(100vw-24px))] rounded-[12px] border border-border-strong bg-bg-elevated shadow-[var(--mp-shadow-popover)] overflow-hidden animate-in"
    >
      <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-border bg-bg-panel/60">
        <span className="text-sm font-semibold text-text-primary">{t('connection.title')}</span>
        <button
          type="button"
          onClick={() => setConnectPopoverOpen(false)}
          aria-label={t('common.close')}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-muted hover:bg-bg-hover hover:text-text-primary transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div ref={setConnectionSlotEl} className="max-h-[min(460px,calc(100vh-110px))] overflow-y-auto" />
    </div>
  );
}
