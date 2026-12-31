/** What may be done with an album that was read, by how certain it is whose it is. What becomes of that in a sync is in `albumRemoval.test.ts` */
import { describe, expect, it } from 'vitest';
import { albumRights, type AlbumOwner, type AlbumRights } from '@/records/album';

const [ME, OTHER] = ['CN:500000001', 'CN:500000002'];
const BEGAN = '2026-12-01T00:00:00Z';

/** One that may be anybody's: it is saved for nobody before the player was asked, and says of nothing that it is not collected */
const UNSURE = { savesTo: null, unmarksBefore: null, whole: false };

/** Whether the client has the account of the report, and what the player has answered */
interface Facts { known: boolean; answer?: string }

describe('an album', () => {
  it.each<[string, AlbumOwner, Facts, Partial<Omit<AlbumRights, 'asksFor'>> & { asksFor?: string | null }]>([
    ['is saved for its owner, once that is certain, and shows what he does not have', { account: ME, account_certain: true, started_at: BEGAN }, { known: true },
      { savesTo: ME, unmarksBefore: BEGAN, whole: true }],
    ['is saved for its owner also when he is new here', { account: OTHER, account_certain: true, started_at: BEGAN }, { known: false },
      { savesTo: OTHER, unmarksBefore: BEGAN, whole: true }],
    ['unmarks nothing when it does not say since when it was read', { account: ME, account_certain: true }, { known: true },
      { savesTo: ME, unmarksBefore: null, whole: true }],
    ['is offered to the account it was only taken for', { account: ME, account_certain: false, started_at: BEGAN }, { known: true }, { ...UNSURE, asksFor: ME }],
    // The question masks the middle of the UID: that one digit was read wrong the player could not tell
    ['is offered to the current account when the client does not have the one it was taken for', { account: OTHER, account_certain: false, started_at: BEGAN }, { known: false },
      { ...UNSURE, asksFor: null }],
    ['is offered to the current account when it could be any of several', { account: null, account_certain: false, started_at: BEGAN }, { known: true }, { ...UNSURE, asksFor: null }],
    ['is offered to the current account when an earlier version read it, which does not say whose it was', {}, { known: true }, { ...UNSURE, asksFor: null }],
    ['goes to whom the player says, and is only added: whose it is he has not seen either', { account: ME, account_certain: false, started_at: BEGAN }, { known: true, answer: OTHER },
      { ...UNSURE, savesTo: OTHER }],
    ['is not certain without an account', { account: null, account_certain: true, started_at: BEGAN }, { known: true }, { ...UNSURE, asksFor: null }],
  ])('%s', (_what, owner, { known, answer }, expected) => {
    const rights = albumRights(owner, answer);
    expect({ ...rights, asksFor: rights.asksFor(known) }).toMatchObject(expected);
  });
});
