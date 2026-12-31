import type { CraftEntry } from '@/records/craftQueue/craftQueue';
import { useCraftQueueStore } from '@/records/craftQueue/craftQueueStore';

/** A queue of these alone, put there as a page puts it: what only the store has is gone with the next change, for that starts from what is saved */
export function queueUp(entries: readonly CraftEntry[] = []): void {
  const { atLeast, clear, finish, unsettled } = useCraftQueueStore.getState();
  if (unsettled) finish(unsettled.session);
  clear();
  atLeast(entries);
}
