/** 「礼物推荐」里点过「换一个」的，只管当天；和刚送出去、背包还没有重新读到的。都不存 */
import { create } from 'zustand';

interface GiftPlanState {
  /** 账号 → 游戏里的哪一天，友邻 id → 不要的东西 */
  skipped: Readonly<Record<string, { day: string; items: Readonly<Record<string, readonly string[]>> }>>;
  skip: (account: string, day: string, neighbor: string, item: string) => void;
  /** 送出去时背包里有什么（`stock`），和送掉、用掉了哪几样，编号 */
  spent: { stock: object | null; things: ReadonlySet<string> };
  spend: (stock: object, things: readonly string[]) => void;
}

const NOTHING: ReadonlySet<string> = new Set();

export const useGiftPlanStore = create<GiftPlanState>((set) => ({
  skipped: {},
  skip: (account, day, neighbor, item) => set(({ skipped }) => {
    const items = skipped[account]?.day === day ? skipped[account].items : {};
    return { skipped: { ...skipped, [account]: { day, items: { ...items, [neighbor]: [...(items[neighbor] ?? []), item] } } } };
  }),
  spent: { stock: null, things: NOTHING },
  spend: (stock, things) => set((state) => ({ spent: { stock, things: new Set([...spentFrom(state, stock), ...things]) } })),
}));

/** 当天在这个账号里对这位友邻点过「换一个」的 */
export const skippedToday = ({ skipped }: Pick<GiftPlanState, 'skipped'>, account: string, day: string, neighbor: string): readonly string[] =>
  (skipped[account]?.day === day ? skipped[account].items[neighbor] ?? [] : []);

/** 读到这份背包以后送掉、用掉的几样，里面还算着它们。背包重新读到就是另一份，已经减掉了 */
export const spentFrom = ({ spent }: Pick<GiftPlanState, 'spent'>, stock: object | null): ReadonlySet<string> =>
  (stock !== null && spent.stock === stock ? spent.things : NOTHING);
