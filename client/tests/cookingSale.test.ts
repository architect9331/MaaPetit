import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CookingHandbookDetail } from '../src/components/handbook/CookingHandbookDetail';
import { expect, it } from 'vitest';
import { CUISINE_RECIPES } from '../src/utils/cuisineRecipes';
import { perfectSale, saleIngredients } from '../src/utils/cookingSale';
import { MATERIAL_PRICES, getMaterialSellPrice } from '../src/utils/materialPrices';

it('rounds once after summing the two-star fish and apple', () => {
  const recipe = CUISINE_RECIPES.find(r => r.id === '果香鱼壶')!;
  const [apple, fish] = saleIngredients(recipe, { 0: 30161, 1: 41010 });
  expect(perfectSale(getMaterialSellPrice(apple!) + getMaterialSellPrice(fish!, 2)))
    .toEqual({ tenths: 516, sale: 52, adjustment: 0.4 });
  expect(saleIngredients(recipe, { 0: 41010, 1: 30161 })).toEqual([undefined, undefined]);
});

it('finds optimal rounding across all fish and star prices with a 2 Dough fruit', () => {
  const prices = MATERIAL_PRICES.filter(m => m.cookingTags?.includes('any_fish')).flatMap(m => m.sellPrices);
  expect(prices.length).toBeGreaterThan(0);
  for (const price of prices) {
    expect(perfectSale(price + 2).adjustment === 0.4).toBe([1, 6].includes(price % 10));
  }
  expect([40, 41, 42, 43, 44].map(p => perfectSale(p + 2).adjustment)).toEqual([-0.4, 0.4, 0.2, 0, -0.2]);
});

it('renders the sale picker without workbench selection callbacks', () => {
  const recipe = CUISINE_RECIPES.find(r => r.id === '果香鱼壶')!;
  const html = renderToStaticMarkup(createElement(CookingHandbookDetail, {
    recipe, owned: new Set<string>(), buff: null,
    onToggleOwned: () => {}, onRecipe: () => {}, onIngredient: () => {},
  }));
  const section = html.match(/<details[^>]*>.*?<\/details>/s)?.[0] ?? '';
  expect(section.match(/aria-haspopup="listbox"/g)).toHaveLength(2);
});
