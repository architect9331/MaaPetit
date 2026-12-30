/** What is set in the filters of the recipe list. Their controls are in CookingRecipeFilters.tsx */
import { useState } from 'react';
import type { HandbookLayout } from '@/components/ui/HandbookUI';
import { NO_FILTERS, type RecipeFilters } from '@/records/recipeFilters';

const KEYS = Object.keys(NO_FILTERS) as (keyof RecipeFilters)[];
/** What has its control outside the panel */
const OUTSIDE_PANEL: readonly (keyof RecipeFilters)[] = ['query', 'itemId', 'category', 'sortBy'];
const isSet = (filters: RecipeFilters, key: keyof RecipeFilters) =>
  JSON.stringify(filters[key]) !== JSON.stringify(NO_FILTERS[key]);

/** 「筛选」面板里生效的条件数，面板收起时显示在按钮上 */
export function panelFilterCount(filters: RecipeFilters): number {
  return KEYS.filter((key) => !OUTSIDE_PANEL.includes(key) && isSet(filters, key)).length;
}

/** Whether there is anything to reset */
export function isFiltered(filters: RecipeFilters): boolean {
  return KEYS.some((key) => isSet({ ...filters, query: filters.query.trim() }, key));
}

/** The workbench holds this, so that it outlives switching tabs, opening a detail and closing the workbench. `hasInventory` is null while that is still being read */
export function useRecipeFilters(hasInventory: boolean | null) {
  const [filters, setFilters] = useState(NO_FILTERS);
  const [panelOpen, setPanelOpen] = useState(false);
  const [layout, setLayout] = useState<HandbookLayout>('grid');
  const change = (patch: Partial<RecipeFilters>) => setFilters((current) => ({ ...current, ...patch }));
  // 切到没有库存的账号时「库存可做」按钮会隐藏，这里一并关掉这个筛选，免得列表变空又看不到是谁筛掉的
  if (hasInventory === false && filters.cookableOnly) change({ cookableOnly: false });
  return {
    filters,
    change,
    /** Clears every condition; with an item, only the dishes that can use it are left */
    reset: (itemId: string | null = null) => setFilters({ ...NO_FILTERS, itemId }),
    panelOpen,
    setPanelOpen,
    layout,
    setLayout,
  };
}
export type RecipeFilterState = ReturnType<typeof useRecipeFilters>;
