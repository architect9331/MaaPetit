import { compareAlbumSlots } from '@/utils/creatureAlbum';
import { creatureSets, creatures, isCreatureAvailableInSeason, type Creature, type CreatureSeason } from '@/utils/handbookCreatures';

// 完成度统计整套。详情链接跟随浏览季节，规划可查看跨季目标。
export function creatureCollection(
  creature: Creature | undefined, owned: ReadonlySet<string>, inAlbum: boolean, season: CreatureSeason | null,
) {
  const set = creature?.set ? creatureSets.get(creature.set) : undefined;
  const members = set ? creatures.filter((item) => item.set === set.id) : [];
  if (inAlbum) members.sort(compareAlbumSlots);
  const collected = members.filter((item) => owned.has(item.id)).length;
  const linkedMembers = season === null
    ? members
    : members.filter((item) => isCreatureAvailableInSeason(item, season));
  return { set, total: members.length, collected, linkedMembers };
}
