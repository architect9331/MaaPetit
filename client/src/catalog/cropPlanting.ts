/**
 * 《星布谷地》（Petit Planet）农作物：有哪些作物和果王（`cropPlantingData.ts`），它们和颜色标签在各种语言里叫什么，周围的颜色让果王焕彩的
 * 机会有多大（`cropRadiant.ts`）。肥料怎么配见 `fertilizer.ts`，菜市卖多少见 `cropMarket.ts`。
 *
 * 规则与数值核验自客户端官方配置表 ed.obb：
 * BCropPlantCfg / BCropFruitCfg / BCropGradeCfg / BCropMutantCfg / BCropMutantCheckCfg / BCropMutantTemplateCfg
 */
import { uiLanguage } from '@/i18n';
import { MUTANT_COLOR_TAGS, type MutantColorTag, type MutantColorTagInfo } from './cropPlantingData';
import { PLANT_NAME_FALLBACKS, resolveExtraCropLocale, EXTRA_COLOR_TAG_LABELS } from './cropPlantingLocales';
import {
  isVietnameseLanguage, resolveHandbookPackLocale, localizedPackName, localizedItemName,
} from './gameNames';

export * from './cropPlantingData';

function isZhLocale(): boolean {
  const lang = uiLanguage();
  return lang.toLowerCase().startsWith('zh');
}

function isViLocale(): boolean {
  return isVietnameseLanguage(uiLanguage());
}

export function localizeCropPlantName(zhName: string, language = uiLanguage()): string {
  const packLocale = resolveHandbookPackLocale(language);
  if (!packLocale) return zhName;
  const official = localizedPackName(zhName, language);
  if (official) return official;
  const fallback = PLANT_NAME_FALLBACKS[packLocale][zhName];
  if (fallback) return fallback;
  return localizedItemName(zhName, undefined, language);
}

export function getColorTagDisplay(tag: MutantColorTag): string {
  const info = MUTANT_COLOR_TAGS.find((item) => item.tag === tag);
  if (!info) return tag;
  const lang = uiLanguage();
  const extra = resolveExtraCropLocale(lang);
  if (extra) return EXTRA_COLOR_TAG_LABELS[extra][tag] ?? info.enLabel;
  if (isViLocale()) return info.viLabel;
  return isZhLocale() ? info.tag : info.enLabel;
}

export function getColorTagInfo(tag: MutantColorTag): MutantColorTagInfo {
  return MUTANT_COLOR_TAGS.find((t) => t.tag === tag) ?? MUTANT_COLOR_TAGS[0];
}


export { evaluateRadiantProbabilities, type RadiantEvalEntry, type RadiantEvalResult } from './cropRadiant';
