import { beforeEach, describe, expect, it, vi } from 'vitest';
import { collectedIngredients } from '../src/utils/albumProgress';
import { creatures } from '../src/utils/handbookCreatures';
import { CROP_CATALOG } from '../src/utils/cropPlantingData';
import { flowerTargets } from '../src/utils/handbookFlowers';
import { flowerKey } from '../src/utils/flowerHybrid';
import { MATERIAL_PRICES } from '../src/utils/materialPrices';
import atlasSlots from '../../resource/data/cuisine_slot_items.json';

const values = new Map<string, string>();

beforeEach(() => {
  values.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
});

const material = (name: string) => MATERIAL_PRICES.find((item) => item.name === name)!;

describe('collected ingredients for the cooking inventory scan', () => {
  it('reports nothing when no handbook progress was saved', () => {
    expect(collectedIngredients()).toEqual({ items: [], categories: [] });
  });

  it('maps owned creatures, crops and flowers to material ids and lists only saved groups', () => {
    const fish = creatures.find((c) => c.names['zh-CN'] === '罗非鱼')!;
    const insect = creatures.find((c) => c.kind === 'insect')!;
    values.set('maapetit-creature-owned-v1', JSON.stringify([fish.id, insect.id]));
    const tomato = CROP_CATALOG.flatMap((c) => c.fruits).find((f) => f.name === '番茄')!;
    values.set('maapetit-crop-owned-v1', JSON.stringify([tomato.id]));

    const result = collectedIngredients();
    expect(result.categories).toEqual(['aquatic', 'coastal', 'crop']);
    expect(result.items).toEqual([String(material('罗非鱼').id), String(material('番茄').id)].sort());
  });

  it('treats corrupt progress as unknown rather than empty', () => {
    values.set('maapetit-flower-owned-v1', '{bad');
    expect(collectedIngredients().categories).toEqual([]);
  });

  it('can reach every album-covered ingredient used in recipes', () => {
    values.set('maapetit-creature-owned-v1', JSON.stringify(creatures.map((c) => c.id)));
    values.set('maapetit-crop-owned-v1', JSON.stringify(CROP_CATALOG.flatMap((c) => c.fruits.map((f) => f.id))));
    values.set('maapetit-flower-owned-v1', JSON.stringify([...flowerTargets.values()].map(({ family, color }) => flowerKey(family, color))));
    const reached = new Set(collectedIngredients().items);
    const used = new Set(Object.values(atlasSlots as Record<string, string[][]>).flat(2));
    expect(used.size).toBeGreaterThan(150);
    const missing = MATERIAL_PRICES
      .filter((m) => ['aquatic', 'coastal', 'crop', 'flower'].includes(m.category) && used.has(m.name))
      .filter((m) => !reached.has(String(m.id)))
      .map((m) => m.name);
    expect(missing).toEqual([]);
  });
});
