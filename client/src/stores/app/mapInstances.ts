import type { Instance, SelectedTask } from '@/types/interface';
import { mapById } from '@/utils/lists';

/** 更新指定实例（其余实例保持原引用） */
export const mapInstance = (
  instances: Instance[],
  instanceId: string,
  update: (instance: Instance) => Instance,
): Instance[] => mapById(instances, instanceId, update);

/**
 * 更新指定实例的任务列表。
 * update 返回原任务列表（同一引用）时保持该实例不变，便于表达“条件不满足则不修改”。
 */
export const mapInstanceTasks = (
  instances: Instance[],
  instanceId: string,
  update: (tasks: SelectedTask[]) => SelectedTask[],
): Instance[] =>
  mapInstance(instances, instanceId, (instance) => {
    const tasks = update(instance.selectedTasks);
    return tasks === instance.selectedTasks ? instance : { ...instance, selectedTasks: tasks };
  });

/** 更新指定实例中的指定任务 */
export const mapTask = (
  instances: Instance[],
  instanceId: string,
  taskId: string,
  update: (task: SelectedTask) => SelectedTask,
): Instance[] =>
  mapInstanceTasks(instances, instanceId, (tasks) => mapById(tasks, taskId, update));
