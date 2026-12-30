import { startRecipeScan } from '@/flows/cookingScan';
import { useCookingRecordStore } from '@/records/cooking/cookingRecordStore';
import type { TaskPage } from '../pages';

export default { open: () => useCookingRecordStore.getState().load(), start: startRecipeScan, desktopOnly: true } satisfies TaskPage;
