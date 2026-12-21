import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/stores/appStore';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { ChevronRight } from 'lucide-react';
import type { ConnectionPanelModel } from './useConnectionPanel';

export function AdvancedSettings({
  allResources,
  currentResourceName,
  isLoadingResource,
  isRunning,
  resourceDirty,
  getResourceCompatibility,
  getResourceDisplayName,
  handleResourceSelect,
}: ConnectionPanelModel['advancedSettings']) {
  const { t } = useTranslation();
  return (
    <>
      {(allResources.length > 1 || (allResources.length === 1 && currentResourceName !== allResources[0].name)) && (
        <div className="pt-3 border-t border-border flex items-center justify-between gap-3">
          <span className="text-body font-medium text-text-secondary shrink-0">
            {t('resource.title', '资源包')}
          </span>
          <SelectDropdown
            ownerId="connect-popover"
            value={currentResourceName || ''}
            ariaLabel={t('resource.selectResource')}
            disabled={
              isLoadingResource ||
              isRunning ||
              resourceDirty ||
              false
            }
            title={
              resourceDirty
                ? t('resource.webuiHotSwitchUnsupported')
                : undefined
            }
            className="flex-1 min-w-0"
            triggerClassName="!h-8 text-body"
            minMenuWidth={200}
            options={allResources.map((resource) => {
              const { isIncompatible, reason } = getResourceCompatibility(resource);
              return {
                value: resource.name,
                label: getResourceDisplayName(resource),
                disabled: isIncompatible,
                disabledReason: isIncompatible
                  ? reason || t('resource.incompatibleController')
                  : undefined,
              };
            })}
            onChange={(nextName) => {
              const found = allResources.find((r) => r.name === nextName);
              if (found) void handleResourceSelect(found);
            }}
          />
        </div>
      )}

      <div className="pt-2.5 border-t border-border">
        <button
          type="button"
          onClick={() => {
            const store = useAppStore.getState();
            store.setSettingsTargetSection('game-engine');
            store.setCurrentPage('settings');
          }}
          className="w-full flex items-center justify-between text-body font-medium text-accent hover:text-accent-hover transition-colors py-0.5"
        >
          <span>{t('controller.goToGeneralSettings')}</span>
          <ChevronRight className="w-4 h-4 shrink-0" />
        </button>
      </div>
    </>
  );
}
