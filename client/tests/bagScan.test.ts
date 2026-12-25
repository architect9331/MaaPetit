import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BagResults } from '@/records/bagLiving';

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  runWorkbenchTask: vi.fn(),
  fetchBackpack: vi.fn(),
  saveBackpackScan: vi.fn(),
  /** Reloads the counts, as a client is told to when another one saves. */
  saved: [] as (() => void)[],
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/utils/backendApi', () => ({ apiGet: mocks.apiGet }));
vi.mock('@/utils/paths', () => ({ isTauri: () => false }));
vi.mock('../src/records/backpackService', () => ({ fetchBackpack: mocks.fetchBackpack, saveBackpackScan: mocks.saveBackpackScan }));
vi.mock('../src/services/hostClient', () => ({
  watchJournal: (event: string, refresh: () => void) => {
    if (event === 'cuisine-record-changed') mocks.saved.push(refresh);
    return () => undefined;
  },
}));
vi.mock('../src/services/workbenchTask', () => ({ runWorkbenchTask: mocks.runWorkbenchTask }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/i18n', () => ({ default: { t: (key: string) => key } }));

import type { BackpackScans, BackpackSections } from '@/records/backpackService';
import { loadBagShelves, presetBagSection, startBagScan, stopBagScan, toggleBagSection, useBag } from '@/records/bagService';
import { loadLivingCatalogs } from '@/records/albumProgress';
import { bagEntry, bagShelves, countBag } from '@/records/bagLiving';
import { clothingCatalog } from '@/catalog/clothingCatalog';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import { DEFAULT_LIVING_FILTERS, filterLiving, type LivingCatalog } from '@/catalog/livingCatalog';
import { EMPTY_NEIGHBOR_GIFT_FILTER } from '@/catalog/neighborGifts';

const idOf = (catalog: LivingCatalog, name: string) => String(catalog.items.find((item) => item.name === name)!.id);
const chair = idOf(furnitureCatalog, '灿烂月亮椅');
const stool = idOf(furnitureCatalog, '布艺小方凳');
const shoes = idOf(clothingCatalog, '小星苗玩偶鞋');
const FURNITURE = {
  cells: 5, unknown: 1,
  items: [
    { name: '布艺小方凳', count: 26 }, { name: '灿烂月亮椅', count: null }, { name: '布艺小方凳', count: 2 }, { name: '图鉴里没有的椅子', count: 1 },
  ],
};
const AT = '2026-12-22T07:00:00Z';
const BEFORE = '2026-12-01T07:00:00Z';
const saved = (scans: BackpackScans): BackpackSections => Object.fromEntries(
  Object.entries(scans).map(([key, scan]) => [key, { ...scan, source: 'scan', updated_at: AT }]));
const ACCOUNT = 'CN:500000001';
const view = (sections: BackpackSections, active: string | null = ACCOUNT) => ({ selected_key: ACCOUNT, active_key: active, sections });
const CLOTHING = { cells: 1, unknown: 0, items: [{ name: '小星苗玩偶鞋1', count: 1 }] };

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.saveBackpackScan.mockImplementation(async (_account: string, scans: BackpackScans) => view(saved(scans)));
  useBag.setState({ busy: false, stopping: false, sections: ['furniture'], lines: [], shelves: {}, loadFailed: false });
  await loadLivingCatalogs(['furniture', 'clothing']);
});

describe('what a scan leaves', () => {
  it('counts by catalog id, adds up stacks, and counts names the catalog lacks as not recognised', () => {
    expect(countBag({ furniture: FURNITURE, clothing: CLOTHING })).toEqual({
      furniture: { unknown: 2, items: { [stool]: 28, [chair]: null } },
      clothing: { unknown: 0, items: { [shoes]: 1 } },
    });
  });

  it('knows no total when one of the stacks could not be read, whichever comes first', () => {
    for (const counts of [[null, 2], [2, null]]) {
      const items = counts.map((count) => ({ name: '布艺小方凳', count }));
      expect(countBag({ furniture: { cells: 2, unknown: 0, items } })?.furniture?.items).toEqual({ [stool]: null });
    }
  });

  it('refuses a malformed report', () => {
    const items = [{ name: '布艺小方凳', count: 0 }];
    expect(countBag({ furniture: { cells: 1, unknown: 0, items } })).toBeNull();
    expect(countBag({ furniture: { cells: 1, unknown: -1, items: [] } })).toBeNull();
    // A cell that is neither read nor counted as unknown would make everything else look gone.
    expect(countBag({ furniture: { cells: 1, unknown: 0, items: [] } })).toBeNull();
    expect(countBag({})).toBeNull();
    expect(countBag(null)).toBeNull();
  });

  it('shows an earlier count as old when a scan could not rule the item out', () => {
    const { furniture } = bagShelves({
      furniture: { items: { [chair]: null }, unknown: 3, source: 'scan', updated_at: AT, carried: { [stool]: 28 }, carried_at: BEFORE },
    });
    expect(bagEntry(furniture, chair)).toEqual({ count: null, at: Date.parse(AT), old: false });
    expect(bagEntry(furniture, stool)).toEqual({ count: 28, at: Date.parse(BEFORE), old: true });
    expect(bagEntry(furniture, 'x')).toBeNull();
    expect(bagEntry(undefined, chair)).toBeNull();
  });

  it('filters the handbook by what is in the backpack', () => {
    const filters = { ...DEFAULT_LIVING_FILTERS, progress: 'bag' as const };
    const names = (bag?: Record<string, number | null>) =>
      filterLiving(furnitureCatalog, filters, new Set(), 'zh-CN', EMPTY_NEIGHBOR_GIFT_FILTER, bag).map(({ name }) => name);
    expect(names({ [stool]: 28, [chair]: null }).sort()).toEqual(['布艺小方凳', '灿烂月亮椅']);
    expect(names()).toEqual([]);
  });
});

describe('the stored counts', () => {
  const chairs = (count: number) => view(saved({ furniture: { items: { [chair]: count }, unknown: 0 } }));
  const shown = () => useBag.getState().shelves.furniture?.counts[chair];

  it('are read again when another client saves, watching only once', async () => {
    mocks.fetchBackpack.mockResolvedValueOnce(chairs(1)).mockResolvedValueOnce(chairs(2));
    await loadBagShelves();
    expect(shown()).toBe(1);
    expect(mocks.saved).toHaveLength(1);
    mocks.saved[0]();
    await vi.waitFor(() => expect(shown()).toBe(2));
    expect(mocks.saved).toHaveLength(1);
  });

  it('are the latest read, whichever answers first', async () => {
    let answer!: (value: unknown) => void;
    mocks.fetchBackpack.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; })).mockResolvedValueOnce(chairs(2));
    const early = loadBagShelves();
    await loadBagShelves();
    answer(chairs(1));
    await early;
    expect(shown()).toBe(2);
  });

  it('stay on the page when a later read fails, with a word about it', async () => {
    mocks.fetchBackpack.mockResolvedValueOnce(chairs(1)).mockRejectedValueOnce(new Error('broken')).mockResolvedValueOnce(chairs(3));
    await loadBagShelves();
    await loadBagShelves();
    expect([shown(), useBag.getState().loadFailed]).toEqual([1, true]);
    await loadBagShelves();
    expect([shown(), useBag.getState().loadFailed]).toEqual([3, false]);
  });
});

describe('running a scan', () => {
  type Run = {
    entry: string; params: { session: string; tabs: string[] }; signal: AbortSignal; poll: () => Promise<void>;
    onSuccess: () => Promise<void>; failureDetail: () => Promise<string>; onError: (message: string, aborted: boolean) => void;
  };
  const report = (status: string, results: BagResults, line = 'last line') => mocks.apiGet.mockResolvedValue({ status, lines: ['first', line], account: ACCOUNT, results });

  it('scans the chosen sections and stores what was found', async () => {
    report('succeeded', { furniture: FURNITURE, clothing: CLOTHING });
    mocks.runWorkbenchTask.mockImplementation(async (run: Run) => {
      expect(useBag.getState().busy).toBe(true);
      await run.poll();
      expect(useBag.getState().lines).toEqual(['first', 'last line']);
      await run.onSuccess();
    });
    toggleBagSection('clothing');
    await startBagScan();
    const run = mocks.runWorkbenchTask.mock.calls[0][0] as Run;
    expect(run.entry).toBe('MaaPetit_BagScanNext');
    expect(run.params.tabs).toEqual(['furniture', 'clothing']);
    expect(run.params.session).toMatch(/^[a-f0-9]{32}$/);
    expect(mocks.apiGet).toHaveBeenCalledWith(`/bag-scan?session=${run.params.session}`);
    const scans = countBag({ furniture: FURNITURE, clothing: CLOTHING });
    expect(mocks.saveBackpackScan.mock.calls).toEqual([[ACCOUNT, scans]]);
    expect(useBag.getState()).toMatchObject({ busy: false, shelves: bagShelves(saved(scans!)) });
    expect(useBag.getState().lines.at(-1)).toBe('bag.saved');
  });

  it('keeps the section that was read when the next one fails, and says why it failed', async () => {
    report('failed', { furniture: FURNITURE }, 'why');
    mocks.runWorkbenchTask.mockImplementation(async (run: Run) => { throw new Error(await run.failureDetail()); });
    await startBagScan();
    const [account, scans] = mocks.saveBackpackScan.mock.calls[0];
    expect([account, Object.keys(scans)]).toEqual([ACCOUNT, ['furniture']]);
    expect(Object.keys(useBag.getState().shelves)).toEqual(['furniture']);
    expect(useBag.getState().lines.at(-1)).toBe('why');
    await vi.waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('why'));
  });

  it('leaves the page to the account that is open now, when that is another one than was scanned', async () => {
    const now = saved({ furniture: { items: { [chair]: 1 }, unknown: 0 } });
    mocks.saveBackpackScan.mockImplementation(async (_account: string, scans: BackpackScans) => view(saved(scans), 'CN:500000002'));
    mocks.fetchBackpack.mockResolvedValue({ ...view(now, 'CN:500000002'), selected_key: 'CN:500000002' });
    report('succeeded', { furniture: FURNITURE });
    mocks.runWorkbenchTask.mockImplementation((run: Run) => run.onSuccess());
    await startBagScan();
    expect(mocks.saveBackpackScan.mock.calls[0][0]).toBe(ACCOUNT);
    expect(useBag.getState().lines).toContain('bag.otherAccount');
    await vi.waitFor(() => expect(useBag.getState().shelves).toEqual(bagShelves(now)));
  });

  it('stores nothing when it is not said whose backpack was scanned', async () => {
    mocks.apiGet.mockResolvedValue({ status: 'succeeded', lines: ['x'], account: null, results: { furniture: FURNITURE } });
    mocks.runWorkbenchTask.mockImplementation((run: Run) => run.onSuccess());
    await startBagScan();
    expect(mocks.saveBackpackScan).not.toHaveBeenCalled();
    expect(useBag.getState().lines.at(-1)).toBe('bag.invalid');
  });

  it('stores nothing when stopped or when the report is malformed', async () => {
    report('succeeded', { furniture: { ...FURNITURE, cells: 1.5 } });
    mocks.runWorkbenchTask.mockImplementation((run: Run) => run.onSuccess());
    await startBagScan();
    expect(useBag.getState().lines.at(-1)).toBe('bag.invalid');

    report('succeeded', {});
    await startBagScan();
    expect(useBag.getState().lines.at(-1)).toBe('bag.failed');
    expect(mocks.toast.success).not.toHaveBeenCalled();

    report('stopped', { furniture: FURNITURE });
    mocks.runWorkbenchTask.mockImplementation(async (run: Run) => {
      stopBagScan();
      expect(run.signal.aborted && useBag.getState().stopping).toBe(true);
      await run.failureDetail();
      run.onError('x', true);
    });
    await startBagScan();
    expect(useBag.getState()).toMatchObject({ busy: false, stopping: false });
    expect(useBag.getState().lines.at(-1)).toBe('bag.stopped');
    expect(mocks.saveBackpackScan).not.toHaveBeenCalled();
  });

  it('says so when the counts cannot be saved, and keeps showing the old ones', async () => {
    const shelves = bagShelves(saved({ furniture: { items: { [chair]: 1 }, unknown: 0 } }));
    useBag.setState({ shelves });
    report('succeeded', { furniture: FURNITURE });
    mocks.saveBackpackScan.mockRejectedValue(new Error('disk'));
    mocks.runWorkbenchTask.mockImplementation((run: Run) => run.onSuccess());
    await startBagScan();
    expect(useBag.getState()).toMatchObject({ busy: false, shelves });
    expect(useBag.getState().lines.at(-1)).toBe('bag.saveFailed');
  });

  it('always keeps one section and starts from the one of the page', () => {
    toggleBagSection('furniture');
    expect(useBag.getState().sections).toEqual(['furniture']);
    presetBagSection('clothing');
    toggleBagSection('furniture');
    expect(useBag.getState().sections).toEqual(['furniture', 'clothing']);
  });
});
