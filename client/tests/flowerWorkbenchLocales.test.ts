import { describe, expect, it } from 'vitest';
import enUS from '../src/i18n/locales/en-US';
import jaJP from '../src/i18n/locales/ja-JP';
import koKR from '../src/i18n/locales/ko-KR';
import viVN from '../src/i18n/locales/vi-VN';
import zhCN from '../src/i18n/locales/zh-CN';
import zhTW from '../src/i18n/locales/zh-TW';

const locales = [zhCN, enUS, zhTW, jaJP, koKR];

describe('flower workbench locale coverage', () => {
  it('translates deep optimization controls, limits and proof status in core locales', () => {
    const keys = Object.keys(zhCN.flowerWorkbench.deep) as Array<keyof typeof zhCN.flowerWorkbench.deep>;
    for (const locale of locales) {
      const messages = locale.flowerWorkbench.deep;
      expect(Object.keys(messages).sort()).toEqual([...keys].sort());
      expect(messages.noReplacement).not.toEqual(messages.noReplacementYet);
      expect(messages.noReplacement).not.toEqual(messages.infeasible);
      expect(messages.noReplacementYet).not.toEqual(messages.unmet);
      expect(messages.caps.match(/{{\w+}}/g)?.sort()).toEqual(['{{blocked}}', '{{byproducts}}', '{{isolated}}']);
      for (const key of keys) {
        expect(messages[key].trim()).not.toBe('');
        if (locale !== enUS) expect(messages[key]).not.toBe(enUS.flowerWorkbench.deep[key]);
      }
    }
    const viDeep = viVN.flowerWorkbench.deep as Partial<typeof zhCN.flowerWorkbench.deep> | undefined;
    if (viDeep) {
      for (const value of Object.values(viDeep)) expect(value.trim()).not.toBe('');
      if (viDeep.caps) {
        expect(viDeep.caps.match(/{{\w+}}/g)?.sort()).toEqual(['{{blocked}}', '{{byproducts}}', '{{isolated}}']);
      }
    }
  });

  it('translates observation history, planning and sharing without English fallback', () => {
    const keys = [
      'interference', 'dry', 'forecast', 'delete_observation', 'delete', 'goal', 'days', 'area',
      'cells', 'insufficient_space', 'fits', 'enter_a_positive_goal_days_and_yield',
      'seasonal_winter_adonis_check_winter_seed_availability', 'export_layout', 'layout_json',
      'load_manual_layout', 'invalid_plan_manual_layouts_require_3_32_rows_and_columns',
      'sources_disagree_on_parent_compatibility',
    ] as const;
    for (const key of keys) {
      for (const locale of [zhCN, zhTW, jaJP, koKR]) {
        expect(locale.flowerWorkbench.copy[key]).not.toEqual(enUS.flowerWorkbench.copy[key]);
      }
    }
  });

  it('keeps all copy strings present in each supported locale', () => {
    const referenceKeys = Object.keys(zhCN.flowerWorkbench.copy).sort();

    for (const locale of locales) {
      const copy = locale.flowerWorkbench.copy;
      expect(Object.keys(copy).sort()).toEqual(referenceKeys);
      for (const value of Object.values(copy)) expect(value.trim()).not.toBe('');
    }
  });
});
