import { useTranslation } from 'react-i18next';
import { cookingMaterialName } from '@/catalog/cookingMaterialName';
import { cookingItems } from '@/catalog/handbookCooking';

/** 食材名，按界面语言 */
export function useItemName() {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  return (id: string) => {
    const item = cookingItems[id];
    return item ? cookingMaterialName(id, item.name, language) : id;
  };
}
