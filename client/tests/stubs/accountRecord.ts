import type { StoreApi } from 'zustand';
import * as backendApi from '@/utils/backendApi';
import type { AccountRecord } from '../../src/records/account/accountRecord';
import { useAccounts, type RecordAccount } from '../../src/records/account/shownAccount';

/** The record of an account as its store has it once it was read. So the pages show that account now, and it is the one in use */
export function readRecord<Row extends object>(row: Row, more: Partial<AccountRecord<object>> = {}): AccountRecord<Row> {
  const record = { accountKey: 'CN:1', accounts: [], leftOut: 0, ...more, ...row };
  useAccounts.setState({ shown: record.accountKey, inUse: record.accountKey });
  return record;
}

/** A store that nobody has read anything into yet, and pages that show nobody */
export function forget<State>(store: StoreApi<State>): void {
  useAccounts.setState(useAccounts.getInitialState(), true);
  store.setState(store.getInitialState(), true);
}

/** The accounts there are, as the host tells them; nobody is signed in when `active` is none of them */
export const accountsOf = (keys: readonly string[], active: string | null): RecordAccount[] =>
  keys.map((key) => ({ key, uid: /^CN:(.+)/.exec(key)?.[1] ?? null, is_active: key === active }));

/** The record of an account as the host tells it */
export const toldRecord = <Row extends object>(accountKey: string, row: Row, more: { accounts?: RecordAccount[]; left_out?: number } = {}) =>
  ({ account_key: accountKey, accounts: [], ...more, ...row });

/** Which record of which account an address asks for, null for the one in use, and whether for a change that starts from it */
export function askedRecord(path: string): { record: string | null; accountKey: string | null; toChange: boolean } {
  const asked = new URLSearchParams(path.split('?')[1]);
  return { record: asked.get('record'), accountKey: asked.get('accountKey'), toChange: asked.get('toChange') === 'true' };
}

interface RecordsHost {
  /** What it tells of the record of an account, or with null of the one in use */
  read: (record: string, account: string | null) => unknown;
  change?: (record: string, account: string, changes: never) => unknown;
  /** Somebody listens for this event */
  watch?: (event: string, refresh: () => void) => void;
}

interface Changed {
  record: string;
  accountKey: string;
  changes: object;
}

/**
 * `@/utils/hostClient` of a test that plays the host for the records of accounts:
 *
 *     vi.mock('@/utils/hostClient', async () => (await import('./stubs/accountRecord')).withRecords({ read: () => ... }));
 *
 * All else goes on to `@/utils/backendApi`, which the test may play as well.
 */
export const withRecords = ({ read, change, watch }: RecordsHost, real: object = {}) => ({
  ...backendApi,
  ...real,
  apiGet: async (path: string) => {
    const { record, accountKey } = askedRecord(path);
    return record === null ? backendApi.apiGet(path) : read(record, accountKey);
  },
  apiPost: async (path: string, body?: unknown) => {
    if (path !== '/account-record') return backendApi.apiPost(path, body);
    const { record, accountKey, changes } = body as Changed;
    if (!change) throw new Error(`nobody was to change the ${record} record`);
    return change(record, accountKey, changes as never);
  },
  watchJournal: (event: string, refresh: () => void) => { watch?.(event, refresh); return () => undefined; },
});
