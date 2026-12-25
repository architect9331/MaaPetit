/**
 * 友邻礼物 #标签 → 物品清单。
 *
 * 友邻资料（neighbors.json，第三方整理）里的礼物标签只带几件预览（preview），没有完整清单。
 * - 水生生物（就是鱼）、海岸生物、鲜花、料理类、作物（辣椒）标签：直接用本地图鉴数据归类。
 * - 「含水果」「含番茄」「含海鲜」：食谱里有一格写明就是这类食材的菜。用龙虾、草莓的菜在游戏里标的是
 *   「含龙虾」「含草莓」，「水果类/鲜花」二选一的格子和什锦类都不标。结果和 BWIKI 菜肴页的标签一致。
 * - 甲虫、树生水果、肥料袋：来自 BWIKI 玩家整理的分类（neighborGiftTags.json 的 source 字段记录出处），可能不全。
 * - 家具和服饰的颜色、材质、风格、种类：见 hasGiftTag。两份图鉴比较大，由调用方加载好了传进来。
 *   服饰只列有友邻版、而且这位友邻穿得上的：普通款不能送。
 * 颜色标签另外按花色推测出一组花（只认白、黄、红、青、橙、蓝、绿这几种和标签同名的花色），
 * 游戏是否这样归类未经核实，所以单独放在 inferred 里，界面上分组标注「推测」。
 * 查不到的标签返回 null，卡片保持纯展示。
 */
import wiki from '@/data/handbook/neighborGiftTags.json';
import { CROP_CATALOG } from './cropPlantingData';
import { CUISINE_RECIPES, type IngredientId } from './cuisineRecipes';
import { creatures } from './handbookCreatures';
import { flowerDetails } from './handbookFlowers';
import { neighborById, neighbors } from './handbookNeighbors';
import type { LivingItem } from './livingCatalog';
import type { LivingEntries, LivingEntry } from './livingLookup';

/** `wiki` 用到了玩家整理的清单，可能不全；`recipe` 是菜，按料理资料归类 */
export type GiftTagSource = 'local' | 'wiki' | 'recipe';

export interface GiftTagItems {
  source: GiftTagSource;
  /** 物品中文名（与图标、翻译包的键一致） */
  items: readonly string[];
  /** 按花色推测属于这个标签的花（不在 items 里） */
  inferred: readonly string[];
}

export const giftTagWikiSource = wiki.source;

/** 清单一共几件；标签卡片和点开的清单都写这个数，两边一致 */
export const giftTagCount = ({ items, inferred }: GiftTagItems) => items.length + inferred.length;

/** 标签卡片上的示例最多取这么多，已经比最宽的一栏放得下的多 */
const MAX_SAMPLES = 40;

/** 标签卡片上的示例：资料里挑好的几件在前，后面接清单里的。不在清单里的预览（例如不能送的普通服饰）不要 */
export function giftTagSamples(preview: readonly string[] = [], list: GiftTagItems | null): string[] {
  if (!list) return [];
  const all = new Set([...list.items, ...list.inferred]);
  return [...new Set([...preview.filter((name) => all.has(name)), ...all])].slice(0, MAX_SAMPLES);
}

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

const NONE: ReadonlySet<string> = new Set();
/** 每个标签在 BWIKI 清单和友邻资料的预览里列到的物品，服饰里混有不能送的普通款 */
const listed = new Map(Object.entries(wikiTags).map(([tag, names]) => [tag, new Set([...names, ...(previews.get(tag) ?? [])])]));

/** 友邻的体型，从大到小；友邻服饰的尺码也是这三种，写法和游戏里一样 */
export const NEIGHBOR_SIZES = { large: 'L', medium: 'M', small: 'S' } as const;
const ALL_SIZES: readonly string[] = Object.keys(NEIGHBOR_SIZES);
/** 尺码不全的部位：下装和鞋子没有大号 */
const SIZES_BY_KIND: Readonly<Record<string, readonly string[]>> = { bottoms: ['medium', 'small'], footwear: ['medium', 'small'] };

const sizesOf = (item: Pick<LivingItem, 'kind'>): readonly string[] => SIZES_BY_KIND[item.kind] ?? ALL_SIZES;
const sizeOf = (neighborId: string): string => neighborById.get(neighborId)?.size ?? '';

/** 这件友邻服饰有的尺码，例如「M/S」；三种都有时是空，不用写 */
export function limitedSizes(item: Pick<LivingItem, 'kind'>): string {
  const sizes = sizesOf(item);
  return sizes === ALL_SIZES ? '' : Object.entries(NEIGHBOR_SIZES).filter(([size]) => sizes.includes(size)).map(([, letter]) => letter).join('/');
}

/** 能不能送给这位友邻：服饰只有友邻衣橱卖的友邻版能送，还要有对方穿的尺码 */
export const isGiftable = ({ catalog, item }: LivingEntry, neighborId: string): boolean =>
  catalog.id !== 'clothing' || (Boolean(item.neighbor) && sizesOf(item).includes(sizeOf(neighborId)));

/**
 * 这件家具或服饰能不能凭这个标签送给这位友邻：颜色、材质、风格或种类和标签同名，或者在玩家整理的清单里
 * （「连衣裙」「眼镜」这样资料里没有对应属性的）。友邻手册的清单和图鉴的友邻筛选都用这一个判断，两边一致。
 */
export function hasGiftTag(entry: LivingEntry, tag: string, neighborId: string): boolean {
  const { catalog, item } = entry;
  return isGiftable(entry, neighborId) && (
    item.sub === tag || catalog.kindName(item.kind) === tag
    || [item.colors, item.materials, item.styles].some((values) => values?.includes(tag))
    || (listed.get(tag) ?? NONE).has(item.name)
  );
}

/** 清单里没有家具和服饰的玩家整理的标签 */
const OTHER_WIKI_TAGS: ReadonlySet<string> = new Set(['甲虫', '树生水果', '肥料袋']);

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
const DISH_TAGS: ReadonlySet<string> = new Set([...RECIPE_TAGS, '神秘菜肴']);

/** 「含…」标签对应的食材：只算写明这一类的格子，写明草莓、龙虾的另有「含草莓」「含龙虾」 */
const INGREDIENT_TAGS: Readonly<Record<string, readonly IngredientId[]>> = {
  含水果: ['any_fruit', 'red_fruit', 'green_fruit', 'yellow_fruit', 'blue_fruit'],
  含番茄: ['tomato'],
  含海鲜: ['any_seafood'],
};

/** 食谱里有一格写明就是这类食材的菜 */
function recipesWith(accepted: readonly IngredientId[]): string[] {
  return CUISINE_RECIPES
    .filter(({ ingredients }) => ingredients.some(({ accepts }) => accepts.every((id) => accepted.includes(id))))
    .map((recipe) => recipe.name);
}

function localItems(tag: string): string[] {
  switch (tag) {
    case '水生生物':
      return creatures.filter((item) => item.kind === 'fish').map((item) => item.names['zh-CN']);
    case '海岸生物':
      return creatures.filter((item) => item.kind === 'shore').map((item) => item.names['zh-CN']);
    case '鲜花':
      return Object.keys(flowerDetails);
    case '神秘菜肴':
      return CUISINE_RECIPES.filter((recipe) => recipe.category === 'mysterious').map((recipe) => recipe.name);
    case '辣椒':
      return CROP_CATALOG.find((crop) => crop.name === tag)?.fruits.map((fruit) => fruit.name) ?? [];
    default:
      return RECIPE_TAGS.has(tag)
        ? CUISINE_RECIPES.filter((recipe) => recipe.tags.includes(tag)).map((recipe) => recipe.name)
        : [];
  }
}

/** 不用家具和服饰资料就能列的标签 */
const known = new Map<string, GiftTagItems | null>();
const byLiving = new WeakMap<LivingEntries, Map<string, GiftTagItems | null>>();

function cached(lists: Map<string, GiftTagItems | null>, tag: string, make: (tag: string) => GiftTagItems | null): GiftTagItems | null {
  if (!lists.has(tag)) lists.set(tag, make(tag));
  return lists.get(tag) ?? null;
}

/**
 * `living` 是家具和服饰的资料；没传或还没加载完时，用得到它们的标签当作没有清单。
 * 传了就要说是哪位友邻：同一个标签，对方穿不上的服饰不在里面
 */
export function giftTagItems(tag: string): GiftTagItems | null;
export function giftTagItems(tag: string, living: LivingEntries, neighborId: string): GiftTagItems | null;
export function giftTagItems(tag: string, living?: LivingEntries, neighborId = ''): GiftTagItems | null {
  const key = tag.replace(/^#/, '');
  const own = cached(known, key, knownItems);
  if (own || !living?.size) return own;
  if (!byLiving.has(living)) byLiving.set(living, new Map());
  return cached(byLiving.get(living)!, `${sizeOf(neighborId)} ${key}`, () => livingItems(key, living, neighborId));
}

function knownItems(key: string): GiftTagItems | null {
  const ingredient = INGREDIENT_TAGS[key];
  if (ingredient) return { source: 'recipe', items: recipesWith(ingredient), inferred: [] };
  if (OTHER_WIKI_TAGS.has(key)) return { source: 'wiki', items: [...(listed.get(key) ?? NONE)], inferred: [] };
  const items = localItems(key);
  return items.length ? { source: DISH_TAGS.has(key) ? 'recipe' : 'local', items, inferred: [] } : null;
}

function livingItems(key: string, living: LivingEntries, neighborId: string): GiftTagItems | null {
  const items = [...living].filter(([, entry]) => hasGiftTag(entry, key, neighborId)).map(([name]) => name);
  if (!items.length) return null;
  const inferred = Object.entries(flowerDetails).filter(([, detail]) => FLOWER_COLOR_TAGS[detail.color] === key).map(([name]) => name);
  return { source: listed.has(key) ? 'wiki' : 'local', items, inferred };
}
