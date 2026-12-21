import { resolvePreferredAccountKey } from './fishingAccounts';
import type { FishingStatsResponse } from './fishingStats';

function preferredKey(response: FishingStatsResponse) {
  return resolvePreferredAccountKey(
    response.accounts ?? [],
    null,
    response.selected_key,
    response.multi_account_enabled !== false,
  );
}

// 统计来自 JSON。更新时间可能相同，且 Rust 会按运行状态修正 session，不能只比较时间戳。
// 逐项比较避免序列化或长期缓存第二份完整账本。
function sameSnapshot(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key)
    && sameSnapshot(Reflect.get(a, key), Reflect.get(b, key)));
}

/** 串行刷新悬浮窗统计。慢请求期间跳过轮询，变更通知则合并为一次补读。 */
export function createFishingOverlayLoader(
  read: (accountKey: string | null) => Promise<FishingStatsResponse>,
  publish: (response: FishingStatsResponse) => void,
) {
  let hint: string | null = null;
  let inFlight = false;
  let pending = false;
  let generation = 0;
  let scope: string | undefined;
  let previous: FishingStatsResponse | null = null;
  let publishedHour = -1;
  let timer: ReturnType<typeof setInterval> | undefined;
  let intervalMs = 0;

  async function refresh(invalidateCurrent = true) {
    // A new commit queues a read without starving the current one. Explicit
    // account/visibility changes still discard responses from the old scope.
    if (invalidateCurrent) generation += 1;
    pending = true;
    if (inFlight) return;
    inFlight = true;
    try {
      while (pending) {
        pending = false;
        const current = generation;
        try {
          let response = await read(hint);
          if (current !== generation) continue;
          const preferred = preferredKey(response);
          if (preferred !== response.selected_key) {
            response = await read(preferred);
            if (current !== generation) continue;
            // 补读期间也可能切号或删号。保留上一帧，等下轮查询，避免无限追读。
            hint = preferredKey(response);
            if (hint !== response.selected_key) continue;
          }
          hint = response.selected_key;
          // 游戏日切换和小时图均发生在整点，跨小时须重算未变化的账本。
          const hour = Math.floor(Date.now() / 3_600_000);
          if (publishedHour === hour && sameSnapshot(previous, response)) continue;
          publish(response);
          previous = response;
          publishedHour = hour;
        } catch {
          if (current === generation) hint = null;
        }
      }
    } finally {
      inFlight = false;
    }
  }

  function poll() {
    if (!inFlight) void refresh();
  }

  // 主动通知后顺延兜底轮询，旧版 Agent 继续按原间隔刷新。
  function notify(commitScope?: string) {
    if (!intervalMs) return;
    // Unscoped hints include clear/delete and multi-account setting changes.
    const invalidateCurrent = !commitScope || scope !== commitScope;
    scope = commitScope;
    clearInterval(timer);
    timer = setInterval(poll, intervalMs);
    void refresh(invalidateCurrent);
  }

  return {
    refresh,
    poll,
    notify,
    start(fishingActive: boolean) {
      intervalMs = fishingActive ? 2000 : 5000;
      notify();
    },
    invalidate() {
      clearInterval(timer);
      intervalMs = 0;
      scope = undefined;
      previous = null;
      generation += 1;
      pending = false;
      hint = null;
    },
  };
}
