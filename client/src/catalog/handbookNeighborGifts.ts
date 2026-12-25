/**
 * 花和生物在每位友邻那里的送礼反应。
 * - 花：花朵资料里每个花色自带的 uses.gifts，和花朵详情里列的友邻一致；这份资料只记最喜爱和喜欢。
 * - 生物：友邻资料里的「鱼」「赶海生物」「甲虫」标签，以及直接点名的生物。甲虫清单来自 BWIKI 玩家整理，可能不全。
 */
import { giftTagItems } from './handbookGiftTags';
import type { Creature } from './handbookCreatures';
import { getFlowerDetails } from './handbookFlowers';
import type { FlowerColorId, FlowerFamilyId } from '@/utils/flowerHybrid';
import { neighbors } from './handbookNeighbors';
import { GIFT_REACTIONS, type GiftReaction } from './neighborGifts';

/** 清单不是官方数据的生物标签 */
const WIKI_CREATURE_TAG = '甲虫';
const CREATURE_TAGS: ReadonlySet<string> = new Set(['鱼', '赶海生物', WIKI_CREATURE_TAG]);

export function flowerGiftReactions(family: FlowerFamilyId, color: FlowerColorId, neighborId: string): GiftReaction[] {
  const gifts = getFlowerDetails(family, color)?.uses.gifts;
  return (['love', 'like'] as const).filter((reaction) => gifts?.[reaction]?.includes(neighborId));
}

/** 友邻 → 每种反应包含的生物中文名 */
const creatureGifts = new Map(
  neighbors.map((neighbor) => [
    neighbor.id,
    new Map(
      GIFT_REACTIONS.map((reaction) => [
        reaction,
        new Set(
          neighbor.gifts[reaction].flatMap((gift) => {
            if (gift.kind !== 'tag') return [gift.name];
            return CREATURE_TAGS.has(gift.name) ? (giftTagItems(gift.name)?.items ?? []) : [];
          }),
        ),
      ]),
    ),
  ]),
);

export function creatureGiftReactions(creature: Creature, neighborId: string): GiftReaction[] {
  const gifts = creatureGifts.get(neighborId);
  return GIFT_REACTIONS.filter((reaction) => gifts?.get(reaction)?.has(creature.names['zh-CN']));
}

/** 这位友邻的生物喜好用到了玩家整理的清单（甲虫） */
export function usesWikiCreatures(neighborId: string): boolean {
  const neighbor = neighbors.find(({ id }) => id === neighborId);
  return neighbor !== undefined && Object.values(neighbor.gifts).flat()
    .some((gift) => gift.kind === 'tag' && gift.name === WIKI_CREATURE_TAG);
}
