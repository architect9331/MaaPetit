/**
 * 正在发酵的那一桶肥，什么时候好。常驻辅助看到玩家在游戏里放进去，主机端就记下来，到点了发提醒，所以它在每个客户端和局域网页面上都一样。
 * 这里只看，和不要了的时候清掉。
 */
import { create } from 'zustand';
import { createHostRecord } from '@/records/account/store';
import { apiGet, apiPost } from '@/utils/hostClient';

export interface FertilizerTimer {
  readonly id: string;
  readonly bags: number;
  readonly minutes: number;
  readonly startedAt: number;
  readonly dueAt: number;
  /** 回答的时候主机端几点。局域网里的手机，钟可能不准 */
  readonly hostNow: number;
  /** 到点了，提醒也发过了；没到点的要取消，得先问一声 */
  readonly handled: boolean;
}

interface FertilizerTimerStore {
  /** null 是没有在发酵的；undefined 是还没读过 */
  timer: FertilizerTimer | null | undefined;
  /** 主机端的钟比这边的快多少毫秒 */
  clockAhead: number;
  /** 上一次没读出来，或者没清掉。`timer` 还是以前读到的 */
  failed: boolean;
  load: () => Promise<void>;
  clear: (id: string) => Promise<void>;
}

const read = () => apiGet<FertilizerTimer | null>('/fertilizer-timer');

export const useFertilizerTimer = create<FertilizerTimerStore>((set) => {
  const host = createHostRecord<FertilizerTimer | null>({
    name: '堆肥计时',
    event: 'fertilizer-timer-changed',
    read,
    show: (timer) => set({ timer, clockAhead: timer ? timer.hostNow - Date.now() : 0, failed: false }),
    loadFailed: () => set({ failed: true }),
  });
  return {
    timer: undefined,
    clockAhead: 0,
    failed: false,
    load: () => host.load(),
    clear: async (id) => {
      try {
        await host.save(async () => {
          await apiPost('/fertilizer-timer/clear', { id });
          return read();
        });
      } catch {
        set({ failed: true });
      }
    },
  };
});
