import type { GiftChoice } from '@/records/giftPlan/giftPlan';
import { markGiven } from '@/flows/giftGiven';
import type { RecordAccount } from '@/records/account/shownAccount';
import type { NeighborRecord } from '@/records/neighbors/neighborRecordStore';
import { useNeighborRecord } from '@/records/neighbors/neighborRecordStore';
import { ME, type RecordPages } from '../pages';

const BAMBOO: GiftChoice = {
  id: '30109', name: '竹子', source: 'shop', cost: 5, fresh: true, doubtful: false, untried: false,
  match: { reaction: 'love', key: '30109', name: '竹子', found: false, items: new Set(['竹子']), inferred: new Set() },
};

type Told = NeighborRecord & { account_key: string; accounts: RecordAccount[] };
const given = { yunguo: { day: '2026-12-25', gift: '30109', learned: { kind: 'love', key: '30109' }, bought: true } } satisfies NeighborRecord['sent'];

export default {
  open: () => useNeighborRecord.getState().load(),
  changes: [
    [() => markGiven('yunguo', '2026-12-25', BAMBOO, new Map([['30109', 1]])), {
      account_key: ME, accounts: [{ key: ME, uid: '500000001', is_active: true }],
      found: { yunguo: { love: { 30109: true } } }, settled: {}, sent: given,
    } satisfies Told],
    [() => useNeighborRecord.getState().change({
      found: { heyu: { love: { 2010075: false }, like: { '#白色': true } } }, settled: { heyu: true, harpeno: false },
    }), {
      account_key: ME, accounts: [{ key: ME, uid: '500000001', is_active: true }],
      found: { heyu: { love: { 2010075: false }, like: { '#白色': true } }, yunguo: { love: { 30109: true } } },
      settled: { heyu: true, harpeno: false }, sent: given,
    } satisfies Told],
  ],
  shown: () => {
    const { accountKey, accounts, found, settled, sent } = useNeighborRecord.getState().record!;
    return { account_key: accountKey, accounts, found, settled, sent };
  },
} satisfies RecordPages;
