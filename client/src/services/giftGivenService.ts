/** 「送了这个」和「已送过」：记下今天送了谁。送的是推荐的那件时，背包减 1，确定能发现的喜好记成已解锁 */
import { useNeighborRecord } from '@/stores/neighborRecordStore';
import type { GiftChoice } from '@/utils/giftPlan';
import { changeHeld } from './bagService';

/** 这次打开客户端后标的，撤销时要还回去的：友邻 id → 送了什么 */
const given = new Map<string, { item: string | null; gift: GiftChoice | null; learned: boolean }>();

/** `gift` 是送出的推荐，送了别的时为 null：只记今天送过。`item` 是背包里的物品 id，不是从背包送的为 null */
export async function markGiven(neighbor: string, day: string, gift: GiftChoice | null, item: string | null): Promise<void> {
  // 不一定的不记成已解锁，等扫描或手动改
  const learned = gift !== null && gift.fresh && !gift.doubtful;
  const saved = await useNeighborRecord.getState().change({
    sent: { [neighbor]: { day, gift: gift?.name ?? null } },
    ...(learned ? { found: { [neighbor]: { [gift.match.reaction]: { [gift.match.name]: true } } } } : {}),
  });
  if (!saved) return;
  const taken = item !== null && await changeHeld(item, -1);
  given.set(neighbor, { item: taken ? item : null, gift, learned });
}

export async function undoGiven(neighbor: string): Promise<void> {
  const last = given.get(neighbor);
  const saved = await useNeighborRecord.getState().change({
    sent: { [neighbor]: null },
    ...(last?.learned && last.gift ? { found: { [neighbor]: { [last.gift.match.reaction]: { [last.gift.match.name]: false } } } } : {}),
  });
  if (!saved) return;
  given.delete(neighbor);
  if (last?.item) await changeHeld(last.item, 1);
}
