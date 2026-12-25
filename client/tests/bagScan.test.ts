import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BagResults } from '@/utils/bagLiving';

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
vi.mock('../src/services/backpackService', () => ({ fetchBackpack: mocks.fetchBackpack, saveBackpackScan: mocks.saveBackpackScan }));
vi.mock('../src/services/hostClient', () => ({
  watchJournal: (event: string, refresh: () => void) => {
    if (event === 'cuisine-record-changed') mocks.saved.push(refresh);
    return () => undefined;
  },
}));
vi.mock('../src/services/workbenchTask', () => ({ runWorkbenchTask: mocks.runWorkbenchTask }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/i18n', () => ({ default: { t: (key: string) => key } }));

import type { BackpackScans, BackpackSections, ScannedIngredients } from '@/services/backpackService';
import type { CuisineInventory } from '@/services/cuisineRecordService';
import { loadBagShelves, presetBagSection, startBagScan, stopBagScan, toggleBagSection, useBag } from '@/services/bagService';
import { WORKBENCH_PROGRESS_RELOAD_EVENT } from '@/hooks/useSaveWorkbenchProgress';
import { loadLivingCatalogs, markCollected } from '@/utils/albumProgress';
import { bagEntry, bagShelves, collectedInBag, countBag, findInBag, type BagTabResult } from '@/utils/bagLiving';
import { clothingCatalog } from '@/utils/clothingCatalog';
import { knownTotal, possibleTotal } from '@/utils/cuisineInventory';
import { furnitureCatalog } from '@/utils/furnitureCatalog';
import { creatures } from '@/utils/handbookCreatures';
import { DEFAULT_LIVING_FILTERS, filterLiving, type LivingCatalog } from '@/utils/livingCatalog';
import { getMaterialByName } from '@/utils/materialPrices';
import { EMPTY_NEIGHBOR_GIFT_FILTER } from '@/utils/neighborGifts';
import { neighborVersionId } from '@/utils/neighborVersion';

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
const view = (sections: BackpackSections, ingredients: CuisineInventory | null = null, active: string | null = ACCOUNT) =>
  ({ selected_key: ACCOUNT, active_key: active, sections, ingredients });
const NO_INGREDIENTS: ScannedIngredients = { items: {}, unresolved: [], gone: [], doubtful: [], full: false };
const CLOTHING = { cells: 1, unknown: 0, items: [{ name: '小星苗玩偶鞋1', count: 1 }] };

const owned = (group: string): string[] => JSON.parse(localStorage.getItem(`maapetit-${group}-owned-v1`) ?? '[]');

beforeEach(async () => {
  vi.clearAllMocks();
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
  vi.stubGlobal('window', new EventTarget());
  mocks.saveBackpackScan.mockImplementation(async (_account: string, scans: BackpackScans) => view(saved(scans)));
  useBag.setState({ busy: false, stopping: false, sections: ['furniture'], lines: [], shelves: {}, loadFailed: false });
  await loadLivingCatalogs(['furniture', 'clothing']);
});

describe('what a scan leaves', () => {
  it('counts by catalog id, adds up stacks, and counts names the catalog lacks as not recognised', () => {
    expect(countBag({ furniture: FURNITURE, clothing: CLOTHING })).toEqual({
      sections: {
        furniture: { unknown: 2, items: { [stool]: 28, [chair]: null } },
        clothing: { unknown: 0, items: { [shoes]: 1 } },
      },
      ingredients: NO_INGREDIENTS,
    });
  });

  it('counts the version of an outfit for neighbors apart from the one players wear', () => {
    const hat = clothingCatalog.items.find((item) => item.name === '露草斗笠')!;
    const items = [{ name: hat.name, count: 1 }, { name: hat.name, count: 1, neighbor: true }, { name: hat.name, count: 1, neighbor: true }];
    const found = countBag({ clothing: { cells: 3, unknown: 0, items } })!;
    expect(found.sections.clothing!.items).toEqual({ [hat.id]: 1, [neighborVersionId(hat.id)]: 2 });
    // Buying a gift does not collect the outfit.
    localStorage.setItem('maapetit-clothing-owned-v1', '[]');
    const gift = countBag({ clothing: { cells: 1, unknown: 0, items: items.slice(1, 2) } })!;
    expect(collectedInBag(gift).map(([group, ids]) => markCollected(group, ids))).toEqual([0]);
    expect(owned('clothing')).toEqual([]);

    const inBag = (neighborOnly: boolean) => filterLiving(clothingCatalog, { ...DEFAULT_LIVING_FILTERS, progress: 'bag', neighborOnly },
      new Set(), 'zh-CN', EMPTY_NEIGHBOR_GIFT_FILTER, gift.sections.clothing!.items);
    expect(inBag(true)).toEqual([hat]);
    expect(inBag(false)).toEqual([]);
  });

  it('knows no total when one of the stacks could not be read, whichever comes first', () => {
    for (const counts of [[null, 2], [2, null]]) {
      const items = counts.map((count) => ({ name: '布艺小方凳', count }));
      expect(countBag({ furniture: { cells: 2, unknown: 0, items } })?.sections.furniture?.items).toEqual({ [stool]: null });
    }
  });

  it('refuses a malformed report', () => {
    const items = [{ name: '布艺小方凳', count: 0 }];
    expect(countBag({ furniture: { cells: 1, unknown: 0, items } })).toBeNull();
    expect(countBag({ furniture: { cells: 1, unknown: -1, items: [] } })).toBeNull();
    expect(countBag({ creatures: { cells: 1, unknown: 0, items: [{ id: 41001, name: '三色锦鲤', count: 1, stars: 4 }] } })).toBeNull();
    expect(countBag({ clothing: { cells: 1, unknown: 0, items: [{ name: '露草斗笠', count: 1, neighbor: 1 as never }] } })).toBeNull();
    expect(countBag({ others: { cells: 1, unknown: 0, items: [{ id: -1, name: '新春红包', count: 1 }] } })).toBeNull();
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

describe('ingredients in a scan', () => {
  const [koi, sunfish, strawberry, mushroom] = ['三色锦鲤', '太阳鱼', '草莓', '香菇'].map((name) => getMaterialByName(name)!);
  const cell = (item: { id: number; name: string }, count: number | null, stars?: number) =>
    ({ id: item.id, name: item.name, count, ...(stars === undefined ? {} : { stars }) });
  const tab = (items: BagTabResult['items'], unknown = 0): BagTabResult => ({ cells: items.length + unknown, unknown, items });

  it('go to the inventory by star level, the rest to its tab', () => {
    const firefly = { id: 44062, name: '萤火虫' };
    const found = countBag({
      creatures: tab([cell(koi, 4, 3), cell(koi, 99, 1), cell(koi, 12, 1), cell(firefly, 2, 1), cell(firefly, 1, 2)]),
    })!;
    expect(found.sections).toEqual({ creatures: { unknown: 0, items: { 44062: 3 } } });
    expect(found.ingredients.items).toEqual({ [koi.id]: [111, 0, 4] });
    // The whole tab was read: a fish that is not there is used up. Nothing is said about plants.
    expect(found.ingredients.gone).toContain(String(sunfish.id));
    expect(found.ingredients.gone).not.toContain(String(koi.id));
    expect(found.ingredients.gone).not.toContain(String(strawberry.id));
    expect([found.ingredients.doubtful, found.ingredients.full]).toEqual([[], false]);
  });

  it('is complete although something on the tab is in no list', () => {
    const others = tab([{ name: '有名温泉券', count: 1 }, { id: 201016, name: '塔法草地', count: 3 }]);
    const creatures = tab([cell(koi, 4, 3), { id: null, name: '新出的鱼', count: 2, stars: 1 }]);
    const found = countBag({ others, creatures })!;
    expect(found.sections).toEqual({ others: { unknown: 0, items: { 201016: 3 } }, creatures: { unknown: 0, items: {} } });
    expect(found.ingredients.gone).toContain(String(sunfish.id));
  });

  it('are one stock when two tabs show them', () => {
    const found = countBag({ consumables: tab([cell(strawberry, 32)]), planting: tab([cell(strawberry, 32), cell(mushroom, 18)]) })!;
    expect(found.ingredients.items).toEqual({ [strawberry.id]: [32], [mushroom.id]: [18] });
    // Not read on one tab, but on the other.
    const other = countBag({ consumables: tab([cell(strawberry, 32)]), planting: tab([cell(strawberry, null)]) })!;
    expect(other.ingredients).toMatchObject({ items: { [strawberry.id]: [32] }, unresolved: [] });
  });

  it('are unread rather than gone or zero when a number, a star or a cell is not certain', () => {
    const found = countBag({ creatures: tab([cell(koi, 5, 1), cell(koi, null, 2), cell(sunfish, 7, 0)], 1), planting: tab([]) })!;
    expect(found.ingredients.items).toEqual({ [koi.id]: [5, 0, 0] });
    expect(found.ingredients.unresolved).toEqual([
      { material: String(koi.id), rank: koi.quality, stars: 2, count: null },
      { material: String(sunfish.id), rank: sunfish.quality, stars: 0, count: 7 },
    ]);
    expect(found.ingredients.gone).toContain(String(strawberry.id));
    expect(found.ingredients.gone.some((id) => id.startsWith('41'))).toBe(false);
    // Any fish may be the cell that was not recognized, those that were seen included; plants may not.
    expect(found.ingredients.doubtful).toEqual(expect.arrayContaining([koi, sunfish].map(({ id }) => String(id))));
    expect(found.ingredients.doubtful).not.toContain(String(strawberry.id));
    expect(found.ingredients.full).toBe(false);
  });

  it('are complete when both tabs that hold them were read without a doubt', () => {
    expect(countBag({ creatures: tab([]), planting: tab([]) })!.ingredients.full).toBe(true);
    expect(countBag({ creatures: tab([]), consumables: tab([]) })!.ingredients.full).toBe(false);
  });

  it('are found in the backpack like everything else', () => {
    const shelves = bagShelves(
      { creatures: { items: { 44062: 3 }, unknown: 0, source: 'scan', updated_at: AT } },
      {
        items: { [koi.id]: [111, 0, 4], [mushroom.id]: [0] }, source: 'scan', updated_at: AT, coverage: 'partial',
        unresolved: [{ rank: 1, stars: 1, count: null, material: String(sunfish.id) }],
        carried: { [strawberry.id]: [32] }, carried_at: BEFORE,
      },
    );
    expect(findInBag(shelves, '44062')).toEqual({ count: 3, at: Date.parse(AT), old: false });
    expect(findInBag(shelves, String(koi.id))?.count).toBe(115);
    expect(findInBag(shelves, String(sunfish.id))?.count).toBeNull();
    expect(findInBag(shelves, String(strawberry.id))).toEqual({ count: 32, at: Date.parse(BEFORE), old: true });
    expect(findInBag(shelves, String(mushroom.id))).toBeNull();
  });

  it('are no known stock when an unread cell on their tab may be them', () => {
    // What is stored after a creature tab with one cell not recognized: nine sunfish from before.
    const inventory: CuisineInventory = {
      items: { [koi.id]: [1, 0, 0], [strawberry.id]: [32] }, source: 'scan', updated_at: AT, coverage: 'partial',
      carried: { [sunfish.id]: [9, 0, 0] }, carried_at: BEFORE,
    };
    expect(findInBag(bagShelves({}, inventory), String(sunfish.id))).toEqual({ count: 9, at: Date.parse(BEFORE), old: true });
    expect([knownTotal(inventory, String(sunfish.id)), possibleTotal(inventory, String(sunfish.id))]).toEqual([0, Infinity]);
    expect(knownTotal(inventory, String(strawberry.id))).toBe(32);
  });

  it('and the same item on two tabs has the latest number', () => {
    const section = (count: number, updated_at: string) => ({ items: { 50000: count }, unknown: 0, source: 'scan' as const, updated_at });
    expect(findInBag(bagShelves({ consumables: section(1, AT), planting: section(2, BEFORE) }), '50000')?.count).toBe(1);
  });

  it('knows every creature by the id its card uses', () => {
    expect(creatures.every(({ id }) => /^\d+$/.test(id))).toBe(true);
    expect(creatures.find(({ names }) => names['zh-CN'] === koi.name)?.id).toBe(String(koi.id));
  });
});

describe('what is in the backpack', () => {
  const creature = (name: string) => creatures.find(({ names }) => names['zh-CN'] === name)!.id;
  const koi = getMaterialByName('三色锦鲤')!;

  it('is collected, with or without a number, ingredients among the creatures too', () => {
    const items = [{ id: koi.id, name: koi.name, count: null, stars: 1 }, { id: Number(creature('机械虾')), name: '机械虾', count: 1, stars: 0 }];
    const found = Object.fromEntries(collectedInBag(countBag({ creatures: { cells: 2, unknown: 0, items }, furniture: FURNITURE, clothing: CLOTHING })!));
    expect(new Set(found.creature)).toEqual(new Set([String(koi.id), creature('机械虾')]));
    expect(new Set(found.furniture)).toEqual(new Set([chair, stool]));
    expect(found.clothing).toEqual([shoes]);
  });

  it('is added to the marks there are, once, and only what the handbook has', () => {
    const reloads = vi.fn();
    window.addEventListener(WORKBENCH_PROGRESS_RELOAD_EVENT, reloads);
    localStorage.setItem('maapetit-furniture-owned-v1', JSON.stringify([stool]));
    expect(markCollected('furniture', [chair, stool, 'no such chair'])).toBe(1);
    expect(owned('furniture')).toEqual([stool, chair]);
    expect(markCollected('furniture', [chair])).toBe(0);
    expect(reloads).toHaveBeenCalledTimes(1);
    expect(owned('creature')).toEqual([]);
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
    expect(run.params.tabs).toEqual(['clothing', 'furniture']);
    expect(run.params.session).toMatch(/^[a-f0-9]{32}$/);
    expect(mocks.apiGet).toHaveBeenCalledWith(`/bag-scan?session=${run.params.session}`);
    const { sections: scans } = countBag({ furniture: FURNITURE, clothing: CLOTHING })!;
    expect(mocks.saveBackpackScan.mock.calls).toEqual([[ACCOUNT, scans, NO_INGREDIENTS]]);
    expect(useBag.getState()).toMatchObject({ busy: false, shelves: bagShelves(saved(scans)) });
    expect(useBag.getState().lines.slice(-2)).toEqual(['bag.collected', 'bag.saved']);
    expect(new Set(owned('furniture'))).toEqual(new Set([chair, stool]));
    expect(owned('clothing')).toEqual([shoes]);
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
    mocks.saveBackpackScan.mockImplementation(async (_account: string, scans: BackpackScans) => view(saved(scans), null, 'CN:500000002'));
    mocks.fetchBackpack.mockResolvedValue({ ...view(now, null, 'CN:500000002'), selected_key: 'CN:500000002' });
    report('succeeded', { furniture: FURNITURE });
    mocks.runWorkbenchTask.mockImplementation((run: Run) => run.onSuccess());
    await startBagScan();
    expect(mocks.saveBackpackScan.mock.calls[0][0]).toBe(ACCOUNT);
    expect(useBag.getState().lines).toContain('bag.otherAccount');
    expect(useBag.getState().lines).not.toContain('bag.collected');
    expect(owned('furniture')).toEqual([]);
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
    expect(owned('furniture')).toEqual([]);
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
    toggleBagSection('creatures');
    expect(useBag.getState().sections).toEqual(['creatures', 'clothing', 'furniture']);
  });
});
