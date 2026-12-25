import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import type { NeighborChanges, NeighborsFound } from '@/services/neighborRecordService';
import { neighborById } from '@/utils/handbookNeighbors';
import { loadLivingEntries } from '@/utils/livingLookup';
import { foundCount } from '@/utils/neighborRecord';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

const host = vi.hoisted(() => ({ found: {} as Record<string, Record<string, Record<string, boolean>>>, broken: false, account: 'CN:100000001' }));
vi.mock('@/components/handbook/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));
vi.mock('@/services/neighborRecordService', () => ({
  fetchNeighborRecord: async () => ({ account_key: host.account, found: structuredClone(host.found), settled: {}, sent: {} }),
  updateNeighborRecord: async (account: string, changes: NeighborChanges) => {
    if (host.broken || account !== host.account) throw new Error('refused');
    for (const [id, kinds] of Object.entries(changes.found ?? {})) {
      for (const [kind, names] of Object.entries(kinds)) Object.assign((host.found[id] ??= {})[kind] ??= {}, names);
    }
    return { account_key: host.account, found: structuredClone(host.found), settled: {}, sent: {} };
  },
}));

import { NeighborWorkbenchModal } from '@/components/NeighborWorkbenchModal';
import { useNeighborRecord } from '@/stores/neighborRecordStore';

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;

beforeEach(async () => {
  setLanguage('zh-CN');
  host.found = {};
  host.broken = false;
  useNeighborRecord.setState({ accountKey: null, found: {}, saveFailed: false });
  dom = makeWorkbenchDom();
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  });
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
  vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const elements = () => dom.document.body.elements() as WorkbenchElement[];
const marked = (name: string, value?: string) =>
  elements().find((element) => (value === undefined ? element.getAttribute(name) !== null : element.getAttribute(name) === value));
const click = (element: WorkbenchElement) => React.act(async () => element.click());
const toggle = (gift: string) => (marked('data-named-gift', gift) ?? marked('data-gift-tag-card', gift))!.elements('button')
  .find((element) => element.getAttribute('data-gift-state') !== null) as WorkbenchElement;
const state = (gift: string) => toggle(gift).getAttribute('data-gift-state');

async function show(neighbor: string | null, found: NeighborsFound = {}) {
  host.found = structuredClone(found) as typeof host.found;
  await React.act(async () => root.render(React.createElement(NeighborWorkbenchModal, {
    open: true, onClose: vi.fn(), initialNeighborId: neighbor,
  })));
  await React.act(async () => { await loadLivingEntries(); });
}

describe('what the player has found out about a neighbor', () => {
  it('says nothing about a neighbor without a record', async () => {
    await show('heyu');
    expect(marked('data-gifts-found')).toBeUndefined();
    expect([state('地三鲜'), state('浴缸')]).toEqual(['unknown', 'unknown']);
    expect(foundCount(neighborById.get('heyu')!, undefined)).toBeNull();
  });

  it('says of everything whether it is found out, and counts what is', async () => {
    await show('heyu', { heyu: { love: { 得闲茶炉: true, 地三鲜: false }, like: { 白色: true, 浴缸: false }, dislike: { 荤菜: true } } });
    expect(marked('data-gifts-found')!.textContent).toBe('喜好 3/10');
    // What the record does not mention is not known, which is not the same as not found out.
    expect(['得闲茶炉', '地三鲜', '白色', '浴缸', '水景'].map(state)).toEqual(['found', 'locked', 'found', 'locked', 'unknown']);
    expect([toggle('浴缸').textContent, toggle('水景').textContent]).toEqual(['未解锁', '未记录']);
  });

  it('is changed beside the thing or tag, and in the list of a tag', async () => {
    await show('heyu', { heyu: { love: { 得闲茶炉: true } } });
    await click(toggle('地三鲜'));
    await click(toggle('水景'));
    expect(marked('data-gift-tag-peek')).toBeUndefined(); // the button does not open the list
    await click(marked('data-gift-tag', '浴缸')!);
    const button = () => marked('data-gift-tag-found')!;
    expect(button().getAttribute('aria-pressed')).toBe('false');
    await click(button());
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(host.found.heyu).toEqual({ love: { 得闲茶炉: true, 地三鲜: true }, like: { 水景: true, 浴缸: true } });
    await click(toggle('地三鲜'));
    expect(host.found.heyu.love.地三鲜).toBe(false);
  });

  it('keeps showing what is saved when a change is not', async () => {
    await show('heyu', { heyu: { love: { 得闲茶炉: true } } });
    host.broken = true;
    await click(toggle('地三鲜'));
    expect(state('地三鲜')).toBe('unknown');
    expect(useNeighborRecord.getState().saveFailed).toBe(true);
  });

  it('marks who has something discovered as met, and can be told otherwise', async () => {
    await show(null, { heyu: { like: { 白色: true } }, tika: { like: { 绿色: false } } });
    const met = () => JSON.parse(localStorage.getItem('maapetit-neighbor-met-v1') ?? '[]') as string[];
    expect(met()).toEqual(['heyu']);
    await click(marked('data-neighbor-card', 'heyu')!.elements('button').find((element) => element.getAttribute('data-collect-icon') === 'yes')! as WorkbenchElement);
    expect(met()).toEqual([]);
  });

  it('is written on the cards of the neighbors that have a record', async () => {
    await show(null, { heyu: { like: { 白色: true } } });
    expect(marked('data-neighbor-found', 'heyu')!.textContent).toBe('喜好 1/10');
    expect(marked('data-neighbor-found', 'tika')).toBeUndefined();
  });
});
