import { DisclosureChevron } from '@/components/ui/Disclosure';
import { useState, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { SlidersHorizontal } from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import { isControllerAllowed, isResourceAllowed } from '@/stores/helpers';
import { useShallow } from 'zustand/react/shallow';
import { OptionEditor, SwitchGrid, switchHasNestedOptions } from '@/components/OptionEditor';
import { isOptionModifiedFromDefault, splitPrimaryAndAdvancedOptions } from '@/utils/optionHelpers';
import { findMxuOptionByKey } from '@/types/specialTasks';
import { getInterfaceLangKey } from '@/i18n';

/** 选项分组项类型 */
type OptionGroup =
  | { type: 'single'; optionKey: string }
  | { type: 'switchGrid'; optionKeys: string[] };

/** 检查选项是否与当前控制器不兼容（未选择时不标记） */
function isOptionControllerIncompatible(
  optionDef: import('@/types/interface').OptionDefinition | null | undefined,
  currentControllerName: string | undefined,
): boolean {
  return !isControllerAllowed(optionDef, currentControllerName, 'allow');
}

/** v2.3.0: 检查选项是否与当前资源不兼容（未选择时不标记） */
function isOptionResourceIncompatible(
  optionDef: import('@/types/interface').OptionDefinition | null | undefined,
  currentResourceName: string | undefined,
): boolean {
  return !isResourceAllowed(optionDef, currentResourceName, 'allow');
}

/** 选项列表渲染器：自动将连续的无子选项 switch 分组为网格 */
export function OptionListRenderer({
  instanceId,
  taskId,
  optionKeys,
  optionValues,
  disabled,
  currentControllerName,
  currentResourceName,
}: {
  instanceId: string;
  taskId: string;
  optionKeys: string[];
  optionValues: Record<string, import('@/types/interface').OptionValue>;
  disabled: boolean;
  currentControllerName: string | undefined;
  currentResourceName: string | undefined;
}) {
  // interfaceTranslations 仅用于订阅：resolveI18nText 读取它，翻译加载后需要重新渲染
  const { projectInterface, resolveI18nText, language } = useAppStore(
    useShallow((state) => ({
      projectInterface: state.projectInterface,
      resolveI18nText: state.resolveI18nText,
      language: state.language,
      interfaceTranslations: state.interfaceTranslations,
    })),
  );
  const { t } = useTranslation();
  const langKey = getInterfaceLangKey(language);

  const [advancedExpanded, setAdvancedExpanded] = useState(false);

  // 获取选项定义（支持 MXU 特殊任务）
  const getOptionDef = useCallback(
    (optionKey: string) => {
      const isMxuOption = optionKey.startsWith('__MXU_');
      return isMxuOption ? findMxuOptionByKey(optionKey) : projectInterface?.option?.[optionKey];
    },
    [projectInterface?.option],
  );

  // 按 advanced 标记拆分常用项与高级项
  const { primaryKeys, advancedKeys } = useMemo(
    () => splitPrimaryAndAdvancedOptions(optionKeys, getOptionDef),
    [optionKeys, getOptionDef],
  );

  // 将选项分组：连续 5 个以上无子选项的 switch 合并为网格
  const buildGroups = useCallback(
    (keys: string[]): OptionGroup[] => {
      const result: OptionGroup[] = [];
      let currentSwitchGroup: string[] = [];

      const flushSwitchGroup = () => {
        if (currentSwitchGroup.length > 4) {
          result.push({ type: 'switchGrid', optionKeys: [...currentSwitchGroup] });
        } else {
          for (const key of currentSwitchGroup) {
            result.push({ type: 'single', optionKey: key });
          }
        }
        currentSwitchGroup = [];
      };

      for (const optionKey of keys) {
        const optionDef = getOptionDef(optionKey);
        const isSimpleSwitch = optionDef?.type === 'switch' && !switchHasNestedOptions(optionDef);

        if (isSimpleSwitch) {
          currentSwitchGroup.push(optionKey);
        } else {
          flushSwitchGroup();
          result.push({ type: 'single', optionKey });
        }
      }

      flushSwitchGroup();
      return result;
    },
    [getOptionDef],
  );

  const primaryGroups = useMemo(() => buildGroups(primaryKeys), [buildGroups, primaryKeys]);
  const advancedGroups = useMemo(() => buildGroups(advancedKeys), [buildGroups, advancedKeys]);

  const advancedModifiedCount = useMemo(
    () =>
      advancedKeys.reduce(
        (count, key) =>
          count + (isOptionModifiedFromDefault(getOptionDef(key), optionValues[key]) ? 1 : 0),
        0,
      ),
    [advancedKeys, getOptionDef, optionValues],
  );

  // 构建 SwitchGrid 的数据
  const buildSwitchGridItems = (keys: string[]) => {
    return keys.map((optionKey) => {
      const optionDef = getOptionDef(optionKey);
      const value = optionValues[optionKey];
      const isChecked = value?.type === 'switch' ? value.value : false;
      const isMxuOption = optionKey.startsWith('__MXU_');

      // 对于 MXU 内置选项，使用 t() 翻译；否则使用 resolveI18nText
      const label = isMxuOption
        ? t(optionDef?.label || optionKey)
        : resolveI18nText(optionDef?.label, langKey) || optionKey;
      const description = isMxuOption
        ? optionDef?.description
          ? t(optionDef.description)
          : undefined
        : resolveI18nText(optionDef?.description, langKey);

      const controllerIncompatible = isOptionControllerIncompatible(
        optionDef,
        currentControllerName,
      );
      const resourceIncompatible = isOptionResourceIncompatible(optionDef, currentResourceName);

      return {
        optionKey,
        label,
        description,
        isChecked,
        controllerIncompatible: controllerIncompatible || resourceIncompatible,
      };
    });
  };

  const renderGroupList = (groupList: OptionGroup[], keyPrefix: string) =>
    groupList.map((group, index) => {
      if (group.type === 'switchGrid') {
        return (
          <SwitchGrid
            key={`${keyPrefix}-grid-${index}`}
            instanceId={instanceId}
            taskId={taskId}
            items={buildSwitchGridItems(group.optionKeys)}
            disabled={disabled}
          />
        );
      }
      const optionDef = getOptionDef(group.optionKey);
      const optionControllerIncompatible = isOptionControllerIncompatible(
        optionDef,
        currentControllerName,
      );
      const optionResourceIncompatible = isOptionResourceIncompatible(
        optionDef,
        currentResourceName,
      );
      const optionIncompatible = optionControllerIncompatible || optionResourceIncompatible;
      const parentIncompatibilityReason = optionControllerIncompatible
        ? 'controller'
        : optionResourceIncompatible
          ? 'resource'
          : undefined;
      const customStopOverrideKey =
        group.optionKey === 'CoastalFishing_MaxCatches'
          ? 'CoastalFishing_CustomStop'
          : group.optionKey === 'InlandLakeFishing_MaxCatches'
            ? 'InlandLakeFishing_CustomStop'
            : null;
      const customStopVal = customStopOverrideKey ? optionValues[customStopOverrideKey] : undefined;
      const isOverriddenByCustomStop =
        customStopVal?.type === 'switch' && customStopVal.value === true;
      const inactiveHint = isOverriddenByCustomStop
        ? {
            label: t('optionEditor.overriddenByCustomStopLabel'),
            description: t('optionEditor.overriddenByCustomStopDesc'),
          }
        : undefined;
      return (
        <OptionEditor
          key={group.optionKey}
          instanceId={instanceId}
          taskId={taskId}
          optionKey={group.optionKey}
          value={optionValues[group.optionKey]}
          disabled={disabled || optionIncompatible}
          controllerIncompatible={optionIncompatible}
          parentIncompatibilityReason={parentIncompatibilityReason}
          inactiveHint={inactiveHint}
        />
      );
    });

  return (
    <div className="max-md:divide-y max-md:divide-border [&>*]:py-3 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
      {renderGroupList(primaryGroups, 'primary')}
      {advancedKeys.length > 0 && (
        <div className="pt-3">
          <button
            type="button"
            onClick={() => setAdvancedExpanded((prev) => !prev)}
            aria-expanded={advancedExpanded}
            className="w-full flex items-center justify-between gap-2 py-1.5 text-text-secondary hover:text-text-primary transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-1.5 text-body font-medium">
              <SlidersHorizontal className="w-3.5 h-3.5 text-text-muted" />
              <span>{t('optionEditor.advancedOptions')}</span>
              {advancedModifiedCount > 0 && (
                <span className="ml-1 text-caption font-medium text-accent">
                  {t('optionEditor.advancedModifiedCount', { count: advancedModifiedCount })}
                </span>
              )}
            </span>
            <DisclosureChevron expanded={advancedExpanded} />
          </button>
          {advancedExpanded && (
            <div className="mt-3 max-md:divide-y max-md:divide-border [&>*]:py-3 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
              {renderGroupList(advancedGroups, 'advanced')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
