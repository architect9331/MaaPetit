/** 工作台「自动做菜」页签的方案：本机保存，只在这个页签发起时使用 */
import { create } from 'zustand';
import {
  addPlanEntry,
  loadAutoCookPlan,
  movePlanEntry,
  removePlanEntry,
  saveAutoCookPlan,
  sanitizePlan,
  setPlanMaterial,
  setPlanPortions,
  setPlanTarget,
  removeReserve,
  type AutoCookPlan,
  type AutoCookPlanEntry,
  type AutoCookQuality,
  type AutoCookStars,
  type AutoCookTarget,
  type ReserveValue,
} from '@/utils/cookingAutoCookPlan';

interface AutoCookPlanState {
  plan: AutoCookPlan;
  /** 整份替换方案里的菜（编辑组件改完交回来的） */
  setEntries: (entries: AutoCookPlanEntry[]) => void;
  /** 整份替换保留数量 */
  setReserveAll: (reserve: Record<string, ReserveValue>) => void;
  add: (recipe: string, portions?: number, target?: AutoCookTarget) => void;
  remove: (recipe: string) => void;
  move: (recipe: string, offset: -1 | 1) => void;
  setPortions: (recipe: string, portions: number) => void;
  setMaterial: (recipe: string, slot: number, material: string | null) => void;
  setTarget: (recipe: string, target: AutoCookTarget) => void;
  setQuality: (quality: AutoCookQuality) => void;
  setStars: (stars: AutoCookStars) => void;
  /** 设一种食材的保留数量（按星级，见 ReserveEntry）；null 表示从列表里去掉 */
  setReserve: (material: string, value: ReserveValue | null) => void;
  setStopWhenFull: (value: boolean) => void;
  clear: () => void;
}

export const useAutoCookPlanStore = create<AutoCookPlanState>()((set, get) => {
  const update = (change: (plan: AutoCookPlan) => AutoCookPlan) => {
    const plan = sanitizePlan(change(get().plan));
    saveAutoCookPlan(plan);
    set({ plan });
  };
  return {
    plan: loadAutoCookPlan(),
    setEntries: (entries) => update((plan) => ({ ...plan, entries })),
    setReserveAll: (reserve) => update((plan) => ({ ...plan, reserve })),
    add: (recipe, portions, target = 'cook') =>
      update((plan) => ({ ...plan, entries: addPlanEntry(plan.entries, recipe, portions, target) })),
    remove: (recipe) => update((plan) => ({ ...plan, entries: removePlanEntry(plan.entries, recipe) })),
    move: (recipe, offset) => update((plan) => ({ ...plan, entries: movePlanEntry(plan.entries, recipe, offset) })),
    setPortions: (recipe, portions) =>
      update((plan) => ({ ...plan, entries: setPlanPortions(plan.entries, recipe, portions) })),
    setMaterial: (recipe, slot, material) =>
      update((plan) => ({ ...plan, entries: setPlanMaterial(plan.entries, recipe, slot, material) })),
    setTarget: (recipe, target) => update((plan) => ({ ...plan, entries: setPlanTarget(plan.entries, recipe, target) })),
    setQuality: (maxQuality) => update((plan) => ({ ...plan, maxQuality })),
    setStars: (maxStars) => update((plan) => ({ ...plan, maxStars })),
    setReserve: (material, value) =>
      update((plan) => ({
        ...plan,
        reserve: value === null ? removeReserve(plan.reserve, material) : { ...plan.reserve, [material]: value },
      })),
    setStopWhenFull: (stopWhenFull) => update((plan) => ({ ...plan, stopWhenFull })),
    clear: () => update((plan) => ({ ...plan, entries: [] })),
  };
});
