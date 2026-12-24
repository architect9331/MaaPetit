/** 「扫描背包」用的图标：GitHub 上的资源包，或者 BWIKI 上的原图；用户点了才下载，在宿主后台进行 */
import { invoke } from '@tauri-apps/api/core';
import { apiGet, apiPost } from '@/utils/backendApi';
import { isTauri } from '@/utils/paths';

export type LivingIconSource = 'repository' | 'wiki';

export interface LivingIcons {
  /** `outdated`：装着的不是这个版本的资源包，照样能用 */
  pack: 'missing' | 'outdated' | 'current';
  packBytes: number;
  /** 已经存在本机的原图张数 */
  saved: number;
  total: number;
  downloading: LivingIconSource | null;
  /** 上一次下载没成功的来源 */
  failed: LivingIconSource | null;
}

export function fetchLivingIcons(): Promise<LivingIcons> {
  return isTauri() ? invoke<LivingIcons>('living_icons_status') : apiGet<LivingIcons>('/living-icons');
}

export async function downloadLivingIcons(source: LivingIconSource): Promise<void> {
  if (isTauri()) await invoke('download_living_icons', { source });
  else await apiPost('/living-icons/download', { source });
}

export async function stopLivingIcons(): Promise<void> {
  if (isTauri()) await invoke('stop_living_icons');
  else await apiPost('/living-icons/stop');
}
