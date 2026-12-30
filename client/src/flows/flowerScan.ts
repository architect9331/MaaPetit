/** 在游戏仓库里数花：同色的花苞和花株合在一起，数到几株就是手头有几株。做完就记下，和页面还开不开着没有关系 */
import { create } from 'zustand';
import i18n, { uiLanguage } from '@/i18n';
import { flowersSeen } from '@/records/flowerInventory';
import { readLocalFile } from '@/services/localFiles';
import { notifyToast } from '@/utils/notifyToast';
import { flowersScanned } from './flowerCounted';
import { sayFlowerRun, startFlowerRun } from './flowerRun';

/** 上一次数得怎样，写在按钮旁边：什么时候，认出几种，有几张卡片没看清 */
interface FlowerScanReport {
  at: string;
  count: number;
  unknown: number;
}

export const useFlowerScan = create<{ report: FlowerScanReport | null }>(() => ({ report: null }));

export function startFlowerScan(): Promise<void> {
  const id = String(Date.now());
  const noResult = () => new Error(i18n.t('flowerWorkbench.placement.noResult'));
  return startFlowerRun(i18n.t('flowerWorkbench.placement.check'), { mode: 'scan', scan_id: id }, async (signal) => {
    const found = JSON.parse(await readLocalFile('config/flower_scan.json'));
    // 编号不是这一次的，文件里就还是上次留下的
    if (found?.id !== id || !found.counts || typeof found.counts !== 'object') throw noResult();
    if (signal.aborted) return;
    useFlowerScan.setState({ report: {
      at: new Date().toLocaleString(), count: Object.keys(found.counts).length,
      unknown: Number.isSafeInteger(found.unreadable) ? found.unreadable : 0,
    } });
    const { counts, capped } = flowersSeen(found.counts);
    const count = Object.keys(counts).length;
    if (!count) throw noResult();
    flowersScanned(counts);
    const message = i18n.t('flowerWorkbench.placement.synced', { count });
    sayFlowerRun(message);
    notifyToast('success', message);
    if (capped.length) {
      const names = new Intl.ListFormat(uiLanguage(i18n.language), { type: 'unit' }).format(capped);
      notifyToast('warning', i18n.t('flowerWorkbench.placement.capped', { names }));
    }
  });
}
