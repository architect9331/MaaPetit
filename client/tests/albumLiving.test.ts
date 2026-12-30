import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import {
  ALBUM_TABS,
  CLOTHING_TABS,
  FURNITURE_TABS,
  livingSectionOf,
  loadLivingNames,
  planAlbumSync,
  type AlbumResults,
} from '@/utils/albumProgress';
import { askableMarks, takeMarks } from '@/utils/albumMarks';
import { clothingCatalog } from '@/utils/clothingCatalog';
import { furnitureCatalog } from '@/utils/furnitureCatalog';
import type { LivingCatalog } from '@/utils/livingCatalog';

const store = new Map<string, string>();
const idOf = (catalog: LivingCatalog, name: string) => String(catalog.items.find((item) => item.name === name)!.id);
const save = (catalog: LivingCatalog, names: string[]) =>
  store.set(catalog.progressKey, JSON.stringify(names.map((name) => idOf(catalog, name))));
/** A page read to its end. The total is as large as any list of the handbook. */
const page = (...names: string[]) => ({ count: names.length, total: 2000, names });
/** The plan of a scan that started with the marks there are now. */
const planNow = async (results: AlbumResults) => planAlbumSync(results, askableMarks(await takeMarks(), null));
const added = (results: AlbumResults, catalog: LivingCatalog) =>
  planAlbumSync(results).changes.find(({ group }) => group === catalog.id)?.add;

beforeAll(async () => {
  await expect(async () => planAlbumSync({ 'clothing-tops': { count: 0, names: [] } })).rejects.toThrow('not loaded');
  await loadLivingNames({ 'furniture-decor': { count: 0, names: [] }, 'clothing-hair': { count: 0, names: [] } });
});

beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null });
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

  it('finds a name anywhere in the catalog, with one misread character, and adds what was not ticked', () => {
    save(clothingCatalog, ['缀绿铲子', '嘭嘭杏鲍菇鞋']);
    const results = { 'clothing-shoes': { count: 3, names: ['膨膨杏鲍菇鞋', '小星苗玩偶鞋1', '没有这双鞋'] } };
    const plan = planAlbumSync(results);
    expect(plan.summaries[0]).toMatchObject({ matched: 2, expected: 3, unmatched: ['没有这双鞋'] });
    expect(added(results, clothingCatalog)).toEqual([idOf(clothingCatalog, '小星苗玩偶鞋')]);
    expect(plan.partial).toBe(true);
  });

  it('knows the name the game uses for an item the catalog names differently', () => {
    const plan = planAlbumSync({ 'clothing-brows': { count: 2, names: ['三角豆眉', '三角簇眉'] } });
    expect(plan.changes[0].add).toEqual(['三角豆眉', '三角眉'].map((name) => idOf(clothingCatalog, name)));
  });

  it('lists what is not collected once every tab of the section was read, and not before', async () => {
    setLanguage('zh-CN');
    save(furnitureCatalog, ['向日葵茶几', '假日躺椅', '灿烂月亮椅']);
    const whole: AlbumResults = Object.fromEntries(FURNITURE_TABS.map((tab) => [tab, page()]));
    // Characters that look the same are no guess.
    whole['furniture-living'] = page('向曰葵茶几', '布艺小方凳');
    const plan = await planNow(whole);
    const stale = ['灿烂月亮椅', '假日躺椅'];
    expect(plan.stale).toEqual([{ group: 'furniture', ids: stale.map((name) => idOf(furnitureCatalog, name)), names: stale }]);
    expect(added(whole, furnitureCatalog)).toEqual([idOf(furnitureCatalog, '布艺小方凳')]);

    const { 'furniture-other': _, ...partly } = whole;
    for (const results of [
      partly,
      { ...whole, 'furniture-other': page('认不出的家具') },
      { ...whole, 'furniture-other': page('z箭靶') },
    ]) expect((await planNow(results)).stale).toEqual([]);
  });

  it('refuses a damaged report', () => {
    const bad = { 'furniture-other': { count: 1, names: [3] } } as unknown as AlbumResults;
    expect(() => planAlbumSync(bad)).toThrow();
  });
});
