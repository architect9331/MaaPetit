import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { createPortal } from 'react-dom';
import { resolveI18nText } from '@/services/contentResolver';
import { Check, CheckCircle, AlertCircle, ChevronDown, Loader2 } from 'lucide-react';
import type { ConnectionPanelModel } from './useConnectionPanel';

export function ResourcePicker({
  allResources,
  currentResourceName,
  isLoadingResource,
  isRunning,
  resourceDirty,
  getResourceCompatibility,
  getResourceDisplayName,
  handleResourceSelect,
  currentResource,
  resourceDropdownRef,
  showResourceDropdown,
  setShowDeviceDropdown,
  setResourceDropdownPos,
  calcDropdownPositionUp,
  setShowResourceDropdown,
  isResourceLoaded,
  resourceDropdownPos,
  resourceMenuRef,
  translations,
}: ConnectionPanelModel['resourcePicker']) {
  const { t } = useTranslation();
  return (
    <div className="relative">
      {/* 资源下拉框 */}
      {(() => {
        const selectedResourceCompatibility = currentResource
          ? getResourceCompatibility(currentResource)
          : { isIncompatible: false, reason: '' };
        const isSelectedIncompatible = selectedResourceCompatibility.isIncompatible;

        const webuiHotSwitchBlocked = resourceDirty;
        const resourceDisabled = Boolean(
          isLoadingResource || isRunning || webuiHotSwitchBlocked,
        );

        return (
          <button
            ref={resourceDropdownRef}
            onClick={() => {
              if (resourceDisabled) return;
              if (!showResourceDropdown) {
                setShowDeviceDropdown(false);
                setResourceDropdownPos(calcDropdownPositionUp(resourceDropdownRef));
              }
              setShowResourceDropdown(!showResourceDropdown);
            }}
            disabled={resourceDisabled}
            className={clsx(
              'w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg border transition-colors text-sm',
              'bg-bg-tertiary',
              isSelectedIncompatible ? 'border-warning/50' : 'border-border',
              resourceDisabled
                ? 'opacity-60 cursor-not-allowed'
                : 'hover:border-accent cursor-pointer',
            )}
            data-mp-tooltip={
              webuiHotSwitchBlocked
                ? t('resource.webuiHotSwitchUnsupported')
                : isSelectedIncompatible
                  ? selectedResourceCompatibility.reason
                  : undefined
            }
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              {isSelectedIncompatible && (
                <AlertCircle className="w-3.5 h-3.5 text-warning flex-shrink-0" />
              )}
              <span
                className={clsx(
                  'truncate',
                  currentResource
                    ? isSelectedIncompatible
                      ? 'text-text-muted'
                      : 'text-text-primary'
                    : 'text-text-muted',
                )}
              >
                {currentResource
                  ? getResourceDisplayName(currentResource)
                  : t('resource.selectResource')}
              </span>
              {isLoadingResource && (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-accent flex-shrink-0" />
              )}
              {!isLoadingResource && isResourceLoaded && !isSelectedIncompatible && (
                <CheckCircle className="w-3.5 h-3.5 text-success flex-shrink-0" />
              )}
            </div>
            <ChevronDown
              className={clsx(
                'w-4 h-4 text-text-muted transition-transform flex-shrink-0',
                showResourceDropdown && 'rotate-180',
              )}
            />
          </button>
        );
      })()}

      {/* 资源下拉菜单 - Portal 到 body 以确保视口坐标不受浮层 transform/backdrop-filter 影响 */}
      {showResourceDropdown && resourceDropdownPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={resourceMenuRef}
            data-connection-dropdown="true"
            className="mxu-overlay-surface fixed z-[145] bg-bg-elevated border border-border-strong rounded-lg shadow-[var(--mp-shadow-popover)] max-h-48 overflow-y-auto"
            style={{
              bottom: window.innerHeight - resourceDropdownPos.top + 4,
              left: resourceDropdownPos.left,
              width: resourceDropdownPos.width,
            }}
          >
          {allResources.map((resource) => {
            const { isIncompatible, reason } = getResourceCompatibility(resource);
            const isSelected = currentResourceName === resource.name;

            return (
              <button
                key={resource.name}
                onClick={() => !isIncompatible && handleResourceSelect(resource)}
                disabled={isIncompatible}
                className={clsx(
                  'w-full flex items-center justify-between px-2.5 py-1.5 text-left transition-colors',
                  isIncompatible
                    ? 'opacity-60 cursor-not-allowed'
                    : 'hover:bg-bg-hover cursor-pointer',
                  isSelected && !isIncompatible && 'bg-accent/10',
                )}
                data-mp-tooltip={isIncompatible ? reason : undefined}
              >
                <div className="min-w-0 flex-1">
                  <div
                    className={clsx(
                      'text-sm truncate flex items-center gap-1.5',
                      isIncompatible ? 'text-text-muted' : 'text-text-primary',
                    )}
                  >
                    {isIncompatible && (
                      <AlertCircle className="w-3.5 h-3.5 text-warning flex-shrink-0" />
                    )}
                    <span className="truncate">{getResourceDisplayName(resource)}</span>
                  </div>
                  {/* 描述或不兼容提示 */}
                  {isIncompatible ? (
                    <div className="text-xs text-warning truncate">{reason}</div>
                  ) : (
                    resource.description && (
                      <div className="text-xs text-text-muted truncate">
                        {resolveI18nText(resource.description, translations)}
                      </div>
                    )
                  )}
                </div>
                {isSelected && !isIncompatible && (
                  <Check className="w-4 h-4 text-accent flex-shrink-0 ml-2" />
                )}
              </button>
            );
          })}
          </div>,
          document.body,
        )}
    </div>
  );
}
