import { describe, expect, it } from 'vitest';
import { giftTagItems, giftTagWikiSource } from '@/catalog/handbookGiftTags';
import { neighbors } from '@/catalog/handbookNeighbors';

const tagGifts = neighbors.flatMap((neighbor) =>
  Object.values(neighbor.gifts).flatMap((gifts) => gifts.filter((gift) => gift.kind === 'tag')));

describe('neighbor gift tag lists', () => {
  it('lists every preview item of a tag that has a list', () => {
    for (const gift of tagGifts) {
      const list = giftTagItems(gift.name);
      if (!list) continue;
      for (const item of gift.preview ?? []) {
        expect(list.items, `${gift.name} → ${item}`).toContain(item);
      }
    }
  });

  it('prefers local handbook data and marks the BWIKI lists', () => {
    expect(giftTagItems('鱼')).toMatchObject({ source: 'local' });
    expect(giftTagItems('赶海生物')).toMatchObject({ source: 'local' });
    expect(giftTagItems('花')).toMatchObject({ source: 'local' });
    expect(giftTagItems('#烧烤')?.items).toHaveLength(16);
    expect(giftTagItems('神秘菜肴')?.items).toHaveLength(4);
    expect(giftTagItems('竹制')).toMatchObject({ source: 'wiki' });
    expect(giftTagItems('竹制')?.items).toHaveLength(10);
    expect(giftTagItems('甲虫')).toMatchObject({ source: 'wiki' });
    expect(giftTagItems('眼镜')?.items).toContain('灰色暖绒眼罩');
    expect(giftTagItems('头戴物')?.items).toContain('露草斗笠');
    expect(giftTagWikiSource.license).toBe('CC BY-SA 4.0');
  });

  it('guesses same-colored flowers for color tags only', () => {
    expect(giftTagItems('白色')?.inferred).toContain('白百合');
    expect(giftTagItems('白色')?.items).not.toContain('白百合');
    expect(giftTagItems('木制')?.inferred).toEqual([]);
    expect(giftTagItems('花')?.inferred).toEqual([]);
  });

  it('keeps tags without a trustworthy list unclickable', () => {
    for (const tag of ['玩偶', '浴缸', '冰箱', '肥料袋', '含水果']) {
      expect(giftTagItems(tag), tag).toBeNull();
    }
  });

  it('has no duplicate items within a tag', () => {
    for (const gift of tagGifts) {
      const items = giftTagItems(gift.name)?.items ?? [];
      expect(new Set(items).size, gift.name).toBe(items.length);
    }
  });
});
