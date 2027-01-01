import { savedText, saveText } from '@/records/device';
import type { Policy } from './dishShopPlan';
import type { DishScan } from './dishShopReport';

export interface DishDraft {
  mode: Policy['mode'];
  values: Record<Policy['mode'], string>;
  buff: boolean;
  miracle: boolean;
  edits: ReadonlyMap<string, number>;
}

const DISH_SETTINGS = 'maapetit.dishShop';

export function restoreDraft(initial: DishDraft, food: DishScan | null) {
  const draft = { ...initial };
  let foodElapsedMs: number | null = null;
  try {
    const saved = JSON.parse(savedText(DISH_SETTINGS) ?? 'null');
    if (saved?.mode === 'ratio' || saved?.mode === 'reserve') draft.mode = saved.mode;
    if (typeof saved?.buff === 'boolean') draft.buff = saved.buff;
    if (typeof saved?.miracle === 'boolean') draft.miracle = saved.miracle;
    for (const mode of ['ratio', 'reserve'] as const) {
      const value = saved?.values?.[mode];
      if (typeof value === 'string' && value.trim() && Number.isFinite(+value) && +value >= 0) {
        draft.values = { ...draft.values, [mode]: value };
      }
    }
    if (food && saved?.scan === food.scan) {
      if (Number.isFinite(saved.elapsedMs) && saved.elapsedMs >= 0) foodElapsedMs = saved.elapsedMs;
      const edits = new Map<string, number>();
      for (const dish of food.dishes) {
        for (const price of new Set(dish.prices)) {
          const key = dish.slot + '/' + price;
          const count = saved.edits?.[key];
          if (Number.isSafeInteger(count) && count >= 0) edits.set(key, count);
        }
      }
      draft.edits = edits;
    }
  } catch { /* Storage may be unavailable. The scan is still usable. */ }
  return { draft, foodElapsedMs };
}

export function saveDraft(draft: DishDraft, food: DishScan, foodElapsedMs: number | null) {
  try {
    saveText(DISH_SETTINGS, JSON.stringify({
      ...draft, edits: Object.fromEntries(draft.edits), scan: food.scan,
      elapsedMs: foodElapsedMs ?? undefined,
    }));
  } catch { /* A storage failure must not interrupt the shop task. */ }
}
