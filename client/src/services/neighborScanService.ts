/** 「扫描喜好」：在游戏星湾的资料页读出每位友邻解锁了哪些送礼偏好，存进扫描时登录的账号 */
import { create } from 'zustand';
import i18n from '@/i18n';
import { useNeighborRecord } from '@/stores/neighborRecordStore';
import { loggers } from '@/utils/logger';
import { updateNeighborRecord, type NeighborsFound } from './neighborRecordService';
import { createScanRun, type ScanProgress, type ScanReport } from './scanRun';

interface NeighborReport extends ScanReport {
  /** 读到的友邻；认不准的喜好不在里面，记录里保持原样 */
  results?: NeighborsFound | null;
  /** 看得出入住了没有的 */
  settled?: Readonly<Record<string, boolean>> | null;
}

export const useNeighborScan = create<ScanProgress>(() => ({ busy: false, stopping: false, lines: [] }));

async function keepFound({ account, results, settled }: NeighborReport): Promise<void> {
  if (!account || !results) throw new Error(i18n.t('neighborScan.invalid'));
  try {
    await updateNeighborRecord(account, { found: results, ...(settled ? { settled } : {}) });
  } catch (error) {
    loggers.app.warn('保存扫描到的喜好失败:', error);
    throw new Error(i18n.t('neighborScan.saveFailed'));
  }
  await useNeighborRecord.getState().load();
  if (useNeighborRecord.getState().accountKey !== account) scan.addLine(i18n.t('neighborScan.otherAccount'));
}

const scan = createScanRun<NeighborReport>({
  instanceId: 'maapetit-neighbor-scan',
  taskName: 'neighbor_scan',
  entry: 'MaaPetit_NeighborScan',
  report: { command: 'read_neighbor_scan', path: '/neighbor-scan' },
  texts: 'neighborScan',
  state: { get: useNeighborScan.getState, set: useNeighborScan.setState },
  hasResults: ({ results }) => Object.keys(results ?? {}).length > 0,
  keep: keepFound,
});

export const startNeighborScan = (): Promise<void> => scan.start();
export const stopNeighborScan = scan.stop;
