import type { OptionDefinition, OptionValue, PresetOptionValue } from '@/types/interface';
import { migrateRecoverySteps } from './movementSteps';
import { findSwitchCase } from './optionHelpers';

/** 创建默认选项值 */
export const createDefaultOptionValue = (optionDef: OptionDefinition): OptionValue => {
  if (optionDef.type === 'input') {
    const values: Record<string, string> = {};
    optionDef.inputs.forEach((input) => {
      values[input.name] = input.default || '';
    });
    return { type: 'input', values };
  }

  if (optionDef.type === 'hotkey') {
    const values: Record<string, string> = {};
    optionDef.hotkeys.forEach((input) => {
      values[input.name] = input.default || '';
    });
    return { type: 'hotkey', values };
  }

  if (optionDef.type === 'switch') {
    const defaultCase = optionDef.default_case || optionDef.cases[0]?.name || 'Yes';
    const isYes = ['Yes', 'yes', 'Y', 'y'].includes(defaultCase);
    return { type: 'switch', value: isYes };
  }

  if (optionDef.type === 'checkbox') {
    const defaultCases = optionDef.default_case || [];
    return { type: 'checkbox', caseNames: [...defaultCases] };
  }

  // select type (default)
  const defaultCase = optionDef.default_case || optionDef.cases[0]?.name || '';
  return { type: 'select', caseName: defaultCase };
};

export type OptionValueSanitizeLogger = (message: string) => void;

/**
 * 校验保存的选项值是否仍符合当前 Project Interface 定义。
 * 返回 null 表示应丢弃保存值并回退到当前默认值。
 */
export const sanitizeOptionValue = (
  optionKey: string,
  value: OptionValue,
  allOptions: Record<string, OptionDefinition>,
  warn?: OptionValueSanitizeLogger,
): OptionValue | null => {
  const optionDef = allOptions[optionKey];
  if (!optionDef) {
    warn?.(`选项 "${optionKey}" 已不存在，已丢弃保存值`);
    return null;
  }

  const expectedType = optionDef.type || 'select';
  if (value.type !== expectedType) {
    warn?.(
      `选项 "${optionKey}" 的类型已从 "${value.type}" 变更为 "${expectedType}"，已重置为默认值`,
    );
    return null;
  }

  if ((!optionDef.type || optionDef.type === 'select') && value.type === 'select') {
    const caseExists = optionDef.cases.some((caseDef) => caseDef.name === value.caseName);
    if (!caseExists) {
      warn?.(`选项 "${optionKey}" 的 case "${value.caseName}" 已不存在，已重置为默认值`);
      return null;
    }
    return value;
  }

  if (optionDef.type === 'checkbox' && value.type === 'checkbox') {
    const validNames = new Set(optionDef.cases.map((caseDef) => caseDef.name));
    const caseNames = value.caseNames.filter((caseName) => validNames.has(caseName));
    if (caseNames.length !== value.caseNames.length) {
      const removedNames = value.caseNames.filter((caseName) => !validNames.has(caseName));
      warn?.(`选项 "${optionKey}" 包含已不存在的 case "${removedNames.join(', ')}"，已过滤`);
    }
    if (value.caseNames.length > 0 && caseNames.length === 0) {
      warn?.(`选项 "${optionKey}" 保存的 case 已全部失效，已重置为默认值`);
      return null;
    }
    return { type: 'checkbox', caseNames };
  }

  if (optionDef.type === 'input' && value.type === 'input') {
    const validNames = new Set(optionDef.inputs.map((input) => input.name));
    const values: Record<string, string> = {};
    for (const [name, val] of Object.entries(value.values)) {
      if (validNames.has(name)) values[name] = val;
    }
    const encryptedValues: Record<string, string> = {};
    if (value.encryptedValues) {
      for (const [name, val] of Object.entries(value.encryptedValues)) {
        if (validNames.has(name)) encryptedValues[name] = val;
      }
    }
    return {
      type: 'input',
      values,
      ...(Object.keys(encryptedValues).length > 0 ? { encryptedValues } : {}),
    };
  }

  return value;
};

export const sanitizeOptionValues = (
  optionValues: Record<string, OptionValue>,
  allOptions: Record<string, OptionDefinition>,
  warn?: OptionValueSanitizeLogger,
): Record<string, OptionValue> => {
  const cleaned: Record<string, OptionValue> = {};
  const movements = allOptions.AutoRecovery_Movements;
  const values = movements?.type === 'input'
    ? migrateRecoverySteps(optionValues, movements.inputs[0]?.default ?? '')
    : optionValues;
  for (const [optionKey, value] of Object.entries(values)) {
    const sanitized = sanitizeOptionValue(optionKey, value, allOptions, warn);
    if (sanitized) {
      cleaned[optionKey] = sanitized;
    }
  }
  return cleaned;
};

/**
 * 递归初始化所有选项（包括嵌套选项）的默认值
 * @param optionKeys 顶层选项键列表
 * @param allOptions 所有选项定义
 * @param result 可传入已清理的保存值，原地补全当前激活的选项
 */
export const initializeAllOptionValues = (
  optionKeys: string[],
  allOptions: Record<string, OptionDefinition>,
  result: Record<string, OptionValue> = {},
  visited = new Set<string>(),
): Record<string, OptionValue> => {
  for (const optKey of optionKeys) {
    const optDef = allOptions[optKey];
    if (!optDef) continue;

    // 已保存的父级仍需展开；单独记录访问过的键，避免循环引用。
    if (visited.has(optKey)) continue;
    visited.add(optKey);
    const currentValue = (result[optKey] ??= createDefaultOptionValue(optDef));

    // 按保存的选项分支补齐缺失值，保留用户已设置的开关和输入。
    if (optDef.type === 'switch' || optDef.type === 'select' || !optDef.type) {
      let selectedCase;

      if (optDef.type === 'switch' && 'cases' in optDef) {
        const isChecked = currentValue.type === 'switch' && currentValue.value;
        selectedCase = findSwitchCase(optDef.cases, isChecked);
      } else if ('cases' in optDef) {
        const caseName =
          currentValue.type === 'select' ? currentValue.caseName : optDef.cases?.[0]?.name;
        selectedCase = optDef.cases?.find((c) => c.name === caseName);
      }

      // 递归初始化嵌套选项
      if (selectedCase?.option && selectedCase.option.length > 0) {
        initializeAllOptionValues(selectedCase.option, allOptions, result, visited);
      }
    }
  }

  return result;
};

/**
 * 当选项值改变时，为其激活的 case 初始化尚未存在的嵌套子选项默认值。
 */
export const initializeNestedOptionsForChange = (
  optionKey: string,
  value: OptionValue,
  allOptions: Record<string, OptionDefinition> | undefined,
  targetValues: Record<string, OptionValue>,
): void => {
  if (!allOptions) return;
  const optDef = allOptions[optionKey];
  if (
    !optDef ||
    (optDef.type !== 'switch' && optDef.type !== 'select' && optDef.type !== undefined) ||
    !('cases' in optDef)
  ) {
    return;
  }

  const selectedCase =
    optDef.type === 'switch'
      ? findSwitchCase(optDef.cases, value.type === 'switch' && value.value)
      : optDef.cases?.find(
          (c) => c.name === (value.type === 'select' ? value.caseName : optDef.cases?.[0]?.name),
        );

  if (!selectedCase?.option || selectedCase.option.length === 0) return;

  // 原地补全缺失的嵌套子选项（含已有子项下缺失的孙级选项），并保留已有值；
  // 预置当前 optionKey 到 visited，防止循环引用回跳到父级。
  initializeAllOptionValues(selectedCase.option, allOptions, targetValues, new Set([optionKey]));
};

/**
 * v2.3.0: 将预设的选项值转换为运行时 OptionValue
 */
export const convertPresetOptionValue = (
  optionKey: string,
  presetValue: PresetOptionValue,
  allOptions: Record<string, OptionDefinition>,
): OptionValue | null => {
  const optDef = allOptions[optionKey];
  if (!optDef) return null;

  if (optDef.type === 'switch' && typeof presetValue === 'string') {
    const isYes = ['Yes', 'yes', 'Y', 'y'].includes(presetValue);
    return { type: 'switch', value: isYes };
  }

  if (optDef.type === 'checkbox' && Array.isArray(presetValue)) {
    const validNames = new Set((optDef.cases || []).map((c) => c.name));
    const caseNames = (presetValue as string[]).filter((name) => validNames.has(name));
    return { type: 'checkbox', caseNames };
  }

  if (optDef.type === 'input' && typeof presetValue === 'object' && !Array.isArray(presetValue)) {
    return { type: 'input', values: presetValue as Record<string, string> };
  }

  if (optDef.type === 'hotkey' && typeof presetValue === 'object' && !Array.isArray(presetValue)) {
    return { type: 'hotkey', values: presetValue as Record<string, string> };
  }

  if ((!optDef.type || optDef.type === 'select') && typeof presetValue === 'string') {
    return { type: 'select', caseName: presetValue };
  }

  return null;
};
