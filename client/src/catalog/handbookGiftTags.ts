/**
 * 友邻礼物 #标签 → 物品清单。
 *
 * 友邻资料（neighbors.json，第三方整理）里的礼物标签只带件数和几件预览（itemCount / preview），没有完整清单。
 * - 鱼、赶海生物、花、料理类标签：直接用本地图鉴数据归类。
 * - 家具/服饰的颜色、材质、风格、细分，以及甲虫：来自 BWIKI 玩家整理的筛选表
 *   （neighborGiftTags.json 的 source 字段记录出处），不是官方数据，可能不全。
 * BWIKI 清单再并上友邻资料里的预览物品（同一标签在所有友邻处的 preview）。
 * 颜色标签另外按花色推测出一组花（只认白、黄、红、青、橙、蓝、绿这几种和标签同名的花色），
 * 游戏是否这样归类未经核实，所以单独放在 inferred 里，界面上分组标注「推测」。
 * 两边都查不到的标签返回 null，卡片保持纯展示。
 */
import wiki from '@/data/handbook/neighborGiftTags.json';
import { CUISINE_RECIPES } from './cuisineRecipes';
import { creatures } from './handbookCreatures';
import { flowerDetails } from './handbookFlowers';
import { neighbors } from './handbookNeighbors';

export type GiftTagSource = 'local' | 'wiki';

export interface GiftTagItems {
  source: GiftTagSource;
  /** 物品中文名（与图标、翻译包的键一致） */
  items: readonly string[];
  /** 按花色推测属于这个标签的花（不在 items 里） */
  inferred: readonly string[];
}

export const giftTagWikiSource = wiki.source;

const wikiTags: Readonly<Record<string, readonly string[]>> = wiki.tags;

const previews = new Map<string, Set<string>>();
for (const neighbor of neighbors) {
  for (const gift of Object.values(neighbor.gifts).flat()) {
    if (gift.kind !== 'tag' || !gift.preview?.length) continue;
    const key = gift.name.replace(/^#/, '');
    const set = previews.get(key) ?? new Set<string>();
    for (const item of gift.preview) set.add(item);
    previews.set(key, set);
  }
}

const FLOWER_COLOR_TAGS: Readonly<Record<string, string>> = {
  白: '白色',
  黄: '黄色',
  红: '红色',
  青: '青色',
  橙: '橙色',
  蓝: '蓝色',
  绿: '绿色',
};

const RECIPE_TAGS = new Set(['素菜', '荤菜', '甜点', '饮品', '烧烤', '炖菜']);

function localItems(tag: string): string[] {
  switch (tag) {
    case '鱼':
      return creatures.filter((item) => item.kind === 'fish').map((item) => item.names['zh-CN']);
    case '赶海生物':
      return creatures.filter((item) => item.kind === 'shore').map((item) => item.names['zh-CN']);
    case '花':
      return Object.keys(flowerDetails);
    case '神秘菜肴':
      return CUISINE_RECIPES.filter((recipe) => recipe.category === 'mysterious').map((recipe) => recipe.name);
    default:
      return RECIPE_TAGS.has(tag)
        ? CUISINE_RECIPES.filter((recipe) => recipe.tags.includes(tag)).map((recipe) => recipe.name)
        : [];
  }
}

const cache = new Map<string, GiftTagItems | null>();

export function giftTagItems(tag: string): GiftTagItems | null {
  const key = tag.replace(/^#/, '');
  if (cache.has(key)) return cache.get(key) ?? null;
  const local = localItems(key);
  const listed = wikiTags[key];
  const items = local.length ? local : listed?.length ? [...new Set([...listed, ...(previews.get(key) ?? [])])] : [];
  const known = new Set(items);
  const inferred = Object.entries(flowerDetails)
    .filter(([name, detail]) => FLOWER_COLOR_TAGS[detail.color] === key && !known.has(name))
    .map(([name]) => name);
  const result: GiftTagItems | null = items.length
    ? { source: local.length ? 'local' : 'wiki', items, inferred }
    : null;
  cache.set(key, result);
  return result;
}
