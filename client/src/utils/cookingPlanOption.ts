/**
 * 自动流里「自动做菜（重构版）」的「菜谱清单」和「保留数量」选项（input_type
 * `cooking_plan`、`cooking_reserve`）。
 *
 * 选项值是 JSON 文本，形状和工作台「自动做菜」页签交给智能体的 `plan`、`reserve` 参数相同
 * （见 cookingAutoCookPlan.ts 的 autoCookParams），智能体用同一套解析：
 * - 菜谱清单：`[{"recipe": 菜谱 id, "portions": 0～999, "materials": [每格的材料 id 或 null], "target": "unlock"}]`，
 *   portions 为 0 表示做到食材用完，target 只在先解锁时出现；
 * - 保留数量：`{"材料 id": 0～999}`，0 表示不保留（留在列表里方便再改，智能体忽略）。
 * 空文本按空清单处理。
 *
 * 这里只看形状，不读菜谱和食材资料：校验和任务列表的摘要在主界面里用，菜谱资料只在
 * 编辑器（CookingPlanOptionEditor，按需加载）和工作台里用。
 */
import type { TFunction } from 'i18next';
import type { InputItem, OptionDefinition, OptionValue, ProjectInterface, SelectedTask } from '@/types/interface';
import { generateTaskPipelineOverride } from './pipelineOverride';

export type CookingOptionKind = 'plan' | 'reserve';

/** 选项里清单的一项；读的时候宽松一些：materials 可以没有，target 也可以写 'cook' */
export interface PlanOptionItem {
  recipe: string;
  portions: number;
  materials?: (string | null)[];
  target?: 'cook' | 'unlock';
}

/** 份数和保留个数的上限，和 AUTO_COOK_MAX_PORTIONS、AUTO_COOK_MAX_RESERVE 相同 */
export const COOKING_OPTION_MAX_COUNT = 999;

export function cookingOptionKind(input: Pick<InputItem, 'input_type'>): CookingOptionKind | null {
  if (input.input_type === 'cooking_plan') return 'plan';
  if (input.input_type === 'cooking_reserve') return 'reserve';
  return null;
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= COOKING_OPTION_MAX_COUNT;

function isPlanItem(item: unknown): item is PlanOptionItem {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  const { recipe, portions, materials, target } = item as Record<string, unknown>;
  return (
    typeof recipe === 'string' &&
    isCount(portions) &&
    (materials === undefined ||
      (Array.isArray(materials) && materials.every((id) => id === null || typeof id === 'string'))) &&
    (target === undefined || target === 'cook' || target === 'unlock')
  );
}

function parseJson(text: string): { raw: unknown } | null {
  try {
    return { raw: JSON.parse(text) };
  } catch {
    return null;
  }
}

/** 选项里的菜谱清单，原样读出；不是 JSON 数组或条目形状不对时返回 null */
export function readPlanOption(value: string): PlanOptionItem[] | null {
  const text = value.trim();
  if (!text) return [];
  const parsed = parseJson(text);
  return parsed && Array.isArray(parsed.raw) && parsed.raw.every(isPlanItem) ? parsed.raw : null;
}

/** 选项里的保留数量，原样读出；不是 JSON 对象或个数不是 0 到 999 的整数时返回 null */
export function readReserveOption(value: string): Record<string, number> | null {
  const text = value.trim();
  if (!text) return {};
  const parsed = parseJson(text);
  if (!parsed || !parsed.raw || typeof parsed.raw !== 'object' || Array.isArray(parsed.raw)) return null;
  const reserve = parsed.raw as Record<string, unknown>;
  return Object.values(reserve).every(isCount) ? (reserve as Record<string, number>) : null;
}

/** 选项值是否有误（inputOptionValidation 用）；不是这两种选项时返回 false */
export function cookingOptionInvalid(input: Pick<InputItem, 'input_type'>, value: string): boolean {
  const kind = cookingOptionKind(input);
  if (kind === 'plan') return readPlanOption(value) === null;
  if (kind === 'reserve') return readReserveOption(value) === null;
  return false;
}

/** 任务列表收起时的摘要，例如「3 道菜」「保留 2 种」；不是这两种选项、或保留数量为空时返回 null */
export function cookingOptionSummary(input: Pick<InputItem, 'input_type'>, value: string, t: TFunction): string | null {
  const kind = cookingOptionKind(input);
  if (kind === 'plan') {
    const plan = readPlanOption(value);
    if (!plan) return t('taskRuntime.inputFormatError');
    const count = new Set(plan.map((entry) => entry.recipe)).size;
    return count ? t('cookingPlanOption.summaryDishes', { count }) : t('cookingPlanOption.summaryEmpty');
  }
  if (kind === 'reserve') {
    const reserve = readReserveOption(value);
    if (!reserve) return t('taskRuntime.inputFormatError');
    const count = Object.values(reserve).filter((keep) => keep > 0).length;
    return count ? t('cookingPlanOption.summaryReserve', { count }) : null;
  }
  return null;
}

/**
 * 任务列表里一个下拉选项的摘要后面要接的概述：选中的 case 带出的子选项里，自动做菜的
 * 菜谱清单和保留数量各一项（例如「3 道菜」「保留 2 种」），其余子选项不管。
 */
export function nestedCookingSummaries(
  optionKeys: readonly string[],
  optionValues: Record<string, OptionValue>,
  options: Record<string, OptionDefinition> | undefined,
  t: TFunction,
): string[] {
  return optionKeys.flatMap((key) => {
    const def = options?.[key];
    if (def?.type !== 'input') return [];
    const saved = optionValues[key];
    const values = saved?.type === 'input' ? saved.values : {};
    return def.inputs.flatMap((input) => {
      const summary = cookingOptionSummary(input, values[input.name] ?? input.default ?? '', t);
      return summary ? [summary] : [];
    });
  });
}

/**
 * 按任务当前的选项算出 `node` 节点会收到的 custom_action_param（和运行时交给智能体的一致），
 * 编辑器从里面取同一任务的清单、品质范围、星级范围和保留数量。算不出来时返回空对象。
 */
export function cookingOptionParams(
  task: SelectedTask | undefined,
  projectInterface: ProjectInterface | null,
  node: string | undefined,
  controllerName?: string,
  resourceName?: string,
): Record<string, unknown> {
  if (!task || !projectInterface || !node) return {};
  let params: Record<string, unknown> = {};
  try {
    const overrides = JSON.parse(
      generateTaskPipelineOverride(task, projectInterface, controllerName, resourceName),
    ) as Record<string, { custom_action_param?: unknown } | undefined>[];
    // 同一节点的 custom_action_param 已经逐项合并，最后一项就是完整的参数
    for (const override of overrides) {
      const value = override[node]?.custom_action_param;
      if (value && typeof value === 'object' && !Array.isArray(value)) params = value as Record<string, unknown>;
    }
  } catch {
    return {};
  }
  return params;
}
