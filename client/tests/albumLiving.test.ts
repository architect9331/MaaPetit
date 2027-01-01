import { beforeAll, describe, expect, it } from 'vitest';
import { setLanguage } from '@/i18n';
import { ALBUM_TABS, CLOTHING_TABS, FURNITURE_TABS, livingSectionOf, loadLivingNames, type AlbumResults } from '@/records/album/albumSync';
import { clothingCatalog } from '@/catalog/clothingCatalog';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import type { LivingCatalog } from '@/catalog/livingCatalog';
import { planOf } from './stubs/album';

const idOf = (catalog: LivingCatalog, name: string) => String(catalog.items.find((item) => item.name === name)!.id);
const idsOf = (catalog: LivingCatalog, ...names: string[]) => names.map((name) => idOf(catalog, name));
/** A page read to its end. The total is as large as any list of the handbook. */
const page = (...names: string[]) => ({ count: names.length, total: 2000, names, whole: true });

beforeAll(async () => {
  expect(() => planOf({ 'clothing-tops': { count: 0, names: [] } })).toThrow('not loaded');
  await loadLivingNames({ 'furniture-decor': { count: 0, names: [] }, 'clothing-hair': { count: 0, names: [] } });
});

describe('syncing furniture and clothing', () => {
  it('knows which tabs belong to which page', () => {
    expect(FURNITURE_TABS.every((tab) => livingSectionOf(tab) === 'furniture')).toBe(true);
    expect(CLOTHING_TABS.every((tab) => livingSectionOf(tab) === 'clothing')).toBe(true);
    expect(ALBUM_TABS.filter((tab) => livingSectionOf(tab) === null)).toEqual(['fish', 'land', 'star', 'crop', 'flower', 'dishes']);
  });

  it('has a page of the album for every kind of thing in the catalogs, except for the skin tones', () => {
    const pages: Record<(typeof CLOTHING_TABS)[number], string[]> = {
      'clothing-one-pieces': ['one-pieces'],
      'clothing-tops': ['tops'],
      'clothing-bottoms': ['bottoms'],
      'clothing-socks': ['socks'],
      'clothing-shoes': ['footwear'],
      'clothing-accessories': ['headwear', 'face-accessories', 'ear-accessories', 'hand-accessories', 'back-accessories', 'handhelds'],
      'clothing-hair': ['hairstyle'],
      'clothing-brows': ['brows'],
      'clothing-eyes': ['eyes'],
      'clothing-tools': ['tools'],
    };
    const known = Object.values(pages).flat();
    expect([...new Set(clothingCatalog.items.map(({ kind }) => kind))].filter((kind) => !known.includes(kind))).toEqual(['skin-tone']);
    expect(furnitureCatalog.groups).toHaveLength(FURNITURE_TABS.length);
  });

  it('finds a name anywhere in the catalog, with one misread character, and keeps what was ticked', () => {
    const results = { 'clothing-shoes': { count: 3, names: ['膨膨杏鲍菇鞋', '小星苗玩偶鞋1', '没有这双鞋', '缀绿铲子'] } };
    const plan = planOf(results, { clothing: idsOf(clothingCatalog, '缀绿铲子') });
    expect(plan.summaries[0]).toMatchObject({ matched: 3, expected: 3, unmatched: ['没有这双鞋'] });
    expect(plan.changes).toEqual([{ group: 'clothing', add: idsOf(clothingCatalog, '嘭嘭杏鲍菇鞋', '小星苗玩偶鞋'), added: 2 }]);
    expect(plan.partial).toBe(true);
  });

  it('knows the name the game uses for an item the catalog names differently', () => {
    const plan = planOf({ 'clothing-brows': { count: 2, names: ['三角豆眉', '三角簇眉'] } });
    expect(plan.changes[0].add).toEqual(idsOf(clothingCatalog, '三角豆眉', '三角眉'));
  });

  it('lists what is not collected once every tab of the section was read, and not before', () => {
    setLanguage('zh-CN');
    const marks = { furniture: idsOf(furnitureCatalog, '向日葵茶几', '假日躺椅', '灿烂月亮椅') };
    const whole: AlbumResults = Object.fromEntries(FURNITURE_TABS.map((tab) => [tab, page()]));
    // Characters that look the same are no guess.
    whole['furniture-living'] = page('向曰葵茶几', '布艺小方凳');
    const plan = planOf(whole, marks);
    const stale = ['灿烂月亮椅', '假日躺椅'];
    expect(plan.stale).toEqual([{ group: 'furniture', ids: idsOf(furnitureCatalog, ...stale), names: stale }]);
    expect(plan.changes).toEqual([{ group: 'furniture', add: idsOf(furnitureCatalog, '布艺小方凳'), added: 1 }]);

    const { 'furniture-other': _, ...partly } = whole;
    for (const results of [
      partly,
      { ...whole, 'furniture-other': page('认不出的家具') },
      { ...whole, 'furniture-other': page('z箭靶') },
    ]) expect(planOf(results, marks).stale).toEqual([]);
  });

  it('refuses a damaged report', () => {
    const bad = { 'furniture-other': { count: 1, names: [3] } } as unknown as AlbumResults;
    expect(() => planOf(bad)).toThrow();
  });
});
