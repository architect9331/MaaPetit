import i18n from '@/i18n';
import { getRecipeSourceShortTag, getZeroSlotHint } from '@/components/CookingCatalogCards';
import { EXTRA_COOKING_LOCALES, resolveExtraCookingLocale } from '@/utils/cuisineRecipesLocales';
import { VI_MATERIAL_FALLBACK_NAMES } from '@/utils/cuisineRecipesVi';
import { cookingItems } from '@/utils/handbookCooking';
import { cookingMaterialName } from '@/utils/cookingMaterialName';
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

it('uses translated names for basic ingredients outside the handbook packs', () => {
  for (const name of ['苹果', '李子', '牛油果', '芒果', '仙人掌果', '竹笋', '肉', '蛋', '奶']) {
    const [id, item] = Object.entries(cookingItems).find(([, entry]) => entry.name === name)!;
    expect(cookingMaterialName(id, name, 'en-US')).toBe(item.enName);
    expect(cookingMaterialName(id, name, 'vi-VN')).toBe(VI_MATERIAL_FALLBACK_NAMES[name]);
    for (const lang of ['ja-JP', 'ko-KR']) {
      // Some translations, such as Japanese 肉, are identical to the source.
      const locale = resolveExtraCookingLocale(lang)!;
      expect(cookingMaterialName(id, name, lang)).toBe(EXTRA_COOKING_LOCALES[locale].materialFallbacks[name]);
    }
  }
});

it('covers 150/165 recipes with source short tags (including zh-TW NPC fallback) and formats 0-slot hints', async ({ onTestFinished }) => {
  const previous = i18n.language;
  onTestFinished(async () => { await i18n.changeLanguage(previous); });
  await i18n.changeLanguage('zh-CN');
  const t = i18n.t;
  const covered = CUISINE_RECIPES.filter((r) => getRecipeSourceShortTag(r, 'zh-CN', t) !== null);
  expect(covered).toHaveLength(150);

  const byName = new Map(CUISINE_RECIPES.map((r) => [r.name, r]));
  expect(getRecipeSourceShortTag(byName.get('梦幻水果烤虾拼盘')!, 'zh-CN', t)).toBe('Lv.8');
  expect(getRecipeSourceShortTag(byName.get('潮汐优格')!, 'zh-CN', t)).toBe('纳蕾娜');
  expect(getRecipeSourceShortTag(byName.get('潮汐优格')!, 'zh-TW', t)).toBe('納蕾娜');
  expect(getRecipeSourceShortTag(byName.get('潮汐优格')!, 'en-US', t)).toBe('Nerina');
  expect(getRecipeSourceShortTag(byName.get('奇迹盛宴大烤串')!, 'zh-CN', t)).toBe('Lv.4+');
  expect(getRecipeSourceShortTag(byName.get('原香醇麦蛋糕')!, 'zh-CN', t)).toBe('莫白生日');
  expect(getRecipeSourceShortTag(byName.get('阳光菠菠蛋糕')!, 'zh-TW', t)).toBe('格連生日');
  expect(getRecipeSourceShortTag(byName.get('甜饼果茶')!, 'zh-CN', t)).toBe('任务获得');
  expect(getRecipeSourceShortTag(byName.get('姜饼曲奇')!, 'zh-CN', t)).toBe('星礼节');
  expect(getRecipeSourceShortTag(byName.get('家常什锦砂锅')!, 'zh-CN', t)).toBeNull();
  expect(getRecipeSourceShortTag(byName.get('神秘的菜')!, 'zh-CN', t)).toBeNull();

  expect(getZeroSlotHint(byName.get('奇迹盛宴大烤串')!, t)).toBe('制作任意烧烤概率触发');
  expect(getZeroSlotHint(byName.get('神秘的菜')!, t)).toBe('异常搭配概率产出');
});
