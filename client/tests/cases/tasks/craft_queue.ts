import { expect } from 'vitest';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import { MAX_CRAFT_COUNT, MAX_CRAFT_KINDS, type CraftLine } from '@/records/craftQueue/craftQueue';
import { startCraftQueue, useCraftRun } from '@/flows/craftQueue';
import { queueUp } from '../../stubs/craftQueue';
import type { TaskPage } from '../pages';

export default {
  start: ({ queue }) => {
    queueUp(queue as CraftLine[]);
    return startCraftQueue(furnitureCatalog);
  },
  most: { kinds: MAX_CRAFT_KINDS, count: MAX_CRAFT_COUNT },
  // A line in a state the page does not know is left out, and what was made of it is made again
  shows: ({ queue }) => expect(useCraftRun.getState().progress.map(({ id, made }) => [id, made]))
    .toEqual((queue as CraftLine[]).map(({ id, made }) => [id, made])),
} satisfies TaskPage;
