/** 当前账号的友邻记录（`services/neighborRecordService`） */
import { create } from 'zustand';
import { watchJournal } from '@/services/hostClient';
import { fetchNeighborRecord, updateNeighborRecord, type NeighborChanges, type NeighborRecordView, type NeighborsFound } from '@/services/neighborRecordService';
import { loggers } from '@/utils/logger';

interface NeighborRecordState {
  /** 记录是哪个账号的；还没读到时为 null，这时不能改 */
  accountKey: string | null;
  found: NeighborsFound;
  settled: NeighborRecordView['settled'];
  sent: NeighborRecordView['sent'];
  /** 上一次修改没有存下 */
  saveFailed: boolean;
  load: () => Promise<void>;
  /** 存下修改，返回存下没有 */
  change: (changes: NeighborChanges) => Promise<boolean>;
}

let unwatch: (() => void) | null = null;
/** 读和存按发出的先后编号，只用最后发出的那次的结果 */
let requests = 0;

export const useNeighborRecord = create<NeighborRecordState>((set, get) => {
  const show = (request: number, { account_key: accountKey, found, settled, sent }: NeighborRecordView) => {
    if (request === requests) set({ accountKey, found, settled, sent });
  };
  return {
    accountKey: null,
    found: {},
    settled: {},
    sent: {},
    saveFailed: false,
    load: async () => {
      const request = ++requests;
      try {
        unwatch ??= watchJournal('neighbors-changed', () => void get().load());
        show(request, await fetchNeighborRecord());
      } catch (error) {
        loggers.app.warn('读取友邻记录失败:', error);
      }
    },
    change: async (changes) => {
      const { accountKey } = get();
      if (accountKey === null) return false;
      const request = ++requests;
      try {
        show(request, await updateNeighborRecord(accountKey, changes));
        set({ saveFailed: false });
        return true;
      } catch (error) {
        loggers.app.warn('保存友邻记录失败:', error);
        set({ saveFailed: true });
        return false;
      }
    },
  };
});
