import type { ProjectInterface, SelectedTask } from '@/types/interface';
import { generateTaskPipelineOverride } from './pipelineOverride';

/**
 * 按任务当前的选项算出 `node` 节点会收到的 custom_action_param，和运行时交给智能体的一致。
 * 一个选项的编辑器从里面看同一个任务的别的选项现在怎么选的。算不出来时返回空对象。
 */
export function nodeParams(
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
