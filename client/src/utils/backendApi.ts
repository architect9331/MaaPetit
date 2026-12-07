/**
 * 后端 HTTP API 工具
 *
 * 浏览器环境下（非 Tauri）通过此模块调用 axum HTTP 服务器 API。
 * Tauri 环境下直接使用 invoke，不经过此模块（少数直连内置 WebServer 的接口仍需携带会话令牌）。
 *
 * 默认走 Vite proxy（`/api`），调用 setBackendPort 后切换为直连后端。
 */

import { isTauri } from '@/utils/paths';

const WEB_SERVER_TOKEN_STORAGE_KEY = 'mxu.web_server_token';

/** 后端实际端口（0 = 未设置，走相对路径/Vite proxy） */
let backendPort = 0;

/** 缓存的会话认证令牌 */
let cachedAuthToken: string | null = null;
let authTokenPromise: Promise<string | null> | null = null;

/**
 * 浏览器 WebUI 启动时从 location.hash 读取 `#token=<token>`，写入 sessionStorage
 * 并通过 history.replaceState 剥离 hash，避免令牌留在地址栏和浏览器历史中。
 */
function initBrowserAuthToken(): void {
  if (typeof window === 'undefined' || isTauri()) return;

  try {
    const rawHash = window.location.hash;
    if (rawHash && rawHash.length > 1) {
      const params = new URLSearchParams(rawHash.slice(1));
      const hashToken = params.get('token')?.trim();
      if (hashToken) {
        cachedAuthToken = hashToken;
        try {
          window.sessionStorage.setItem(WEB_SERVER_TOKEN_STORAGE_KEY, hashToken);
        } catch {
          // 隐私模式或存储受限时仍保留内存态令牌
        }
        params.delete('token');
        const remainingHash = params.toString();
        const nextUrl = `${window.location.pathname}${window.location.search}${remainingHash ? `#${remainingHash}` : ''}`;
        try {
          window.history.replaceState(window.history.state, '', nextUrl);
        } catch {
          // 忽略受限环境下的 history 异常
        }
        return;
      }
    }
  } catch {
    // 忽略异常 hash 解析错误
  }

  try {
    const stored = window.sessionStorage.getItem(WEB_SERVER_TOKEN_STORAGE_KEY)?.trim();
    if (stored) {
      cachedAuthToken = stored;
    }
  } catch {
    // ignore
  }
}

initBrowserAuthToken();

/** 同步读取已缓存的 WebServer 认证令牌（浏览器端启动即就绪；Tauri 端需先调用 getAuthToken） */
export function getAuthTokenSync(): string | null {
  return cachedAuthToken;
}

/** 异步获取 WebServer 会话认证令牌（Tauri 端通过 invoke 缓存，浏览器端从 sessionStorage/hash 获取） */
export async function getAuthToken(): Promise<string | null> {
  if (cachedAuthToken) return cachedAuthToken;

  if (!isTauri()) {
    initBrowserAuthToken();
    return cachedAuthToken;
  }

  if (authTokenPromise) return authTokenPromise;

  authTokenPromise = (async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const token = (await invoke<string>('get_web_server_token'))?.trim();
      if (token) {
        cachedAuthToken = token;
        return token;
      }
      return null;
    } catch {
      return null;
    } finally {
      authTokenPromise = null;
    }
  })();

  return authTokenPromise;
}

/** 构造包含 X-MXU-Token 的请求头 */
export async function getAuthHeaders(
  extraHeaders?: Record<string, string>,
): Promise<Record<string, string>> {
  const token = await getAuthToken();
  if (!token) return extraHeaders ? { ...extraHeaders } : {};
  return {
    ...(extraHeaders ?? {}),
    'X-MXU-Token': token,
  };
}

/** 为 URL（如 WebSocket / <img> / sendBeacon）附加 `?token=<token>` 查询参数 */
export function appendAuthTokenToUrl(url: string, token: string | null = cachedAuthToken): string {
  if (!token) return url;
  if (/[?&]token=/.test(url)) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}token=${encodeURIComponent(token)}`;
}

/** 设置后端直连端口（从 /api/interface 的 webServerPort 获取） */
export function setBackendPort(port: number): void {
  backendPort = port;
}

export function getApiBase(): string {
  // 已探测到后端直连端口：优先使用绝对 URL。
  // Tauri v2 WebView2 下 window.location.hostname 为 `tauri.localhost`，必须固定使用
  // `http://127.0.0.1:<port>/api` 以满足 CSP 并直连本地内置 WebServer。
  if (backendPort > 0) {
    if (isTauri()) {
      return `http://127.0.0.1:${backendPort}/api`;
    }
    const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:';
    const hostname = window.location.hostname || '127.0.0.1';
    return `${protocol}//${hostname}:${backendPort}/api`;
  }

  // 浏览器 dev 模式 / 远程访问：通过代理相对路径或直连
  if (!isTauri() && window.location.host) {
    // dev 模式（Vite proxy）或后端已在同源反代下
    return '/api';
  }

  // Fallback：直连后端（Tauri 未探测端口、file:// 或未设置 host）
  const port = backendPort || 12701;
  if (isTauri()) {
    return `http://127.0.0.1:${port}/api`;
  }
  const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:';
  const hostname = window.location.hostname || '127.0.0.1';
  return `${protocol}//${hostname}:${port}/api`;
}

/** 安全解析 JSON 响应，204 / 空 body 时返回 undefined */
async function parseJsonSafe<T>(resp: Response): Promise<T> {
  if (resp.status === 204) return undefined as T;
  const text = await resp.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

/**
 * 向后端 HTTP API 发送 GET 请求
 */
export async function apiGet<T>(path: string): Promise<T> {
  const url = `${getApiBase()}${path}`;
  const headers = await getAuthHeaders();
  const resp = await fetch(url, { headers });
  if (!resp.ok) {
    const text = await resp.text().catch(() => resp.statusText);
    throw new Error(`API GET ${path} failed (${resp.status}): ${text}`);
  }
  return parseJsonSafe<T>(resp);
}

/**
 * 向后端 HTTP API 发送 PUT 请求（含 JSON body）
 */
export async function apiPut<T>(path: string, body: unknown): Promise<T> {
  const url = `${getApiBase()}${path}`;
  const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
  const resp = await fetch(url, {
    method: 'PUT',
    headers,
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => resp.statusText);
    throw new Error(`API PUT ${path} failed (${resp.status}): ${text}`);
  }
  return parseJsonSafe<T>(resp);
}

/**
 * 向后端 HTTP API 发送 POST 请求（含 JSON body）
 */
export async function apiPost<T>(path: string, body?: unknown): Promise<T> {
  const url = `${getApiBase()}${path}`;
  const headers = await getAuthHeaders(body ? { 'Content-Type': 'application/json' } : undefined);
  const resp = await fetch(url, {
    method: 'POST',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => resp.statusText);
    throw new Error(`API POST ${path} failed (${resp.status}): ${text}`);
  }
  return parseJsonSafe<T>(resp);
}

/**
 * 向后端 HTTP API 发送 DELETE 请求
 */
export async function apiDelete(path: string): Promise<void> {
  const url = `${getApiBase()}${path}`;
  const headers = await getAuthHeaders();
  const resp = await fetch(url, { method: 'DELETE', headers });
  if (!resp.ok) {
    const text = await resp.text().catch(() => resp.statusText);
    throw new Error(`API DELETE ${path} failed (${resp.status}): ${text}`);
  }
}
