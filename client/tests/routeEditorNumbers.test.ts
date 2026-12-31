import React, { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { RouteEditorPage } from '@/components/routes/RouteEditorPage';
import type { RouteDocument } from '@/services/routeDocument';
import { deleteUserRoute, readRoute, saveUserRoute } from '@/services/routeStudioService';
import { makeWorkbenchDom, WorkbenchElement, WorkbenchEvent } from './stubs/workbenchDom';

vi.mock('@/utils/paths', () => ({ isTauri: () => true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue('') }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/stores/appStore', () => ({ useAppStore: { getState: vi.fn() } }));
vi.mock('@/services/routeStudioService', () => ({
  listRoutes: async () => ({ user: [{ id: 'test', title: 'Test route', points: 2, builtin: false }], builtin: [] }),
  readLocalFile: async () => '{"maps":[{"id":"home","title":"Home","width":400,"height":400,"image":"test.png"}]}',
  readRoute: vi.fn(),
  saveUserRoute: vi.fn(),
  deleteUserRoute: vi.fn().mockResolvedValue(undefined),
  useRouteStudioStore: () => ({ status: 'idle', recording: null, finished: null }),
}));
vi.mock('@/components/routes/RouteMapCanvas', () => ({
  RouteMapCanvas: ({ onSelect }: { onSelect: (index: number) => void }) =>
    createElement('canvas', { onPointerDown: () => onSelect(1) }),
}));
vi.mock('@/components/ui/SelectDropdown', () => ({ SelectDropdown: () => null }));
vi.mock('@/components/ui/Segmented', () => ({ Segmented: () => null }));
vi.mock('@/components/ui/ConfirmDialog', () => ({
  ConfirmDialog: ({ open, onConfirm }: { open: boolean; onConfirm: () => void }) =>
    open && createElement('button', { onClick: onConfirm }, 'Confirm delete'),
}));

describe('RouteEditorPage numeric edits', () => {
  let dom: ReturnType<typeof makeWorkbenchDom>;
  let root: Root;
  let saved: RouteDocument;
  const onClose = vi.fn();

  const elements = (tag: string) => dom.document.body.elements(tag);
  const open = () => act(async () => elements('button').find((el) => el.textContent.startsWith('Test route'))!.click());
  const back = () => act(async () => elements('button').find((el) => el.getAttribute('aria-label') === 'Back to task list')!.click());
  const select = (index: number) => act(async () => elements('ol')[0].elements('li')[index].elements('button')[0].click());
  const undo = () => elements('button').find((el) => el.getAttribute('aria-label')?.startsWith('Undo'))!;
  const field = (label = 'Arrival radius') => elements('label').find((el) => el.firstChild?.textContent === label)!.elements('input')[0];
  const input = (value: string, label?: string) => act(async () => {
    const element = field(label);
    element.focus();
    element.input(value);
  });
  const blur = (label?: string) => act(async () => (field(label) as unknown as HTMLInputElement).blur());
  const key = (name: string) => act(async () => {
    field().dispatchEvent(new WorkbenchEvent('keydown', name));
  });
  const autosave = () => act(async () => { await vi.advanceTimersByTimeAsync(500); });
  const replaceRoute = (action: 'create' | 'import') => act(async () => {
    if (action === 'create') {
      elements('button').find((el) => el.textContent === 'New route')!.click();
    } else {
      const picker = elements('input').find((el) => el.getAttribute('accept') === '.json')!;
      const route = { map: 'home', title: 'Imported', points: [{ x: 1, y: 2, radius: 2 }] };
      Object.assign(picker, { type: 'file', files: [{ text: async () => JSON.stringify(route) }] });
      picker.dispatchEvent(new WorkbenchEvent('change'));
    }
  });
  const delaySave = () => {
    let finish!: () => void;
    vi.mocked(saveUserRoute).mockImplementationOnce((route) => new Promise((resolve) => {
      finish = () => {
        saved = route;
        resolve('test.json');
      };
    }));
    return () => act(async () => finish());
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    saved = {
      schema_version: 3, map: 'home', id: 'test', title: 'Test route', start_radius: 6, timeout: 900,
      points: [
        { x: 10, y: 20, radius: 3, jump: false, action: 'wait', params: { seconds: 3 } },
        { x: 30, y: 40, radius: 3, jump: false, action: 'insect', params: { count: 2 } },
      ],
    };
    vi.mocked(readRoute).mockImplementation(async () => structuredClone(saved));
    vi.mocked(saveUserRoute).mockReset().mockImplementation(async (route) => {
      saved = JSON.parse(JSON.stringify(route));
      return 'test.json';
    });
    dom = makeWorkbenchDom();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('window', Object.assign(dom.document.defaultView, { setTimeout, clearTimeout }));
    vi.stubGlobal('HTMLInputElement', WorkbenchElement);
    vi.stubGlobal('Image', class {});
    const create = dom.document.createElement.bind(dom.document);
    dom.document.createElement = (tag) => {
      const element = create(tag);
      if (tag === 'input') {
        Object.assign(element, { blur() {
          dom.document.activeElement = dom.document.body;
          element.dispatchEvent(new WorkbenchEvent('focusout'));
        } });
      }
      return element;
    };
    const { createRoot } = await import('react-dom/client');
    root = createRoot(dom.document.body.appendChild(create('div')) as unknown as HTMLElement);
    await act(async () => root.render(createElement(React.StrictMode, null, createElement(RouteEditorPage, { onClose }))));
    await open();
    await select(0);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(['0.5', '1.2'])('saves %s identically when typed or pasted and reopens it', async (value) => {
    expect(field().value).toBe('3');
    for (let i = 0; i < value.length; i++) {
      await input((i === 0 ? '' : field().value) + value[i]);
      expect(field().value).toBe(value.slice(0, i + 1));
      await autosave();
      expect(saveUserRoute).not.toHaveBeenCalled();
    }
    await key('Enter');
    await autosave();
    expect(saved.points[0].radius).toBe(Number(value));
    await select(1);
    await input(value);
    await blur();
    await autosave();
    expect(saveUserRoute).toHaveBeenCalledTimes(2);
    await open();
    for (const index of [0, 1]) {
      await select(index);
      expect(field().value).toBe(value);
    }
  });

  it('discards invalid, cancelled and unchanged drafts without creating history', async () => {
    for (const text of ['', '0', '0.1', '10.1', '1.', '.', '0.25', '1e0', '3.0']) {
      await input(text);
      expect(field().value).toBe(text);
      await blur();
      expect(field().value).toBe('3');
    }
    await input('0.5');
    await key('Escape');
    await blur();
    expect(field().value).toBe('3');
    expect(undo().matches(':disabled')).toBe(true);
    await autosave();
    expect(saveUserRoute).not.toHaveBeenCalled();
  });

  it('finishes the original point before canvas selection and undoes the edit in one step', async () => {
    await input('0');
    await input('0.');
    await input('0.5');
    await act(async () => { elements('canvas')[0].dispatchEvent(new WorkbenchEvent('pointerdown')); });
    expect(field().value).toBe('3');
    await select(0);
    expect(field().value).toBe('0.5');
    await act(async () => undo().click());
    await select(0);
    expect(field().value).toBe('3');
    expect(undo().matches(':disabled')).toBe(true);
    await autosave();
    expect(saved.points.map((point) => point.radius)).toEqual([3, 3]);
  });

  it('saves a blurred edit before immediately reopening the route', async () => {
    await input('0.5');
    await blur();
    await open();
    await select(0);
    expect(field().value).toBe('0.5');
    await autosave();
    expect(saveUserRoute).toHaveBeenCalledTimes(1);
  });

  it.each(['create', 'import'] as const)('saves the original route before %s replaces it', async action => {
    const finish = delaySave();
    await input('0.5');
    await blur();
    await replaceRoute(action);
    expect(saveUserRoute).toHaveBeenCalledTimes(1);
    expect(field().value).toBe('0.5');
    await finish();
    expect(saved.id).toBe('test');
    expect(saved.points[0].radius).toBe(0.5);
    expect(undo().matches(':disabled')).toBe(true);
    await autosave();
    expect(saveUserRoute).toHaveBeenCalledTimes(2);
    expect(saved.id).not.toBe('test');
    expect(saved.points.map(point => point.radius)).toEqual(action === 'create' ? [] : [2]);
  });

  it.each(['create', 'import'] as const)('keeps the edited route if saving before %s fails', async action => {
    vi.mocked(saveUserRoute).mockRejectedValueOnce(new Error('write failed'));
    await input('0.5');
    await blur();
    await replaceRoute(action);
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('write failed'));
    expect(field().value).toBe('0.5');
    expect(undo().matches(':disabled')).toBe(false);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('cancels a pending import if the edit is undone while saving', async () => {
    const finish = delaySave();
    await input('0.5');
    await blur();
    await replaceRoute('import');
    await act(async () => undo().click());
    await finish();
    await autosave();
    expect(saved.id).toBe('test');
    expect(saved.points[0].radius).toBe(3);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('waits for the blurred radius to be saved before closing and allows retry after failure', async () => {
    vi.mocked(saveUserRoute).mockRejectedValueOnce(new Error('write failed'));
    await input('0.5');
    await blur();
    await back();
    expect(toast.error).toHaveBeenCalledWith('Error: write failed');
    expect(onClose).not.toHaveBeenCalled();
    expect(field().value).toBe('0.5');
    const finish = delaySave();
    await back();
    await autosave();
    expect(onClose).not.toHaveBeenCalled();
    await finish();
    expect(saved.points[0].radius).toBe(0.5);
    expect(saveUserRoute).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('persists undo with a pending save (slow write: %s)', async (slow) => {
    const finish = delaySave();
    await input('1.2');
    await key('Enter');
    await autosave();
    await act(async () => undo().click());
    if (slow) await autosave();
    expect(saveUserRoute).toHaveBeenCalledTimes(1);
    await finish();
    await autosave();
    expect(saveUserRoute).toHaveBeenCalledTimes(2);
    expect(saved.points[0].radius).toBe(3);
  });

  it('shares the pending save on reopen and prevents a late completion from reopening a deleted route', async () => {
    const finish = delaySave();
    await input('0.5');
    await blur();
    await open();
    await autosave();
    expect(saveUserRoute).toHaveBeenCalledTimes(1);
    await act(async () => elements('button').find((el) => el.getAttribute('aria-label') === 'Delete')!.click());
    await act(async () => elements('button').find((el) => el.textContent === 'Confirm delete')!.click());
    expect(deleteUserRoute).not.toHaveBeenCalled();
    await finish();
    expect(deleteUserRoute).toHaveBeenCalledWith('test');
    expect(elements('ol')).toHaveLength(0);
    await autosave();
    expect(saveUserRoute).toHaveBeenCalledTimes(1);
  });

  it('enforces the individual ranges and steps for coordinates, wait seconds and counts', async () => {
    for (const [label, valid, invalid] of [
      ['X', '19999.9', '20000.1'], ['Y', '0', '-1'], ['Wait seconds', '59.5', '60.5'],
      ['Bugs to catch', '20', '1.5'], ['Bugs to catch', '1', '21'],
    ]) {
      if (label === 'Bugs to catch') await select(1);
      await input(valid, label);
      await blur(label);
      await input(invalid, label);
      await blur(label);
      expect(field(label).value).toBe(valid);
    }
    await autosave();
    expect(saved.points[0]).toMatchObject({ x: 19999.9, y: 0, params: { seconds: 59.5 } });
    expect(saved.points[1].params).toEqual({ count: 1 });
  });
});
