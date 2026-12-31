import { AUTO_COOK_MAX_DISHES, AUTO_COOK_MAX_PORTIONS } from '@/records/cookingPlan/cookingAutoCookPlan';
import { startAutoCook } from '@/flows/autoCook';
import type { TaskPage } from '../pages';

export default {
  start: () => startAutoCook({}),
  most: { dishes: AUTO_COOK_MAX_DISHES, portions: AUTO_COOK_MAX_PORTIONS },
} satisfies TaskPage;
