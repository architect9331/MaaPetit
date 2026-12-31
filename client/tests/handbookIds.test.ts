/**
 * The marks call a thing by its number in the game, and a flower by a short name of ours. The agent reads them by itself, to know which ingredients
 * an account surely does not have (`cooking/collected.py`): when a name leads to another ingredient there, the scan at the stove does not know what it sees.
 */
import { expect, it } from 'vitest';
import flowerIds from '../../resource/data/flower_ids.json';
import { creatures, type CreatureKind } from '@/catalog/handbookCreatures';
import { cropHandbook } from '@/catalog/handbookCrops';
import { flowerHandbook, flowerTargets } from '@/catalog/handbookFlowers';
import { MATERIAL_PRICES, getMaterialByName, type MaterialCategory } from '@/catalog/materialPrices';
import { CROP_CATALOG } from '@/catalog/cropPlantingData';
import { flowerKey, getFlowerIconName } from '@/catalog/flowerHybrid';

const CATEGORY: Record<CreatureKind, MaterialCategory> = { fish: 'aquatic', shore: 'coastal', insect: 'terrestrial' };
/** The numbers of all materials of a category */
const all = (category: MaterialCategory) => MATERIAL_PRICES.filter((material) => material.category === category).map(({ id }) => id).sort();

it('calls a creature and a crop by the number of the material that it is', () => {
  for (const { id, kind, names } of creatures) expect(getMaterialByName(names['zh-CN']), id).toMatchObject({ id: Number(id), category: CATEGORY[kind] });
  for (const { id, name } of CROP_CATALOG.flatMap(({ fruits }) => fruits)) expect(getMaterialByName(name), name).toMatchObject({ id, category: 'crop' });
  for (const kind of ['fish', 'shore'] as const) expect(creatures.filter((item) => item.kind === kind).map(({ id }) => Number(id)).sort()).toEqual(all(CATEGORY[kind]));
  expect([...cropHandbook.ids].sort()).toEqual(all('crop'));
});

it('has the number of every flower in resource/data/flower_ids.json, by the name from before as well', () => {
  const ids = Object.fromEntries([...flowerTargets.values()].map(({ family, color }) => [flowerKey(family, color), getMaterialByName(getFlowerIconName(family, color))?.id]));
  const before = Object.fromEntries(Object.entries(flowerHandbook.renamed).map(([old, name]) => [old, ids[name]]));
  expect(flowerIds).toEqual({ ...ids, ...before });
  expect(Object.values(ids).sort()).toEqual(all('flower'));
});
