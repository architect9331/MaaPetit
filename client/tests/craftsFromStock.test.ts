/** How many pieces of furniture the materials give, and what is short: the crafting queue, the gift plan and whoever asks next get one answer */
import { describe, expect, it } from 'vitest';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import { getMaterialByName } from '@/catalog/materialPrices';
import { estimateCrafts } from '@/records/craftQueue/craftQueue';
import { checkCrafts, craftsFromStock, piecesOf, shortBy, type WantedCraft } from '@/records/crafts/craftsFromStock';
import { heldForDish, type Inventory } from '@/records/inventory/inventory';
import { inventoryOf, partlyKnown } from './stubs/inventory';

const swing = furnitureCatalog.items.find(({ name }) => name === '拾穗黄昏秋千')!; // 奇异小麦 ×3, 杉木 ×5
const [WHEAT, FIR] = ['奇异小麦', '杉木'].map((name) => String(getMaterialByName(name)!.id));
const swings = (count: number) => ({ id: String(swing.id), craft: swing.craft!, count });
const short = (inventory: Inventory | null, count: number) =>
  Object.fromEntries(checkCrafts([swings(count)], inventory).needs.map((need) => [need.material, shortBy(need)]));

describe('the materials at hand', () => {
  it('are enough, not enough, or nobody can say', () => {
    const inventory = partlyKnown({ [WHEAT]: [7], [FIR]: [{ count: 5, unread: true }] });
    expect(checkCrafts([swings(3)], inventory).pieces.get(String(swing.id))).toEqual({ known: 1, possible: 2 });
    expect(short(inventory, 3)).toEqual({ [WHEAT]: 2, [FIR]: null });
    expect(short(inventory, 1)).toEqual({ [WHEAT]: 0, [FIR]: 0 });
    expect(short(null, 1)).toEqual({ [WHEAT]: null, [FIR]: null });
  });

  it('go to whoever comes first, as in the game', () => {
    const inventory = inventoryOf({ [WHEAT]: [10], [FIR]: [99] });
    const other = { id: 'other', craft: { [WHEAT]: 2 }, count: 3 };
    const pieces = (...wanted: Parameters<typeof checkCrafts>[0][]) => wanted.map((lines) => Object.fromEntries(checkCrafts(lines, inventory).pieces));
    expect(pieces([swings(2), other], [other, swings(2)])).toEqual([
      { [swing.id]: { known: 2, possible: 2 }, other: { known: 2, possible: 2 } }, { other: { known: 3, possible: 3 }, [swing.id]: { known: 1, possible: 1 } },
    ]);
    expect(checkCrafts([swings(2), other], inventory).needs).toContainEqual({ material: WHEAT, need: 12, have: { known: 10, possible: 10 } });
  });

  // 鱼形沙包 takes 5 wood, 5 stone and a 食蚊鱼, 映央小圆桌 only 5 wood. The stone gives one sandbag, and nobody knows of the fish
  it('are left for the next in the queue as far as those before it cannot need them', () => {
    const [sandbag, table] = [1977, 1516].map((id) => furnitureCatalog.byId.get(String(id))!);
    const [wood, stone, fish] = ['30104', '30128', '41006'];
    const queue = [{ id: String(sandbag.id), craft: sandbag.craft!, count: 2 }, { id: String(table.id), craft: table.craft!, count: 1 }];
    const pieces = (woods: number, counted: Record<string, number[]> = {}) =>
      Object.fromEntries(checkCrafts(queue, partlyKnown({ [wood]: [woods], [stone]: [5], ...counted })).pieces);
    expect(pieces(10)).toEqual({ [sandbag.id]: { known: 0, possible: 1 }, [table.id]: { known: 1, possible: 1 } });
    // Whether the wood is enough for both, the fish decide
    expect(pieces(5)).toEqual({ [sandbag.id]: { known: 0, possible: 1 }, [table.id]: { known: 0, possible: 1 } });
    expect([[0, 0, 0], [1, 0, 0]].map((fishes) => pieces(5, { [fish]: fishes })[table.id])).toEqual([{ known: 1, possible: 1 }, { known: 0, possible: 0 }]);
  });

  it('give no more and no fewer pieces than it says, whatever the counts are that nobody knows', () => {
    const MATERIALS = ['a', 'b', 'c'];
    /** The queue as the game works through it, once every count is known */
    const make = (wanted: readonly WantedCraft[], stock: Readonly<Record<string, number>>) => {
      const left = { ...stock };
      return wanted.map(({ craft, count }) => {
        const made = Math.min(count, ...Object.entries(craft).map(([material, each]) => Math.floor(left[material] / each)));
        for (const [material, each] of Object.entries(craft)) left[material] -= made * each;
        return made;
      });
    };
    // The same every time: a linear congruential generator
    let seed = 20261226;
    const below = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
    let open = 0;
    for (let round = 0; round < 3000; round++) {
      const held = Object.fromEntries(MATERIALS.map((material) => {
        const known = below(9);
        return [material, { known, possible: below(2) ? known : below(2) ? known + below(6) : Infinity }];
      }));
      const wanted = Array.from({ length: 1 + below(3) }, (_, index) => ({
        id: `${index}`, count: 1 + below(3), craft: Object.fromEntries(MATERIALS.filter(() => below(3)).map((material) => [material, 1 + below(3)])),
      })).filter(({ craft }) => Object.keys(craft).length);
      const said = piecesOf(wanted, (material) => held[material]);
      // More than the whole queue takes changes nothing
      const all = (material: string) => wanted.reduce((sum, { craft, count }) => sum + (craft[material] ?? 0) * count, 0);
      const counts = (material: string) => {
        const { known, possible } = held[material];
        return Array.from({ length: Math.min(possible, known + all(material)) - known + 1 }, (_, more) => known + more);
      };
      for (const a of counts('a')) for (const b of counts('b')) for (const c of counts('c')) {
        const made = make(wanted, { a, b, c });
        const outside = wanted.filter(({ id }, index) => made[index] < said.get(id)!.known || made[index] > said.get(id)!.possible);
        expect(outside, JSON.stringify({ wanted, held, really: { a, b, c }, made, said: [...said] })).toEqual([]);
      }
      open += [...said.values()].filter(({ known, possible }) => known !== possible).length;
    }
    expect(open).toBeGreaterThan(500);
  });

  it('are counted alike by the queue and the gift plan', () => {
    for (const [wheat, made] of [[2, false], [3, true]] as const) {
      const inventory = inventoryOf({ [WHEAT]: [wheat], [FIR]: [5] });
      expect(craftsFromStock([swing], inventory).has(swing)).toBe(made);
      expect(estimateCrafts(furnitureCatalog, [{ id: String(swing.id), count: 1 }], inventory).possible.get(String(swing.id))).toBe(Number(made));
    }
  });

  it('may be more than were counted while a stack at the stove was not recognized, as for a dish: that is not called short', () => {
    const inventory = inventoryOf({ [WHEAT]: [{ count: 3, sure: true, maybe: true }], [FIR]: [99] }, { unread_stacks: 1 });
    expect([short(inventory, 3), short(inventory, 1)]).toEqual([{ [WHEAT]: null, [FIR]: 0 }, { [WHEAT]: 0, [FIR]: 0 }]);
    expect(heldForDish(inventory, WHEAT).possible).toBe(Infinity);
    const [wheat] = estimateCrafts(furnitureCatalog, [{ id: String(swing.id), count: 3 }], inventory).materials.filter(({ name }) => name === '奇异小麦');
    expect(wheat).toEqual({ name: '奇异小麦', need: 9, have: 3, more: true, short: false });
  });
});
