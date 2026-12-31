import data from '@/data/handbook/cropDetails.json';
import { RECIPES, expandPantrySelection, type CookingTag } from './recipes';
import { cookingDetails } from './handbookCooking';
import { CROP_CATALOG } from './cropPlantingData';

interface CropDetails {
  enName: string;
  twName: string;
  ingredientId: string;
  maxFruits: number;
  seasonRaw: string;
  seedName: string;
  seedEnName: string;
  seedShop: { name: string; prices: number[]; currency: string }[];
  fruits: Record<string, number>;
}

export const cropDetails: Readonly<Record<string, CropDetails>> = data.crops;

/** What can be marked as collected, and what the record of the marks calls it (`records/marks/handbookMarks.ts`) */
export const cropHandbook = { id: 'crop', ids: new Set(CROP_CATALOG.flatMap(({ fruits }) => fruits.map(({ id }) => id))) };

export function recipesForCrop(seedId: number) {
  const crop = cropDetails[seedId];
  if (!crop) return [];
  const ingredientId = crop.ingredientId.replaceAll('-', '_') as CookingTag;
  const pantry = expandPantrySelection([ingredientId]);
  const fruitIds = new Set(Object.values(crop.fruits).map(String));
  return RECIPES.filter((recipe) => {
    const detail = cookingDetails[recipe.name];
    if (detail?.slotItems.some((slot) => slot.some((id) => fruitIds.has(id)))) return true;
    return recipe.ingredients.some((slot) => slot.accepts.includes(ingredientId) ||
      (!detail && slot.accepts.some((accepted) => pantry.has(accepted))));
  });
}
