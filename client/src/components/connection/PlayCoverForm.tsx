import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Loader2, Check, Wifi } from 'lucide-react';
import type { ConnectionPanelModel } from './useConnectionPanel';

export function PlayCoverForm({
  isConnected,
  isConnecting,
  isRunning,
  playcoverAddress,
  setPlaycoverAddress,
  handleConnect,
  canConnect,
}: ConnectionPanelModel['playCoverForm']) {
  const { t } = useTranslation();
  return (
    <div className="flex gap-2">
      <input
        type="text"
        value={playcoverAddress}
        onChange={(e) => setPlaycoverAddress(e.target.value)}
        placeholder="127.0.0.1:1717"
        disabled={isConnected || isConnecting || isRunning}
        className={clsx(
          'flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border bg-bg-tertiary border-border text-sm',
          'text-text-primary placeholder:text-text-muted',
          'mp-field transition-colors',
          (isConnected || isRunning) && 'opacity-60 cursor-not-allowed',
        )}
      />
      <button
        onClick={handleConnect}
        disabled={isConnecting || isConnected || !canConnect() || isRunning}
        className={clsx(
          'flex items-center justify-center px-3 py-1.5 rounded-lg border transition-colors',
          isConnected
            ? 'bg-success/20 border-success/50 cursor-not-allowed'
            : isConnecting || !canConnect() || isRunning
              ? 'bg-bg-tertiary border-border opacity-50 cursor-not-allowed'
              : 'mp-btn-primary',
        )}
        data-mp-tooltip={t('controller.connect')}
      >
        {isConnecting ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-text-secondary" />
        ) : isConnected ? (
          <Check className="w-3.5 h-3.5 text-success" />
        ) : (
          <Wifi className="w-3.5 h-3.5" />
        )}
      </button>
    </div>
  );
}
