import { expect, it } from 'vitest';
import { creatureById } from '@/catalog/handbookCreatures';
import { comparePeriods, encounterValue, formatEncounter, type TierReference } from '@/catalog/isletResources';
import { splitTargets } from '@/records/isletFilters';

const fish = creatureById.get('41001')!;
const other = creatureById.get('41013')!;
const weight = { pool: 1, value: 47, total: 1000 };
const tier: TierReference = {
  counts: { river: 2, sea: 5, shore: null, insect: null },
  flowers: [], flowerTotal: null,
  weights: { [fish.id]: { day: weight, night: { ...weight, value: 4, total: 100 } } },
};

it('按各自池的分母比较昼夜，概率与登岛个体数无关', () => {
  expect(comparePeriods(tier, fish)).toMatchObject({
    labels: { day: '4.7%', night: '4.0%' }, preferred: 'day',
  });
  expect(comparePeriods({ ...tier, counts: { ...tier.counts, river: null } }, fish)).toEqual(comparePeriods(tier, fish));
  expect(formatEncounter(0.00023)).toBe('0.023%');
  expect(formatEncounter(0.123)).toBe('12%');
});

it('缺数量、未知、零和无效分母分别处理，不猜测时间', () => {
  expect(encounterValue(null)).toBeNull();
  expect(formatEncounter(encounterValue({ ...weight, value: 0 }))).toBe('0%');
  expect(encounterValue({ ...weight, total: 0 })).toBeNull();
  expect(comparePeriods({ ...tier, weights: { [fish.id]: { day: null, night: weight } } }, fish))
    .toMatchObject({ labels: { day: '?', night: '4.7%' }, preferred: null });
  const similar = { ...weight, value: 471, total: 10000 };
  expect(comparePeriods({ ...tier, weights: { [fish.id]: { day: similar, night: weight } } }, fish).preferred).toBeNull();
});

it('手选置顶按选择顺序排列，已收集不计缺口，整类不置顶', () => {
  const split = splitTargets([fish, other], [fish], new Set(['id:41013', 'id:41001']));
  expect(split).toEqual({ pinned: [other, fish], other: [], count: '1+0' });
  expect(splitTargets([fish], [other], new Set(['id:41001'])).count).toBe('0+1');
  expect(splitTargets([fish, other], [fish], new Set(['river']))).toEqual({ pinned: [], other: [fish], count: 1 });
});
