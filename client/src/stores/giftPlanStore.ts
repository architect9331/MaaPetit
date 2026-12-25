/** 「礼物推荐」的选项，存在本机；点过「换一个」的只管当天 */
import { create } from 'zustand';
import type { GiftGoal } from '@/utils/giftPlan';
import { loggers } from '@/utils/logger';

const KEY = 'maapetit-gift-plan-v1';

interface GiftPlanOptions {
  goal: GiftGoal;
  /** 只剩一件的家具也送 */
  giveLast: boolean;
}

interface GiftPlanState extends GiftPlanOptions {
  /** 游戏里的哪一天 → 友邻 id → 不要的东西 */
  skipped: { day: string; items: Readonly<Record<string, readonly string[]>> };
  choose: (options: Partial<GiftPlanOptions>) => void;
  skip: (day: string, neighbor: string, item: string) => void;
}

function read(): GiftPlanOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<GiftPlanOptions> | null;
    return { goal: saved?.goal === 'visits' ? 'visits' : 'cost', giveLast: saved?.giveLast !== false };
  } catch {
    return { goal: 'cost', giveLast: true };
  }
}

export const useGiftPlanStore = create<GiftPlanState>((set, get) => ({
  ...read(),
  skipped: { day: '', items: {} },
  choose: (options) => {
    set(options);
    const { goal, giveLast } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ goal, giveLast }));
    } catch (error) {
      loggers.app.warn('保存礼物推荐的选项失败:', error);
    }
  },
  skip: (day, neighbor, item) => set(({ skipped }) => {
    const items = skipped.day === day ? skipped.items : {};
    return { skipped: { day, items: { ...items, [neighbor]: [...(items[neighbor] ?? []), item] } } };
  }),
}));

/** 当天对这位友邻点过「换一个」的 */
export const skippedToday = ({ skipped }: Pick<GiftPlanState, 'skipped'>, day: string, neighbor: string): readonly string[] =>
  (skipped.day === day ? skipped.items[neighbor] ?? [] : []);
