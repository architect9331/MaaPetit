import type { Instance, ProjectInterface } from '@/types/interface';

/**
 * 解析带回退的 interface 国际化文本。
 */
export function lookupInterfaceI18n(
  text: string | undefined,
  lang: string,
  allTranslations: Record<string, Record<string, string>>,
): string {
  if (!text) return '';
  if (!text.startsWith('$')) return text;

  const key = text.slice(1);
  const exact = allTranslations[lang]?.[key];
  if (exact) return exact;

  const fallbackOrder = lang.startsWith('zh') ? ['zh_cn', 'en_us'] : ['en_us', 'zh_cn'];
  for (const fb of fallbackOrder) {
    const val = allTranslations[fb]?.[key];
    if (val) return val;
  }
  return key;
}

/**
 * 若实例标签名与某个预设在任意已加载语言中的名称一致，则同步更新为当前语言名称（不影响用户自定义改名）。
 */
export function syncPresetInstanceNames(
  instances: Instance[],
  pi: ProjectInterface | null,
  allTranslations: Record<string, Record<string, string>>,
  langKey: string,
): Instance[] {
  const presets = pi?.preset;
  if (!presets || presets.length === 0 || instances.length === 0) return instances;

  const langKeys = Object.keys(allTranslations);
  if (langKeys.length === 0) return instances;

  const presetMatchers = presets.map((preset) => {
    const known = new Set<string>([preset.name]);
    if (preset.label) {
      if (!preset.label.startsWith('$')) {
        known.add(preset.label);
      } else {
        for (const k of langKeys) {
          const resolved = lookupInterfaceI18n(preset.label, k, allTranslations);
          if (resolved) known.add(resolved);
        }
      }
    }
    const targetName = lookupInterfaceI18n(preset.label, langKey, allTranslations) || preset.name;
    return { known, targetName };
  });

  let changed = false;
  const next = instances.map((inst) => {
    const matched = presetMatchers.find((m) => m.known.has(inst.name));
    if (matched && matched.targetName && matched.targetName !== inst.name) {
      changed = true;
      return { ...inst, name: matched.targetName };
    }
    return inst;
  });
  return changed ? next : instances;
}
