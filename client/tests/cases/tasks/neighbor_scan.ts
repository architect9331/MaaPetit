import { startNeighborScan } from '@/flows/neighborScan';
import { useNeighborRecord } from '@/records/neighbors/neighborRecordStore';
import type { TaskPage } from '../pages';

export default { open: () => useNeighborRecord.getState().load(), start: startNeighborScan } satisfies TaskPage;
