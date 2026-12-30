import { EXTRA_COOKING_LOCALES, resolveExtraCookingLocale } from './cuisineRecipesLocales';
import { VI_MATERIAL_FALLBACK_NAMES } from './cuisineRecipesVi';
import { isVietnameseLanguage, localizedItemName, localizedPackName } from './handbook';
import { cookingItems } from './handbookCooking';

export function cookingMaterialName(id: string | number, name: string, language: string) {
  const extra = resolveExtraCookingLocale(language);
  const translation = isVietnameseLanguage(language)
    ? VI_MATERIAL_FALLBACK_NAMES[name]
    : extra && EXTRA_COOKING_LOCALES[extra].materialFallbacks[name];
  if (extra === 'zh-TW' && translation) return localizedPackName(name, language) ?? translation;
  return localizedItemName(name, translation || cookingItems[String(id)]?.enName, language);
}
