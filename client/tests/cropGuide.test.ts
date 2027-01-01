import { describe, expect, it } from 'vitest';
import { MUTANT_COLOR_TAGS } from '@/catalog/cropPlantingData';
import { dreamcrownGuide } from '@/catalog/dreamcrownGuide';

it('says how a king is grown in every language, note by note', () => {
  const chinese = dreamcrownGuide('zh-CN');
  expect(chinese.map(({ id }) => id)).toEqual(['bountiful', 'odd', 'community-dreamcrown', 'community-dig', 'community-stunted']);
  for (const language of ['zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'vi-VN']) {
    const guide = dreamcrownGuide(language);
    expect(guide.map(({ id }) => id), language).toEqual(chinese.map(({ id }) => id));
    guide.forEach(({ title, body }, index) => {
      expect(title && body, language).toBeTruthy();
      expect(body, language).not.toBe(chinese[index].body);
    });
  }
});

describe('mutant color tags completeness and hygiene', () => {
  it('includes both dual-tag sunset flowers in red and yellow tags with flower workbench links', () => {
    const red = MUTANT_COLOR_TAGS.find((entry) => entry.tag === '变异红')!;
    const yellow = MUTANT_COLOR_TAGS.find((entry) => entry.tag === '变异黄')!;
    for (const tag of [red, yellow]) {
      expect(tag.flowers).toEqual(expect.arrayContaining(['炽霞帝王花', '绮霞大花马齿苋']));
      expect(tag.flowerLinks).toEqual(expect.arrayContaining([
        { family: 'king_protea', color: 'sunset' },
        { family: 'portulaca', color: 'sunset' },
      ]));
    }
  });

  it('includes yellow-tagged carrot and garlic parents needed for threshold-6 crystals', () => {
    const yellow = MUTANT_COLOR_TAGS.find((entry) => entry.tag === '变异黄')!;
    expect(yellow.crops).toEqual(expect.arrayContaining(['胡萝卜', '丰硕胡萝卜', '大蒜', '丰硕大蒜']));
  });

  it('lists 奇异卷心菜 only under purple crops rather than duplicating it under treesAndBushes', () => {
    const purple = MUTANT_COLOR_TAGS.find((entry) => entry.tag === '变异紫')!;
    expect(purple.crops).toContain('奇异卷心菜');
    expect(purple.treesAndBushes).not.toContain('奇异卷心菜丛');
  });

  it('excludes all pure-white base flowers and Mist Velvet Violet from color tags', () => {
    const forbidden = [
      '白百合', '白雏菊', '白帝王花', '白朱顶红', '白矮牵牛',
      '白百子莲', '白风铃草', '白冰凌花', '白大花马齿苋', '雾绒紫罗兰',
    ];
    for (const entry of MUTANT_COLOR_TAGS) {
      for (const flower of forbidden) {
        expect(entry.flowers, `${entry.tag} must not include ${flower}`).not.toContain(flower);
      }
    }
  });
});
