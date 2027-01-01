import type { SelectedWindowInfo } from '@/types/config';
import type { Win32Window } from '@/types/maa';

/**
 * 手动选择的窗口是否仍然有效。保存的 HWND 可能被系统复用，所以标题和类名都
 * 必须仍然匹配才算有效；不一致时按保存的标题/类名重新匹配。
 *
 * 有标题时以标题为准：串流客户端的父级/菜单窗口往往和所选窗口同类名、同进程，
 * 只按类名或进程匹配会在所选窗口关闭后悄悄连到别的窗口。
 */
function identityScore(window: Win32Window, selected: SelectedWindowInfo): number {
  // processPath 不在此处比对（需要额外的 IPC 查询），由后端按进程路径重新匹配。
  const title = selected.windowName?.trim();
  const class_name = selected.className?.trim();
  const titleMatch = !!title && title.toLowerCase() === window.window_name.trim().toLowerCase();
  const classMatch = !!class_name && class_name.toLowerCase() === window.class_name.trim().toLowerCase();
  // 保存了标题或类名时都必须匹配；只有别的字段缺失时，该字段才可忽略。
  if (title && !titleMatch) return 0;
  if (class_name && !classMatch) return 0;
  return (titleMatch ? 4 : 0) + (classMatch ? 2 : 0);
}

/** 既有标题又有句柄的选择才可能按标题重新匹配；只保存了句柄时只能命中该句柄。 */
function hasIdentity(selected: SelectedWindowInfo): boolean {
  return !!(selected.windowName?.trim() || selected.className?.trim());
}

/** 从窗口列表中选出与保存的选择最匹配的窗口（优先保存的 HWND）。 */
export function findSelectedWindow(
  windows: readonly Win32Window[],
  selected: SelectedWindowInfo | undefined,
): Win32Window | undefined {
  if (!selected || (!selected.handle && !hasIdentity(selected))) return undefined;
  if (selected.handle) {
    const byHandle = windows.find((window) => window.handle === selected.handle);
    if (byHandle && (!hasIdentity(selected) || identityScore(byHandle, selected) > 0)) {
      return byHandle;
    }
  }
  if (!hasIdentity(selected)) return undefined;
  let best: Win32Window | undefined;
  let bestScore = 0;
  for (const window of windows) {
    const score = identityScore(window, selected);
    if (score > bestScore) {
      best = window;
      bestScore = score;
    }
  }
  return best;
}

/** 把窗口对象转成持久化的选择信息。processPath/processId 由调用方补充。 */
export function toSelectedWindowInfo(
  window: Win32Window,
  processPath?: string,
): SelectedWindowInfo {
  return {
    handle: window.handle,
    windowName: window.window_name,
    className: window.class_name,
    ...(window.process_id ? { processId: window.process_id } : {}),
    ...(processPath ? { processPath } : {}),
  };
}

/** 发送给 Python Agent 的 PI_* 环境变量。 */
export function selectedWindowEnvVars(
  selected: SelectedWindowInfo | undefined,
): Record<string, string> {
  if (!selected || (!selected.handle && !selected.windowName)) return {};
  const envs: Record<string, string> = {
    PI_MAAPETIT_SELECTED_WINDOW: JSON.stringify(selected),
  };
  if (selected.handle) envs.PI_MAAPETIT_SELECTED_HWND = String(selected.handle);
  return envs;
}
