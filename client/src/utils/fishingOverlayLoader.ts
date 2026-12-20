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

/** 串行刷新悬浮窗统计。慢请求期间跳过轮询，变更通知则合并为一次补读。 */
export function createFishingOverlayLoader(
  read: (accountKey: string | null) => Promise<FishingStatsResponse>,
  publish: (response: FishingStatsResponse) => void,
) {
  let hint: string | null = null;
  let inFlight = false;
  let pending = false;
  let generation = 0;

  async function refresh() {
    // 变更通知使在途响应失效，仍可优先查询上次显示的账号。
    generation += 1;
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
          publish(response);
        } catch {
          if (current === generation) hint = null;
        }
      }
    } finally {
      inFlight = false;
    }
  }

  return {
    refresh,
    poll() {
      if (!inFlight) void refresh();
    },
    invalidate() {
      generation += 1;
      pending = false;
      hint = null;
    },
  };
}
