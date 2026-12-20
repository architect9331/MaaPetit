import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { resolveI18nText } from '@/services/contentResolver';
import { Smartphone, Monitor, Apple, Gamepad2 } from 'lucide-react';
import type { ConnectionPanelModel } from './useConnectionPanel';

// 获取控制器图标
const getControllerIcon = (type?: string) => {
  switch (type) {
    case 'Adb':
      return <Smartphone className="w-4 h-4" />;
    case 'Win32':
    case 'WlRoots':
    case 'Linux':
      return <Monitor className="w-4 h-4" />;
    case 'MacOS':
    case 'PlayCover':
      return <Apple className="w-4 h-4" />;
    case 'Gamepad':
      return <Gamepad2 className="w-4 h-4" />;
    default:
      return <Smartphone className="w-4 h-4" />;
  }
};

export function ControllerPicker({
  controllers,
  controllerType,
  translations,
  currentControllerName,
  handleControllerSelect,
  getControllerDisplayName,
  isConnecting,
  isSearching,
  isRunning,
}: ConnectionPanelModel['controllerPicker']) {
  const { t } = useTranslation();
  if (controllers.length <= 1) return null;

  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-2 text-xs text-text-secondary flex-shrink-0">
        {getControllerIcon(controllerType)}
        <span>{t('controller.title')}</span>
      </div>
      <div className="flex flex-wrap gap-1 justify-end">
        {controllers.map((controller) => {
          const desc = resolveI18nText(controller.description, translations);
          return (
            <button
              key={controller.name}
              data-mp-tooltip={desc || undefined}
              onClick={() => handleControllerSelect(controller)}
              disabled={isConnecting || isSearching || isRunning}
              aria-pressed={currentControllerName === controller.name}
              className={clsx(
                'px-2 py-0.5 text-xs rounded-lg transition-colors',
                currentControllerName === controller.name
                  ? 'mp-btn-selected'
                  : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover',
                (isConnecting || isSearching || isRunning) &&
                  'opacity-50 cursor-not-allowed',
              )}
            >
              {getControllerDisplayName(controller)}
            </button>
          );
        })}
      </div>
    </div>
  );
}
