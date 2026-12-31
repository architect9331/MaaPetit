import { BACKPACK_SECTIONS } from '@/catalog/backpackTabs';
import { startBackpackScan, useBackpackScan, type BackpackChoices } from '@/flows/backpackScan';
import { loadBackpack } from '@/records/inventory/backpackStore';
import { loadMarks } from '@/records/marks/handbookMarksStore';
import type { TaskPage } from '../pages';

export default {
  open: () => Promise.all([loadBackpack(), loadMarks()]),
  start: () => {
    useBackpackScan.setState({ sections: [...BACKPACK_SECTIONS] } satisfies Required<BackpackChoices>);
    return startBackpackScan();
  },
} satisfies TaskPage;
