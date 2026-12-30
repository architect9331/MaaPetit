import type { Creature } from './handbookCreatures';
import type { TFunction } from 'i18next';
import type { Group } from './isletTargets';

export interface PoolWeight {
  pool: number;
  value: number;
  total: number;
}

export interface TierReference {
  counts: Record<Group, number | null>;
  flowers: { id: number; count: number | null }[];
  flowerTotal: number | null;
  weights?: Record<string, Record<'day' | 'night', PoolWeight | null>>;
}

// 供维护者接入已核准的星海记录，以 islet.id 为键，数组下标对应原始档位。
// 固定岛仅一条，第四档单列。未记录的数量用 null，勿以图鉴候选数或相邻档位填补。
// flowers.id 为花朵物品号，weights 仅存有依据的昼夜池权重。整岛缺数据时省略该键。
export const tierReferences: Readonly<Record<string, TierReference[]>> = {};

export function shortRegion(name: string) {
  return name.match(/^([\u3400-\u9fff]+?)季/)?.[1] ?? name.replace(/\s*(?:Zone )?[A-Z]\d+[区區]?$/, '');
}

export function tierNames(t: TFunction, length?: number) {
  return length === 1 ? [t('handbook.plan.fixed')] : [
    ...t('handbook.plan.tiers').split('/').map((label) => label.trim()), t('handbook.plan.fourth'),
  ];
}

export function tierSeries(values: readonly (number | null)[]) {
  return values.map((value) => value ?? '?').join('/');
}

export const periods = ['day', 'night'] as const;
const formatter = new Intl.NumberFormat('en', { minimumSignificantDigits: 2, maximumSignificantDigits: 2 });

export function encounterValue(weight: PoolWeight | null | undefined) {
  if (!weight || !Number.isFinite(weight.value) || !Number.isFinite(weight.total)
    || weight.total <= 0 || weight.value < 0 || weight.value > weight.total) return null;
  return weight.value / weight.total;
}

export function formatEncounter(value: number | null) {
  if (value === null) return '?';
  return value === 0 ? '0%' : formatter.format(value * 100) + '%';
}

export function comparePeriods(tier: TierReference, animal: Creature) {
  const weights = tier.weights?.[animal.id];
  const day = encounterValue(weights?.day);
  const night = encounterValue(weights?.night);
  const labels = { day: formatEncounter(day), night: formatEncounter(night) };
  const preferred = day === null || night === null || labels.day === labels.night
    ? null : day > night ? 'day' : 'night';
  return { labels, preferred, weights };
}
