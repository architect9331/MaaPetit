import { showAccount } from '@/records/account/shownAccount';
import { loadBackpack, setMaterialCount, useBackpack } from '@/records/inventory/backpackStore';
import type { HostInventory } from '@/records/inventory/inventory';
import { ME, type PartOf, type RecordPages } from '../pages';

interface Told { account_key: string; before_account: boolean; inventory: HostInventory }

export default {
  open: loadBackpack,
  changes: [
    [() => setMaterialCount('30104', [120]), {
      account_key: ME, before_account: false,
      inventory: { items: { 30104: { levels: [{ count: 120, sure: true, typed: true }] } }, unknown: { 41002: [1, 2, 3] }, looks: {} },
    } satisfies PartOf<Told>],
    [() => setMaterialCount('41001', [12, null, 4]), {
      inventory: {
        items: { 41001: { levels: [{ count: 12, sure: true }, { count: 0, sure: false }, { count: 4, sure: true }] } }, unrecognized: [], unread_stacks: 0,
        complete: false, source: 'manual', looks: { ingredients: { found: 1, unread: 1, old: 0, unknown: 0 } },
      },
    } satisfies PartOf<Told>],
    // Counted by the agent at the stove
    [() => { showAccount(ME); return loadBackpack(); }, {
      inventory: { items: { 41002: { levels: [{ count: 5, sure: true }, { count: 0, sure: false }, { count: 2, sure: true }] } }, source: 'scan' },
    } satisfies PartOf<Told>],
  ],
  shown: () => {
    const { accountKey, before_account, inventory } = useBackpack.getState().record!;
    return { account_key: accountKey, before_account, inventory };
  },
} satisfies RecordPages;
