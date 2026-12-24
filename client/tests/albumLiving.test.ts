import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALBUM_TABS,
  CLOTHING_TABS,
  FURNITURE_TABS,
  livingSectionOf,
  loadLivingNames,
  planAlbumSync,
  type AlbumResults,
} from '@/utils/albumProgress';
import { clothingCatalog } from '@/utils/clothingCatalog';
import { furnitureCatalog } from '@/utils/furnitureCatalog';
import type { LivingCatalog } from '@/utils/livingCatalog';

const store = new Map<string, string>();
const idOf = (catalog: LivingCatalog, name: string) => String(catalog.items.find((item) => item.name === name)!.id);
const save = (catalog: LivingCatalog, names: string[]) =>
  store.set(catalog.progressKey, JSON.stringify(names.map((name) => idOf(catalog, name))));
const next = (results: AlbumResults, catalog: LivingCatalog) =>
  planAlbumSync(results).changes.find(({ key }) => key === catalog.progressKey)?.next;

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

  it('finds a name anywhere in the catalog, with one misread character, and keeps what was ticked', () => {
    save(clothingCatalog, ['缀绿铲子']);
    const results = { 'clothing-shoes': { count: 3, names: ['膨膨杏鲍菇鞋', '小星苗玩偶鞋1', '没有这双鞋'] } };
    const plan = planAlbumSync(results);
    expect(plan.summaries[0]).toMatchObject({ matched: 2, expected: 3, unmatched: ['没有这双鞋'] });
    expect(next(results, clothingCatalog)).toEqual(
      ['缀绿铲子', '嘭嘭杏鲍菇鞋', '小星苗玩偶鞋'].map((name) => idOf(clothingCatalog, name)));
    expect(plan.partial).toBe(true);
  });

  it('knows the name the game uses for an item the catalog names differently', () => {
    const plan = planAlbumSync({ 'clothing-brows': { count: 2, names: ['三角豆眉', '三角簇眉'] } });
    expect(plan.changes[0].next).toEqual(['三角豆眉', '三角眉'].map((name) => idOf(clothingCatalog, name)));
  });

  it('lists what is not collected once every tab of the section was read, and not before', () => {
    save(furnitureCatalog, ['向日葵茶几', '假日躺椅', '灿烂月亮椅']);
    const whole: AlbumResults = Object.fromEntries(FURNITURE_TABS.map((tab) => [tab, { count: 0, names: [] }]));
    // Characters that look the same are no guess.
    whole['furniture-living'] = { count: 2, names: ['向曰葵茶几', '布艺小方凳'] };
    const plan = planAlbumSync(whole);
    expect(plan.stale).toEqual([{ group: 'furniture', ids: ['假日躺椅', '灿烂月亮椅'].map((name) => idOf(furnitureCatalog, name)), names: ['假日躺椅', '灿烂月亮椅'] }]);
    expect(next(whole, furnitureCatalog)).toHaveLength(4);

    const { 'furniture-other': _, ...partly } = whole;
    for (const results of [
      partly,
      { ...whole, 'furniture-other': { count: 1, names: ['认不出的家具'] } },
      { ...whole, 'furniture-other': { count: 1, names: ['z箭靶'] } },
    ]) expect(planAlbumSync(results).stale).toEqual([]);
  });

  it('refuses a damaged report', () => {
    const bad = { 'furniture-other': { count: 1, names: [3] } } as unknown as AlbumResults;
    expect(() => planAlbumSync(bad)).toThrow();
  });
});
