import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

const host = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), invoke: vi.fn(), toastError: vi.fn(), tauri: false }));
vi.mock('@/utils/backendApi', () => ({ apiGet: host.apiGet, apiPost: host.apiPost }));
vi.mock('@/utils/paths', () => ({ isTauri: () => host.tauri }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke }));
vi.mock('sonner', () => ({ toast: { error: host.toastError } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key,
  }),
}));

import { LivingIconDownloads } from '@/components/living/LivingIconDownloads';
import { downloadLivingIcons, fetchLivingIcons, stopLivingIcons, type LivingIcons } from '@/services/livingIconService';

const NONE: LivingIcons = { pack: 'missing', packBytes: 3_801_000, saved: 12, total: 2659, downloading: null, failed: null };
let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  host.tauri = false;
  host.apiPost.mockResolvedValue(undefined);
  dom = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const show = (icons: LivingIcons) => {
  host.apiGet.mockResolvedValue(icons);
  return React.act(async () => root.render(React.createElement(LivingIconDownloads)));
};
const text = () => dom.document.body.textContent;
const buttons = () => (dom.document.body.elements() as WorkbenchElement[]).filter((element) => element.tagName.toLowerCase() === 'button');
const press = (label: string) => React.act(async () => buttons().find((element) => element.textContent.includes(label))!.click());
const later = () => React.act(async () => { await vi.advanceTimersByTimeAsync(1000); });

describe('the icons of the backpack scan', () => {
  it('offers both sources, and follows a download until it is done', async () => {
    await show(NONE);
    expect(text()).toContain('bag.icons.missing');
    expect(buttons().map((element) => element.textContent)).toEqual([
      'bag.icons.fromRepository(size=3.8)', 'bag.icons.fromWiki(size=120)']);

    host.apiGet.mockResolvedValue({ ...NONE, downloading: 'wiki', saved: 40 });
    await press('fromWiki');
    expect(host.apiPost).toHaveBeenCalledWith('/living-icons/download', { source: 'wiki' });
    expect(text()).toContain(`bag.icons.downloadingWiki(saved=40,total=${NONE.total})`);
    expect(buttons()).toHaveLength(1);

    host.apiGet.mockResolvedValue({ ...NONE, saved: NONE.total });
    await later();
    expect(text()).toContain('bag.icons.ready');
    expect(buttons()).toEqual([]);
    const asked = host.apiGet.mock.calls.length;
    await later();
    expect(host.apiGet).toHaveBeenCalledTimes(asked);
  });

  it('keeps asking when the state cannot be read for a moment', async () => {
    await show({ ...NONE, downloading: 'wiki', saved: 40 });
    host.apiGet.mockRejectedValueOnce(new Error('busy'));
    await later();
    expect(text()).toContain('saved=40');
    host.apiGet.mockResolvedValue({ ...NONE, saved: NONE.total });
    await later();
    expect(text()).toContain('bag.icons.ready');
  });

  it('follows a download whose first state could not be read', async () => {
    await show(NONE);
    host.apiGet.mockRejectedValueOnce(new Error('busy'));
    await press('fromWiki');
    host.apiGet.mockResolvedValue({ ...NONE, downloading: 'wiki', saved: 13 });
    await later();
    expect(text()).toContain('saved=13');
  });

  it('says so when a download cannot be started or stopped, and takes no second click meanwhile', async () => {
    await show(NONE);
    let refuse = (_: Error) => {};
    host.apiPost.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
    await press('fromRepository');
    expect(buttons().map((element) => element.getAttribute('disabled') !== null)).toEqual([true, true]);
    await React.act(async () => refuse(new Error('no')));
    expect(host.toastError).toHaveBeenCalledWith('bag.icons.actionFailed');
    expect(buttons().map((element) => element.getAttribute('disabled') !== null)).toEqual([false, false]);
    host.apiGet.mockResolvedValue({ ...NONE, downloading: 'wiki' });
    await press('fromWiki');
    host.apiPost.mockRejectedValueOnce(new Error('no'));
    await press('stop');
    expect(host.toastError).toHaveBeenCalledTimes(2);
    expect(text()).toContain('downloadingWiki');
  });

  it('can be stopped, and then goes on where it was', async () => {
    await show({ ...NONE, downloading: 'wiki', saved: 40 });
    host.apiGet.mockResolvedValue({ ...NONE, saved: 43 });
    await press('stop');
    expect(host.apiPost).toHaveBeenCalledWith('/living-icons/stop');
    expect(buttons()).toHaveLength(2);
  });

  it('says what went wrong, but not once the icons are here', async () => {
    await show({ ...NONE, failed: 'wiki', saved: NONE.total - 23 });
    expect(text()).toContain('bag.icons.failedWiki(count=23)');
    await React.act(async () => root.render(null));
    await show({ ...NONE, failed: 'repository' });
    expect(text()).toContain('bag.icons.failed');
    await React.act(async () => root.render(null));
    await show({ ...NONE, failed: 'repository', saved: NONE.total });
    expect(text()).not.toContain('bag.icons.failed');
  });

  it('offers a newer pack, and nothing when the pack is the current one', async () => {
    await show({ ...NONE, pack: 'outdated' });
    expect(text()).toContain('bag.icons.outdated');
    expect(buttons()).toHaveLength(2);
    await React.act(async () => root.render(null));
    await show({ ...NONE, pack: 'current' });
    expect(text()).toContain('bag.icons.ready');
    expect(buttons()).toEqual([]);
  });

  it('is left out when the host does not answer', async () => {
    host.apiGet.mockRejectedValue(new Error('gone'));
    await React.act(async () => root.render(React.createElement(LivingIconDownloads)));
    expect(text()).toBe('');
  });

  it('asks the desktop host directly', async () => {
    host.tauri = true;
    await fetchLivingIcons();
    await downloadLivingIcons('repository');
    await stopLivingIcons();
    expect(host.invoke.mock.calls).toEqual([
      ['living_icons_status'], ['download_living_icons', { source: 'repository' }], ['stop_living_icons']]);
  });
});
