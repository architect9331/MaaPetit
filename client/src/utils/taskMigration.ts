import type { SavedTask } from '@/types/config';
import { isStartGameTaskName, START_GAME_TASK_NAME } from './startGameTask';

const GLENN_FISH = 'glenn_auto_select_daily_fish';

export function normalizeLegacyTaskName(name: string): string {
  if (isStartGameTaskName(name)) return START_GAME_TASK_NAME;
  return name === 'glen_auto_select_daily_fish' ? GLENN_FISH : name;
}

export function migrateGlennOptions<T>(options: Record<string, T>): Record<string, T> {
  const migrated = { ...options };
  for (const [key, value] of Object.entries(options)) {
    if (!key.startsWith('GlenSell_')) continue;
    const current = key.replace('GlenSell_', 'GlennSell_');
    migrated[current] ??= value;
    delete migrated[key];
  }
  return migrated;
}

export function migrateSavedTask(task: SavedTask): SavedTask {
  const taskName = normalizeLegacyTaskName(task.taskName);
  if (taskName !== GLENN_FISH) return taskName === task.taskName ? task : { ...task, taskName };
  return {
    ...task,
    taskName,
    optionValues: migrateGlennOptions(task.optionValues),
    collapsedOptions: task.collapsedOptions && migrateGlennOptions(task.collapsedOptions),
  };
}
