import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FlowerWorkbenchModal } from '@/components/FlowerWorkbenchModal';
import i18n from '@/i18n';
import { FLOWER_INVENTORY_KEY } from '@/utils/flowerBoard';
import { defaultFlowerPlan, FLOWER_PLAN_KEY } from '@/utils/flowerPlan';
import { summarizeFlowerLayout } from '@/utils/flowerHybrid';
import { getColorName } from '@/utils/flowerLabels';
import { inspectFlowerLayout } from '@/utils/flowerSolver';
import { FLOWER_SECONDS_KEY } from '@/utils/flowerTimeBudget';
import type { FlowerReply, FlowerRequest } from '@/workers/flowerSolver.worker';
import { makeWorkbenchDom, WorkbenchElement } from './stubs/workbenchDom';

// The DOM fixture has no geometry for the recipe graph.
vi.mock('@/components/FlowerBreedingChart', () => ({ FlowerBreedingChart: () => null }));

let root: Root;
let dom: ReturnType<typeof makeWorkbenchDom>;
let worker: TestWorker;
const previousLanguage = i18n.language;

class TestWorker {
  onmessage!: (message: { data: FlowerReply }) => void;
  onerror!: () => void;
  postMessage = vi.fn<(request: FlowerRequest) => void>();
  terminate = vi.fn();
  constructor() { worker = this; }
  get last() { return this.postMessage.mock.lastCall![0]; }
  send(data: FlowerReply) { act(() => this.onmessage({ data })); }
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN');
  vi.useFakeTimers();
  const plan = { ...defaultFlowerPlan(), simFamily: 'winter_adonis', activeTargets: ['cream', 'blush'],
    spaceMode: 'custom', customRows: 4, customCols: 5, customObstacles: Array(20).fill(false) };
  const stock = { 'winter_adonis:orange': 3, 'winter_adonis:red': 2, 'winter_adonis:white': 5 };
  const values = new Map([[FLOWER_PLAN_KEY, JSON.stringify({ plan, showSimulator: true })],
    [FLOWER_INVENTORY_KEY, JSON.stringify(stock)]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: values.set.bind(values) });
  vi.stubGlobal('Worker', TestWorker);
  dom = makeWorkbenchDom();
  Object.assign(dom.document.defaultView, { clearTimeout, setTimeout });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('HTMLElement', WorkbenchElement);
  vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
  vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
  await act(async () => root.render(createElement(FlowerWorkbenchModal, { open: true, onClose: vi.fn(), variant: 'page' })));
  sendQuickLayout();
});

function sendQuickLayout() {
  act(() => vi.advanceTimersByTime(75));
  const { id, inputKey, params } = worker.last;
  expect(worker.last.mode).toBe('quick');
  // The two outer parents at indices 1 and 11 have equal check counts but different landing competition.
  const colors = { o: 'orange', w: 'white', r: 'red' } as const;
  const cells = [...'.ow..wowr..rwow.....'].map(c => c === '.' ? null
    : { family: params.family, color: colors[c as keyof typeof colors] });
  const layout = { rows: 4, cols: 5, cells, boundaryMode: params.boundaryMode,
    obstacles: Array(20).fill(false), ...summarizeFlowerLayout(params, cells) };
  worker.send({ id, inputKey, sequence: 1, kind: 'quick', layout });
}

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await i18n.changeLanguage(previousLanguage);
});

const button = (key: string) => dom.document.body.elements('button')
  .find(el => el.textContent.trim() === i18n.t(`flowerWorkbench.${key}`));
const inputs = (key: string) => dom.document.body.elements('input')
  .filter(el => el.getAttribute('aria-label')?.endsWith(i18n.t(`flowerWorkbench.deep.${key}`)));

it('keeps the exact selected yield and ignores time edits and garden view changes while solving', () => {
  const time = inputs('limit')[0];
  expect(time.value).toBe('5');
  act(() => time.input('30'));
  expect(localStorage.getItem(FLOWER_SECONDS_KEY)).toBe('30');
  const keep = dom.document.body.elements('button').find(el => el.textContent.startsWith('保留 '));
  act(() => keep!.click());
  act(() => inputs('minimum')[1].input('0.25'));
  act(() => button('optimizeLayout')!.click());
  const job = worker.last;
  if (job.mode !== 'deep') throw new Error('Expected manual optimization');
  const { expected } = inspectFlowerLayout(job.params, job.baseline);
  expect(expected[0]).not.toEqual(Number(expected[0].toFixed(4)));
  expect(job.minimums).toEqual({ cream: expected[0], blush: 0.25 });
  expect(job.timeBudgetMs).toBe(30000);
  for (const view of ['gardenHeat', 'gardenText', 'gardenFlowers']) act(() => button(view)!.click());
  act(() => time.input('1'));
  act(() => vi.advanceTimersByTime(5100));
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  expect(worker.terminate).not.toHaveBeenCalled();
  expect(dom.document.body.textContent).toContain(i18n.t('flowerWorkbench.deep.elapsed', { elapsed: '5.0', limit: 30 }));
  expect(button('cancelOptimization')).toBeDefined();
  act(() => button('cancelOptimization')!.click());
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it('distinguishes a shortfall from proven infeasibility and removes stale proof when a minimum changes', () => {
  const minimum = inputs('minimum')[0];
  act(() => minimum.input('999'));
  expect(dom.document.body.textContent).toContain(i18n.t('flowerWorkbench.deep.reference'));
  act(() => button('optimizeLayout')!.click());
  const job = worker.last;
  if (job.mode !== 'deep') throw new Error('Expected manual optimization');
  const protection = { checks: [20, 14], blocked: 0, isolated: 0, byproducts: 0, keepOriginal: false };
  const progress = { phase: 'exact', rounds: 0, feasible: false, baselineReady: true, timedOut: false, protection } as const;
  worker.send({ id: job.id, inputKey: job.inputKey, sequence: 1, kind: 'progress', progress: { ...progress, proof: null } });
  expect(dom.document.body.textContent).toContain(i18n.t('flowerWorkbench.deep.exact'));
  expect(dom.document.body.textContent).not.toContain(i18n.t('flowerWorkbench.deep.infeasible'));
  expect(dom.document.body.textContent).not.toContain(i18n.t('flowerWorkbench.deep.protection'));
  worker.send({ id: job.id, inputKey: job.inputKey, sequence: 2, kind: 'complete',
    result: { layout: job.baseline, progress: { ...progress, proof: 'infeasible' } } });
  expect(dom.document.body.textContent).toContain(i18n.t('flowerWorkbench.deep.infeasible'));
  expect(dom.document.body.textContent).toContain(i18n.t('flowerWorkbench.deep.protection'));
  expect(button('optimizeLayout')).toBeUndefined();
  act(() => minimum.input(''));
  expect(dom.document.body.textContent).not.toContain(i18n.t('flowerWorkbench.deep.infeasible'));
  expect(dom.document.body.textContent).not.toContain(i18n.t('flowerWorkbench.deep.protection'));
  expect(button('optimizeLayout')).toBeDefined();
  act(() => button('optimizeLayout')!.click());
  act(() => button('cancelOptimization')!.click());
  act(() => minimum.input('999'));
  expect(dom.document.body.textContent).toContain(i18n.t('flowerWorkbench.deep.infeasible'));
  expect(dom.document.body.textContent).toContain(i18n.t('flowerWorkbench.deep.protection'));
  expect(button('optimizeLayout')).toBeUndefined();
});

it.each([null, 'infeasible'] as const)('keeps a layout meeting the yield floor when replacements fail extra safeguards (%s)', proof => {
  act(() => inputs('minimum')[0].input('1.38'));
  act(() => button('optimizeLayout')!.click());
  const job = worker.last;
  if (job.mode !== 'deep') throw new Error('Expected manual optimization');
  const protection = { checks: [22, 14], blocked: 1, isolated: 0, byproducts: 2, keepOriginal: true };
  const progress = { phase: 'exact', rounds: 0, feasible: false, baselineReady: true, timedOut: !proof, protection, proof } as const;
  worker.send({ id: job.id, inputKey: job.inputKey, sequence: 1, kind: 'complete', result: { layout: job.baseline, progress } });
  const text = dom.document.body.textContent;
  expect(text).toContain(i18n.t(proof ? 'flowerWorkbench.deep.noReplacement' : 'flowerWorkbench.deep.noReplacementYet'));
  for (const key of ['infeasible', 'unmet', 'reference', 'optimal']) {
    expect(text).not.toContain(i18n.t(`flowerWorkbench.deep.${key}`));
  }
  expect(text).toContain(`${getColorName('winter_adonis', 'cream')} ≥ 22`);
  expect(text).toContain(`${getColorName('winter_adonis', 'blush')} ≥ 14`);
  expect(text).toContain(i18n.t('flowerWorkbench.deep.caps', { blocked: 1, isolated: 0, byproducts: 2 }));
  expect(text).toContain(`${i18n.t('flowerWorkbench.targetJudgments')} ≥ 34`);
});

function improvedReply() {
  const job = worker.last;
  if (job.mode !== 'deep') throw new Error('Expected manual optimization');
  const { id, inputKey, baseline } = job;
  const cells = baseline.cells.slice();
  [cells[1], cells[11]] = [cells[11], cells[1]];
  const layout = { ...baseline, cells };
  const protection = { checks: [20, 14], blocked: 0, isolated: 0, byproducts: 0, keepOriginal: false };
  const progress = { phase: 'search', rounds: 8, feasible: true, baselineReady: true, timedOut: true, protection, proof: null } as const;
  const resume = {
    key: inputKey, baseline, layoutKey: 'mock', rounds: 8, nextSeed: 8,
    peak: inspectFlowerLayout(job.params, layout).score.expectedYield, seeds: [],
  };
  return { id, inputKey, sequence: 1, kind: 'complete', result: { layout, progress, resume } } satisfies FlowerReply;
}

function changeNumber(label: string, value: number) {
  const input = dom.document.body.elements('input').find(el => el.getAttribute('aria-label') === label)!;
  // The stock ledger reads valueAsNumber, which the DOM fixture does not implement.
  Object.defineProperty(input, 'valueAsNumber', { configurable: true, value });
  act(() => input.input(String(value)));
}

it.each(['save', 'reminder'])('keeps the reviewed layout and cursor after an equivalent stock update (%s)', action => {
  changeNumber('橙 数量', 4);
  sendQuickLayout();
  expect(worker.last.params.colorCounts.orange).toBe(4);
  act(() => inputs('minimum')[0].input('1.39'));
  act(() => button('optimizeLayout')!.click());
  const reply = improvedReply();
  worker.send(reply);
  expect(button('deep.resume')).toBeDefined();
  if (action === 'save') {
    act(() => button('saveInventory')!.click());
    expect(JSON.parse(localStorage.getItem(FLOWER_INVENTORY_KEY)!)['winter_adonis:orange']).toBe(4);
  } else changeNumber('白冰凌花 提醒', 1);
  act(() => vi.advanceTimersByTime(75));
  expect(worker.postMessage).toHaveBeenCalledTimes(3);
  expect(dom.document.body.textContent).toContain(i18n.t('flowerWorkbench.optimizationApplied'));
  act(() => button('deep.resume')!.click());
  expect(worker.last).toMatchObject({ baseline: reply.result.layout, resume: reply.result.resume,
    quick: reply.result.resume.baseline, minimums: { cream: 1.39 } });
});

it('keeps the stock preview after clearing an already empty obstacle mask', () => {
  const flower = () => dom.document.body.elements('button')
    .find(el => el.getAttribute('aria-label')?.startsWith('B1 '))?.getAttribute('aria-label');
  const before = flower();
  expect(before).toContain('橙冰凌花');
  act(() => button('clearObstacles')!.click());
  act(() => vi.advanceTimersByTime(75));
  expect(worker.postMessage).toHaveBeenCalledOnce();
  changeNumber('橙 数量', 5);
  act(() => vi.advanceTimersByTime(75));
  expect(worker.last).toMatchObject({ mode: 'quick', params: { colorCounts: { orange: 5 } } });
  expect(flower()).toBe(before);
});

it('keeps a running search through picking edits but discards it when the available stock changes', () => {
  act(() => button('optimizeLayout')!.click());
  const running = worker;
  const reply = improvedReply();
  changeNumber('白冰凌花 已摘', 3);
  act(() => vi.advanceTimersByTime(75));
  expect(running.terminate).not.toHaveBeenCalled();
  expect(button('cancelOptimization')).toBeDefined();
  changeNumber('白冰凌花 预留', 1);
  expect(running.terminate).toHaveBeenCalledOnce();
  running.send(reply);
  act(() => vi.advanceTimersByTime(75));
  expect(worker.last).toMatchObject({ mode: 'quick', params: { colorCounts: { white: 4 } } });
  expect(button('deep.resume')).toBeUndefined();
});

it('discards a search on leaving the workbench even when it reopens with the same stock', async () => {
  act(() => button('optimizeLayout')!.click());
  const running = worker;
  const reply = improvedReply();
  for (const open of [false, true]) {
    await act(async () => root.render(createElement(FlowerWorkbenchModal, { open, onClose: vi.fn(), variant: 'page' })));
  }
  expect(running.terminate).toHaveBeenCalledOnce();
  running.send(reply);
  sendQuickLayout();
  expect(worker.last.inputKey).toBe(reply.inputKey);
  expect(button('deep.resume')).toBeUndefined();
});

it('shows a drop in one color even when both check counts are unchanged and another color meets its floor', () => {
  act(() => inputs('minimum')[0].input('1.39'));
  act(() => button('optimizeLayout')!.click());
  worker.send(improvedReply());
  const table = dom.document.body.elements('table').find(el => el.textContent.includes(i18n.t('flowerWorkbench.deep.comparison')))!;
  const rows = table.elements('tr');
  expect(rows[2].elements('td').map(el => el.textContent)).toEqual(['20 → 20', '1.3887 → 1.3918']);
  expect(rows[3].elements('td').map(el => el.textContent)).toEqual(['14 → 14', '0.9594 → 0.9563']);
  expect(rows[3].elements('strong')[1].className).toContain('text-warning');
  expect(button('deep.resume')).toBeDefined();
  expect(dom.document.body.textContent).not.toContain(i18n.t('flowerWorkbench.deep.optimal'));
});

it.each(['cancel', 'minimum'])('ignores a queued completion when %s changes before React commits', action => {
  act(() => inputs('minimum')[0].input('1.39'));
  act(() => button('optimizeLayout')!.click());
  const reply = improvedReply();
  act(() => {
    // The worker finished, but the user can still act on the previous frame.
    worker.onmessage({ data: reply });
    if (action === 'cancel') button('cancelOptimization')!.click();
    else inputs('minimum')[1].input('0.959');
  });
  expect(button('optimizeLayout')).toBeDefined();
  expect(dom.document.body.textContent).not.toContain(i18n.t('flowerWorkbench.optimizationApplied'));
  expect(dom.document.body.textContent).toContain(i18n.t('flowerWorkbench.deep.useCurrent', { value: '0.9594' }));
  act(() => button('optimizeLayout')!.click());
  expect(worker.last).toMatchObject({
    baseline: reply.result.resume.baseline,
    minimums: action === 'cancel' ? { cream: 1.39 } : { cream: 1.39, blush: 0.959 },
    resume: undefined,
  });
});

it.each(['clearGarden', 'qtyModeAutoSplit'])('discards a queued completion when the user selects %s', action => {
  act(() => button('optimizeLayout')!.click());
  const reply = improvedReply();
  act(() => {
    worker.onmessage({ data: reply });
    button(action)!.click();
  });
  expect(dom.document.body.textContent).not.toContain(i18n.t('flowerWorkbench.optimizationApplied'));
  expect(button('deep.resume')).toBeUndefined();
  act(() => vi.advanceTimersByTime(75));
  if (action === 'clearGarden') {
    expect(button('reSolveBtn')).toBeDefined();
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
  } else {
    expect(worker.last).toMatchObject({ mode: 'quick', params: { quantityMode: 'auto_split' } });
  }
});

it('keeps the last reviewed layout and cursor without replaying the previous outcome after cancelling a continuation', () => {
  act(() => inputs('minimum')[0].input('1.39'));
  act(() => button('optimizeLayout')!.click());
  const reply = improvedReply();
  worker.send(reply);
  expect(dom.document.body.textContent).toContain(i18n.t('flowerWorkbench.deep.timeUp'));
  act(() => button('deep.resume')!.click());
  act(() => button('cancelOptimization')!.click());
  for (const key of ['deep.timeUp', 'optimizationApplied', 'deep.comparison']) {
    expect(dom.document.body.textContent).not.toContain(i18n.t(`flowerWorkbench.${key}`));
  }
  act(() => button('deep.resume')!.click());
  expect(worker.last).toMatchObject({ baseline: reply.result.layout, resume: reply.result.resume });
});

it('hides inactive floor warnings with their controls when the worker fails', () => {
  act(() => inputs('minimum')[0].input('999'));
  expect(dom.document.body.textContent).toContain(i18n.t('flowerWorkbench.deep.reference'));
  act(() => button('optimizeLayout')!.click());
  act(() => worker.onerror());
  expect(dom.document.body.textContent).toContain(i18n.t('flowerWorkbench.optimizationUnavailable'));
  expect(inputs('minimum')).toHaveLength(0);
  expect(dom.document.body.textContent).not.toContain(i18n.t('flowerWorkbench.deep.reference'));
});
