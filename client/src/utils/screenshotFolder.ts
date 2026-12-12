import { invoke } from '@tauri-apps/api/core';
import { homeDir, resolve } from '@tauri-apps/api/path';
import { mkdir } from '@tauri-apps/plugin-fs';
import { openDirectory } from './paths';

/** Match the agent's project-relative defaults and user-selected paths. */
export async function openScreenshotFolder(value: string, fallback: string): Promise<void> {
  const path = value.trim() || fallback;
  const root = await invoke<string>('get_exe_dir');
  const target = /^~(?:[\/]|$)/.test(path)
    ? await resolve(await homeDir(), path.replace(/^~[\/]*/, ''))
    : await resolve(root, path);
  // Recursive mkdir also succeeds on existing folders, but rejects regular files.
  await mkdir(target, { recursive: true });
  await openDirectory(target);
}
