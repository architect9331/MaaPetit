import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectMLDevicePicker } from '@/components/DirectMLDevicePicker';
import i18n from '@/i18n';
import { makeWorkbenchDom } from './stubs/workbenchDom';

const host = vi.hoisted(() => ({ backendOS: 'windows', query: vi.fn() }));
vi.mock('@/services/hostClient', () => ({ query: host.query }));
vi.mock('@/stores/appStore', () => ({
  useAppStore: (select: (state: { backendOS: string }) => unknown) => select(host),
}));

describe('DirectMLDevicePicker', () => {
  const gpu = { id: 'stable-id', index: 2, name: 'Twin' };
  const onChange = vi.fn();
  let dom: ReturnType<typeof makeWorkbenchDom>;
  let root: Root;

  beforeEach(async () => {
    host.backendOS = 'windows';
    host.query.mockReset();
    onChange.mockClear();
    dom = makeWorkbenchDom();
    const { document } = dom;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', document);
    vi.stubGlobal('window', Object.assign(document.defaultView, { innerWidth: 1024, innerHeight: 768 }));
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
    // The real portaled dropdown measures its trigger and looks up the active row for scrolling.
    const create = document.createElement.bind(document);
    document.createElement = tag => Object.assign(create(tag), {
      getBoundingClientRect: () => ({ left: 0, right: 300, top: 0, bottom: 32, width: 300 }),
      querySelector: () => null,
    });
    const { createRoot } = await import('react-dom/client');
    root = createRoot(document.body.appendChild(create('div')) as unknown as HTMLElement);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  async function render(value = 'auto', disabled = false) {
    await act(async () => root.render(createElement(DirectMLDevicePicker, {
      label: 'GPU', ariaLabel: 'GPU', value, disabled, onChange,
    })));
  }

  const byRole = (role: string) => dom.document.body.elements().filter(el => el.getAttribute('role') === role);
  const trigger = () => byRole('combobox')[0];
  const refresh = () => dom.document.body.elements('button').find(
    el => el.getAttribute('aria-label') === i18n.t('controller.refreshDevices'),
  )!;

  it('does not render or query adapters for a non-Windows host', async () => {
    host.backendOS = 'linux';
    await render();
    expect(dom.document.body.elements('button')).toHaveLength(0);
    expect(host.query).not.toHaveBeenCalled();
  });

  it('selects a same-name GPU by fingerprint and allows switching back to automatic', async () => {
    host.query.mockResolvedValue([{ ...gpu, index: 0, id: 'other' }, gpu]);
    await render();
    expect(host.query).toHaveBeenCalledWith('directml_adapters', '/system/directml-adapters');
    await act(async () => trigger().click());
    const target = byRole('option').find(el => el.textContent === 'GPU 2 - Twin')!;
    await act(async () => target.click());
    expect(onChange).toHaveBeenCalledWith(gpu.id);
    await render(gpu.id);
    expect(trigger().textContent).toBe('GPU 2 - Twin');
    await act(async () => trigger().click());
    const auto = byRole('option').find(el => el.textContent === i18n.t('optionEditor.directmlAuto'))!;
    await act(async () => auto.click());
    expect(onChange).toHaveBeenLastCalledWith('auto');
  });

  it('marks each indirect display even when the driver repeats the integrated GPU name', async () => {
    const intel = 'Intel(R) UHD Graphics';
    const indirect = i18n.t('optionEditor.directmlIndirectDisplay');
    host.query.mockResolvedValue([
      { id: 'rtx', index: 0, name: 'NVIDIA GeForce RTX 4050 Laptop GPU' },
      { id: 'intel', index: 1, name: intel },
      { id: 'remote', index: 2, name: 'GameViewer Virtual Display Adapter', indirectDisplay: true },
      { id: 'other', index: 3, name: intel, indirectDisplay: true },
    ]);
    await render('remote');
    expect(trigger().textContent).toBe(`GPU 2 - ${indirect} · GameViewer Virtual Display Adapter`);
    await act(async () => trigger().click());
    const options = byRole('option');
    expect(options[2].textContent).toBe(`GPU 1 - ${intel}`);
    expect(options[4].textContent).toBe(`GPU 3 - ${indirect} · ${intel}`);
    await act(async () => options[4].click());
    expect(onChange).toHaveBeenCalledWith('other');
  });

  it('disables ambiguous and unidentified GPUs without overwriting a saved selection', async () => {
    host.query.mockResolvedValue([gpu, { ...gpu, index: 3 }, { ...gpu, index: 4, id: null }]);
    await render(gpu.id);
    expect(trigger().textContent).toBe(i18n.t('optionEditor.directmlSaved'));
    expect(byRole('status')[0].textContent).toBe(i18n.t('optionEditor.directmlMissing'));
    await act(async () => trigger().click());
    const options = byRole('option');
    expect(options.map(el => el.matches(':disabled'))).toEqual([false, true, true, true, true]);
    await act(async () => options[1].click());
    expect(onChange).not.toHaveBeenCalled();
  });

  it('retries a failed query and restores the saved GPU without changing the setting', async () => {
    let resolve!: (devices: typeof gpu[]) => void;
    host.query.mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(new Promise(done => { resolve = done; }));
    await render(gpu.id);
    expect(byRole('status')[0].textContent).toBe(i18n.t('optionEditor.directmlFailed'));
    await act(async () => refresh().click());
    expect(trigger().matches(':disabled')).toBe(true);
    expect(refresh().matches(':disabled')).toBe(true);
    await act(async () => resolve([gpu]));
    expect(trigger().textContent).toBe('GPU 2 - Twin');
    expect(trigger().matches(':disabled')).toBe(false);
    expect(byRole('status')).toHaveLength(0);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports an empty list and respects disabled controls after loading', async () => {
    host.query.mockResolvedValue([]);
    await render('auto', true);
    expect(byRole('status')[0].textContent).toBe(i18n.t('optionEditor.directmlEmpty'));
    expect(trigger().matches(':disabled')).toBe(true);
    expect(refresh().matches(':disabled')).toBe(true);
  });
});
