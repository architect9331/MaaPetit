import { compareAlbumSlots } from '@/catalog/creatureAlbum';
import { countMarked, type Marked } from '@/records/marks';
import { creatureSets, creatures, isCreatureAvailableInSeason, type Creature, type CreatureSeason } from '@/catalog/handbookCreatures';

// 完成度统计整套。详情链接跟随浏览季节，规划可查看跨季目标。
export function creatureCollection(
  creature: Creature | undefined, owned: Marked, inAlbum: boolean, season: CreatureSeason | null,
) {
  const set = creature?.set ? creatureSets.get(creature.set) : undefined;
  const members = set ? creatures.filter((item) => item.set === set.id) : [];
  if (inAlbum) members.sort(compareAlbumSlots);
  const collected = countMarked(owned, members.map((item) => item.id));
  const linkedMembers = season === null
    ? members
    : members.filter((item) => isCreatureAvailableInSeason(item, season));
  return { set, total: members.length, collected, linkedMembers };
}
