/**
 * 手头每种花有几株能拿去种，和玩家记在花旁边的：种下几株，留着几株，摘过几次。留在这台设备上，几个账号共用。
 *
 * 和 `records/inventory` 数的是两回事：这里把同色的花苞和花株合在一起，只问能种几株，是玩家填的，或者在仓库里扫描到的；那边是一个账号
 * 的背包里每样东西有几件。同一株花两边可能都数到了，所以谁也不把两边的数相加，也不拿一边去改另一边。
 *
 * 这里只算，怎么存、怎么改在 `flowerInventoryStore.ts`。
 */
import {
  FLOWER_FAMILIES, flowerKey, getFamilyColorTiers, getFlowerIconName, type FlowerColorId, type FlowerFamilyId,
} from '@/catalog/flowerHybrid';
import { getFlowerDisplayName } from '@/catalog/flowerLabels';
import { getFlowerDetails, isShopFlower, SHOP_FLOWER_KEYS } from '@/catalog/handbookFlowers';

/** `花系:花色` → 几株。没有这一项，是谁也没说过有几株 */
export type FlowerInventory = Readonly<Record<string, number>>;
export const MAX_FLOWER_STOCK = 99;

export interface StockNote {
  /** 已经种在地里的，不算在手头 */
  readonly planted: number;
  /** 留着，不拿去排阵 */
  readonly reserve: number;
  readonly picked: number;
  /** 摘到几次就提醒看看有没有退化；0 是不提醒 */
  readonly reminder: number;
  /** 玩家说过确实一株也没有。没有数又没说过，就是不知道 */
  readonly zero: boolean;
}
export type Ledger = Readonly<Record<string, StockNote>>;

/** 两样一起改：手头的数变了，旁边记着的「确实没有」就不算数了 */
export interface FlowersAtHand {
  readonly inventory: FlowerInventory;
  readonly ledger: Ledger;
}

export function clampQty(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_FLOWER_STOCK, Math.trunc(value)));
}

/** 玩家们说摘到这么多次该看看有没有退化，品质越高越早 */
const REMINDERS: Readonly<Record<string, number>> = { gold: 5, purple: 6, blue: 7 };

/** 旁边记着的；还没记过时，提醒的次数按品质来 */
export const noteOf = (ledger: Ledger, family: FlowerFamilyId, color: FlowerColorId): StockNote => ledger[flowerKey(family, color)]
  ?? { planted: 0, reserve: 0, picked: 0, zero: false, reminder: REMINDERS[getFlowerDetails(family, color)?.quality ?? ''] ?? 0 };

/** 0 是又不知道有几株了 */
export function updateFlowerStock(
  inventory: FlowerInventory, family: FlowerFamilyId, color: FlowerColorId, value: number,
): FlowerInventory {
  const key = flowerKey(family, color);
  const qty = clampQty(value);
  if ((inventory[key] ?? 0) === qty) return inventory;
  if (qty > 0) return { ...inventory, [key]: qty };
  const { [key]: _, ...others } = inventory;
  return others;
}

/** 手头的数另有说法的花色，不再记着「确实没有」 */
export function reconcileStockNotes(notes: Ledger, previous: FlowerInventory, next: FlowerInventory, clearAll: boolean): Ledger {
  const told = Object.entries(notes).filter(([key, { zero }]) => zero && (clearAll || previous[key] !== next[key]));
  return told.length ? { ...notes, ...Object.fromEntries(told.map(([key, note]) => [key, { ...note, zero: false }])) } : notes;
}

/** 除去留着的还有几株；没有这一项，还是不知道 */
export function availableStock(stock: FlowerInventory, notes: Ledger): FlowerInventory {
  const result: Record<string, number> = { ...stock };
  for (const [key, note] of Object.entries(notes)) {
    if (key in stock || note.zero) result[key] = Math.max(0, (stock[key] ?? 0) - note.reserve);
  }
  return result;
}

/** 格连商店有卖的，要多少有多少 */
export const withShopFlowers = (stock: FlowerInventory): FlowerInventory =>
  ({ ...stock, ...Object.fromEntries([...SHOP_FLOWER_KEYS].map((key) => [key, Infinity])) });

/** 排阵、杂交拿得出来几株：都照这个数算 */
export const availableFlowers = ({ inventory, ledger }: FlowersAtHand): FlowerInventory => withShopFlowers(availableStock(inventory, ledger));

export type NoteField = 'stock' | 'planted' | 'reserve' | 'picked' | 'reminder';

/** 玩家在花旁边改的一项。`stock` 是手头几株：0 是确实一株也没有，null 是不知道 */
export function withNote(
  { inventory, ledger }: FlowersAtHand, family: FlowerFamilyId, color: FlowerColorId, field: NoteField, value: number | null,
): FlowersAtHand {
  const note = noteOf(ledger, family, color);
  const count = clampQty(value ?? 0);
  const changed = field === 'stock' ? { ...note, zero: value !== null && count === 0 } : { ...note, [field]: count };
  return {
    inventory: field === 'stock' ? updateFlowerStock(inventory, family, color, count) : inventory,
    ledger: { ...ledger, [flowerKey(family, color)]: changed },
  };
}

/** 扫描按名字报的数，换成每种花几株。认不出名字的、没有数的不算；超过上限的按上限记，`capped` 说是哪些 */
export function flowersSeen(byName: Readonly<Record<string, unknown>>): { counts: FlowerInventory; capped: string[] } {
  const counts: Record<string, number> = {};
  const capped: string[] = [];
  for (const { id } of FLOWER_FAMILIES) {
    for (const { color } of getFamilyColorTiers(id)) {
      const qty = byName[getFlowerIconName(id, color)];
      if (typeof qty !== 'number' || !Number.isSafeInteger(qty) || qty <= 0) continue;
      counts[flowerKey(id, color)] = clampQty(qty);
      if (qty > MAX_FLOWER_STOCK) capped.push(`${getFlowerDisplayName(id, color)} ×${qty}`);
    }
  }
  return { counts, capped };
}

type Counts = Readonly<Partial<Record<FlowerColorId, number>>>;

/**
 * 试算里填的当成手头真有的，手头就该是几株：试算的是拿得出来的，所以加回留着的；商店花不计。`pending` 是 null 时没有要改的，
 * 有一样超过上限时也不改。
 */
export function stockFromTrial(
  { inventory, ledger }: FlowersAtHand, family: FlowerFamilyId, trial: Counts,
): { pending: FlowerInventory | null; exceedsStockLimit: boolean } {
  let pending = inventory;
  for (const [color, count] of Object.entries(trial) as [FlowerColorId, number][]) {
    if (isShopFlower(family, color)) continue;
    const held = count + (ledger[flowerKey(family, color)]?.reserve ?? 0);
    if (held > MAX_FLOWER_STOCK) return { pending: null, exceedsStockLimit: true };
    pending = updateFlowerStock(pending, family, color, held);
  }
  return { pending: pending === inventory ? null : pending, exceedsStockLimit: false };
}
