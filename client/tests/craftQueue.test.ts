import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  runWorkbenchTask: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/utils/backendApi', () => ({ apiGet: mocks.apiGet }));
vi.mock('@/utils/paths', () => ({ isTauri: () => false }));
vi.mock('@/services/workbenchTask', () => ({ runWorkbenchTask: mocks.runWorkbenchTask }));
vi.mock('../src/services/workbenchTask', () => ({ runWorkbenchTask: mocks.runWorkbenchTask }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/i18n', () => ({ default: { t: (key: string) => key }, uiLanguage: (language: string) => language }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));
vi.mock('@/components/handbook/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { CraftQueuePanel } from '@/components/living/CraftQueuePanel';
import { useBag } from '@/services/bagService';
import { startCraftQueue, stopCraftQueue, useCraftRun } from '@/services/craftQueueService';
import { useCraftQueueStore } from '@/stores/craftQueueStore';
import { useWishlistStore } from '@/stores/wishlistStore';
import type { BagShelves } from '@/utils/bagLiving';
import {
  addCrafts, craftEarnings, craftLines, craftSeen, craftWishes, estimateCrafts, MAX_CRAFT_COUNT, MAX_CRAFT_KINDS, moveCraft, sanitizeCraftQueue, takeCrafted,
} from '@/utils/craftQueue';
import { furnitureCatalog } from '@/utils/furnitureCatalog';
import { getMaterialById } from '@/utils/materialPrices';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

const byName = (name: string) => furnitureCatalog.items.find((item) => item.name === name)!;
const chair = String(byName('灿烂月亮椅').id); // 陨星矿石 ×10
const sofa = String(byName('灿烂星双人椅').id);
const [ORE, ORE_EACH] = Object.entries(byName('灿烂月亮椅').craft!)[0];
const planting = (counts: Record<string, number | null>): BagShelves => ({ planting: { at: 1, unknown: 0, counts } });
const line = (id: string, made: number, count: number, state: string, lacking = {}) =>
  ({ id, name: furnitureCatalog.byId.get(id)!.name, count, made, state, lacking });

beforeEach(() => {
  vi.clearAllMocks();
  useCraftQueueStore.setState({ entries: [] });
  useCraftRun.setState({ busy: false, stopping: false, lines: [], progress: [], collected: 0 });
  useBag.setState({ shelves: {} });
  useWishlistStore.setState({ wishes: {} });
});

describe('the queue', () => {
  it('keeps the first of a kind, whole numbers within the limits, and nothing it cannot read', () => {
    expect(sanitizeCraftQueue([{ id: 'a', count: 2.4 }, { id: 'a', count: 9 }, { id: 'b', count: 0 }, { id: 'c', count: 5000 }, { id: 3, count: 1 }, null]))
      .toEqual([{ id: 'a', count: 2 }, { id: 'b', count: 1 }, { id: 'c', count: MAX_CRAFT_COUNT }]);
    expect(sanitizeCraftQueue('nothing')).toEqual([]);
    expect(addCrafts([], Array.from({ length: 120 }, (_, index) => ({ id: String(index), count: 1 })))).toHaveLength(MAX_CRAFT_KINDS);
  });

  it('moves within its ends', () => {
    const entries = [{ id: 'a', count: 1 }, { id: 'b', count: 1 }];
    expect(moveCraft(entries, 'b', -1).map(({ id }) => id)).toEqual(['b', 'a']);
    expect(moveCraft(entries, 'a', -1)).toEqual(entries);
    expect(moveCraft(entries, 'x', 1)).toEqual(entries);
  });

  it('loses what was made', () => {
    const entries = [{ id: 'a', count: 3 }, { id: 'b', count: 1 }];
    expect(takeCrafted(entries, 'a', 2)).toEqual([{ id: 'a', count: 1 }, { id: 'b', count: 1 }]);
    expect(takeCrafted(entries, 'b', 1)).toEqual([{ id: 'a', count: 3 }]);
  });

  it('takes the wishes to craft that are not in it yet', () => {
    const shop = String(byName('布艺小方凳').id); // sold, not crafted
    const wishes = { [chair]: { count: 2 }, [sofa]: { count: 1 }, [shop]: { count: 4 } };
    expect(craftWishes(furnitureCatalog, wishes, [{ id: sofa, count: 1 }])).toEqual([{ id: chair, count: 2 }]);
  });
});

describe('what the backpack is enough for', () => {
  it('gives a shared material to the pieces in the order of the queue', () => {
    const { possible, materials } = estimateCrafts(
      furnitureCatalog, [{ id: chair, count: 2 }, { id: chair + 'x', count: 1 }], planting({ [ORE]: ORE_EACH * 2 + 1 }));
    expect(possible.get(chair)).toBe(2);
    expect(materials).toEqual([{ name: furnitureCatalog.materialName(ORE), need: ORE_EACH * 2, have: ORE_EACH * 2 + 1 }]);
    expect(estimateCrafts(furnitureCatalog, [{ id: chair, count: 5 }], planting({ [ORE]: ORE_EACH * 2 + 1 })).possible.get(chair)).toBe(2);
  });

  it('has none of what the scanned tab does not show, and says nothing without a scan or a clear number', () => {
    const queue = [{ id: chair, count: 1 }];
    expect(estimateCrafts(furnitureCatalog, queue, planting({})).possible.get(chair)).toBe(0);
    expect(estimateCrafts(furnitureCatalog, queue, {}).possible.get(chair)).toBeNull();
    expect(estimateCrafts(furnitureCatalog, queue, planting({ [ORE]: null })).possible.get(chair)).toBeNull();
    expect(estimateCrafts(furnitureCatalog, [{ id: 'gone', count: 1 }], planting({})).possible.get('gone')).toBeNull();
  });

  it('asks the creatures tab about insects and fish', () => {
    const isInsect = (id: string) => getMaterialById(Number(id))?.category === 'terrestrial';
    const piece = furnitureCatalog.items.find(({ craft }) => Object.keys(craft ?? {}).some(isInsect))!;
    const insect = furnitureCatalog.materialName(Object.keys(piece.craft!).find(isInsect)!);
    const have = (shelves: BagShelves) => estimateCrafts(furnitureCatalog, [{ id: String(piece.id), count: 1 }], shelves)
      .materials.find(({ name }) => name === insect)!.have;
    const creatures = (unknown: number) => ({ ...planting({}), creatures: { at: 1, unknown, counts: {} } });
    expect([planting({}), creatures(1), creatures(0)].map(have)).toEqual([null, null, 0]);
  });

  it('takes neither an old number for stock nor a cell that was not recognized for none', () => {
    const shelf = (counts: Record<string, number>, unknown: number, before?: number): BagShelves => ({
      planting: { at: 2, unknown, counts, ...(before === undefined ? {} : { carried: { at: 1, counts: { [ORE]: before } } }) },
    });
    const possible = (shelves: BagShelves) => {
      const estimate = estimateCrafts(furnitureCatalog, [{ id: chair, count: 2 }], shelves);
      return [estimate.possible.get(chair), estimate.materials[0].have];
    };
    expect(possible(shelf({ [ORE]: ORE_EACH * 2 }, 1))).toEqual([2, ORE_EACH * 2]);
    expect(possible(shelf({}, 1, ORE_EACH * 2))).toEqual([null, null]);
    expect(possible(shelf({}, 1))).toEqual([null, null]);
    expect(possible(shelf({}, 0))).toEqual([0, 0]);
  });
});

describe('what the queue earns', () => {
  const id = (name: string) => String(byName(name).id);
  const [BRIDGE, SEAT, TOWER] = [id('绿意铁桥'), id('红橡木软垫单人椅'), id('人和家顺红包塔')]; // +120, -70 and a material without a price

  it('is worked out for every entry and for all of them, for as many pieces as are to be made', () => {
    const { profits, total, unpriced } = craftEarnings(furnitureCatalog, [{ id: BRIDGE, count: 3 }, { id: SEAT, count: 2 }]);
    expect([...profits]).toEqual([[BRIDGE, 360], [SEAT, -140]]);
    expect(total).toEqual({ sell: 3 * 720 + 2 * 80, materials: 3 * 600 + 2 * 150, starred: false });
    expect(unpriced).toBe(0);
  });

  it('leaves out what cannot be worked out, and says how many', () => {
    const one = craftEarnings(furnitureCatalog, [{ id: TOWER, count: 2 }, { id: BRIDGE, count: 1 }]);
    expect([one.profits.get(TOWER), one.total?.sell, one.unpriced]).toEqual([null, 720, 1]);
    expect(craftEarnings(furnitureCatalog, [{ id: TOWER, count: 2 }])).toMatchObject({ total: null, unpriced: 1 });
  });
});

it('takes only well-formed lines of a report', () => {
  expect(craftLines([line(chair, 1, 2, 'working'), { ...line(sofa, 0, 1, 'dancing') }, { id: 1 }, null])).toEqual([line(chair, 1, 2, 'working')]);
  expect(craftLines(null)).toEqual([]);
});

it('knows what was seen as owned, by name, and what was just made', () => {
  const report = { crafted: ['灿烂月亮椅', '不认识的家具', 3], carried: ['灿烂月亮椅'], queue: [line(sofa, 1, 2, 'short'), { ...line(sofa, 1, 1, 'done'), id: 'gone' }] };
  expect([...craftSeen(furnitureCatalog, report)].sort()).toEqual([chair, sofa].sort());
  expect(craftSeen(furnitureCatalog, { crafted: 'x' }).size + craftSeen(furnitureCatalog, null).size).toBe(0);
});

describe('a run', () => {
  type Run = Parameters<typeof import('@/services/workbenchTask').runWorkbenchTask>[0];

  it('sends the queue by its game names and takes off what was made, once', async () => {
    useCraftQueueStore.getState().add([{ id: chair, count: 3 }, { id: sofa, count: 1 }]);
    const reports = [
      { status: 'running', lines: ['a'], queue: [line(chair, 1, 3, 'working'), line(sofa, 0, 1, 'waiting')] },
      { status: 'running', lines: ['a', 'b'], queue: [line(chair, 1, 3, 'working'), line(sofa, 0, 1, 'waiting')] },
      { status: 'succeeded', lines: ['a', 'b', 'end'], queue: [line(chair, 2, 3, 'short', { 陨星矿石: 10 }), line(sofa, 1, 1, 'done')] },
    ];
    mocks.apiGet.mockImplementation(async () => (reports.length > 1 ? reports.shift() : reports[0]));
    mocks.runWorkbenchTask.mockImplementation(async (run: Run) => {
      expect(run).toMatchObject({ entry: 'MaaPetit_CraftQueue', params: { queue: [{ id: chair, name: '灿烂月亮椅', count: 3 }, { id: sofa, name: '灿烂星双人椅', count: 1 }] } });
      expect(run.params.session).toMatch(/^[a-f0-9]{32}$/);
      await run.poll!();
      expect(useCraftQueueStore.getState().entries).toEqual([{ id: chair, count: 2 }, { id: sofa, count: 1 }]);
      await run.poll!();
      expect(useCraftQueueStore.getState().entries).toEqual([{ id: chair, count: 2 }, { id: sofa, count: 1 }]);
      await run.onSuccess!();
    });
    await startCraftQueue(furnitureCatalog);
    expect(useCraftQueueStore.getState().entries).toEqual([{ id: chair, count: 1 }]);
    expect(useCraftRun.getState()).toMatchObject({ busy: false, lines: ['a', 'b', 'end'] });
    expect(mocks.toast.success).toHaveBeenCalledWith('end');
  });

  it('takes off what was made before a stop, too', async () => {
    useCraftQueueStore.getState().add([{ id: chair, count: 3 }]);
    mocks.apiGet.mockResolvedValue({ status: 'stopped', lines: ['stopped'], queue: [line(chair, 2, 3, 'failed')] });
    mocks.runWorkbenchTask.mockImplementation(async (run: Run) => {
      stopCraftQueue();
      expect(run.signal.aborted).toBe(true);
      run.onError!('whatever', true);
    });
    await startCraftQueue(furnitureCatalog);
    expect(useCraftQueueStore.getState().entries).toEqual([{ id: chair, count: 1 }]);
    expect(useCraftRun.getState()).toMatchObject({ busy: false, stopping: false, lines: ['stopped', 'craftQueue.stopped'] });
  });

  it('marks as collected what the cards showed and what was made, and unmarks nothing', async () => {
    const stored = new Map([[furnitureCatalog.progressKey, JSON.stringify([chair])]]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
    const bed = String(byName('野风床').id);
    useCraftQueueStore.getState().add([{ id: sofa, count: 1 }]);
    mocks.apiGet.mockResolvedValue({ status: 'succeeded', lines: ['end'], queue: [line(sofa, 1, 1, 'done')], crafted: ['野风床'], carried: [] });
    mocks.runWorkbenchTask.mockImplementation(async (run: Run) => run.onSuccess!());
    await startCraftQueue(furnitureCatalog);
    expect(JSON.parse(stored.get(furnitureCatalog.progressKey)!).sort()).toEqual([chair, sofa, bed].sort());
    expect(useCraftRun.getState().collected).toBe(2);
    vi.unstubAllGlobals();
  });

  it('leaves the queue alone when there is no report', async () => {
    useCraftQueueStore.getState().add([{ id: chair, count: 3 }]);
    mocks.apiGet.mockRejectedValue(new Error('offline'));
    mocks.runWorkbenchTask.mockImplementation(async (run: Run) => run.onError!('no game', false));
    await startCraftQueue(furnitureCatalog);
    expect(useCraftQueueStore.getState().entries).toEqual([{ id: chair, count: 3 }]);
    expect(useCraftRun.getState().lines.slice(-1)).toEqual(['no game']);
  });

  it('starts nothing without a queue', async () => {
    await startCraftQueue(furnitureCatalog);
    expect(mocks.runWorkbenchTask).not.toHaveBeenCalled();
  });
});

describe('the tab', () => {
  let dom: ReturnType<typeof makeWorkbenchDom>;
  let root: Root;
  beforeEach(async () => {
    dom = makeWorkbenchDom();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('window', dom.document.defaultView);
    const { createRoot } = await import('react-dom/client');
    root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
  });
  afterEach(async () => {
    await React.act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
  const onOpen = vi.fn();
  const show = () => React.act(async () => root.render(React.createElement(CraftQueuePanel, { catalog: furnitureCatalog, onOpen })));
  const elements = () => dom.document.body.elements() as WorkbenchElement[];
  const at = (attribute: string, value?: string) =>
    elements().find((element) => element.getAttribute(attribute) !== null && (value === undefined || element.getAttribute(attribute) === value))!;
  const text = () => dom.document.body.textContent;

  it('fills an empty queue from the wishlist and shows what is short', async () => {
    useWishlistStore.setState({ wishes: { [chair]: { count: 3 } } });
    useBag.setState({ shelves: planting({ [ORE]: ORE_EACH }) });
    await show();
    expect(at('data-craft-empty')).toBeDefined();
    expect(at('data-craft-run').getAttribute('disabled')).not.toBeNull();
    await React.act(async () => at('data-craft-from-wishes').click());
    expect(useCraftQueueStore.getState().entries).toEqual([{ id: chair, count: 3 }]);
    expect(text()).toContain('craftQueue.enoughFor(count=1)');
    expect(text()).toContain(`${ORE_EACH} / ${ORE_EACH * 3}`);
    expect(at('data-craft-run').getAttribute('disabled')).toBeNull();
  });

  it('clears the queue at once and can take it back', async () => {
    useCraftQueueStore.setState({ entries: [{ id: chair, count: 3 }] });
    await show();
    await React.act(async () => at('data-craft-clear').click());
    expect(useCraftQueueStore.getState().entries).toEqual([]);
    const tower = String(byName('人和家顺红包塔').id);
    await React.act(async () => useCraftQueueStore.getState().add([{ id: tower, count: 1 }]));
    await React.act(async () => mocks.toast.success.mock.lastCall![1].action.onClick());
    expect(useCraftQueueStore.getState().entries).toEqual([{ id: chair, count: 3 }, { id: tower, count: 1 }]);
    await React.act(async () => useCraftRun.setState({ busy: true }));
    expect(at('data-craft-clear')).toBeUndefined();
    await React.act(async () => useCraftRun.setState({ busy: false }));
  });

  it('sums up the materials in one row above the entries, without a number nobody can place', async () => {
    useCraftQueueStore.getState().add([{ id: chair, count: 1 }]);
    useBag.setState({ shelves: { furniture: { at: 1, unknown: 0, counts: { [chair]: 2 } } } });
    await show();
    const rows = elements().filter((element) => ['data-craft-total', 'data-craft-row'].some((name) => element.getAttribute(name) !== null));
    expect(rows.map((row) => row.getAttribute('data-craft-row'))).toEqual([null, chair]);
    expect(rows[0].textContent).toContain(`陨星矿石×${ORE_EACH}`);
    expect(text()).not.toMatch(/craftQueue\.queue ·/);
    expect(at('data-bag-count', '2')).toBeDefined();
  });

  it('writes the profit of every entry and of the whole queue, and follows the counts', async () => {
    const tower = String(byName('人和家顺红包塔').id);
    const bridge = String(byName('绿意铁桥').id);
    useCraftQueueStore.setState({ entries: [{ id: bridge, count: 2 }, { id: tower, count: 1 }] });
    await show();
    const profits = () => elements().filter((element) => element.getAttribute('data-craft-profit') !== null).map((element) => element.textContent);
    expect(profits()).toEqual(['craftQueue.profitEach(profit=+120)craftQueue.profitAll(profit=+240)', 'craftQueue.profitUnknown']);
    const total = () => at('data-craft-earnings');
    expect(total().textContent).toBe('craftQueue.profitTotal(profit=+240)');
    expect(total().getAttribute('data-mp-tooltip')).toBe('handbook.living.profitValue(profit=+240,sell=1440,materials=1200)');
    expect(at('data-craft-notes').textContent).toContain('craftQueue.earningsUnpriced(count=1)');
    await React.act(async () => useCraftQueueStore.getState().setCount(bridge, 1));
    expect(profits()[0]).toBe('craftQueue.profitAll(profit=+120)'); // each and all are the same
    await React.act(async () => useCraftQueueStore.getState().setCount(bridge, 3));
    expect(profits()[0]).toContain('profitAll(profit=+360)');
    expect(total().textContent).toContain('profit=+360');
    // Gold is for what earns something.
    const sofa = String(byName('红橡木软垫单人椅').id);
    await React.act(async () => useCraftQueueStore.setState({ entries: [{ id: bridge, count: 1 }, { id: sofa, count: 1 }] }));
    const gold = elements().filter((element) => element.getAttribute('data-craft-profit') !== null).map((element) => element.className.includes('gold'));
    expect(gold).toEqual([true, false]);
  });

  it('says that a count is not certain, but only once the backpack was scanned', async () => {
    useCraftQueueStore.getState().add([{ id: chair, count: 1 }]);
    await show();
    expect(text()).toContain(`×${ORE_EACH}`);
    const why = () => elements().filter((element) => element.getAttribute('data-mp-tooltip') === 'craftQueue.unsureNote').map((element) => element.textContent);
    expect(why()).toEqual([]);
    await React.act(async () => useBag.setState({ shelves: { planting: { at: 1, unknown: 1, counts: {} } } }));
    expect(why()).toEqual([`? / ${ORE_EACH}`]);
    expect(at('data-craft-possible')).toBeUndefined();
    await React.act(async () => useBag.setState({ shelves: planting({}) }));
    expect(text()).toContain(`0 / ${ORE_EACH}`);
    expect(why()).toEqual([]);
    // Some other material entered by hand is no scan.
    await React.act(async () => useBag.setState({ shelves: { planting: { at: 1, unknown: 0, counts: { 1: 2 }, manual: true } } }));
    expect(text()).toContain(`×${ORE_EACH}`);
    expect(text()).toContain('craftQueue.notScanned');
    expect(why()).toEqual([]);
  });

  it('adds a piece from the search, and only pieces one can craft', async () => {
    await show();
    await React.act(async () => at('data-craft-search').input('灿烂月亮椅'));
    await React.act(async () => at('data-craft-result', chair).click());
    expect(useCraftQueueStore.getState().entries).toEqual([{ id: chair, count: 1 }]);
    await React.act(async () => at('data-craft-search').input('布艺小方凳'));
    expect(text()).toContain('craftQueue.noMatch');
  });

  it('warns about a piece that may have been made, and locks the queue while it runs', async () => {
    useCraftQueueStore.getState().add([{ id: chair, count: 1 }]);
    useCraftRun.setState({ lines: ['stopped here'], progress: [line(chair, 0, 1, 'unknown')] as never });
    await show();
    expect(text()).toContain('craftQueue.unknownNote');
    await React.act(async () => useCraftRun.setState({ busy: true }));
    expect(at('data-craft-run').getAttribute('data-craft-run')).toBe('running');
    expect(at('data-craft-from-wishes').getAttribute('disabled')).not.toBeNull();
  });
});
