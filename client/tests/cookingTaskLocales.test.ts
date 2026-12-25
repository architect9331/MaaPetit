import { expect, it } from 'vitest';
import i18n from '@/i18n';
import { CUISINE_RECIPES, getRecipeName, getRecipeNote, getSlotLabel } from '@/catalog/cuisineRecipes';
import { cookingMaterialName } from '@/catalog/cookingMaterialName';
import { MATERIAL_PRICES } from '@/catalog/materialPrices';
import overlay from '../../resource/data/cooking_overlay.json';
import vi from '../../resource/i18n/vi_vn.json';

it('translates the cooking tasks, options and UID overlay into Vietnamese', () => {
  expect(vi['task.auto_cook.label']).toBe('Tự động nấu ăn');
  expect(vi['task.recipe_explore.label']).toBe('Khám phá và gợi ý công thức');
  expect(vi['option.AutoCook_Scope.label']).toBe('Món cần nấu');
  expect(vi['setting.uid_cover.label']).toBe('Che UID');
});

it.for(overlay.languages)('keeps the %s native overlay in sync with the workbench', async (lang, { onTestFinished }) => {
  const previous = i18n.language;
  onTestFinished(async () => { await i18n.changeLanguage(previous); });
  await i18n.changeLanguage(lang);
  const index = overlay.languages.indexOf(lang);
  const words: Record<string, string[]> = overlay.messages;
  const { localizedPackName } = await import('@/catalog/handbook');
  const translated = (name: string) => words[name]?.[index] ?? localizedPackName(name, lang);
  for (const name of ['和煦花果茶', '甜饼果茶']) {
    const recipe = CUISINE_RECIPES.find(item => item.name === name)!;
    expect(translated(name)).toBe(getRecipeName(recipe));
    if (recipe.note) expect(translated(recipe.note)).toBe(getRecipeNote(recipe));
    const slot = recipe.ingredients[0];
    expect(translated(slot.label)).toBe(getSlotLabel(slot));
  }
  const salmon = MATERIAL_PRICES.find(item => item.name === '鲑鱼')!;
  expect(translated(salmon.name)).toBe(cookingMaterialName(salmon.id, salmon.name, lang));
});
