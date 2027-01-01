import {
  FLOWER_FAMILIES,
  TRIAL_RECIPES,
  getFamilyRecipes,
  getFlowerQualityIndex,
  getFlowerZhDisplayName,
  type FlowerFamilyId,
  type FlowerRecipe,
} from '@/catalog/flowerHybrid';

export const labelFamilies = FLOWER_FAMILIES.filter(family => getFamilyRecipes(family.id).length);

// The additional bellflower route in BWIKI is experimental in the planner.
// Display it here only; it must not alter any placement or solver defaults.
export function pairRoutes(family: FlowerFamilyId) {
  const routes = getFamilyRecipes(family);
  if (family === 'bellflower') {
    routes.push(
      ...TRIAL_RECIPES.filter(
        r =>
          r.family === family &&
          r.parentA === 'rose_pink' &&
          r.parentB === 'rose_pink' &&
          r.result === 'starlace',
      ),
    );
  }
  return routes.sort(
    (a, b) => getFlowerQualityIndex(family, b.result) - getFlowerQualityIndex(family, a.result),
  );
}

export function pairCount(stock: Record<string, number>, recipe: FlowerRecipe, seeds: boolean) {
  const { family, parentA, parentB } = recipe;
  function total(color: typeof parentA) {
    const name = getFlowerZhDisplayName(family, color);
    const stages = ['株', name.endsWith('冰凌花') ? '苞' : '花苞'];
    if (seeds) stages.push('种子');
    const confirmed = stages.map(stage => stock[name + stage]).filter(q => q >= 0);
    return confirmed.length ? confirmed.reduce((a, b) => a + b, 0) : null;
  }
  const a = total(parentA),
    b = total(parentB);
  if (a === null || b === null) return null;
  return parentA === parentB ? Math.floor(a / 2) : Math.min(a, b);
}
