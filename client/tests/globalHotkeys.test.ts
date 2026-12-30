import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { useAppHotkeys } from '@/hooks/app/useAppHotkeys';
import type { AppBindings } from '@/hooks/app/useAppBindings';
import { useAppStore } from '@/stores/appStore';
import i18n from '@/i18n';
import { makeWorkbenchDom, WorkbenchEvent } from './stubs/workbenchDom';
import { bindGlobalHotkeys, bindSprintHotkeys, isGlobalHotkeyActive } from '@/services/globalHotkeys';

const native = vi.hoisted(() => ({
  register: vi.fn(),
  unregister: vi.fn().mockResolvedValue(undefined),
  invoke: vi.fn().mockResolvedValue(undefined),
  listen: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-global-shortcut', () => native);
vi.mock('@tauri-apps/api/core', () => native);
vi.mock('@tauri-apps/api/event', () => native);
vi.mock('@/utils/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/logger')>();
  return { ...actual, loggers: { ...actual.loggers, app: { ...actual.loggers.app, info: vi.fn(), error: vi.fn() } } };
});

const defaults = { start: 'F10', stop: 'F11', toggleDialogue: 'F9' };
let dispose: (() => void) | undefined;

afterEach(async () => {
  if (dispose) {
    const count = native.unregister.mock.calls.length;
    dispose();
    dispose = undefined;
    await vi.waitFor(() => expect(native.unregister.mock.calls.length).toBeGreaterThan(count));
  }
  vi.clearAllMocks();
});

describe('global hotkeys', () => {
  it('handles Shift+F11 during sprint without re-registering primary shortcuts and respects explicit shifted bindings', async () => {
    const trigger = vi.fn();
    const report = vi.fn();
    const keys = { ...defaults, minimapEdit: 'Shift+F9' };
    const disposePrimary = bindGlobalHotkeys(keys, trigger, report);
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith(null));
    const disposeSprint = bindSprintHotkeys(keys, trigger);
    dispose = () => {
      disposeSprint();
      disposePrimary();
    };
    await vi.waitFor(() => expect(isGlobalHotkeyActive('Shift+F11')).toBe(true));
    const shortcuts = native.register.mock.calls;
    expect(shortcuts.filter(([key]) => key === 'Shift+F9')).toHaveLength(1);
    for (const key of ['Shift+F11', 'Shift+F9']) {
      shortcuts.find(([name]) => name === key)![1]({ state: 'Pressed' });
    }
    expect(trigger.mock.calls).toEqual([['stop'], ['minimapEdit']]);
    disposeSprint();
    dispose = disposePrimary;
    await vi.waitFor(() => expect(native.unregister).toHaveBeenCalledWith('Shift+F11'));
    expect(isGlobalHotkeyActive('Shift+F11')).toBe(false);
    expect(isGlobalHotkeyActive('F11')).toBe(true);
    expect(native.unregister).not.toHaveBeenCalledWith('F11');
  });

  it('keeps stop and assist active when start is taken, leaving start for local handling', async () => {
    native.register.mockRejectedValueOnce(new Error('HotKey already registered: F10'));
    const trigger = vi.fn();
    const report = vi.fn();
    dispose = bindGlobalHotkeys(defaults, trigger, report);
    await vi.waitFor(() =>
      expect(report).toHaveBeenCalledWith(expect.objectContaining({ combo: 'F10', conflict: true })),
    );
    expect(native.register.mock.calls.map(([key]) => key)).toEqual(['F10', 'F11', 'F9']);
    expect(isGlobalHotkeyActive('F10')).toBe(false);
    expect(isGlobalHotkeyActive('F11')).toBe(true);
    expect(isGlobalHotkeyActive('F9')).toBe(true);
    for (const [, handler] of native.register.mock.calls.slice(1)) {
      handler({ state: 'Pressed' });
      handler({ state: 'Released' });
    }
    expect(trigger.mock.calls).toEqual([['stop'], ['toggleDialogue']]);
  });

  it('waits for pending registration and cleanup before rebinding, ignoring stale events', async () => {
    let finish!: () => void;
    native.register.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const stale = vi.fn();
    dispose = bindGlobalHotkeys(defaults, stale, stale);
    await vi.waitFor(() => expect(native.register).toHaveBeenCalledOnce());
    dispose();
    const report = vi.fn();
    dispose = bindGlobalHotkeys({ ...defaults, start: 'Ctrl+F8' }, vi.fn(), report);
    finish();
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith(null));
    expect(native.unregister).toHaveBeenCalledWith('F10');
    expect(native.unregister.mock.invocationCallOrder[0]).toBeLessThan(
      native.register.mock.invocationCallOrder[1],
    );
    expect(native.register.mock.calls.map(([key]) => key)).toEqual([
      'F10', 'CommandOrControl+F8', 'F11', 'F9',
    ]);
    native.register.mock.calls[0][1]({ state: 'Pressed' });
    expect(stale).not.toHaveBeenCalled();
    expect(isGlobalHotkeyActive('F10')).toBe(false);
    expect(isGlobalHotkeyActive('Ctrl+F8')).toBe(true);
  });

  it('binds mouse buttons despite keyboard errors and clears them on disable', async () => {
    native.register.mockRejectedValueOnce('invalid key');
    const unlisten = vi.fn();
    native.listen.mockResolvedValueOnce(unlisten);
    const trigger = vi.fn();
    const report = vi.fn();
    dispose = bindGlobalHotkeys({ ...defaults, toggleDialogue: 'MouseX1' }, trigger, report);
    await vi.waitFor(() => expect(report).toHaveBeenCalledOnce());
    expect(native.invoke).toHaveBeenCalledWith('set_mouse_hotkeys', {
      bindings: [{ action: 'toggleDialogue', vk: 5 }],
    });
    const handler = native.listen.mock.calls[0][1];
    handler({ payload: 'toggleDialogue' });
    dispose();
    dispose = undefined;
    handler({ payload: 'toggleDialogue' });
    expect(trigger.mock.calls).toEqual([['toggleDialogue']]);
    await vi.waitFor(() => expect(native.unregister).toHaveBeenCalledWith('F11'));
    expect(unlisten).toHaveBeenCalledOnce();
    expect(native.invoke).toHaveBeenLastCalledWith('set_mouse_hotkeys', { bindings: [] });
  });

  it('still releases other keys if one unregister fails', async () => {
    const report = vi.fn();
    native.unregister.mockRejectedValueOnce(new Error('already removed'));
    dispose = bindGlobalHotkeys(defaults, vi.fn(), report);
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith(null));
    dispose();
    dispose = undefined;
    expect(isGlobalHotkeyActive('F11')).toBe(false);
    await vi.waitFor(() =>
      expect(native.unregister.mock.calls).toEqual([['F10'], ['F11'], ['F9']]),
    );
  });

  it('preserves start priority for duplicate keys', async () => {
    const trigger = vi.fn();
    const report = vi.fn();
    dispose = bindGlobalHotkeys({ ...defaults, stop: 'F10' }, trigger, report);
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith(null));
    expect(native.register.mock.calls.map(([key]) => key)).toEqual(['F10', 'F9']);
    native.register.mock.calls[0][1]({ state: 'Pressed' });
    expect(trigger).toHaveBeenCalledWith('start');
  });

  it('registers the independent minimap edit shortcut without enabling task hotkeys', async () => {
    const trigger = vi.fn();
    const report = vi.fn();
    dispose = bindGlobalHotkeys({ minimapEdit: 'Alt+Shift+M' }, trigger, report);
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith(null));
    expect(native.register).toHaveBeenCalledOnce();
    const [combo, handler] = native.register.mock.calls[0];
    expect(combo).toBe('Alt+Shift+M');
    handler({ state: 'Pressed' });
    handler({ state: 'Released' });
    expect(trigger.mock.calls).toEqual([['minimapEdit']]);
  });

  it('keeps a conflicting task shortcut ahead of the minimap binding', async () => {
    const trigger = vi.fn();
    const report = vi.fn();
    dispose = bindGlobalHotkeys({ ...defaults, minimapEdit: 'f11' }, trigger, report);
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith(null));
    expect(native.register.mock.calls.map(([combo]) => combo)).toEqual(['F10', 'F11', 'F9']);
    native.register.mock.calls[1][1]({ state: 'Pressed' });
    expect(trigger).toHaveBeenCalledWith('stop');
  });
});

describe('focused desktop task shortcuts', () => {
  const initialState = useAppStore.getState();
  let root: Root;
  let doc: ReturnType<typeof makeWorkbenchDom>['document'];
  let events: string[];

  beforeEach(async () => {
    doc = makeWorkbenchDom().document;
    Object.assign(doc.documentElement, { dataset: {} });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', Object.assign(doc.defaultView, { __TAURI__: {} }));
    vi.stubGlobal('CustomEvent', class extends WorkbenchEvent {
      readonly detail: unknown;
      constructor(type: string, init: CustomEventInit) { super(type); this.detail = init.detail; }
    });
    events = [];
    for (const type of ['mxu-start-tasks', 'mxu-stop-tasks']) {
      doc.addEventListener(type, () => events.push(type));
    }
    const { createRoot } = await import('react-dom/client');
    root = createRoot(doc.body.appendChild(doc.createElement('div')) as unknown as HTMLElement);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    useAppStore.setState(initialState, true);
    vi.unstubAllGlobals();
  });

  function App() {
    useAppHotkeys({ t: i18n.t } as AppBindings);
    return null;
  }

  async function mount(globalEnabled = false, stopTasks = 'Ctrl+S') {
    useAppStore.setState({
      hotkeys: { startTasks: 'Ctrl+Shift+P', stopTasks, toggleDialogue: 'F9', globalEnabled },
      minimapSettings: { ...initialState.minimapSettings, editHotkey: '' },
    });
    await act(async () => root.render(createElement(App)));
  }

  function press(key: string, options: Partial<KeyboardEvent> = {}, target = doc.body) {
    const event = Object.assign(new WorkbenchEvent('keydown', key), { ctrlKey: true }, options);
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it('allows Shift+F11 locally only while a task is running (case-insensitive)', async () => {
    await mount(false, 'f11');
    const sprint = { ctrlKey: false, shiftKey: true };
    expect(press('F11', sprint)).toBe(false);
    await act(async () => useAppStore.setState({
      instances: [{ ...initialState.instances[0], isRunning: true }],
    }));
    expect(press('F11', sprint)).toBe(true);
    expect(events).toEqual(['mxu-stop-tasks']);
  });

  it('registers and releases Shift+Fn aliases incrementally when running toggles without cycling primary hotkeys', async () => {
    await mount(true, 'F11');
    await vi.waitFor(() => expect(isGlobalHotkeyActive('F11')).toBe(true));
    expect(native.register.mock.calls.map(([k]) => k)).toEqual(['CommandOrControl+Shift+P', 'F11', 'F9']);
    await act(async () => useAppStore.setState({
      instances: [{ ...initialState.instances[0], isRunning: true }],
    }));
    await vi.waitFor(() => expect(isGlobalHotkeyActive('Shift+F11')).toBe(true));
    expect(native.unregister).not.toHaveBeenCalled();
    await act(async () => useAppStore.setState({
      instances: [{ ...initialState.instances[0], isRunning: false }],
    }));
    await vi.waitFor(() => expect(native.unregister).toHaveBeenCalledWith('Shift+F11'));
    expect(native.unregister).not.toHaveBeenCalledWith('F11');
    expect(isGlobalHotkeyActive('F11')).toBe(true);
  });

  it('dispatches assigned Ctrl / Cmd shortcuts and still suppresses browser defaults', async () => {
    await mount();
    expect(press('p', { shiftKey: true })).toBe(true);
    expect(press('s', { ctrlKey: false, metaKey: true })).toBe(true);
    expect(press('d')).toBe(true);
    expect(press('i', { shiftKey: true })).toBe(true);
    expect(events).toEqual(['mxu-start-tasks', 'mxu-stop-tasks']);
  });

  it('falls back only for the key whose native registration failed', async () => {
    native.register.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('already registered'));
    await mount(true);
    await vi.waitFor(() => expect(useAppStore.getState().globalHotkeyError?.combo).toBe('Ctrl+S'));
    expect(press('p', { shiftKey: true })).toBe(true);
    expect(press('s')).toBe(true);
    expect(events).toEqual(['mxu-stop-tasks']);
  });

  it('leaves Ctrl+F to Settings search and restores the binding on the main page', async () => {
    useAppStore.setState({ currentPage: 'settings' });
    await mount(false, 'Ctrl+F');
    expect(press('f')).toBe(true);
    expect(events).toEqual([]);
    useAppStore.setState({ currentPage: 'main' });
    expect(press('f')).toBe(true);
    expect(events).toEqual(['mxu-stop-tasks']);
  });

  it('keeps the existing Web behavior for browser combinations', async () => {
    Reflect.deleteProperty(window, '__TAURI__');
    await mount();
    expect(press('s')).toBe(true);
    expect(events).toEqual([]);
  });

  it('does not run a task for text input, held keys or an already consumed shortcut', async () => {
    await mount();
    const input = doc.body.appendChild(doc.createElement('input'));
    expect(press('s', {}, input)).toBe(true);
    expect(press('s', { repeat: true })).toBe(true);
    expect(press('s', { defaultPrevented: true })).toBe(true);
    expect(press('s', { isComposing: true })).toBe(true);
    expect(events).toEqual([]);
  });
});
