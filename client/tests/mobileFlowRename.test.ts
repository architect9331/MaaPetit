import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TasksPage } from '@/features/tasks/TasksPage';
import { ShellProvider } from '@/components/shell/ShellContext';
import en from '@/i18n/locales/en-US';
import { useAppStore } from '@/stores/appStore';
import { makeWorkbenchDom, WorkbenchElement, WorkbenchEvent } from './stubs/workbenchDom';

vi.mock('@/features/tasks/LogsPanel', () => ({ LogsPanel: () => null }));
vi.mock('@/features/tasks/TaskList', () => ({ EmptyInstanceGuide: () => null, TaskList: () => null }));
vi.mock('@/features/tasks/task-item/TaskDetailPanel', () => ({ TaskDetailPanel: () => null }));
vi.mock('@/features/tasks/tabExportImport', () => ({
  exportWithToast: vi.fn(),
  exportFileWithToast: vi.fn(),
  importTabConfigFromClipboard: vi.fn().mockResolvedValue(null),
  importTabConfigFromFile: vi.fn().mockResolvedValue(null),
}));

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;
let media: EventTarget & { matches: boolean };
const rename = vi.fn(useAppStore.getInitialState().renameInstance);
const picker = () => dom.document.body.elements('button').find(
  el => el.getAttribute('data-testid') === 'mobile-flow-picker',
)!;
const sheet = () => dom.document.body.elements('section').find(el => el.getAttribute('role') === 'dialog')!;
const button = (text: string) => sheet().elements('button').find(el => el.textContent === text)!;
const click = (element: WorkbenchElement) => React.act(async () => element.click());

async function setMobile(matches: boolean) {
  media.matches = matches;
  await React.act(async () => {
    media.dispatchEvent(Object.assign(new Event('change'), { matches }));
  });
}

async function keyDown(input: WorkbenchElement, key: string, fields: Partial<KeyboardEvent> = {}) {
  await React.act(async () => {
    input.dispatchEvent(Object.assign(new WorkbenchEvent('keydown', key), fields));
  });
}

beforeEach(async () => {
  dom = makeWorkbenchDom();
  media = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', Object.assign(dom.document.defaultView, {
    innerWidth: 400, innerHeight: 800, __TAURI__: {},
    matchMedia: (query: string) => query === '(max-width: 767px)'
      ? media
      : Object.assign(new EventTarget(), { matches: false }),
  }));
  vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
  vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
  rename.mockClear();
  useAppStore.setState({
    activeInstanceId: 'a',
    instances: [
      { id: 'a', name: 'A', isRunning: false, selectedTasks: [] },
      { id: 'b', name: 'B', isRunning: false, selectedTasks: [] },
    ],
    renameInstance: rename,
    confirmBeforeDelete: false,
    startTabCloseAnimation: vi.fn(),
    projectInterface: {
      interface_version: 2, name: 'Test', controller: [], resource: [], task: [],
      preset: [{ name: 'Daily', label: 'Daily', task: [] }],
    },
  });
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
  const app = React.createElement(ShellProvider, {
    showAddTaskPanel: false,
    setShowAddTaskPanel: vi.fn(),
    children: React.createElement(TasksPage),
  });
  await React.act(async () => root.render(app));
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  useAppStore.setState(useAppStore.getInitialState(), true);
  vi.unstubAllGlobals();
});

async function editA() {
  await click(picker());
  await click(sheet().elements('button').find(el => el.getAttribute('aria-label') === en.contextMenu.rename)!);
  const input = sheet().elements('input')[0];
  expect(dom.document.activeElement).toBe(input);
  expect(input.value).toBe('A');
  await React.act(async () => input.input('  新名字  '));
  return input;
}

// The sheet's focus trap can move focus again after a stale input has auto-focused.
async function expectNoInputFocus(action: () => PromiseLike<void>) {
  const focus = vi.spyOn(WorkbenchElement.prototype, 'focus');
  try {
    await action();
    expect(focus.mock.contexts.map(element => element.localName)).not.toContain('input');
  } finally {
    focus.mockRestore();
  }
}

async function expectCleanReopen() {
  expect(sheet()).toBeUndefined();
  await expectNoInputFocus(() => click(picker()));
  expect(sheet().elements('input')).toHaveLength(0);
  expect(dom.document.activeElement.localName).not.toBe('input');
  expect(button('A')).toBeDefined();
  expect(rename).not.toHaveBeenCalled();
}

it('keeps B selected without restoring the unsaved editor for A', async () => {
  const input = await editA();
  // The workbench DOM does not dispatch focusout automatically before a click.
  await React.act(async () => { input.dispatchEvent(new WorkbenchEvent('focusout')); });
  await click(button('B'));
  await expectCleanReopen();
  expect(picker().textContent).toBe('B');
  expect(useAppStore.getState().activeInstanceId).toBe('b');
});

it.each([en.contextMenu.importFromClipboard, en.contextMenu.importFromTxt])('discards a draft on %s', async label => {
  await editA();
  await click(button(label));
  await expectCleanReopen();
});

it.each([
  [en.contextMenu.duplicateInstance, 'A' + en.common.copySuffix],
  [en.redesign.nav.blankInstance, en.instance.defaultName + ' 1'],
  ['Daily', 'Daily'],
])('selects the new flow and discards the draft on %s', async (label, expectedName) => {
  await editA();
  await click(sheet().elements('button').find(el => el.textContent.startsWith(label))!);
  await expectCleanReopen();
  const state = useAppStore.getState();
  expect(state.instances).toHaveLength(3);
  expect(state.getActiveInstance()).toMatchObject({ id: state.instances[2].id, name: expectedName });
  expect(picker().textContent).toBe(expectedName);
});

it.each([en.contextMenu.exportToClipboard, en.contextMenu.exportToTxt])('discards a draft on %s', async label => {
  await React.act(async () => useAppStore.getState().updateInstance('a', {
    selectedTasks: [{ id: 'task', taskName: 'Test', enabled: true, optionValues: {}, expanded: true }],
  }));
  await editA();
  await click(button(label));
  await expectCleanReopen();
});

it('discards a draft when closing another flow', async () => {
  await editA();
  const row = button('B').parentNode as WorkbenchElement;
  await click(row.elements('button').find(el => el.getAttribute('aria-label') === en.common.close)!);
  expect(useAppStore.getState().startTabCloseAnimation).toHaveBeenCalledWith('b');
  await expectCleanReopen();
});

it('discards a draft on a downward swipe', async () => {
  await editA();
  const handle = sheet().firstChild as WorkbenchElement;
  Object.assign(handle, { setPointerCapture: vi.fn(), hasPointerCapture: () => false });
  await React.act(async () => {
    handle.dispatchEvent(Object.assign(new WorkbenchEvent('pointerdown'), { pointerId: 1, clientY: 10 }));
    handle.dispatchEvent(Object.assign(new WorkbenchEvent('pointerup'), { pointerId: 1, clientY: 120 }));
  });
  await expectCleanReopen();
});

it.each([
  ['backdrop', () => (sheet().parentNode!.firstChild as WorkbenchElement).click()],
  ['Escape', () => dom.document.escape()],
  ['close button', () => sheet().elements('button').find(el => el.getAttribute('aria-label') === en.common.close)!.click()],
] as const)('discards a draft on dismissal via %s', async (_, dismiss) => {
  await editA();
  await React.act(async () => dismiss());
  await expectCleanReopen();
});

it('cancels editing on input Escape before dismissing the sheet on the next Escape', async () => {
  const input = await editA();
  await keyDown(input, 'Escape');
  expect(sheet().elements('input')).toHaveLength(0);
  await React.act(async () => dom.document.escape());
  await expectCleanReopen();
});

it.each(['Save', 'Enter'])('ignores IME confirmation and renames exactly once via %s', async method => {
  const input = await editA();
  for (const fields of [{ isComposing: true }, { keyCode: 229 }]) {
    await keyDown(input, 'Enter', fields);
    expect(rename).not.toHaveBeenCalled();
    expect(sheet().elements('input')[0]).toBe(input);
  }
  if (method === 'Save') await click(button(en.common.save));
  else await keyDown(input, 'Enter');
  expect(rename).toHaveBeenCalledExactlyOnceWith('a', '新名字');
  expect(button('新名字')).toBeDefined();
  expect(sheet().elements('input')).toHaveLength(0);
});

it('only saves B when switching editors with an unsaved draft for A', async () => {
  await editA();
  const row = button('B').parentNode as WorkbenchElement;
  await click(row.elements('button').find(el => el.getAttribute('aria-label') === en.contextMenu.rename)!);
  const input = sheet().elements('input')[0];
  expect(input.value).toBe('B');
  await React.act(async () => input.input('B2'));
  await click(button(en.common.save));
  expect(rename).toHaveBeenCalledExactlyOnceWith('b', 'B2');
  expect(button('A')).toBeDefined();
  expect(picker().textContent).toBe('A');
});

async function editDesktopA() {
  const tab = dom.document.body.elements('div').find(el => el.getAttribute('data-mp-tab-id') === 'a')!;
  await React.act(async () => { tab.dispatchEvent(new WorkbenchEvent('dblclick')); });
  const input = tab.elements('input')[0];
  expect(input.value).toBe('A');
  await React.act(async () => input.input('desktop draft'));
  return input;
}

it('never focuses a stale desktop editor or carries edits across the mobile breakpoint', async () => {
  await editA();
  await expectNoInputFocus(() => setMobile(false));
  await editDesktopA();
  await setMobile(true);
  await expectCleanReopen();
});

it('keeps desktop Escape cancellation and blur-to-save behavior', async () => {
  await setMobile(false);
  await keyDown(await editDesktopA(), 'Escape');
  expect(rename).not.toHaveBeenCalled();
  const input = await editDesktopA();
  await React.act(async () => { input.dispatchEvent(new WorkbenchEvent('focusout')); });
  expect(rename).toHaveBeenCalledExactlyOnceWith('a', 'desktop draft');
});
