/** 工作台「自动做菜」和「自动探索」页签的方案：留在这台设备上，分开保存，只在各自的页签发起时使用 */
import { create } from 'zustand';
import type { Recipe } from '@/catalog/recipes';
import {
  AUTO_COOK_PLAN_KEY,
  AUTO_EXPLORE_PLAN_KEY,
  DEFAULT_AUTO_COOK_PLAN,
  DEFAULT_EXPLORE_PLAN,
  asCookPlan,
  asExplorePlan,
  atLeastPortions,
  dropPlanGroup,
  planFormat,
  removePlanEntry,
  sanitizePlan,
  type AutoCookPlan,
  type EditEntries,
  type WantedDish,
} from './cookingAutoCookPlan';
import { explorePlannable, plannable } from './autoCookDishes';
import type { EditReserve } from './cookingPlanReserve';
import type { PlanSettings } from './cookingPlanSettings';
import { createDeviceRecord, createWorkingCopy } from '@/records/device';

/** 每样改动都马上照着用；没存到这台设备上时玩家会看到提示，关掉以后就没有了 */
export interface AutoCookPlanState {
  plan: AutoCookPlan;
  /** 每道至少做这么多份：不到的补足，没有的加在最后，满了就加不进；够了的不动，所以再叫一次什么也不变 */
  atLeast: (wanted: readonly WantedDish[]) => void;
  remove: (recipe: string) => void;
  /** 改方案里的菜：编辑组件说怎么改，从现在存着的改起 */
  editEntries: (edit: EditEntries) => void;
  /** 改单独保留的数量，同上 */
  editReserve: (edit: EditReserve) => void;
  /** 改整份方案的设置，给哪几项改哪几项 */
  change: (settings: Partial<Omit<PlanSettings, 'reserve'>>) => void;
  /** 食材组删掉后，从用到它的格子里去掉 */
  dropGroup: (ref: string) => void;
  /** 去掉页面上看到的菜，设置留着 */
  clear: () => void;
}

/** 一个页签的方案存在这台设备上的那一份 */
export const planRecord = (
  key: string = AUTO_COOK_PLAN_KEY,
  accept: (recipe: Recipe) => boolean = plannable,
  defaults: AutoCookPlan = DEFAULT_AUTO_COOK_PLAN,
) => createDeviceRecord(key, planFormat(accept, defaults));

/** ``shape`` 在每次保存前整理方案（自动探索：每道菜都只探索）；``accept`` 是能放进来的菜；``defaults`` 是没保存过时的设置 */
function createPlanStore(
  key: string,
  shape: (plan: AutoCookPlan) => AutoCookPlan = (plan) => plan,
  accept: (recipe: Recipe) => boolean = plannable,
  defaults: AutoCookPlan = DEFAULT_AUTO_COOK_PLAN,
) {
  return create<AutoCookPlanState>()((set, get) => {
    const copy = createWorkingCopy(planRecord(key, accept, defaults), (plan) => set({ plan: shape(plan) }));
    const update = (change: (plan: AutoCookPlan) => AutoCookPlan) => copy.change((plan) => shape(sanitizePlan(change(shape(plan)), accept, defaults)));
    const editEntries = (edit: EditEntries) => update((plan) => ({ ...plan, entries: edit(plan.entries) }));
    return {
      plan: shape(copy.read()),
      atLeast: (wanted) => editEntries((entries) => atLeastPortions(entries, wanted)),
      remove: (recipe) => editEntries((entries) => removePlanEntry(entries, recipe)),
      editEntries,
      editReserve: (edit) => update((plan) => ({ ...plan, reserve: edit(plan.reserve) })),
      change: (settings) => update((plan) => ({ ...plan, ...settings })),
      dropGroup: (ref) => editEntries((entries) => dropPlanGroup(entries, ref)),
      clear: () => {
        const shown = new Set(get().plan.entries.map(({ recipe }) => recipe));
        editEntries((entries) => entries.filter(({ recipe }) => !shown.has(recipe)));
      },
    };
  });
}

export const useAutoCookPlanStore = createPlanStore(AUTO_COOK_PLAN_KEY, asCookPlan);

/** 「自动探索」页签：只放还没学会的菜（也可以是自由烹饪专属的菜），每道只探索 */
export const useExplorePlanStore = createPlanStore(AUTO_EXPLORE_PLAN_KEY, asExplorePlan, explorePlannable, DEFAULT_EXPLORE_PLAN);
