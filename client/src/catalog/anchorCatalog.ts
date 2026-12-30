import { getFamilyName } from '@/catalog/flowerLabels';
import { handbookName } from '@/catalog/gameNames';
import { getIsletChestCard, getLocalizedIsletChestCard, islets, starItems } from '@/catalog/handbookStarsea';
import { compactSpecialties, flowersByFamily, groupOf, planCreatures, type PlanTarget } from './isletTargets';
import { starItemLabel } from '@/catalog/starseaLabels';

export const sections = ['flowers', 'specialty', 'insect', 'shore', 'river', 'sea', 'card'] as const;
export type Section = typeof sections[number];
export interface Choice {
  key: PlanTarget;
  section: Section;
  icon: string;
  name: string;
  aliases?: string[];
}

export function anchorCatalog(locale: string): Choice[] {
  const options: Choice[] = [];
  for (const [family, colors] of flowersByFamily) {
    const [first] = colors;
    options.push({ key: `family:${family}`, section: 'flowers', name: getFamilyName(family), icon: starItems[first]['zh-CN'],
      aliases: [...colors].flatMap((id) => Object.values(starItems[id])) });
  }
  const specialties: Choice[][] = [[], [], [], []];
  const seen = new Set<number>();
  for (const island of islets) {
    if (!island.region) continue;
    for (const item of compactSpecialties(island)) {
      if (item.kind === 'flower' || seen.has(item.itemId)) continue;
      seen.add(item.itemId);
      const names = starItems[item.itemId];
      const aliases = item.kind === 'crop' && item.link
        ? island.specialties.filter((s) => s.link?.id === item.link?.id).flatMap((s) => Object.values(starItems[s.itemId]))
        : Object.values(names);
      // 图鉴将树木和灌木都标作 plant，按原始物品名分组，切换语言不改变顺序。
      const group = item.kind === 'ore' ? 3 : item.kind === 'crop' ? 1 : names['zh-CN'].endsWith('丛') ? 0 : 2;
      specialties[group].push({ key: item.itemId, section: 'specialty',
        name: starItemLabel(names, locale), icon: names['zh-CN'], aliases });
    }
    const card = getIsletChestCard(island.id);
    if (card) options.push({ key: `card:${island.id}`, section: 'card', icon: card,
      name: getLocalizedIsletChestCard(island.id, locale) ?? card });
  }
  options.push(...specialties.flat());
  for (const creature of [...planCreatures].sort((a, b) => b.rank - a.rank)) {
    options.push({ key: `id:${creature.id}`, section: groupOf(creature), icon: creature.names['zh-CN'],
      name: handbookName(creature.names, locale), aliases: Object.values(creature.names) });
  }
  return options;
}
