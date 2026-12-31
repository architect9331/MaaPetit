import data from '@/data/handbook/flowerHairDye.json';
import { flowerTargets, getFlowerDetails } from './handbookFlowers';

// Dye colours are independent of the flower's appearance and breeding colour.
// https://gameta.gg/petit-planet/zh-hans/flowers/ and https://planettender.com/zh/flowers/hair-dye
export const DYE_COLORS = ['white', 'red', 'pink', 'purple', 'blue', 'cyan', 'green', 'yellow', 'orange', 'black'] as const;
export type DyeColor = typeof DYE_COLORS[number];
export interface DyeRecipe {
  a: DyeColor;
  b: DyeColor;
  result: DyeColor;
}

const recipes = data.recipes as DyeRecipe[];
// Six reference swatches per family, in the order shown by Gameta's hair dye chart.
export const DYE_SHADES: Readonly<Record<DyeColor, readonly string[]>> = data.shades;

// The chart mirrors the same 45 recipes used by the two lookups. No same-color formula.
const matrix = new Map<DyeColor, Map<DyeColor, DyeColor>>(DYE_COLORS.map(color => [color, new Map()]));
for (const { a, b, result } of recipes) {
  matrix.get(a)?.set(b, result);
  matrix.get(b)?.set(a, result);
}

export function getDyeResult(a: DyeColor, b: DyeColor) {
  return matrix.get(a)?.get(b);
}

const dyeColors = data.flowers as Readonly<Record<string, readonly DyeColor[]>>;
const costs = new Map([[2, 30], [12, 3], [48, 2], [240, 1]]);

export function getDyeCost(price: number) {
  return costs.get(price);
}

export function getFlowerDyeColors(sourceId: string): readonly DyeColor[] {
  return dyeColors[sourceId] ?? [];
}

export const dyeFlowers = Array.from(flowerTargets).flatMap(([sourceId, { family, color }]) => {
  const details = getFlowerDetails(family, color);
  const colors = getFlowerDyeColors(sourceId);
  const cost = details && getDyeCost(details.price);
  if (!details || !cost || !colors.length) return [];
  return [{ sourceId, family, color, colors, cost, price: details.price, quality: details.quality }];
});
export type DyeFlower = typeof dyeFlowers[number];

const flowersById = new Map(dyeFlowers.map(flower => [flower.sourceId, flower]));

export function getDyeFlower(sourceId: string) {
  return flowersById.get(sourceId);
}

export function getFlowersByDyeColor(color: DyeColor, order: 'cost' | 'singleFirst' = 'cost') {
  return dyeFlowers.filter(flower => flower.colors.includes(color)).sort((a, b) =>
    order === 'singleFirst' ? a.colors.length - b.colors.length : a.cost - b.cost);
}

export function getDyeRecipesByTarget(target: DyeColor) {
  return recipes.filter(recipe => recipe.result === target);
}

// Each unordered pair occurs once. Keep distinct recipes even if they yield the same hair colour.
export function getDyeResultsByFlowers(first: string, second?: string) {
  const left = getFlowerDyeColors(first);
  const right = second === undefined ? DYE_COLORS : getFlowerDyeColors(second);
  return recipes.filter(({ a, b }) =>
    (left.includes(a) && right.includes(b)) || (left.includes(b) && right.includes(a)));
}
