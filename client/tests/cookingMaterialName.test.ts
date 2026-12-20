import { expect, it } from 'vitest';
import { EXTRA_COOKING_LOCALES, resolveExtraCookingLocale } from '@/utils/cuisineRecipesLocales';
import { VI_MATERIAL_FALLBACK_NAMES } from '@/utils/cuisineRecipesVi';
import { cookingItems } from '@/utils/handbookCooking';
import { cookingMaterialName } from '@/utils/cookingMaterialName';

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
