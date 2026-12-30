import { act, createElement, Fragment, useState } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ActionItem } from '@/features/tasks/ActionItem';
import { useAppStore } from '@/stores/appStore';
import type { ActionConfig } from '@/types/interface';
import { makeWorkbenchDom, WorkbenchElement, WorkbenchEvent } from './stubs/workbenchDom';

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;
const update = vi.fn();
const remove = vi.fn();
const rename = vi.fn();
const reorder = vi.fn();
const initialAction: ActionConfig = {
  id: 'pre', customName: 'Launcher', enabled: false, program: 'tool.exe', args: '--initial',
  waitForExit: false, skipIfRunning: true, useCmd: false,
};

function Card({ disabled = false }: { disabled?: boolean }) {
  const [action, setAction] = useState(initialAction);
  update.mockImplementation((_instance, _id, patch) => setAction(current => ({ ...current, ...patch })));
  return createElement(ActionItem, {
    instanceId: 'flow', action, disabled, canReorder: !disabled, index: 0, total: 2,
  });
}

const elements = (tag: string) => dom.document.body.elements(tag);
const disclosure = () => elements('button').find(el => el.getAttribute('aria-expanded') !== null)!;
const panel = () => elements('div').find(el => el.getAttribute('id') === disclosure().getAttribute('aria-controls'))!;
const checkbox = () => elements('input')[0];
const removeButton = () => elements('button').find(el => el.getAttribute('aria-label')?.startsWith('Delete'));

beforeEach(async () => {
  vi.clearAllMocks();
  dom = makeWorkbenchDom();
  const { document } = dom;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', document);
  vi.stubGlobal('HTMLElement', WorkbenchElement);
  vi.stubGlobal('window', Object.assign(document.defaultView, { __TAURI__: {}, innerWidth: 800, innerHeight: 600 }));
  useAppStore.setState({
    backendOS: 'windows', confirmBeforeDelete: false, lockedSecrets: [], updatePreAction: update,
    removePreAction: remove, renamePreAction: rename, reorderPreActions: reorder,
  });
  const { createRoot } = await import('react-dom/client');
  root = createRoot(document.body.appendChild(document.createElement('div')) as unknown as HTMLElement);
  await act(async () => root.render(createElement(Card)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  useAppStore.setState(useAppStore.getInitialState(), true);
  vi.unstubAllGlobals();
});

// The workbench DOM has no browser default actions. Derive the tab order from the rendered controls.
function tabStops() {
  return dom.document.body.elements().filter(el => {
    if (!['input', 'button'].includes(el.localName) || el.tabIndex < 0 || el.matches(':disabled')) return false;
    for (let node = el.parentNode; node instanceof WorkbenchElement; node = node.parentNode) {
      if (node.getAttribute('inert') !== null) return false;
    }
    return true;
  });
}

async function activate(key: 'Enter' | ' ') {
  const button = disclosure();
  expect(button.getAttribute('type')).toBe('button');
  button.focus();
  await act(async () => {
    const down = new WorkbenchEvent('keydown', key);
    button.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);
    if (key === 'Enter') button.click();
    button.dispatchEvent(new WorkbenchEvent('keyup', key));
    if (key === ' ') button.click();
  });
}

async function menuAction(label: string) {
  await act(async () => { disclosure().dispatchEvent(new WorkbenchEvent('contextmenu')); });
  const item = elements('button').find(el => el.textContent === label)!;
  await act(async () => item.click());
}

it('keeps collapsed fields out of both tab directions and identifies each header control', async () => {
  const [handle] = elements('button');
  expect(handle.getAttribute('aria-label')).toContain('Drag to reorder');
  expect(checkbox().getAttribute('aria-label')).toContain('Launcher');
  expect(elements('label')[0].getAttribute('for')).toBe(checkbox().getAttribute('id'));
  expect(disclosure().getAttribute('aria-label')).toContain('Expand Settings');
  expect(disclosure().getAttribute('aria-controls')).toBeTruthy();
  expect(panel().getAttribute('inert')).not.toBeNull();
  expect(panel().elements('input')).toHaveLength(2);
  const del = removeButton()!;
  expect(del.getAttribute('aria-label')).toContain('Launcher');
  expect(del.className).toContain('group-focus-within:opacity-100');
  expect(del.className).toContain('[@media(hover:none)]:opacity-100');
  expect(tabStops()).toEqual([handle, checkbox(), disclosure(), del]);
  expect(tabStops().reverse()).toEqual([del, disclosure(), checkbox(), handle]);
  await act(async () => del.click());
  expect(remove).toHaveBeenCalledExactlyOnceWith('flow', 'pre');
  expect(update).not.toHaveBeenCalled();
});

it('associates each unnamed card with its own checkbox and panel', async () => {
  await act(async () => root.render(createElement(Fragment, null,
    ...['first', 'second'].map((id, index) => createElement(ActionItem, {
      key: id, instanceId: 'flow', action: { ...initialAction, customName: '', id }, index, total: 2,
    })),
  )));
  const toggles = elements('button').filter(el => el.getAttribute('aria-controls'));
  const names = elements('label').filter(el => el.getAttribute('for'));
  const checkboxes = elements('input').filter(el => el.getAttribute('id') !== null);
  expect(new Set(toggles.map(el => el.getAttribute('aria-controls'))).size).toBe(2);
  expect(new Set(checkboxes.map(el => el.getAttribute('id'))).size).toBe(2);
  expect(names.map(el => el.getAttribute('for'))).toEqual(checkboxes.map(el => el.getAttribute('id')));
  expect(checkboxes[0].getAttribute('aria-label')).not.toBe(checkboxes[1].getAttribute('aria-label'));
  // Simulate the native checked state change before React handles the click.
  await act(async () => {
    Object.assign(checkboxes[1], { checked: true });
    checkboxes[1].click();
  });
  expect(update).toHaveBeenCalledExactlyOnceWith('flow', 'second', { enabled: true });
  expect(toggles.map(el => el.getAttribute('aria-expanded'))).toEqual(['false', 'false']);
});

it.each(['Enter', ' '] as const)('uses native %j activation once, independently of other actions', async key => {
  await activate(key);
  expect(disclosure().getAttribute('aria-expanded')).toBe('true');
  expect(disclosure().getAttribute('aria-label')).toContain('Collapse Settings');
  expect(panel().getAttribute('inert')).toBeNull();
  expect(tabStops().includes(panel().elements('input')[0])).toBe(true);
  await activate(key);
  expect(disclosure().getAttribute('aria-expanded')).toBe('false');
  expect(panel().getAttribute('inert')).not.toBeNull();
  expect(update).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(reorder).not.toHaveBeenCalled();
});

it('returns focus before applying inert on menu collapse and keeps the edited desktop fields', async () => {
  await activate('Enter');
  const [program, args] = panel().elements('input');
  await act(async () => program.input('edited.exe'));
  await act(async () => args.input('--updated'));
  args.focus();
  const section = panel();
  const setAttribute = section.setAttribute.bind(section);
  vi.spyOn(section, 'setAttribute').mockImplementation((name, value) => {
    if (name === 'inert') expect(dom.document.activeElement).toBe(disclosure());
    setAttribute(name, value);
  });
  await menuAction('Collapse Settings');
  expect(dom.document.activeElement).toBe(disclosure());
  expect(section.getAttribute('inert')).not.toBeNull();
  await activate(' ');
  expect(panel().elements('input').map(el => el.value)).toEqual(['edited.exe', '--updated']);
  expect(update).toHaveBeenCalledTimes(2);
});

it('keeps rename Enter separate from disclosure, toggle and delete', async () => {
  await menuAction('Rename');
  expect(disclosure()).toBeUndefined();
  expect(removeButton()).toBeUndefined();
  const editor = elements('input')[1];
  await act(async () => editor.input('New name'));
  await act(async () => { editor.dispatchEvent(new WorkbenchEvent('keydown', 'Enter')); });
  expect(rename).toHaveBeenCalledExactlyOnceWith('flow', 'pre', 'New name');
  expect(disclosure().getAttribute('aria-expanded')).toBe('false');
  expect(update).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it('allows inspection while running and respects locked arguments and legacy reorder restrictions', async () => {
  await act(async () => root.render(createElement(Card, { disabled: true })));
  await activate('Enter');
  expect(tabStops()).toEqual([disclosure()]);
  expect(removeButton()).toBeUndefined();
  await act(async () => {
    useAppStore.setState({ lockedSecrets: [{
      scope: { kind: 'preAction', container: 'instances', instanceId: 'flow', actionKey: 'pre', legacyWithoutId: true, index: 0 },
      field: 'args', reason: 'keyMissing',
    }] });
    root.render(createElement(Card));
  });
  expect(elements('button')[0].matches(':disabled')).toBe(true);
  const [program, args] = panel().elements('input');
  expect(program.matches(':disabled')).toBe(false);
  expect(args.matches(':disabled')).toBe(true);
  expect(tabStops().includes(args)).toBe(false);
  expect(update).not.toHaveBeenCalled();
});
