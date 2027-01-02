/** 家具「自动制作」的队列，留在这台设备上；做好的由 `flows/craftQueue.ts` 减掉 */
import { create } from 'zustand';
import {
  atLeastCrafts,
  fitsCraftQueue,
  CRAFT_QUEUE_KEY,
  CRAFT_RUN_KEY,
  moveCraft,
  putBackCrafts,
  sameCrafts,
  sanitizeCraftQueue,
  sanitizeNotedCraft,
  sanitizePieces,
  setCraftCount,
  takeCrafted,
  type CraftBatch,
  type CraftLine,
  type NotedCraft,
  type Pieces,
} from './craftQueue';
import { createDeviceRecord, createWorkingCopyInTurn } from '@/records/device';

/** 报告说这一种到现在一共做好了几件 */
type Made = Pick<CraftLine, 'id' | 'made'>;

/** 每样改动都马上照着用；没存到这台设备上时玩家会看到提示，关掉以后就没有了 */
interface CraftQueueStore {
  entries: CraftBatch;
  /** 从来一共减了几件。只增不减，做完、移出以后也留着 */
  made: Pieces;
  /** 交给宿主以后还没有收尾的那次制作 */
  unsettled: NotedCraft | null;
  /** 上一次收尾的制作。收尾以后才读到更完整的报告时，接着减 */
  settled: NotedCraft | null;
  /**
   * 记下要交给宿主的这一次，`planned` 是按哪份队列做。记下了才能交给宿主，不然刷新以后没有人记得做过，会再做一遍。`changed`
   * 是存着的已经不是那份队列，或者别的页面还有一次没收尾；`notSaved` 是没存下，或者等不到别的页面改完
   */
  begin: (session: string, run: string, planned: CraftBatch) => Promise<'noted' | 'changed' | 'notSaved'>;
  /** 这一次收尾了，可以开始新的。最后读到的 `lines` 里还没减的一起减掉；现在记着的不是这一次时不动 */
  finish: (session: string, lines?: readonly Made[]) => Promise<void>;
  /** 每种至少排这么多件：不到的补足，没有的加在最后，满了就加不进；够了的不动，所以再叫一次什么也不变 */
  atLeast: (wanted: CraftBatch) => void;
  /** 导入时核对用户确认过的队列，防止覆盖其他窗口的改动。 */
  importBatch: (seen: CraftBatch, batch: CraftBatch, replace: boolean) => Promise<boolean>;
  move: (id: string, offset: -1 | 1) => void;
  setCount: (id: string, count: number) => void;
  /** 这次制作到现在一共做好了这些：还没减过的从队列里减掉 */
  take: (session: string, lines: readonly Made[]) => void;
  remove: (id: string) => void;
  /**
   * 清空页面上看到的，别的页面刚加的留着。返回放回去的办法（`putBackCrafts`），完成时是有几种放不下、没有放回；又有一次制作没收尾时
   * 不放，是 null：做好的会又排进来
   */
  clear: () => () => Promise<number | null>;
}

/**
 * 队列，和制作已经从里面减了几件。做好一件时两样一起变，所以一起存：分两次存，只存下一半时，刷新以后不是少减一件，
 * 就是多减一件。
 *
 * 开始了哪一次、在那以前一共减了几件另存一份（`lastRun`），只有 `begin` 写它；宿主同一时刻只让一个页面准备制作，所以它不会被
 * 盖掉。队列则可能被别的页面的旧数据盖掉，那时队列和减过几件一起回到以前，补减到现在就是对的：
 *
 * - 回到了这一次减到一半的时候，从那时减过的几件接着减。
 * - 回到了这一次开始以前，队列里就没有提到这一次。隔了几次制作都一样：先照 `lastRun` 补减以前各次的，这一次从零减起。
 * - 收尾被盖掉，这一次就又是没收尾的，下次先接着收尾，不开始新的。
 */
type SavedQueue = Pick<CraftQueueStore, 'entries' | 'made' | 'unsettled' | 'settled'>;

/** 这个浏览器最后开始的那一次。`made` 是开始时队列里的那份，以前各次减掉的都在里面。没存下时由 `begin` 说 */
const lastRun = createDeviceRecord<(Pick<NotedCraft, 'session' | 'run'> & Pick<SavedQueue, 'made'>) | null>(CRAFT_RUN_KEY, {
  read: (stored) => {
    const craft = sanitizeNotedCraft(stored);
    return craft && { session: craft.session, run: craft.run, made: sanitizePieces(Object(stored).made) };
  },
}, null);

const saved = createDeviceRecord<SavedQueue>(CRAFT_QUEUE_KEY, {
  read: (stored) => {
    const { entries, made, unsettled, settled } = Object(stored) as Partial<Record<keyof SavedQueue, unknown>>;
    return catchUp({
      entries: sanitizeCraftQueue(entries), made: sanitizePieces(made), unsettled: sanitizeNotedCraft(unsettled), settled: sanitizeNotedCraft(settled),
    });
  },
});

/** 做好的比算过的多出几件 */
const beyond = (made: Pieces, counted: Pieces): Pieces =>
  Object.fromEntries(Object.entries(made).map(([id, count]) => [id, count - (counted[id] ?? 0)] as const).filter(([, more]) => more > 0));

const plus = (counted: Pieces, more: Pieces): Pieces =>
  ({ ...counted, ...Object.fromEntries(Object.entries(more).map(([id, count]) => [id, (counted[id] ?? 0) + count])) });

/** 又做好了这些，从队列里减掉 */
const deduct = (now: SavedQueue, more: Pieces): SavedQueue => ({
  ...now,
  entries: Object.entries(more).reduce((left, [id, count]) => takeCrafted(left, id, count), [...now.entries]),
  made: plus(now.made, more),
});

/** 存着的没有提到最后开始的那一次，就是在那以前存的 */
function catchUp(now: SavedQueue): SavedQueue {
  const last = lastRun.read();
  if (!last || [now.unsettled, now.settled].some((craft) => craft?.session === last.session)) return now;
  return { ...deduct(now, beyond(last.made, now.made)), unsettled: { session: last.session, run: last.run, taken: {} }, settled: null };
}

/** 这一次到现在做好了这些：还没减过的从队列里减掉。记着的两次都不是它时不动 */
function takeOff(now: SavedQueue, session: string, lines: readonly Made[]): SavedQueue {
  const which = now.unsettled?.session === session ? 'unsettled' : 'settled';
  const craft = now[which];
  if (craft?.session !== session) return now;
  const more = beyond(Object.fromEntries(lines.map(({ id, made }) => [id, made])), craft.taken);
  return Object.keys(more).length ? { ...deduct(now, more), [which]: { ...craft, taken: plus(craft.taken, more) } } : now;
}

export const useCraftQueueStore = create<CraftQueueStore>((set, get) => {
  const queue = createWorkingCopyInTurn(saved, (now) => set(now));
  const edit = (change: (entries: CraftBatch) => CraftBatch) => queue.change((now) => ({ ...now, entries: change(now.entries) }));
  return {
    ...queue.read(),
    begin: async (session, run, planned) => {
      const outcome = await queue.inTurn((now) => {
        if (now.unsettled || !sameCrafts(now.entries, planned)) return 'changed';
        return lastRun.change(() => ({ session, run, made: now.made })) ? 'noted' : 'notSaved';
      });
      if (outcome === 'noted') await queue.change((now) => ({ ...now })); // 队列里也写上，几个页面就都知道了
      return outcome ?? 'notSaved';
    },
    finish: (session, lines = []) => queue.change((now) => {
      const rest = takeOff(now, session, lines);
      return rest.unsettled?.session === session ? { ...rest, unsettled: null, settled: rest.unsettled } : rest;
    }),
    atLeast: (wanted) => edit((entries) => atLeastCrafts(entries, wanted)),
    importBatch: async (seen, batch, replace) => {
      if (!batch.length || !fitsCraftQueue(replace ? [] : seen, batch)) return false;
      let applied = false;
      await queue.change((now) => {
        applied = !now.unsettled && sameCrafts(seen, now.entries);
        if (!applied) return now;
        return { ...now, entries: replace ? sanitizeCraftQueue(batch) : atLeastCrafts(now.entries, batch) };
      });
      return applied;
    },
    move: (id, offset) => edit((entries) => moveCraft(entries, id, offset)),
    setCount: (id, count) => edit((entries) => setCraftCount(entries, id, count)),
    take: (session, lines) => queue.change((now) => takeOff(now, session, lines)),
    remove: (id) => edit((entries) => entries.filter((entry) => entry.id !== id)),
    clear: () => {
      const seen = new Set(get().entries.map(({ id }) => id));
      let cleared: SavedQueue = get(); // 不止做一次，最后一次是存着的里面真正清掉的，件数可能已经在别的页面改过
      queue.change((now) => {
        cleared = { ...now, entries: now.entries.filter(({ id }) => seen.has(id)) };
        return { ...now, entries: now.entries.filter(({ id }) => !seen.has(id)) };
      });
      return async () => {
        let leftOut: number | null = null; // 不止算一次，最后一次是照存着的算的
        await queue.change((now) => {
          // 清掉以后才报告做好的不放回来
          const back = now.unsettled ? null : putBackCrafts(now.entries, deduct(cleared, beyond(now.made, cleared.made)).entries);
          leftOut = back && back.leftOut;
          return back ? { ...now, entries: back.entries } : now;
        });
        return leftOut;
      };
    },
  };
});
