import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, History, Loader2, RefreshCw } from 'lucide-react';
import type { ConnectionPanelModel } from './useConnectionPanel';

export function DevicePicker({
  isConnected,
  isConnecting,
  isRunning,
  deviceDropdownRef,
  showDeviceDropdown,
  setShowResourceDropdown,
  setDeviceDropdownPos,
  calcDropdownPosition,
  setShowDeviceDropdown,
  canConnect,
  getSelectedDeviceText,
  deviceDropdownPos,
  deviceMenuRef,
  deviceList,
  isSearching,
  isDesktopWindowController,
  handleSearch,
}: ConnectionPanelModel['devicePicker']) {
  const { t } = useTranslation();
  return (
    <div className="flex gap-2">
      <div className="relative flex-1 min-w-0">
        <button
          ref={deviceDropdownRef}
          onClick={() => {
            if (!showDeviceDropdown) {
              setShowResourceDropdown(false);
              setDeviceDropdownPos(calcDropdownPosition(deviceDropdownRef));
            }
            setShowDeviceDropdown(!showDeviceDropdown);
          }}
          disabled={isConnecting || isRunning}
          className={clsx(
            'w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg border transition-colors text-sm',
            'bg-bg-tertiary border-border',
            isConnecting || isRunning
              ? 'opacity-60 cursor-not-allowed'
              : 'hover:border-accent cursor-pointer',
          )}
        >
          <span
            className={clsx(
              'truncate',
              isConnected || canConnect() ? 'text-text-primary' : 'text-text-muted',
            )}
          >
            {getSelectedDeviceText()}
          </span>
          <ChevronDown
            className={clsx(
              'w-4 h-4 text-text-muted transition-transform flex-shrink-0',
              showDeviceDropdown && 'rotate-180',
            )}
          />
        </button>

        {/* 下拉菜单 - Portal 到 body 以确保视口坐标不受浮层 transform/backdrop-filter 影响 */}
        {showDeviceDropdown && deviceDropdownPos &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={deviceMenuRef}
              data-connection-dropdown="true"
              className="mxu-overlay-surface fixed z-[145] bg-bg-elevated border border-border-strong rounded-lg shadow-[var(--mp-shadow-popover)] max-h-48 overflow-y-auto"
              style={
                window.innerHeight - deviceDropdownPos.top < 140
                  ? {
                      bottom: window.innerHeight - deviceDropdownPos.top + 38,
                      left: deviceDropdownPos.left,
                      width: deviceDropdownPos.width,
                    }
                  : {
                      top: deviceDropdownPos.top,
                      left: deviceDropdownPos.left,
                      width: deviceDropdownPos.width,
                    }
              }
            >
            {deviceList.length > 0 ? (
              deviceList.map((item) => (
                <button
                  key={item.id}
                  onClick={item.onClick}
                  className={clsx(
                    'w-full flex items-center justify-between px-2.5 py-1.5 text-left transition-colors',
                    'hover:bg-bg-hover',
                    item.selected && !item.isHistorical && 'bg-accent/10',
                    item.isHistorical && 'bg-amber-500/10',
                  )}
                >
                  <div className="min-w-0 flex-1 flex items-center gap-2">
                    {item.isHistorical && (
                      <History className="w-3.5 h-3.5 text-warning flex-shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm text-text-primary truncate">
                        {item.name}
                      </div>
                      <div
                        className={clsx(
                          'text-xs truncate',
                          item.isHistorical ? 'text-warning' : 'text-text-muted',
                        )}
                      >
                        {item.description}
                      </div>
                    </div>
                  </div>
                  {item.selected && !item.isHistorical && (
                    <Check className="w-4 h-4 text-accent flex-shrink-0 ml-2" />
                  )}
                </button>
              ))
            ) : (
              <div className="px-3 py-3 text-center text-text-muted text-xs">
                {isSearching
                  ? t('common.loading')
                  : isConnected
                    ? t('controller.connected')
                    : isDesktopWindowController
                      ? t('controller.noWindows')
                      : t('controller.noDevices')}
              </div>
            )}
            </div>,
            document.body,
          )}
      </div>

      {/* 刷新按钮 - 与加载资源按钮保持一致的尺寸 */}
      <button
        onClick={handleSearch}
        disabled={isSearching || isConnecting || isRunning}
        className={clsx(
          'flex items-center justify-center px-3 py-1.5 rounded-lg border transition-colors',
          'bg-bg-tertiary border-border',
          isSearching || isConnecting || isRunning
            ? 'opacity-50 cursor-not-allowed'
            : 'hover:bg-bg-hover hover:border-accent',
        )}
        data-mp-tooltip={
          isDesktopWindowController
            ? t('controller.refreshWindows')
            : t('controller.refreshDevices')
        }
      >
        {isSearching ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-text-secondary" />
        ) : (
          <RefreshCw className="w-3.5 h-3.5 text-text-secondary" />
        )}
      </button>
    </div>
  );
}
