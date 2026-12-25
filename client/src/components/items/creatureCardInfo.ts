import type { TFunction } from 'i18next';
import type { Creature } from '@/catalog/handbookCreatures';

export function creatureCardInfo(item: Creature, language: string, t: TFunction) {
  const label = (key: string) => t(`handbook.labels.${key}`, { defaultValue: key });
  const rankText = label(item.rank === 3 ? 'gold' : item.rank === 2 ? 'purple' : 'common');
  const area = item.where === 'hexia' || item.where === 'tafa' ? item.where
    : item.where.startsWith('starsea') ? 'starsea' : 'home';
  const whereText = t(`handbook.whereShort.${area}`);
  const locText = item.habitat ? `${whereText} · ${label(item.habitat)}` : whereText;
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

export function creatureThumbClass(rank: number) {
  if (rank === 3) {
    return 'mp-chip-gold';
  }
  if (rank === 2) {
    return 'mp-chip-purple';
  }
  return 'mp-chip-blue';
}

export function creatureRankTagClass(rank: number) {
  if (rank === 3) {
    return 'mp-chip-gold font-semibold';
  }
  if (rank === 2) {
    return 'mp-chip-purple font-semibold';
  }
  return 'mp-chip-blue font-semibold';
}
