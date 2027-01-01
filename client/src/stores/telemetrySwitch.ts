// 匿名遥测开着没有：这个版本能不能开，和玩家切换时告诉主机端。报告什么，在 services/telemetryService.ts。

import type { ProjectInterface } from '@/types/interface';
import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/paths';
import { isDebugVersion } from '@/utils/version';

const log = loggers.telemetry;
const TELEMETRY_TOGGLE_DEBOUNCE_MS = 250;
let toggleTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * 构建 / 调试版本是否禁用遥测（用户开关也不可开启）。
 * - MXU 开发模式（vite dev）
 * - 资源项目为非正式版本（DEBUG_VERSION / 非 beta|rc 预发布）
 */
export function isTelemetryBlockedByBuild(pi?: ProjectInterface | null): boolean {
  return import.meta.env.DEV || isDebugVersion(pi?.version);
}

/**
 * 运行时切换遥测开关（用户在设置里打开 / 关闭时调用）。
 * 界面立即更新，短时间内的操作只将最后一组开关状态发给后端。
 */
export function setTelemetryEnabled(
  enabled: boolean,
  routeTelemetryEnabled?: boolean,
  options?: { immediate?: boolean },
): void {
  if (!isTauri()) return;
  clearTimeout(toggleTimer);
  toggleTimer = undefined;
  if (options?.immediate) {
    void invokeTelemetryToggle(enabled, routeTelemetryEnabled);
    return;
  }
  toggleTimer = setTimeout(() => {
    toggleTimer = undefined;
    void invokeTelemetryToggle(enabled, routeTelemetryEnabled);
  }, TELEMETRY_TOGGLE_DEBOUNCE_MS);
}

async function invokeTelemetryToggle(
  enabled: boolean,
  routeTelemetryEnabled?: boolean,
): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('telemetry_set_enabled', { enabled, routeTelemetryEnabled });
  } catch (err) {
    log.warn('telemetry_set_enabled 调用失败:', err);
  }
}
