/** 家具「自动制作」的队列，存在本机；做好的由 `services/craftQueueService.ts` 减掉 */
import { create } from 'zustand';
import {
  addCrafts,
  CRAFT_QUEUE_KEY,
  moveCraft,
  sanitizeCraftQueue,
  setCraftCount,
  takeCrafted,
  type CraftEntry,
} from '@/utils/craftQueue';

interface CraftQueueStore {
  entries: readonly CraftEntry[];
  add: (added: readonly CraftEntry[]) => void;
  move: (id: string, offset: -1 | 1) => void;
  setCount: (id: string, count: number) => void;
  take: (id: string, made: number) => void;
  remove: (id: string) => void;
  clear: () => void;
}

function load(): CraftEntry[] {
  try {
    return sanitizeCraftQueue(JSON.parse(localStorage.getItem(CRAFT_QUEUE_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

export const useCraftQueueStore = create<CraftQueueStore>((set, get) => {
  const update = (entries: CraftEntry[]) => {
    try {
      localStorage.setItem(CRAFT_QUEUE_KEY, JSON.stringify(entries));
    } catch {
      // 本机存储不可用时只在这次打开期间保留
    }
    set({ entries });
  };
  return {
    entries: load(),
    add: (added) => update(addCrafts(get().entries, added)),
    move: (id, offset) => update(moveCraft(get().entries, id, offset)),
    setCount: (id, count) => update(setCraftCount(get().entries, id, count)),
    take: (id, made) => update(takeCrafted(get().entries, id, made)),
    remove: (id) => update(get().entries.filter((entry) => entry.id !== id)),
    clear: () => update([]),
  };
});
