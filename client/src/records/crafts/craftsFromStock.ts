/**
 * 手头的材料够做几件家具，还差什么。制作队列和礼物推荐都问这里；愿望单要写「够做几件」，也来问这里，不另算一遍：
 * 同一份库存，在哪个页面上都该是同一个答案。
 */
import type { LivingItem } from '@/catalog/livingCatalog';
import { heldCount, heldForDish, type HeldCount, type Inventory } from '@/records/inventory';

/** 要做的一种家具 */
export interface WantedCraft {
  id: string;
  /** 一件用哪些材料，材料 id → 几个 */
  craft: Readonly<Record<string, number>>;
  /** 做几件 */
  count: number;
}

/** 全做完要用的一种材料 */
export interface MaterialNeed {
  /** 材料 id */
  material: string;
  need: number;
  have: HeldCount;
}

export interface CraftCheck {
  /** 每种够做几件，最多算到要做的件数。不知道用什么材料的不在里面 */
  pieces: ReadonlyMap<string, HeldCount>;
  needs: readonly MaterialNeed[];
}

/**
 * 做家具时，一种材料手头算有几个。灶台上有一叠没认出来的，说不定就是这种材料，或者还有更多：和一道菜现在能不能做（`heldForDish`）一样，不够时
 * 答说不准。数清了的照样算有。
 */
const heldFor = (inventory: Inventory | null, material: string): HeldCount => ({
  known: heldCount(inventory, material).known, possible: heldForDish(inventory, material).possible,
});

/** 做完这些，这种材料还差几个：0 是够，null 是说不准 */
export function shortBy({ need, have: { known, possible } }: MaterialNeed): number | null {
  if (known >= need) return 0;
  return possible < need ? need - possible : null;
}

/**
 * 这几种一起做，各够做几件：同一种材料先到先得，前面的做不满时，剩下的归后面的，和制作时一样。`held` 说一种材料有几个。
 *
 * 不管没数清的到底有几个，真做起来的件数都在说的范围里。前面的说不准能做几件，后面的能分到多少也就说不准：最少剩下的，按前面做成最多算；
 * 最多剩下的，按前面做成最少算。
 */
export function piecesOf(wanted: Iterable<WantedCraft>, held: (material: string) => HeldCount): Map<string, HeldCount> {
  const left = new Map<string, HeldCount>();
  const pieces = new Map<string, HeldCount>();
  for (const { id, craft, count } of wanted) {
    const recipe = Object.entries(craft).map(([material, each]) => ({ material, each, had: left.get(material) ?? held(material) }));
    if (!recipe.length) continue;
    const enoughFor = (which: keyof HeldCount) => Math.min(count, ...recipe.map(({ each, had }) => Math.floor(had[which] / each)));
    const enough = { known: enoughFor('known'), possible: enoughFor('possible') };
    pieces.set(id, enough);
    for (const { material, each, had } of recipe) {
      left.set(material, { known: Math.max(0, had.known - each * enough.possible), possible: Math.max(0, had.possible - each * enough.known) });
    }
  }
  return pieces;
}

export function craftAmounts(craft: WantedCraft['craft'], count: number) {
  return Object.entries(craft).map(([material, each]) => ({ material, need: each * count }));
}

/** 这几种一起做，够做几件，要用多少材料 */
export function checkCrafts(wanted: Iterable<WantedCraft>, inventory: Inventory | null): CraftCheck {
  const queue = [...wanted];
  const held = (material: string) => heldFor(inventory, material);
  const needs = new Map<string, number>();
  for (const { craft, count } of queue) {
    for (const { material, need } of craftAmounts(craft, count)) needs.set(material, (needs.get(material) ?? 0) + need);
  }
  return { pieces: piecesOf(queue, held), needs: [...needs].map(([material, need]) => ({ material, need, have: held(material) })) };
}

/** 只做它一件，肯定够的家具 → 每种材料用几个。知不知道制作方法背包里看不出来 */
export function craftsFromStock(items: Iterable<LivingItem>, inventory: Inventory | null): Map<LivingItem, ReadonlyMap<string, number>> {
  const crafts = new Map<LivingItem, ReadonlyMap<string, number>>();
  for (const item of items) {
    const [id, craft] = [String(item.id), item.craft ?? {}];
    if (checkCrafts([{ id, craft, count: 1 }], inventory).pieces.get(id)?.known) crafts.set(item, new Map(Object.entries(craft)));
  }
  return crafts;
}
