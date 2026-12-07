/**
 * 轻量级图标与文本解析模块（不依赖 marked / dompurify，避免首屏加载 Markdown 引擎）
 */

import { invoke } from '@tauri-apps/api/core';
import { loggers } from '@/utils/logger';
import { isTauri, joinPath } from '@/utils/paths';
import {
  appendAuthTokenToUrl,
  getApiBase,
  getAuthHeaders,
  getAuthToken,
} from '@/utils/backendApi';

const log = loggers.app;

/** 判断内容是否为 URL */
export function isUrl(content: string): boolean {
  return content.startsWith('https://') || content.startsWith('http://');
}

/** 规范化文件路径（移除 ./ 前缀） */
export function normalizeFilePath(filePath: string): string {
  if (filePath.startsWith('./')) {
    return filePath.slice(2);
  }
  return filePath;
}

/**
 * 将路径转换为适用于 HTTP `/api/local-file` 的相对路径：
 * 统一 `\` -> `/`，剥离前导 `basePath` 前缀和 `./`，避免发送绝对路径被后端 403 拒绝。
 */
export function toRelativeLocalFilePath(filePath: string, basePath: string = ''): string {
  let normalized = filePath.replace(/\\/g, '/');
  if (basePath) {
    const normalizedBase = basePath.replace(/\\/g, '/').replace(/\/+$/, '');
    if (normalizedBase) {
      const prefix = `${normalizedBase}/`;
      if (normalized.toLowerCase().startsWith(prefix.toLowerCase())) {
        normalized = normalized.slice(prefix.length);
      }
    }
  }
  return normalized.replace(/^(?:\.\/)+/, '');
}

/**
 * 解析国际化文本
 * 如果文本以 $ 开头，则从翻译表中查找对应的值
 */
export function resolveI18nText(
  text: string | undefined,
  translations?: Record<string, string>,
): string {
  if (!text) return '';
  if (!text.startsWith('$')) return text;

  const key = text.slice(1);
  return translations?.[key] || key;
}

/** 根据文件扩展名获取 MIME 类型 */
function getMimeType(ext: string): string {
  const mimeTypes: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    ico: 'image/x-icon',
    bmp: 'image/bmp',
  };
  return mimeTypes[ext] || 'application/octet-stream';
}

/**
 * 读取本地二进制文件并返回 base64（供外部使用）
 */
export async function readLocalFileBase64(filename: string): Promise<string> {
  if (isTauri()) {
    return await invoke<string>('read_local_file_base64', { filename });
  } else {
    const relativePath = toRelativeLocalFilePath(filename);
    const token = await getAuthToken();
    const url = appendAuthTokenToUrl(
      `${getApiBase()}/local-file?path=${encodeURIComponent(relativePath)}`,
      token,
    );
    const response = await fetch(url, { headers: await getAuthHeaders() });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const blob = await response.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = reader.result as string;
        const base64 = result.split(',')[1];
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }
}

/**
 * 图标 data URL 缓存（会话内）。
 * 同一个图标会出现在多个 label / 任务项 / 下拉项里，缓存后同一路径只读一次文件；
 * 资源目录被换掉（同一路径下文件内容变化）时调用 {@link clearIconDataUrlCache} 失效。
 */
const iconDataUrlCache = new Map<string, string>();

/** 同一路径的并发读取去重，避免首屏同时发起 N 次 IPC */
const iconLoadInFlight = new Map<string, Promise<string | undefined>>();

/** 缓存清空监听器（供下游 HTML 缓存联动失效） */
const iconCacheClearListeners = new Set<() => void>();

/**
 * 缓存代数，每次 {@link clearIconDataUrlCache} 自增。
 * 用于丢弃「清空之前发起、清空之后才完成」的读取结果，避免切换资源后写回旧图标。
 */
let iconCacheGeneration = 0;

export function getIconCacheGeneration(): number {
  return iconCacheGeneration;
}

export function onIconCacheCleared(listener: () => void): () => void {
  iconCacheClearListeners.add(listener);
  return () => iconCacheClearListeners.delete(listener);
}

/** 清空图标 data URL 缓存（加载 / 切换资源目录时调用） */
export function clearIconDataUrlCache(): void {
  iconCacheGeneration += 1;
  iconDataUrlCache.clear();
  iconLoadInFlight.clear();
  iconCacheClearListeners.forEach((listener) => listener());
}

/**
 * 加载图标为 data URL（异步版本）
 * 在 Tauri 环境下读取本地文件并转换为 base64 data URL
 */
export async function loadIconAsDataUrl(
  iconPath: string | undefined,
  basePath: string = '',
  translations?: Record<string, string>,
): Promise<string | undefined> {
  if (!iconPath) return undefined;

  let resolved = resolveI18nText(iconPath, translations);
  if (!resolved) return undefined;

  if (isUrl(resolved)) return resolved;

  resolved = normalizeFilePath(resolved);
  const fullPath = joinPath(basePath, resolved);

  const cached = iconDataUrlCache.get(fullPath);
  if (cached) return cached;

  const inFlight = iconLoadInFlight.get(fullPath);
  if (inFlight) return inFlight;

  const generation = iconCacheGeneration;
  const task = (async (): Promise<string | undefined> => {
    try {
      if (isTauri()) {
        const base64 = await readLocalFileBase64(fullPath);
        const ext = resolved.split('.').pop()?.toLowerCase() || 'png';
        const mimeType = getMimeType(ext);
        return `data:${mimeType};base64,${base64}`;
      } else {
        const relativePath = toRelativeLocalFilePath(resolved, basePath);
        const token = await getAuthToken();
        const url = appendAuthTokenToUrl(
          `${getApiBase()}/local-file?path=${encodeURIComponent(relativePath)}`,
          token,
        );
        const response = await fetch(url, { headers: await getAuthHeaders() });
        if (!response.ok) return undefined;
        return url;
      }
    } catch (err) {
      log.warn(`加载图标失败 [${fullPath}]:`, err);
      return undefined;
    }
  })();

  iconLoadInFlight.set(fullPath, task);

  try {
    const result = await task;
    if (result && generation === iconCacheGeneration) iconDataUrlCache.set(fullPath, result);
    return result;
  } finally {
    if (iconLoadInFlight.get(fullPath) === task) iconLoadInFlight.delete(fullPath);
  }
}
