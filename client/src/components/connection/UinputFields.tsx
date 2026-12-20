import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import type { ConnectionPanelModel } from './useConnectionPanel';

export function UinputFields({
  isConnected,
  isConnecting,
  isRunning,
  uinputScreenWidth,
  setUinputScreenWidth,
  uinputScreenHeight,
  setUinputScreenHeight,
}: ConnectionPanelModel['uinputFields']) {
  const { t } = useTranslation();
  return (
    <div className="flex gap-2">
      <input
        type="number"
        min={1}
        value={uinputScreenWidth}
        onChange={(e) => setUinputScreenWidth(e.target.value)}
        placeholder={t('controller.uinputWidth')}
        disabled={isConnected || isConnecting || isRunning}
        className={clsx(
          'flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border bg-bg-tertiary border-border text-sm',
          'text-text-primary placeholder:text-text-muted',
          'mp-field transition-colors',
          (isConnected || isRunning) && 'opacity-60 cursor-not-allowed',
        )}
      />
      <input
        type="number"
        min={1}
        value={uinputScreenHeight}
        onChange={(e) => setUinputScreenHeight(e.target.value)}
        placeholder={t('controller.uinputHeight')}
        disabled={isConnected || isConnecting || isRunning}
        className={clsx(
          'flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border bg-bg-tertiary border-border text-sm',
          'text-text-primary placeholder:text-text-muted',
          'mp-field transition-colors',
          (isConnected || isRunning) && 'opacity-60 cursor-not-allowed',
        )}
      />
    </div>
  );
}
