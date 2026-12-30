import { creatureById, type Creature } from '@/catalog/handbookCreatures';
import { chestIsletIds, filterIslets, getIsletChestCard, getIsletCreatureIds, regions, type Islet } from '@/catalog/handbookStarsea';
import { compactSpecialties, flowersByFamily, groupOf, type PlanTarget } from '@/catalog/isletTargets';
import type { Marked } from '@/records/marks';

export interface Plan {
  targets: ReadonlySet<PlanTarget>;
  caught: Marked;
  missingOnly?: boolean;
}

function coverage(islet: Islet, { targets, caught, missingOnly = true }: Plan, opened: Marked) {
  const animals: Creature[] = [];
  let missing = 0;
  for (const id of getIsletCreatureIds(islet)) {
    const item = creatureById.get(id);
    if (!item) continue;
    if (caught) {
      if (!caught.has(id)) missing++;
      else if (missingOnly) continue;
    }
    if (!targets.size || targets.has(groupOf(item)) || targets.has(item.kind) || targets.has(`id:${id}`)) {
      animals.push(item);
    }
  }
  const items = compactSpecialties(islet);
  const flowers = items.filter(({ kind, itemId }) => kind === 'flower' && targets.has(itemId)).map(({ itemId }) => itemId);
  const specialties = items.filter(({ kind, itemId }) => kind !== 'flower' && targets.has(itemId)).map(({ itemId }) => itemId);
  const families = [...flowersByFamily].filter(([family, colors]) =>
    targets.has(`family:${family}`) && items.some(({ itemId }) => colors.has(itemId))).map(([family]) => family);
  // 固定岛也有卡片记录，但没有丰饶档。开箱状态独立于生物收集记录。
  const cardSelected = (targets.has('card') && islet.levels?.[2]) || targets.has(`card:${islet.id}`);
  const card = cardSelected && (!missingOnly || !opened?.has(islet.id)) ? getIsletChestCard(islet.id) : null;
  const extras = flowers.length + specialties.length + families.length + Number(!!card);
  return {
    islet, animals, flowers, families, specialties, card,
    count: animals.length + extras,
    missing: caught ? missing : null,
    // 已收集物种仍可作为定向目标；浏览整个分类时不靠已收集种数提高名次。
    score: animals.filter(({ id }) => (caught && !caught.has(id)) || targets.has(`id:${id}`)).length
      + extras,
  };
}

type Coverage = ReturnType<typeof coverage>;
type PlanRow = Coverage & { hits: PlanTarget[] };

function hitTargets(row: Coverage, targets: ReadonlySet<PlanTarget>) {
  return [...targets].filter((key) => {
    if (typeof key === 'number') return row.flowers.includes(key) || row.specialties.includes(key);
    if (key.startsWith('family:')) return row.families.some((family) => key === `family:${family}`);
    if (key.startsWith('card:')) return !!row.card && key === `card:${row.islet.id}`;
    if (key === 'card') return !!row.card && !!row.islet.levels?.[2];
    if (key.startsWith('id:')) {
      return row.animals.some((item) => key === `id:${item.id}`
        && !targets.has(groupOf(item)) && !targets.has(item.kind));
    }
    return row.animals.some((item) => groupOf(item) === key || item.kind === key);
  });
}

export function rankIslets(plan: Plan, opened: Marked, query = '', unopenedOnly = false) {
  return regions.flatMap(({ id }) => filterIslets(id, query))
    .filter((item) => !opened || !unopenedOnly || (chestIsletIds.has(item.id) && !opened?.has(item.id)))
    .map((item) => coverage(item, plan, opened))
    .filter((row) => row.count > 0)
    .map((row) => ({ ...row, hits: hitTargets(row, plan.targets) }))
    .sort((a, b) => {
      // 分类筛选和指定条目都各占一个目标。同一分类下的多个候选不能挤掉多目标交集。
      if (plan.targets.size > 1) {
        const delta = b.hits.length - a.hits.length;
        if (delta) return delta;
      }
      return b.score - a.score || (a.missing !== null && b.missing !== null ? b.missing - a.missing : 0) || b.count - a.count;
    });
}

// 同一组命中只显示一次标题。组间沿用首个命中的排名，组内保留原推荐次序。
export function groupMatches(rows: PlanRow[]) {
  const buckets = new Map<string, { hits: PlanTarget[]; rows: PlanRow[] }>();
  for (const row of rows) {
    const { hits } = row;
    const key = JSON.stringify(hits);
    const bucket = buckets.get(key);
    if (bucket) bucket.rows.push(row);
    else buckets.set(key, { hits, rows: [row] });
  }
  return [...buckets.values()];
}

export function matchesPlan(
  islet: Islet,
  targets: ReadonlySet<PlanTarget>,
  caught: Marked,
  opened: Marked,
  missingOnly = true,
): boolean {
  return !targets.size || !islet.region || coverage(islet, { targets, caught, missingOnly }, opened).count > 0;
}

export function islandProgress(islet: Islet, caught: Marked) {
  const animals = getIsletCreatureIds(islet).flatMap((id) => creatureById.get(id) ?? []);
  const categories = new Set(animals.map(groupOf));
  const missing = caught ? animals.filter(({ id }) => !caught.has(id)) : [];
  return { categories, missing };
}

export function splitTargets(animals: Creature[], missing: Creature[], targets: ReadonlySet<PlanTarget>) {
  const byKey = new Map(animals.map((animal) => ['id:' + animal.id, animal]));
  const pinned = [...targets].flatMap((key) => byKey.get(String(key)) ?? []);
  const other = missing.filter((animal) => !targets.has(`id:${animal.id}`));
  const count = pinned.length ? `${missing.length - other.length}+${other.length}` : missing.length;
  return { pinned, other, count };
}
