/**
 * Stands in for the dishes in the cooking records (`records/cooking/dishMarksStore.ts`): each account has its own, here in the memory
 * of a test. That they get into the record is held by `cookingRecordStore.test.ts`.
 *
 *     vi.mock('@/records/cooking/dishMarksStore', async () => (await import('./stubs/dishMarks')).dishMarksStore);
 */
import type * as Store from '@/records/cooking/dishMarksStore';
import { LONG_AGO } from './marksHost';

function createDishes() {
  const marks = new Map<string, Map<string, string>>();
  const dishes = {
    /** Why nothing can be read, and nothing saved */
    unreadable: null as string | null,
    unwritable: null as string | null,
    /** What happens while a change of them is on its way */
    meanwhile: null as (() => void) | null,
    /** Whose were written, one after the other */
    written: [] as string[],
    reset(): void {
      marks.clear();
      Object.assign(dishes, { unreadable: null, unwritable: null, meanwhile: null, written: [] });
    },
    marked: (account: string): string[] => [...marks.get(account)?.keys() ?? []],
    /** These and nothing else are marked */
    mark(account: string, ids: Iterable<string>, since = LONG_AGO): void {
      marks.set(account, new Map([...ids].map((id) => [id, since])));
    },
  };
  const dishMarksStore: Pick<typeof Store, 'readDishMarks' | 'saveDishMarks'> = {
    readDishMarks: async (account) => {
      if (dishes.unreadable !== null) throw new Error(dishes.unreadable);
      const now = new Map(marks.get(account));
      return { marked: new Set(now.keys()), begun: marks.has(account), since: (id) => now.get(id) ?? null };
    },
    saveDishMarks: async (account, { add, remove }) => {
      await Promise.resolve();
      dishes.meanwhile?.();
      if (dishes.unwritable !== null) throw new Error(dishes.unwritable);
      const now = marks.get(account) ?? new Map<string, string>();
      for (const id of add) if (!now.has(id)) now.set(id, new Date().toISOString());
      for (const id of remove) now.delete(id);
      marks.set(account, now);
      dishes.written.push(account);
    },
  };
  return { dishes, dishMarksStore };
}

/** One for all copies of this module: a test may load the client anew */
const shared = globalThis as { dishes?: ReturnType<typeof createDishes> };
export const { dishes, dishMarksStore } = (shared.dishes ??= createDishes());
