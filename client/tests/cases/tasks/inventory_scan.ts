import { startInventoryScan } from '@/flows/cookingScan';
import { loadBackpack } from '@/records/inventory/backpackStore';
import type { TaskPage } from '../pages';

export default { open: loadBackpack, start: startInventoryScan, desktopOnly: true } satisfies TaskPage;
