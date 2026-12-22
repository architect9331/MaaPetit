import { expect, it } from 'vitest';
import i18n from '@/i18n';
import { CUISINE_RECIPES, getRecipeName, getRecipeNote, getSlotLabel } from '@/utils/cuisineRecipes';
import { cookingMaterialName } from '@/utils/cookingMaterialName';
import { MATERIAL_PRICES } from '@/utils/materialPrices';
import overlay from '../../resource/data/cooking_overlay_vi.json';
import en from '../../resource/i18n/en_us.json';
import vi from '../../resource/i18n/vi_vn.json';

it('translates the cooking tasks, options and UID overlay into Vietnamese', () => {
  const required = Object.keys(en).filter((key) =>
    /^(task\.(cooking_|auto_cook|recipe_explore)|option\.(AutoCook_|RecipeExplore_|TaskUidMask)|setting\.uid_cover)/.test(key),
  );
  expect(required.filter((key) => !vi[key as keyof typeof vi]?.trim())).toEqual([]);
});

it('keeps the native Vietnamese overlay in sync with the workbench catalog', async ({ onTestFinished }) => {
  const previous = i18n.language;
  onTestFinished(async () => { await i18n.changeLanguage(previous); });
  await i18n.changeLanguage('vi-VN');
  const words: Record<string, string> = overlay;
  for (const recipe of CUISINE_RECIPES) {
    expect(words[recipe.name], recipe.name).toBe(getRecipeName(recipe));
    if (recipe.note) expect(words[recipe.note], recipe.note).toBe(getRecipeNote(recipe));
    for (const slot of recipe.ingredients) expect(words[slot.label], slot.label).toBe(getSlotLabel(slot));
  }
  for (const item of MATERIAL_PRICES.filter(item => item.cookingTags?.length)) {
    expect(words[item.name], item.name).toBe(cookingMaterialName(item.id, item.name, 'vi-VN'));
  }
});
