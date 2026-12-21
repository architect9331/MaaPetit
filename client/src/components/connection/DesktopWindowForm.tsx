import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Tooltip } from '@/components/ui/Tooltip';
import { Check, Loader2, RefreshCw, Unplug } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ConnectionPanelModel } from './useConnectionPanel';

export function DesktopWindowForm({
  isConnected,
  isConnecting,
  isRunning,
  isDisconnecting,
  handleDisconnect,
  handleSearch,
  isSearching,
  children,
  liveWindows,
  deviceError,
}: ConnectionPanelModel['desktopWindowForm'] & { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-reading font-semibold text-text-primary">
          {t('controller.selectGameWindow')}
        </span>
        <div className="flex items-center gap-3">
        {isConnected && !isRunning && (
          <button
            type="button"
            onClick={() => void handleDisconnect()}
            disabled={isConnecting || isDisconnecting}
            className="inline-flex items-center gap-1.5 text-body font-medium text-text-secondary hover:text-text-primary disabled:opacity-50"
          >
            <Unplug className="w-3.5 h-3.5" />
            <span>{t('controller.disconnect')}</span>
          </button>
        )}
        <Tooltip content={t('controller.rescan')}>
          <button
            type="button"
            onClick={handleSearch}
            aria-busy={isSearching}
            disabled={isSearching || isConnecting || isRunning}
            aria-label={t('controller.rescan')}
            className="mp-ghost-icon"
          >
            {isSearching ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
          </button>
        </Tooltip>
        </div>
      </div>

      {liveWindows.length > 0 && (
        <div className="space-y-2 max-h-56 overflow-y-auto">
          {liveWindows.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              disabled={isConnecting || isRunning}
              className={clsx(
                'w-full rounded-md px-2 py-2 text-left flex items-center justify-between gap-2 transition-colors disabled:opacity-60',
                item.selected
                  ? 'bg-[var(--mp-accent-soft)]'
                  : 'hover:bg-bg-hover',
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="text-reading font-semibold text-text-primary truncate">
                  {item.name}
                </div>
                {liveWindows.length > 1 && (
                  <div className="text-caption text-text-muted truncate mt-0.5 font-mono">
                    {item.description} · #{item.id}
                  </div>
                )}
              </div>
              {item.selected && <Check className="w-4 h-4 text-accent shrink-0" />}
            </button>
          ))}
        </div>
      )}
      {(deviceError || (!isSearching && liveWindows.length === 0)) && (
        <div role="status" className="text-xs leading-5 text-warning">
          {deviceError || t('controller.noMatchingWindow')}
        </div>
      )}

      {children}
    </div>
  );
}
