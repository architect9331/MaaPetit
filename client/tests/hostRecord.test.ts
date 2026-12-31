import { beforeEach, describe, expect, it, vi } from 'vitest';

const journal = vi.hoisted(() => ({ watching: [] as (() => void)[] }));
vi.mock('@/utils/hostClient', () => ({
  watchJournal: (event: string, changed: () => void) => {
    if (event === 'account-record-changed') journal.watching.push(changed);
    return () => {};
  },
}));

import { createHostRecord, type HostRecord } from '@/records/account/hostRecord';

interface Request {
  answer: (view: string) => void;
  refuse: (error: Error) => void;
}
let reads: Request[];
let writes: Request[];
let shown: string[];
let failures: string[];
let record: HostRecord<string>;

const ask = (requests: Request[]) => () => new Promise<string>((answer, refuse) => { requests.push({ answer, refuse }); });
const save = (current?: (view: string) => boolean) => record.save(ask(writes), current);
/** Until everything that can go on without the host has gone on. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  [reads, writes, shown, failures, journal.watching] = [[], [], [], [], []];
  record = createHostRecord({
    name: '记录',
    event: 'account-record-changed',
    read: ask(reads),
    show: (view) => shown.push(view),
    loadFailed: (error) => failures.push(String(error)),
  });
});

describe('reading a record of the host', () => {
  it('goes on by itself whenever it was changed, and is watched once', async () => {
    void record.load();
    void record.load();
    expect(journal.watching).toHaveLength(1);
    journal.watching[0]();
    expect(reads).toHaveLength(3);
    reads[2].answer('changed');
    await settled();
    expect(shown).toEqual(['changed']);
  });

  it('shows the answer to the latest request, whichever comes first', async () => {
    void record.load();
    void record.load();
    reads[1].answer('later');
    await settled();
    reads[0].answer('earlier');
    await settled();
    expect(shown).toEqual(['later']);
  });

  it('falls back on an earlier answer when the last read failed', async () => {
    void record.load();
    void record.load();
    reads[1].refuse(new Error('offline'));
    await settled();
    reads[0].answer('earlier');
    await settled();
    expect([shown, failures]).toEqual([['earlier'], ['Error: offline']]);
  });

  it('says that a read failed only when nothing was asked for since', async () => {
    void record.load();
    void record.load();
    reads[0].refuse(new Error('offline'));
    await settled();
    expect(failures).toEqual([]);
    reads[1].refuse(new Error('still offline'));
    await settled();
    expect(failures).toEqual(['Error: still offline']);
  });
});

describe('changing a record of the host', () => {
  it('sends one change after another, in the order they were made', async () => {
    const [first, second] = [save(), save()];
    await settled();
    expect(writes).toHaveLength(1);
    writes[0].answer('first');
    await first;
    await settled();
    expect(writes).toHaveLength(2);
    writes[1].answer('first, second');
    expect(await second).toBe('first, second');
  });

  it('shows no answer that lacks a change still on its way', async () => {
    void record.load();
    const [first, second] = [save(), save()];
    await settled();
    reads[0].answer('before');
    await settled();
    writes[0].answer('first');
    await first;
    expect(shown).toEqual([]);
    await settled();
    writes[1].answer('first, second');
    await second;
    expect(shown).toEqual(['first, second']);
  });

  it('is not taken back by a read asked for before it and answered after it', async () => {
    void record.load();
    const saving = save();
    await settled();
    writes[0].answer('changed');
    await saving;
    reads[0].answer('before');
    await settled();
    expect(shown).toEqual(['changed']);
  });

  it('is saved before the record is read again', async () => {
    const [first, second] = [save(), save()];
    void record.load();
    await settled();
    writes[0].answer('first');
    await first;
    await settled();
    expect(reads).toHaveLength(0);
    writes[1].answer('first, second');
    await second;
    await settled();
    expect(reads).toHaveLength(1);
  });

  it('that fails is told to who made it, shows what was read meanwhile and holds up nothing', async () => {
    void record.load();
    const [refused, next] = [save(), save()];
    await settled();
    reads[0].answer('read');
    writes[0].refuse(new Error('disk full'));
    await expect(refused).rejects.toThrow('disk full');
    await settled();
    writes[1].refuse(new Error('disk still full'));
    await expect(next).rejects.toThrow('disk still full');
    expect(shown).toEqual(['read']);
    void record.load();
    expect(reads).toHaveLength(2);
  });

  it('is waited for by whoever asks for something without showing it', async () => {
    const saving = save();
    const asking = record.ask(ask(reads));
    await settled();
    expect(reads).toHaveLength(0);
    writes[0].answer('changed');
    await saving;
    await settled();
    reads[0].answer('of another account');
    expect([await asking, shown]).toEqual(['of another account', ['changed']]);
  });

  it('of another account is saved in its turn, and its answer is not shown', async () => {
    void record.load();
    const saving = save((view) => view !== 'other account');
    await settled();
    writes[0].answer('other account');
    expect(await saving).toBe('other account');
    reads[0].answer('this account');
    await settled();
    expect(shown).toEqual(['this account']);
  });
});
