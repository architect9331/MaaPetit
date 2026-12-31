import type { TFunction } from 'i18next';
import type { Creature } from '@/catalog/handbookCreatures';
import { qualityClass } from './qualityClass';

export function creatureCardInfo(item: Creature, language: string, t: TFunction) {
  const label = (key: string) => t(`handbook.labels.${key}`, { defaultValue: key });
  const rankText = label(item.rank === 3 ? 'gold' : item.rank === 2 ? 'purple' : 'common');
  const area = item.where === 'hexia' || item.where === 'tafa' ? item.where
    : item.where.startsWith('starsea') ? 'starsea' : 'home';
  // 两颗星球都有的不写在哪颗，只写栖息地
  const locText = [
    ...(area === 'home' && item.habitat ? [] : [t(`handbook.whereShort.${area}`)]),
    ...(item.habitat ? [label(item.habitat)] : []),
  ].join(' · ');
  const seasonPart = item.seasons.length === 0 || item.seasons.length >= 4
    ? label('yearRound')
    : item.seasons.map(label).join(language.toLowerCase().startsWith('zh') ? '' : '/');
  // Weather and time can both be required (e.g. daytime snow for the palm anemone).
  const restrictions = [item.time, item.weather].filter((value) => value !== 'all');
  const timePart = restrictions.length ? restrictions.map(label).join(' · ') : label('allDay');
  const isSeasonRestricted = item.seasons.length === 1;
  const isTimeRestricted = restrictions.length > 0;
  return { rankText, locText, seasonPart, timePart, isSeasonRestricted, isTimeRestricted };
}

/** 生物资料的品质只有三档：1 普通、2 紫、3 金 */
export const creatureQualityClass = (rank: number) => qualityClass(rank === 3 ? 4 : rank === 2 ? 3 : 1);
