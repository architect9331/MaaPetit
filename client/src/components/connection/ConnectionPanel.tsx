import { DisclosureChevron } from '@/components/ui/Disclosure';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { AlertCircle, Settings2 } from 'lucide-react';
import { MacOSPermissionNotice } from './MacOSPermissionNotice';
import { useConnectionPanel } from './useConnectionPanel';
import { ControllerPicker } from './ControllerPicker';
import { UinputFields } from './UinputFields';
import { PlayCoverForm } from './PlayCoverForm';
import { DesktopWindowForm } from './DesktopWindowForm';
import { AdvancedSettings } from './AdvancedSettings';
import { DevicePicker } from './DevicePicker';
import { ResourcePicker } from './ResourcePicker';
import { StatusIndicator } from './StatusIndicator';

export interface ConnectionPanelProps {
  /** Optional portal target so connection auto-reconnect stays mounted when popover closes. */
  portalTarget?: HTMLElement | null;
  /** When true and portalTarget is null, renders nothing while keeping lifecycle hooks alive. */
  headless?: boolean;
  /** Force body expanded (used inside desktop connection popover). */
  forceExpanded?: boolean;
  /** Override root id to avoid duplicate `#connection-panel` when trigger holds the anchor id. */
  panelId?: string | null;
}

export function ConnectionPanel({
  portalTarget,
  headless = false,
  forceExpanded = false,
  panelId = 'connection-panel',
}: ConnectionPanelProps = {}) {
  const { t } = useTranslation();
  const {
    visible,
    controllerType,
    isRunning,
    isConnecting,
    handleSearch,
    connectionPanelExpanded,
    setConnectionPanelExpanded,
    isUinputInput,
    isDesktopWindowController,
    needsDeviceSearch,
    deviceError,
    resourceError,
    controllerPicker,
    uinputFields,
    playCoverForm,
    desktopWindowForm,
    advancedSettings,
    devicePicker,
    resourcePicker,
    statusIndicator,
  } = useConnectionPanel(headless, portalTarget);
  if (!visible) return null;

  const isExpanded = forceExpanded || connectionPanelExpanded;

  const panelContent = (
    <div
      id={panelId ?? undefined}
      className={clsx(
        'bg-bg-elevated rounded-lg overflow-hidden',
        !forceExpanded && 'ring-1 ring-inset ring-border',
      )}
    >
      {/* 标题栏（可点击折叠） */}
      {!forceExpanded && (
        <button
          onClick={() => setConnectionPanelExpanded(!connectionPanelExpanded)}
          className={clsx(
            'w-full flex items-center justify-between px-3 py-2 hover:bg-bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50 outline-none',
            isExpanded ? 'rounded-t-lg' : 'rounded-lg',
          )}
          style={{
            transition: `background-color 150ms, border-radius 0s${isExpanded ? '' : ' 150ms'}`,
          }}
        >
          <div className="flex items-center gap-2">
            <Settings2 className="w-4 h-4 text-text-secondary" />
            <span className="text-sm font-medium text-text-primary">{t('connection.title')}</span>
          </div>
          <div className="flex items-center gap-2">
            <StatusIndicator {...statusIndicator} />
            <DisclosureChevron expanded={isExpanded} />
          </div>
        </button>
      )}

      {controllerType === 'MacOS' && (
        <MacOSPermissionNotice disabled={isRunning || isConnecting} onReady={handleSearch} />
      )}

      {/* 可折叠内容 - 使用 grid 动画实现平滑展开/折叠 */}
      <div
        className="grid transition-[grid-template-rows] duration-150 ease-out"
        style={{ gridTemplateRows: isExpanded ? '1fr' : '0fr' }}
      >
        <div className="overflow-hidden min-h-0">
          {/* 分隔线放在 overflow-hidden 内部，避免展开瞬间闪烁 */}
          {!forceExpanded && <div className="border-t border-border" />}
          <div className="p-3 space-y-3">
            <ControllerPicker {...controllerPicker} />
            {isUinputInput && <UinputFields {...uinputFields} />}
            {controllerType === 'PlayCover' && <PlayCoverForm {...playCoverForm} />}

            {forceExpanded && isDesktopWindowController ? (
              <DesktopWindowForm {...desktopWindowForm}>
                <AdvancedSettings {...advancedSettings} />
              </DesktopWindowForm>
            ) : (
              <>
                {needsDeviceSearch && <DevicePicker {...devicePicker} />}
                {deviceError && (
                  <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-error/10 text-error text-xs">
                    <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>{deviceError}</span>
                  </div>
                )}

                {/* 分隔线 */}
                <div className="border-t border-border" />
                <ResourcePicker {...resourcePicker} />
              </>
            )}

            {/* 资源错误提示 */}
            {resourceError && (
              <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-error/10 text-error text-xs">
                <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                <span>{resourceError}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return portalTarget ? createPortal(panelContent, portalTarget) : panelContent;
}
