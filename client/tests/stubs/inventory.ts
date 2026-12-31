/** What the host tells of an account's things (`records/inventory/inventory.ts`), as short as a test can say it. The host's own tests say what follows from a scan; here it is given */
import places from '../../../resource/data/item_places.json';
import { MATERIAL_PRICES } from '../../src/catalog/materialPrices';
import { starSlots, type HostInventory, type HostItem, type HostLevel, type Inventory, type LastScan } from '../../src/records/inventory/inventory';

export const AT = '2026-12-22T07:00:00Z';

/** A star level: 5 are there and no more, null is not known, and anything else is as written, not certain unless it says so */
type Told = number | null | Partial<HostLevel>;

export const itemOfLevels = (...levels: readonly Told[]): HostItem => ({
  levels: levels.map((told) => (typeof told === 'number' ? { count: told, sure: true, at: AT } : { count: 0, sure: false, ...told })),
});

type Things = Readonly<Record<string, readonly Told[] | HostItem>>;

/** The numbers in an inventory of a page, which does not see them itself */
export const told = (inventory: Inventory | null | undefined) => inventory as HostInventory | null | undefined;

/** An inventory in which everything else is surely not there */
export const inventoryOf = (things: Things = {}, more: Partial<HostInventory> = {}): HostInventory => ({
  items: Object.fromEntries(Object.entries(things).map(([id, item]) => [id, 'levels' in item ? item : itemOfLevels(...item)])),
  unknown: {}, unrecognized: [], unread_stacks: 0, complete: true, source: 'scan', updated_at: AT, looks: {}, unreadable: [], ...more,
});

type Material = (typeof MATERIAL_PRICES)[number];

/** An inventory in which any other material may be there, or only those that `mayBe` */
export function partlyKnown(things: Things = {}, more: Partial<HostInventory> = {}, mayBe: (material: Material) => boolean = () => true): HostInventory {
  const open = MATERIAL_PRICES.filter((material) => !(material.id in things) && mayBe(material));
  const levels = (id: number) => (starSlots(String(id)) > 1 ? [1, 2, 3] : [0]);
  return inventoryOf(things, { unknown: Object.fromEntries(open.map(({ id }) => [id, levels(id)])), complete: false, ...more });
}

export const scanOf = (more: Partial<LastScan> = {}): LastScan => ({ at: AT, unknown: 0, found: 0, unread: 0, old: 0, ...more });

/**
 * After scans of these tabs with nothing left open, and one of the list at the stove when there are `ingredients`: what they
 * did not show is not there. A null count on a tab was not read; some of what is `given` was given away since
 */
export function afterScans(tabs: Readonly<Record<string, Record<string, number | null>>>, ingredients: Readonly<Record<string, number[]>> | null = null, given: readonly string[] = []): HostInventory {
  const things = Object.fromEntries(Object.values(tabs).flatMap((items) => Object.entries(items)
    .map(([id, count]) => [id, { ...itemOfLevels(count ?? { unread: true, at: AT }), ...(given.includes(id) && { given: true as const }) }])));
  const shown = new Set(Object.entries(places).flatMap(([place, categories]) => (place in tabs ? categories : [])));
  const looks = Object.fromEntries([...Object.keys(tabs), ...(ingredients ? ['ingredients'] : [])].map((place) => [place, scanOf()]));
  return partlyKnown({ ...things, ...ingredients }, { looks, complete: Boolean(ingredients), updated_at: ingredients && AT },
    ({ category, cookingTags }) => !shown.has(category) && !(ingredients && cookingTags?.length));
}
