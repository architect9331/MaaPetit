import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, MonitorUp, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ModalPortal, useModalFocusTrap } from '@/components/ui/Modal';
import {
  desktopCloneService,
  type DesktopCloneStatus,
} from '@/services/desktopCloneService';

interface DesktopCloneDialogProps {
  onClose: () => void;
}

export function DesktopCloneDialog({ onClose }: DesktopCloneDialogProps) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<DesktopCloneStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useModalFocusTrap({
    containerRef: panelRef,
    onEscape: onClose,
  });

  const refresh = useCallback(async () => {
    try {
      const current = await desktopCloneService.getStatus();
      setStatus(current);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1200);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const run = async (operation: 'start' | 'stop') => {
    setBusy(true);
    setError(null);
    try {
      if (operation === 'start') {
        await desktopCloneService.start();
      } else {
        await desktopCloneService.stop();
      }
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const connected = Boolean(status?.session_id);
  const helperRunning = Boolean(status?.helper_running);
  const cloneActive = helperRunning || connected;
  const statusText = !status
    ? t('desktopClone.loading')
    : connected
      ? t('desktopClone.connected', { sessionId: status.session_id })
      : helperRunning
        ? t('desktopClone.connecting')
        : status.child_sessions_enabled
          ? t('desktopClone.ready')
          : t('desktopClone.disabled');

  return (
    <ModalPortal>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !busy) onClose();
        }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={t('desktopClone.title')}
          className="w-full max-w-md bg-bg-secondary rounded-xl border border-border shadow-2xl overflow-hidden"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="px-5 py-4 border-b border-border">
            <h2 className="text-base font-semibold text-text-primary">{t('desktopClone.title')}</h2>
            <p className="mt-2 text-sm text-text-secondary">{t('desktopClone.description')}</p>
          </div>
          <div className="px-5 py-4 space-y-3">
            <div className="flex items-center gap-2 text-sm text-text-primary">
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin text-accent" />
              ) : (
                <MonitorUp className="w-4 h-4 text-accent" />
              )}
              <span>{statusText}</span>
            </div>
            <p className="text-xs text-text-secondary">{t('desktopClone.profileNotice')}</p>
            {error && (
              <p role="alert" className="text-sm text-error break-words">
                {error}
              </p>
            )}
          </div>
          <div className="px-5 py-4 flex justify-end gap-2 bg-bg-tertiary/30">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-bg-tertiary hover:bg-bg-hover text-text-secondary disabled:opacity-50"
            >
              {t('common.close')}
            </button>
            {cloneActive ? (
              <button
                type="button"
                onClick={() => void run('stop')}
                disabled={busy}
                className="px-4 py-2 rounded-lg text-sm font-medium bg-error hover:bg-error/90 text-white disabled:opacity-50 flex items-center gap-2"
              >
                <Square className="w-4 h-4" />
                {t('desktopClone.stop')}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void run('start')}
                disabled={busy || !status?.supported}
                className="px-4 py-2 rounded-lg text-sm font-medium bg-accent hover:bg-accent-hover text-on-accent disabled:opacity-50 flex items-center gap-2"
              >
                <MonitorUp className="w-4 h-4" />
                {t('desktopClone.start')}
              </button>
            )}
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
