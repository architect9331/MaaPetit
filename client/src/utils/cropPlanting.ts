/**
 * 《星布谷地》（Petit Planet）农作物种植规划、68 种焕彩果王诱变计算、
 * 肥料桶 N-P-K 隐藏配比计算与今日菜市行情利润引擎。
 *
 * 所有规则与数值核验自客户端官方配置表 ed.obb：
 * - BCropPlantCfg / BCropFruitCfg / BCropGradeCfg / BCropMutantCfg / BCropMutantCheckCfg / BCropMutantTemplateCfg
 * - BFertilizerTypeCfg / BFertilizerNPKCfg / BFertilizerNumScoreCfg / BFertilizerNumScoreMapCfg / BFertilizerTimeCfg
 * - BCropTradingCfg / BCropTradingLimitCfg / BCropTradingNumCfg
 */
import { uiLanguage } from '@/i18n';
import { isVietnameseLanguage, localizedItemName, localizedPackName, resolveHandbookPackLocale } from './handbook';
import {
  EXTRA_COLOR_TAG_LABELS,
  PLANT_NAME_FALLBACKS,
  resolveExtraCropLocale,
} from './cropPlantingLocales';
import {
  MUTANT_COLOR_TAGS,
  type MutantColorTag,
  type MutantColorTagInfo,
} from './cropPlantingData';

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

// ── 1. 焕彩果王诱变权重与保底概率计算 ────────────────────────────────────

export { evaluateRadiantProbabilities, type RadiantEvalEntry, type RadiantEvalResult } from './cropRadiant';
export * from '@/features/crop/fertilizer';
export * from '@/features/crop/market';
