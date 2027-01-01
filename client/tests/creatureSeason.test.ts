import { creatureCollection } from '@/records/creaturePlan';
import { describe, expect, it } from 'vitest';
import {
  creatureById,
  creatures,
  creatureSeasonAt,
  isCreatureAvailableInSeason,
} from '@/catalog/handbookCreatures';
import { createDefaultCreatureFilters, filterCreatures } from '@/records/creaturePlan/creatureFilters';
import { buildPlanFromFilters } from '@/records/creaturePlan/creaturePlanner';

describe('creature browsing by local season', () => {
  it('changes at local midnight in March, June, September and December, including leap years', () => {
    const seasons = ['winter', 'winter', 'spring', 'spring', 'spring', 'summer',
      'summer', 'summer', 'autumn', 'autumn', 'autumn', 'winter'];
    seasons.forEach((season, month) => {
      const start = new Date(2028, month, 1).getTime();
      expect(creatureSeasonAt(start - 1)).toBe(seasons[(month + 11) % 12]);
      expect(creatureSeasonAt(start)).toBe(season);
    });
  });

  it.each([
    ['spring', 282], ['summer', 257], ['autumn', 210], ['winter', 255],
  ] as const)('shows the available catalog for %s', (season, count) => {
    expect(creatures.filter((item) => isCreatureAvailableInSeason(item, season))).toHaveLength(count);
  });

  it('excludes rain in winter even without season tags, and retains snow and year-round entries', () => {
    const available = (id: string) => isCreatureAvailableInSeason(creatureById.get(id)!, 'winter');
    expect(available('41009')).toBe(false); // spring and summer
    expect(available('41058')).toBe(false); // rain with no season tags
    expect(available('44095')).toBe(false); // spring/summer and rain
    expect(available('41298')).toBe(true); // winter and snow
    expect(available('41304')).toBe(true); // any season and weather
    expect(isCreatureAvailableInSeason(creatureById.get('41058')!, 'summer')).toBe(true);
  });

  it('keeps full-catalog scenario defaults and planner targets independent of browsing', () => {
    const defaults = createDefaultCreatureFilters();
    const owned = new Set<string>();
    expect(defaults).toMatchObject({ season: 'any', weather: 'any' });
    expect(filterCreatures(defaults, owned)).toHaveLength(317);
    const targets = ['41009', '41058'];
    const plan = buildPlanFromFilters(defaults, owned, { targetIds: targets });
    expect(plan.totalCount).toBe(317);
    expect(plan.coveredTargetIds).toEqual(targets);
    expect(filterCreatures({ ...defaults, season: 'winter', weather: 'rain' }, owned)
      .some((item) => item.id === '41058')).toBe(true);
  });
});

it('keeps the full set and planning links when a rainy member disappears in December', () => {
  const rainy = creatureById.get('41058')!;
  const owned = new Set([rainy.id]);
  const before = creatureSeasonAt(new Date(2026, 10, 30, 23, 59).getTime());
  const after = creatureSeasonAt(new Date(2026, 11, 1).getTime());
  const autumn = creatureCollection(rainy, owned, true, before);
  const winter = creatureCollection(rainy, owned, true, after);
  expect(autumn.linkedMembers).toContain(rainy);
  expect(winter.linkedMembers).not.toContain(rainy);
  expect(winter.total).toBe(autumn.total);
  expect(winter.collected).toBe(1);
  expect(creatureCollection(rainy, owned, false, null).linkedMembers).toContain(rainy);
});
