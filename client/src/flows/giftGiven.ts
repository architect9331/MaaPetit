/**
 * 「送了这个」和「已送过」：记下今天送了谁。送的是推荐的那件时，还要从背包减掉（自己做的减材料），确定能发现的喜好记成已解锁。
 *
 * 减掉和记下的都由宿主和这次送礼写在一起（`neighbors.rs`），所以重开客户端、换一台设备、换过账号，撤销时都改得回去。背包少了几件要重新读，读到以前「礼物推荐」不再推荐用掉的这几样。
 */
import type { GiftChoice } from '@/records/giftPlan';
import { useGiftPlanStore } from '@/records/giftPlan/store';
import { loadBackpack, useBackpack } from '@/records/inventory/store';
import type { GivenGift } from '@/records/neighbors';
import { useNeighborRecord } from '@/records/neighbors/store';

async function note(neighbor: string, given: GivenGift | null): Promise<void> {
  if (!await useNeighborRecord.getState().change({ sent: { [neighbor]: given } })) return;
  const { record } = useBackpack.getState();
  if (record) useGiftPlanStore.getState().spend(record.inventory, Object.keys(given?.uses ?? {}));
  // 主机端说背包改了的通知，局域网页面可能晚收到，或者收不到
  await loadBackpack();
}

/**
 * `gift` 是送出的推荐，送了别的时为 null：只记今天送过。`uses` 是背包里用掉的，编号 → 几件。
 * 同一天再记一次就换成后一次，前一次的先照 `undoGiven` 撤销；没存下时什么也没改，玩家会看到提示
 */
export function markGiven(neighbor: string, day: string, gift: GiftChoice | null, uses: ReadonlyMap<string, number>): Promise<void> {
  return note(neighbor, {
    day,
    gift: gift?.id ?? null,
    // 不一定的不记成已解锁，等扫描或手动改
    ...(gift?.fresh && !gift.doubtful ? { learned: { kind: gift.match.reaction, key: gift.match.key } } : {}),
    ...(gift?.source === 'shop' ? { bought: true } : {}),
    ...(uses.size ? { uses: Object.fromEntries(uses) } : {}),
  });
}

/** 撤销最近一次：减掉的加回背包，这次解锁的喜好改回没解锁。没有可撤销的就什么也不动；没存下时同上 */
export const undoGiven = (neighbor: string): Promise<void> => note(neighbor, null);
