import { creatures, type Creature, type CreatureKind } from './handbookCreatures';
import { flowerTargets } from './handbookFlowers';
import type { FlowerFamilyId } from './flowerHybrid';
import { getIsletCreatureIds, islets, type Islet } from './handbookStarsea';

export const groups = ['river', 'sea', 'insect', 'shore'] as const;
export type Group = typeof groups[number];
// 数字是物品号。指定生物与分类合并时，每个图鉴 ID 只计算一次。
export type PlanTarget = CreatureKind | Group | 'card' | number | `id:${string}` | `family:${FlowerFamilyId}` | `card:${string}`;

export const flowersByFamily = new Map<FlowerFamilyId, Set<number>>();
const catalogIds = new Set<string>();
for (const islet of islets) {
  if (!islet.region) continue;
  for (const id of getIsletCreatureIds(islet)) catalogIds.add(id);
  for (const { itemId, link } of islet.specialties) {
    const flower = link?.kind === 'flower' && flowerTargets.get(link.id);
    if (!flower) continue;
    const colors = flowersByFamily.get(flower.family) ?? new Set<number>();
    colors.add(itemId);
    flowersByFamily.set(flower.family, colors);
  }
}
export const planCreatures = creatures.filter(({ id }) => catalogIds.has(id));

// 星海图鉴的作物品质共享作物链接。保留基础物品，其他种类按物品号区分。
export function compactSpecialties(islet: Islet) {
  const unique = new Map<string, Islet['specialties'][number]>();
  for (const item of islet.specialties) {
    const key = item.kind === 'crop' && item.link ? 'crop:' + item.link.id : String(item.itemId);
    const previous = unique.get(key);
    if (!previous || item.itemId < previous.itemId) unique.set(key, item);
  }
  return [...unique.values()];
}

export function groupOf(creature: Creature): Group {
  if (creature.kind !== 'fish') return creature.kind;
  // 星海预览中的青鳉在生物图鉴归入低地湖泊，属于淡水鱼。
  return creature.habitat === 'sea' ? 'sea' : 'river';
}
