/** 「扫描背包」：读游戏背包的各个页签，把件数存进当前账号的背包，在图鉴里显示并标成已收集；其中的食材更新料理「库存」 */
import { create } from 'zustand';
import i18n from '@/i18n';
import { loadLivingCatalogs, markCollected } from '@/utils/albumProgress';
import { BAG_SECTIONS, bagShelves, collectedInBag, countBag, materialShelf, type BagResults, type BagSectionId, type BagShelves } from '@/utils/bagLiving';
import { starSlots } from '@/utils/cuisineInventory';
import { loggers } from '@/utils/logger';
import { editBackpack, fetchBackpack, saveBackpackScan, type BackpackChanges, type BackpackView } from './backpackService';
import type { CuisineInventory } from './cuisineRecordService';
import { watchJournal } from './hostClient';
import { createScanRun, type ScanProgress, type ScanReport } from './scanRun';

interface BagReport extends ScanReport {
  results?: BagResults | null;
}

interface BagState extends ScanProgress {
  sections: BagSectionId[];
  /** shelves 和 ingredients 是哪个账号的；还没读到时为 null */
  account: string | null;
  shelves: BagShelves;
  /** 其中的食材，按星级分开的数量 */
  ingredients: CuisineInventory | null;
  /** 存过的件数读不出来 */
  loadFailed: boolean;
}

export const useBag = create<BagState>(() => ({
  busy: false,
  stopping: false,
  sections: ['furniture'],
  lines: [],
  account: null,
  shelves: {},
  ingredients: null,
  loadFailed: false,
}));

let unwatch: (() => void) | null = null;
/** 读和存按发出的先后编号，只用最后发出的那次的结果 */
let requests = 0;
/** 上次减的那一件在哪个页签，或者是几星的食材，加回去时用 */
const lastTaken = new Map<string, BagSectionId | number>();

function show(request: number, { selected_key: account, sections, ingredients }: BackpackView): void {
  if (request === requests) useBag.setState({ account, shelves: bagShelves(sections, ingredients), ingredients, loadFailed: false });
}

/** 读出当前账号存过的件数；之后别处存了新的会自动重读 */
export async function loadBagShelves(): Promise<void> {
  unwatch ??= watchJournal('cuisine-record-changed', () => void loadBagShelves());
  const request = ++requests;
  try {
    show(request, await fetchBackpack());
  } catch (error) {
    loggers.app.warn('读取背包记录失败:', error);
    if (request === requests) useBag.setState({ loadFailed: true });
  }
}

function notifyToast(kind: 'success' | 'error', message: string): void {
  void import('sonner').then(({ toast }) => toast[kind](message));
}

/** 手动改一种材料的数量，按星级分开，没有星级的只有一项；null 是拿掉，和全填 0 一样。记给页面上显示的那个账号。没有存下时提示并返回 false */
export async function setMaterialCount(id: string, counts: number[] | null): Promise<boolean> {
  const { account } = useBag.getState();
  const request = ++requests;
  const shelf = materialShelf(id);
  // 食材的记录里没有「拿掉」，删了就分不清是没有还是没看过，所以写成 0
  const change = shelf === 'ingredients' ? (counts ?? Array<number>(starSlots(id)).fill(0)) : counts?.[0] || null;
  try {
    if (account === null) throw new Error('还没有读到背包记录');
    show(request, await editBackpack(account, { [shelf]: { [id]: change } }));
    return true;
  } catch (error) {
    loggers.app.warn('保存手动改的件数失败:', error);
    notifyToast('error', i18n.t('bag.saveFailed'));
    return false;
  }
}

/** 背包里的一样东西加一件或减一件。食材从星级低的减起。件数没看清、记录里没有的不动，返回 false */
export async function changeHeld(id: string, by: 1 | -1): Promise<boolean> {
  const { account, shelves, ingredients } = useBag.getState();
  if (account === null) return false;
  let changes: BackpackChanges;
  const levels = ingredients?.items[id];
  const taken = lastTaken.get(id);
  if (levels) {
    const level = by > 0 ? (typeof taken === 'number' ? taken : 0) : levels.findIndex((count) => count > 0);
    if (level < 0) return false;
    lastTaken.set(id, level);
    changes = { ingredients: { [id]: levels.map((count, index) => (index === level ? count + by : count)) } };
  } else {
    const section = BAG_SECTIONS.find((key) => id in (shelves[key]?.counts ?? {})) ?? (by > 0 && typeof taken === 'string' ? taken : undefined);
    if (!section) return false;
    const count = shelves[section]?.counts[id] ?? (by > 0 && !(id in (shelves[section]?.counts ?? {})) ? 0 : null);
    if (count === null) return false;
    lastTaken.set(id, section);
    changes = { [section]: { [id]: count + by || null } };
  }
  const request = ++requests;
  try {
    show(request, await editBackpack(account, changes));
    return true;
  } catch (error) {
    loggers.app.warn('修改背包件数失败:', error);
    notifyToast('error', i18n.t('bag.saveFailed'));
    return false;
  }
}

/** 打开窗口时只选当前页面的那几类 */
export function presetBagSection(section: BagSectionId | readonly BagSectionId[]): void {
  if (!scan.running()) useBag.setState({ sections: typeof section === 'string' ? [section] : [...section] });
}

export function toggleBagSection(section: BagSectionId): void {
  const { sections } = useBag.getState();
  if (scan.running() || (sections.includes(section) && sections.length === 1)) return;
  useBag.setState({
    sections: BAG_SECTIONS.filter((key) => (key === section ? !sections.includes(key) : sections.includes(key))),
  });
}

/** 把报告里读完的几类存进扫描时登录的账号，并把其中的生物、家具和服装标成已收集 */
async function keepResults(report: BagReport): Promise<void> {
  const living = (['furniture', 'clothing'] as const).filter((section) => report.results?.[section]);
  await loadLivingCatalogs(living);
  const found = countBag(report.results);
  if (!found || !report.account) throw new Error(i18n.t('bag.invalid'));
  try {
    const request = ++requests;
    const view = await saveBackpackScan(report.account, found.sections, found.ingredients);
    if (view.active_key === null || view.active_key === view.selected_key) show(request, view);
    else {
      // 扫描后换了账号：页面显示的是现在的账号，不能换成刚存下的这份
      // 图鉴的收集进度不分账号，另一个账号的东西不往里标
      scan.addLine(i18n.t('bag.otherAccount'));
      void loadBagShelves();
      return;
    }
  } catch (error) {
    loggers.app.warn('保存背包记录失败:', error);
    throw new Error(i18n.t('bag.saveFailed'));
  }
  try {
    const added = collectedInBag(found).reduce((sum, [group, ids]) => sum + markCollected(group, ids), 0);
    if (added) scan.addLine(i18n.t('bag.collected', { count: added }));
  } catch (error) {
    loggers.app.warn('标记背包里的物品为已收集失败:', error);
    throw new Error(i18n.t('bag.collectFailed'));
  }
}

const scan = createScanRun<BagReport>({
  instanceId: 'maapetit-bag-scan',
  taskName: 'bag_scan',
  entry: 'MaaPetit_BagScanNext',
  report: { command: 'read_bag_scan', path: '/bag-scan' },
  texts: 'bag',
  state: { get: useBag.getState, set: useBag.setState },
  hasResults: ({ results }) => Object.keys(results ?? {}).length > 0,
  keep: keepResults,
});

export const stopBagScan = scan.stop;
export const startBagScan = (): Promise<void> => scan.start({ tabs: useBag.getState().sections });
