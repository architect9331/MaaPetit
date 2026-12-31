import type { AppState } from '@/stores/types';
import type { TaskItem } from '@/types/interface';

/** 获取实例当前控制器和资源名称（统一 fallback 顺序） */
export const getCurrentControllerAndResource = (
  state: Pick<
    AppState,
    'projectInterface' | 'instances' | 'selectedController' | 'selectedResource'
  >,
  instanceId: string,
) => {
  const pi = state.projectInterface;
  const instance = state.instances.find((i) => i.id === instanceId);

  const controllerName =
    state.selectedController[instanceId] || instance?.controllerName || pi?.controller[0]?.name;

  const resourceName =
    state.selectedResource[instanceId] || instance?.resourceName || pi?.resource[0]?.name;

  return { controllerName, resourceName };
};

/**
 * 当前控制器/资源名称未设置时如何判定兼容性：
 * - 'allow'：视为兼容。用于界面展示，未选择时不把任务/选项标记为不兼容。
 * - 'deny'：视为不兼容。用于生成运行配置等场景，无法确认兼容时不下发。
 */
export type UnsetScopePolicy = 'allow' | 'deny';

/** 带 controller / resource 限制的定义（任务、选项、资源等） */
interface ScopeRestricted {
  controller?: string[];
  resource?: string[];
}

/** 判断名称限制列表是否允许给定名称；限制列表为空或未配置时始终允许 */
const isNameAllowed = (
  allowed: string[] | undefined,
  name: string | undefined,
  unset: UnsetScopePolicy,
): boolean => {
  if (!allowed || allowed.length === 0) return true;
  if (!name) return unset === 'allow';
  return allowed.includes(name);
};

/** 检查定义是否允许当前控制器 */
export const isControllerAllowed = (
  def: ScopeRestricted | null | undefined,
  controllerName: string | undefined,
  unset: UnsetScopePolicy,
): boolean => isNameAllowed(def?.controller, controllerName, unset);

/** 检查定义是否允许当前资源 */
export const isResourceAllowed = (
  def: ScopeRestricted | null | undefined,
  resourceName: string | undefined,
  unset: UnsetScopePolicy,
): boolean => isNameAllowed(def?.resource, resourceName, unset);

/** 检查定义是否同时允许当前控制器和资源 */
export const isScopeCompatible = (
  def: ScopeRestricted | null | undefined,
  controllerName: string | undefined,
  resourceName: string | undefined,
  unset: UnsetScopePolicy,
): boolean =>
  isControllerAllowed(def, controllerName, unset) && isResourceAllowed(def, resourceName, unset);

/** 检查任务是否与指定控制器/资源兼容（未设置的控制器/资源视为兼容） */
export const isTaskCompatible = (
  taskDef: TaskItem | undefined | null,
  controllerName: string | undefined,
  resourceName: string | undefined,
): boolean => isScopeCompatible(taskDef, controllerName, resourceName, 'allow');
