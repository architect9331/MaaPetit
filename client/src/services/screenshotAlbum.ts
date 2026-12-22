import type { Instance, SelectedTask } from '@/types/interface';
import { normalizePathForCompare } from '@/utils/photoAlbum';
import { defaultScreenshotFolders, resolveScreenshotFolder, screenshotTasks, type ScreenshotSource } from '@/utils/screenshotFolder';

export interface ScreenshotFolder {
  key: string;
  path: string;
  labels: string[];
}

type FolderLabels = Record<'coastal' | 'pond' | 'cook' | 'default' | 'custom', string>;

function configuredDirectory(task: SelectedTask, key: string) {
  const folder = task.optionValues?.[key];
  const raw = folder?.type === 'input' ? folder.values?.directory : undefined;
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Re-read all task destinations at export time, including other automation tabs. */
export async function protectedScreenshotDirs(
  instances: readonly Pick<Instance, 'selectedTasks'>[],
  customDirs: readonly string[],
): Promise<string[]> {
  const paths = new Set([...Object.values(defaultScreenshotFolders), ...customDirs.filter(Boolean)]);
  for (const instance of instances) {
    for (const task of instance.selectedTasks) {
      const definition = screenshotTasks.get(task.taskName);
      if (!definition) continue;
      const path = configuredDirectory(task, definition.directory);
      if (path) paths.add(path);
    }
  }
  return Promise.all(Array.from(paths, (path) => resolveScreenshotFolder(path, '')));
}

/** Keep the task id across path changes, even when two tasks temporarily share a folder. */
export async function getScreenshotFolders(
  source: ScreenshotSource,
  instance: Pick<Instance, 'selectedTasks'> | null,
  preferred: string,
  customDir: string,
  labels: FolderLabels,
) {
  const defaultPath = defaultScreenshotFolders[source];
  const candidates: { key: string; path: string; label: string; enabled?: boolean }[] = [];
  for (const task of instance?.selectedTasks ?? []) {
    const definition = screenshotTasks.get(task.taskName);
    if (!definition || definition.source !== source) continue;
    const enabled = task.optionValues?.[definition.toggle];
    const path = configuredDirectory(task, definition.directory);
    candidates.push({
      key: 'task:' + task.id,
      path,
      label: task.customName || labels[definition.label],
      enabled: enabled?.type === 'switch' && enabled.value,
    });
  }
  const fallback = candidates.find((item) => item.enabled) ?? candidates.find((item) => item.path);
  candidates.push({ key: 'default', path: defaultPath, label: labels.default });
  if (customDir) candidates.push({ key: 'custom', path: customDir, label: labels.custom });
  const selected = candidates.find((item) => item.key === preferred)?.key ?? fallback?.key ?? 'default';
  const paths = await Promise.all(candidates.map((item) => resolveScreenshotFolder(item.path, defaultPath)));
  const folders = new Map<string, ScreenshotFolder>();
  for (const [index, item] of candidates.entries()) {
    const path = paths[index];
    const normalized = normalizePathForCompare(path);
    const folder: ScreenshotFolder = folders.get(normalized) ?? { key: item.key, path, labels: [] };
    if (item.key === selected) folder.key = selected;
    if (!folder.labels.includes(item.label)) folder.labels.push(item.label);
    folders.set(normalized, folder);
  }
  const options = Array.from(folders.values());
  return { options, active: options.find((folder) => folder.key === selected)! };
}

/** The agent uses a local datetime and six fractional digits, followed by a random suffix. */
export function parseScreenshotTime(name: string): number | null {
  const stamp = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})\d{3}-[a-f\d]{8}\.png$/i.exec(name);
  if (!stamp) return null;
  const [year, month, day, hour, minute, second, ms] = stamp.slice(1).map(Number);
  const date = new Date(year, month - 1, day, hour, minute, second, ms);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day ||
      date.getHours() !== hour || date.getMinutes() !== minute || date.getSeconds() !== second) return null;
  return date.getTime();
}
