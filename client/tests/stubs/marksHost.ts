/**
 * The host as far as the marks of the handbooks go: each account has its own, here in the memory of a test. What becomes of a change the
 * client works out for its pages by the same rules (`withChanges`). That the real host does it so, and says the same of whose they are, is
 * held by the case `tests/fixtures/records/marks.json`, which `marksHost.test.ts` asks this one.
 *
 *     vi.mock('@/utils/hostClient', async (original) => (await import('./stubs/marksHost')).withMarks(await original()));
 */
import { withChanges, type MarksChanges, type MarksRecord } from '@/records/marks/handbookMarks';
import * as backendApi from '@/utils/backendApi';
import { accountsOf, askedRecord, toldRecord } from './accountRecord';

/** Since when what a test marks beforehand is there, unless it says something else */
export const LONG_AGO = '2026-01-01T00:00:00Z';
const ACCOUNT = 'CN:500000001';
/** Whose the marks are that were made before any account was known */
const NOBODY = 'default';

function createMarksHost() {
  const records = new Map<string, MarksRecord>();
  const host = {
    /** Who is signed in; null while nobody can say */
    active: ACCOUNT as string | null,
    accounts: [ACCOUNT],
    /** Why nothing can be read, and nothing saved */
    unreadable: null as string | null,
    unwritable: null as string | null,
    /** What was asked to change, one after the other */
    asked: [] as { account: string; changes: MarksChanges }[],
    /** Called by whoever watches the records, by the event he waits for */
    watchers: new Map<string, Set<() => void>>(),
    reset(): void {
      records.clear();
      Object.assign(host, { active: ACCOUNT, accounts: [ACCOUNT], unreadable: null, unwritable: null, asked: [] });
    },
    /** Whose marks a page gets that names nobody */
    inUse: (): string => host.active ?? host.accounts[0] ?? NOBODY,
    of: (account?: string): MarksRecord => records.get(account ?? host.inUse()) ?? { marks: {}, whole: {}, old_lists: {} },
    /** Whom a page can ask for (`listed_accounts` in `account_files.rs`) */
    listed(): string[] {
      const all = new Set([...(host.active === null ? [] : [host.active]), ...host.accounts, ...records.keys()]);
      const known = [...all].filter((key) => key !== NOBODY);
      return known.length === 0 || all.has(NOBODY) ? [...known, NOBODY] : known;
    },
    /** Whose marks a change for this account starts from: the first there is takes over what nobody had an account for (`starts_from`) */
    startsFrom(account: string): string {
      const isFirst = !records.has(account) && host.listed().every((key) => key === account || key === NOBODY);
      return isFirst ? NOBODY : account;
    },
    /** What it takes over is its own from then on */
    takeOver(account: string): void {
      const from = host.startsFrom(account);
      if (from === account || !records.has(from)) return;
      records.set(account, host.of(from));
      records.delete(from);
    },
    /** The ids of what is marked in a handbook */
    marked: (handbook: string, account?: string): string[] => Object.keys(host.of(account).marks[handbook] ?? {}),
    /** These and nothing else are marked in it. `whole`: the player began it, or the game showed all of it */
    mark(handbook: string, ids: Iterable<string | number>, how: { account?: string; since?: string; whole?: boolean } = {}): void {
      const { account = host.inUse(), since = LONG_AGO, whole = true } = how;
      const { marks, whole: before, ...rest } = host.of(account);
      records.set(account, { ...rest, marks: { ...marks, [handbook]: Object.fromEntries([...ids].map((id) => [id, since])) }, whole: { ...before, [handbook]: whole } });
    },
    /** These as well */
    also(handbook: string, ids: Iterable<string | number>, { account, since = LONG_AGO }: { account?: string; since?: string } = {}): void {
      const before = host.of(account);
      const added = Object.fromEntries([...ids].map((id) => [id, since]));
      records.set(account ?? host.inUse(), { ...before, marks: { ...before.marks, [handbook]: { ...before.marks[handbook], ...added } } });
    },
    /** Another client does something, or a task (`records-written`), and everybody hears of it */
    async elsewhere(change: () => void, event: 'account-record-changed' | 'records-written' = 'account-record-changed'): Promise<void> {
      change();
      for (const refresh of host.watchers.get(event) ?? []) refresh();
      await new Promise((done) => { setTimeout(done, 0); });
    },
    /** `toChange`: what a change for this account starts from, and nothing is moved. A page that names one it does not know gets the one in use (`shown_for`) */
    async read(account: string | null, toChange = false) {
      await Promise.resolve();
      if (host.unreadable !== null) throw new Error(host.unreadable);
      const told = (key: string, from: string) => toldRecord(key, structuredClone(host.of(from)), { accounts: accountsOf(host.listed(), host.active) });
      if (account !== null && toChange) return told(account, host.startsFrom(account));
      const key = account !== null && host.listed().includes(account) ? account : host.inUse();
      host.takeOver(key);
      return told(key, key);
    },
    async change(account: string, changes: MarksChanges) {
      await Promise.resolve();
      if (host.unwritable !== null) throw new Error(host.unwritable);
      host.asked.push({ account, changes: structuredClone(changes) });
      host.takeOver(account);
      records.set(account, withChanges(host.of(account), changes, `${new Date().toISOString().slice(0, 19)}Z`));
      return host.read(account);
    },
  };
  return host;
}

/** One for all copies of this module: a test may load the client anew */
const shared = globalThis as { marksHost?: ReturnType<typeof createMarksHost> };
export const marksHost = (shared.marksHost ??= createMarksHost());

interface HostClient {
  apiGet: (path: string) => unknown;
  apiPost: (path: string, body?: { record?: string; accountKey: string; changes: MarksChanges }) => unknown;
  watchJournal: (event: string, refresh: () => void) => unknown;
}

/** The way to the host, with this one behind it for the marks. What is not given goes on to `@/utils/backendApi`, which the test may play as well */
export function withMarks<T extends object>(real: T): T {
  const other: Partial<HostClient> = { ...backendApi, ...real };
  return {
    ...other,
    apiGet: (path) => {
      const { record, accountKey, toChange } = askedRecord(path);
      return record === 'marks' ? marksHost.read(accountKey, toChange) : other.apiGet!(path);
    },
    apiPost: (path, body) => (body?.record === 'marks' ? marksHost.change(body.accountKey, body.changes) : other.apiPost!(path, body)),
    watchJournal: (event, refresh) => {
      marksHost.watchers.set(event, (marksHost.watchers.get(event) ?? new Set()).add(refresh));
      return (other.watchJournal ?? (() => () => undefined))(event, refresh);
    },
  } satisfies HostClient as unknown as T;
}
