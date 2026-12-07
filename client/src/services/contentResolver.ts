/**
 * 内容解析服务
 * 根据 ProjectInterface V2 协议，处理以下类型的内容：
 * 1. 国际化文本（以 $ 开头）
 * 2. 文件路径（相对路径）
 * 3. URL（http:// 或 https://）
 * 4. 直接文本
 *
 * Markdown 渲染器（marked + dompurify）通过动态导入按需加载，避免首屏加载开销。
 */

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { loggers } from '@/utils/logger';
import { cachedFetch } from './cacheService';
import { isTauri } from '@/utils/paths';
import {
  appendAuthTokenToUrl,
  getApiBase,
  getAuthHeaders,
  getAuthToken,
} from '@/utils/backendApi';
import { hasInlineRichText } from '@/utils/richText';
import {
  isUrl,
  normalizeFilePath,
  toRelativeLocalFilePath,
  resolveI18nText,
  readLocalFileBase64,
  loadIconAsDataUrl,
  clearIconDataUrlCache,
  getIconCacheGeneration,
  onIconCacheCleared,
} from './iconLoader';

export {
  isUrl,
  resolveI18nText,
  readLocalFileBase64,
  loadIconAsDataUrl,
  clearIconDataUrlCache,
};

const log = loggers.app;

/** 内容类型枚举 */
export type ContentType = 'url' | 'file' | 'text';

/** 按需加载 Markdown 渲染模块并缓存模块 Promise */
let markdownRendererPromise: Promise<typeof import('./markdownRenderer')> | null = null;
function loadMarkdownRenderer(): Promise<typeof import('./markdownRenderer')> {
  if (!markdownRendererPromise) {
    markdownRendererPromise = import('./markdownRenderer').catch((err) => {
      markdownRendererPromise = null;
      throw err;
    });
  }
  return markdownRendererPromise;
}

/**
 * 判断内容是否可能为文件路径
 * 根据 ProjectInterface V2 协议：支持文件路径、URL 或直接文本
 */
export function isFilePath(content: string): boolean {
  if (isUrl(content)) return false;

  if (content.startsWith('./') || content.startsWith('../')) return true;
  if (/\.(md|txt|json|html|htm)$/i.test(content)) return true;

  const isSimpleName =
    /^[A-Za-z0-9_\-./\\]+$/.test(content) &&
    content.length >= 1 &&
    content.length <= 100 &&
    !/^\d+$/.test(content) &&
    !content.includes('<') &&
    !content.includes('>');

  if (isSimpleName && /^[A-Z][A-Z0-9_\-]*$/.test(content)) return true;
  if (isSimpleName && (content.includes('/') || content.includes('\\'))) return true;

  return false;
}

/** 检测内容类型 */
export function detectContentType(content: string): ContentType {
  if (!content) return 'text';
  if (isUrl(content)) return 'url';
  if (isFilePath(content)) return 'file';
  return 'text';
}

/** 从文件路径加载文本内容 */
async function loadFromFile(filePath: string, basePath: string): Promise<string> {
  const normalizedPath = normalizeFilePath(filePath);

  if (isTauri()) {
    return await invoke<string>('read_local_file', { filename: normalizedPath });
  } else {
    const relativePath = toRelativeLocalFilePath(normalizedPath, basePath);
    const token = await getAuthToken();
    const url = appendAuthTokenToUrl(
      `${getApiBase()}/local-file?path=${encodeURIComponent(relativePath)}`,
      token,
    );
    const response = await fetch(url, { headers: await getAuthHeaders() });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.text();
  }
}

/** 从 URL 加载内容（带 ETag 缓存） */
async function loadFromUrl(url: string): Promise<string> {
  const result = await cachedFetch(url);
  if (result.fromCache) {
    log.debug(`URL 内容来自缓存: ${url}`);
  }
  return result.data;
}

export interface ResolveOptions {
  /** 翻译映射表 */
  translations?: Record<string, string>;
  /** 资源基础路径 */
  basePath?: string;
  /** 是否加载外部内容（文件/URL），默认 true */
  loadExternal?: boolean;
}

/** 内容解析结果 */
export interface ResolvedContent {
  /** 解析后的内容 */
  content: string;
  /** 原始内容类型 */
  type: ContentType;
  /** 是否从外部加载成功 */
  loaded: boolean;
  /** 加载错误信息 */
  error?: string;
}

/**
 * 解析内容（异步版本，完整处理）
 * 支持国际化、文件路径、URL
 */
export async function resolveContent(
  content: string | undefined,
  options: ResolveOptions = {},
): Promise<string> {
  if (!content) return '';

  const { translations, basePath = '.', loadExternal = true } = options;
  let resolved = resolveI18nText(content, translations);
  if (!loadExternal) return resolved;

  try {
    if (isUrl(resolved)) {
      resolved = await loadFromUrl(resolved);
    } else if (isFilePath(resolved)) {
      resolved = await loadFromFile(resolved, basePath);
    }
  } catch (err) {
    log.warn(`加载内容失败 [${resolved}]:`, err);
  }

  return resolved;
}

/**
 * 解析描述类内容（异步版本，返回详细结果）
 */
export async function resolveDescriptionContent(
  content: string | undefined,
  options: ResolveOptions = {},
): Promise<ResolvedContent> {
  if (!content) {
    return { content: '', type: 'text', loaded: false };
  }

  const { translations, basePath = '' } = options;
  const resolved = resolveI18nText(content, translations);
  const type = detectContentType(resolved);

  if (type === 'text') {
    return { content: resolved, type, loaded: false };
  }

  try {
    const loadedContent =
      type === 'url' ? await loadFromUrl(resolved) : await loadFromFile(resolved, basePath);
    return { content: loadedContent, type, loaded: true };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    log.warn(`加载描述内容失败 [${type}: ${resolved}]:`, err);
    return { content: resolved, type, loaded: false, error: errorMsg };
  }
}

/** 本地图片处理选项 */
export interface LocalImageOptions {
  /**
   * 相对路径图片读取失败时是否移除对应 `<img>`。
   * 默认 false（保留原始 src，交给渲染方决定降级方式）；label 等窄空间场景传 true。
   */
  dropFailedImages?: boolean;
}

/**
 * 单次 DOMPurify 清理并把 HTML 里相对路径的图片替换为 data URL。
 * 顺序放在替换 data URL 之前，避免对大型 base64 图片重复执行 sanitize。
 */
async function sanitizeAndResolveLocalImages(
  rawHtml: string,
  basePath: string,
  sanitize: (html: string) => string,
  options: LocalImageOptions = {},
): Promise<string> {
  const container = document.createElement('div');
  container.append(document.createRange().createContextualFragment(sanitize(rawHtml)));

  const images = Array.from(container.querySelectorAll('img'));
  if (images.length > 0) {
    await Promise.all(
      images.map(async (img) => {
        const src = img.getAttribute('src');
        if (!src || src.startsWith('data:') || isUrl(src)) return;

        const dataUrl = await loadIconAsDataUrl(src, basePath);
        if (dataUrl) {
          img.setAttribute('src', dataUrl);
        } else if (options.dropFailedImages) {
          img.remove();
        }
      }),
    );
  }

  return container.innerHTML;
}

/**
 * 行内 Markdown 渲染：把 label 里的 Markdown 转成 HTML，并把本地图片转成 data URL。
 */
export async function inlineMarkdownToHtmlWithLocalImages(
  markdown: string,
  basePath: string = '',
): Promise<string> {
  const { parseInlineMarkdownRaw, sanitizeHtml } = await loadMarkdownRenderer();
  return sanitizeAndResolveLocalImages(parseInlineMarkdownRaw(markdown), basePath, sanitizeHtml, {
    dropFailedImages: true,
  });
}

/**
 * 将 Markdown 转换为 HTML，并将相对路径图片转换为 data URL（仅执行一次 DOMPurify 清理）
 */
export async function markdownToHtmlWithLocalImages(
  markdown: string,
  basePath: string = '',
  options: LocalImageOptions = {},
): Promise<string> {
  const { parseMarkdownRaw, sanitizeHtml } = await loadMarkdownRenderer();
  return sanitizeAndResolveLocalImages(parseMarkdownRaw(markdown), basePath, sanitizeHtml, options);
}

// ============================================================================
// 解析结果缓存（与图标缓存联动失效）
// ============================================================================

const resolvedContentCache = new Map<string, UseResolvedContentResult>();
const inlineLabelHtmlCache = new Map<string, string>();

onIconCacheCleared(() => {
  resolvedContentCache.clear();
  inlineLabelHtmlCache.clear();
});

// ============================================================================
// React Hooks
// ============================================================================

/** {@link useInlineLabelHtml} 的返回值 */
export interface InlineLabelHtmlResult {
  /** 解析完成的 HTML；不含富文本标记、或尚未解析完成时为空串 */
  html: string;
  /** 是否正在解析。为 true 时调用方应先用纯文本占位，避免闪出 Markdown 源码 */
  pending: boolean;
}

/**
 * React Hook：把 label 文本渲染成行内 HTML。
 */
export function useInlineLabelHtml(
  text: string | undefined,
  basePath: string = '',
): InlineLabelHtmlResult {
  const key = text && hasInlineRichText(text) ? `${basePath}|${text}` : '';
  const cachedHtml = key ? inlineLabelHtmlCache.get(key) : undefined;
  const [resolved, setResolved] = useState<{ key: string; html: string }>(() =>
    cachedHtml !== undefined ? { key, html: cachedHtml } : { key: '', html: '' },
  );

  useEffect(() => {
    if (!text || !key) {
      setResolved({ key: '', html: '' });
      return;
    }
    const cached = inlineLabelHtmlCache.get(key);
    if (cached !== undefined) {
      setResolved({ key, html: cached });
      return;
    }

    let cancelled = false;
    const generation = getIconCacheGeneration();
    inlineMarkdownToHtmlWithLocalImages(text, basePath).then((html) => {
      if (generation === getIconCacheGeneration()) {
        inlineLabelHtmlCache.set(key, html);
      }
      if (!cancelled) setResolved({ key, html });
    });
    return () => {
      cancelled = true;
    };
  }, [text, basePath, key]);

  if (!key) return { html: '', pending: false };
  if (cachedHtml !== undefined) return { html: cachedHtml, pending: false };
  if (resolved.key !== key) return { html: '', pending: true };
  return { html: resolved.html, pending: false };
}

/** useResolvedContent Hook 的返回值 */
export interface UseResolvedContentResult {
  /** 解析后的内容 */
  content: string;
  /** 转换为 HTML 后的内容（支持 Markdown） */
  html: string;
  /** 是否正在加载 */
  loading: boolean;
  /** 原始内容类型 */
  type: ContentType;
  /** 是否从外部成功加载 */
  loaded: boolean;
  /** 错误信息 */
  error?: string;
}

const EMPTY_RESOLVED_CONTENT: UseResolvedContentResult = {
  content: '',
  html: '',
  loading: false,
  type: 'text',
  loaded: false,
};

/**
 * React Hook: 解析 description 等支持文件/URL 的字段（带缓存，随图标缓存失效）
 */
export function useResolvedContent(
  content: string | undefined,
  basePath: string = '',
  translations?: Record<string, string>,
): UseResolvedContentResult {
  const resolvedI18n = content ? resolveI18nText(content, translations) : '';
  const cacheKey = resolvedI18n ? `${basePath}\0${resolvedI18n}` : '';

  const [result, setResult] = useState<UseResolvedContentResult>(() => {
    if (!cacheKey) return EMPTY_RESOLVED_CONTENT;
    return resolvedContentCache.get(cacheKey) ?? EMPTY_RESOLVED_CONTENT;
  });

  useEffect(() => {
    if (!content || !cacheKey) {
      setResult(EMPTY_RESOLVED_CONTENT);
      return;
    }

    const cached = resolvedContentCache.get(cacheKey);
    if (cached) {
      setResult(cached);
      return;
    }

    const type = detectContentType(resolvedI18n);
    setResult((prev) => ({ ...prev, loading: true, type }));

    let cancelled = false;
    const generation = getIconCacheGeneration();

    (async () => {
      let finalContent = resolvedI18n;
      let loaded = false;
      let error: string | undefined;

      if (type !== 'text') {
        const resolved = await resolveDescriptionContent(content, { translations, basePath });
        finalContent = resolved.content;
        loaded = resolved.loaded;
        error = resolved.error;
      }

      if (cancelled) return;

      const html = await markdownToHtmlWithLocalImages(finalContent, basePath);

      if (cancelled) return;

      const finalResult: UseResolvedContentResult = {
        content: finalContent,
        html,
        loading: false,
        type,
        loaded,
        error,
      };
      // 仅缓存无加载错误的结果，避免临时读取失败被永久缓存
      if (!error && generation === getIconCacheGeneration()) {
        resolvedContentCache.set(cacheKey, finalResult);
      }
      setResult(finalResult);
    })();

    return () => {
      cancelled = true;
    };
  }, [content, basePath, translations, resolvedI18n, cacheKey]);

  if (!content || !cacheKey) return EMPTY_RESOLVED_CONTENT;
  const cached = resolvedContentCache.get(cacheKey);
  return cached ?? result;
}
