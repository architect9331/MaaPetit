/** What a player chooses to see of the times, the weather and the seasons, and what is left out: a value cannot be both. For the list and for the planner */
import {
  creatureSeasons,
  creatureTimes,
  creatureWeathers,
  toggleExcludedConditionValue,
  type CreatureConditionDimension,
  type CreatureExclusions,
} from '@/catalog/handbookCreatures';

export interface CreatureConditionState extends CreatureExclusions {
  season: string;
  time: string;
  weather: string;
}

export interface CreatureExcludeState {
  seasons: readonly string[];
  times: readonly string[];
  weathers: readonly string[];
}

export const DEFAULT_CREATURE_CONDITION_STATE: CreatureConditionState = {
  season: 'any',
  time: 'any',
  weather: 'any',
  excludeSeasons: [],
  excludeTimes: [],
  excludeWeathers: [],
};

export const ALL_EXCLUDE_DIMENSIONS: readonly CreatureConditionDimension[] = [
  'season',
  'time',
  'weather',
];

export const BROWSE_EXCLUDE_DIMENSIONS: readonly CreatureConditionDimension[] = [
  'time',
  'weather',
];

export function getCreatureExclusions(
  state: CreatureExclusions,
  dimensions: readonly CreatureConditionDimension[] = ALL_EXCLUDE_DIMENSIONS,
): CreatureExcludeState {
  const enabled = new Set(dimensions);
  return {
    seasons: enabled.has('season') ? (state.excludeSeasons ?? []) : [],
    times: enabled.has('time') ? (state.excludeTimes ?? []) : [],
    weathers: enabled.has('weather') ? (state.excludeWeathers ?? []) : [],
  };
}

export function countCreatureExclusions(exclusions: CreatureExcludeState): number {
  return exclusions.seasons.length + exclusions.times.length + exclusions.weathers.length;
}

export function applyConditionSelection<T extends CreatureConditionState>(
  previous: T,
  dimension: CreatureConditionDimension,
  value: string,
): T {
  if (dimension === 'season') {
    return {
      ...previous,
      season: value,
      excludeSeasons: value !== 'any'
        ? (previous.excludeSeasons ?? []).filter((item) => item !== value)
        : (previous.excludeSeasons ?? []),
    };
  }
  if (dimension === 'time') {
    return {
      ...previous,
      time: value,
      excludeTimes: value === 'current'
        ? []
        : value !== 'any'
          ? (previous.excludeTimes ?? []).filter((item) => item !== value)
          : (previous.excludeTimes ?? []),
    };
  }
  return {
    ...previous,
    weather: value,
    excludeWeathers: value !== 'any'
      ? (previous.excludeWeathers ?? []).filter((item) => item !== value)
      : (previous.excludeWeathers ?? []),
  };
}

export function applyConditionExclusionToggle<T extends CreatureConditionState>(
  previous: T,
  dimension: CreatureConditionDimension,
  value: string,
): T {
  if (dimension === 'season') {
    const excludeSeasons = toggleExcludedConditionValue(previous.excludeSeasons, value, creatureSeasons);
    const season = excludeSeasons.includes(value) && previous.season === value ? 'any' : previous.season;
    return { ...previous, season, excludeSeasons };
  }
  if (dimension === 'time') {
    const excludeTimes = toggleExcludedConditionValue(previous.excludeTimes, value, creatureTimes);
    const time = excludeTimes.includes(value) && (previous.time === value || previous.time === 'current')
      ? 'any'
      : previous.time;
    return { ...previous, time, excludeTimes };
  }
  const excludeWeathers = toggleExcludedConditionValue(previous.excludeWeathers, value, creatureWeathers);
  const weather = excludeWeathers.includes(value) && previous.weather === value ? 'any' : previous.weather;
  return { ...previous, weather, excludeWeathers };
}

export function clearConditionExclusions<T extends CreatureConditionState>(previous: T): T {
  return {
    ...previous,
    excludeSeasons: [],
    excludeTimes: [],
    excludeWeathers: [],
  };
}
