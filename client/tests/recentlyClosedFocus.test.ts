import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RecentlyClosedPanel } from '@/features/tasks/RecentlyClosedPanel';
import i18n from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { makeWorkbenchDom, WorkbenchEvent, type WorkbenchElement } from './stubs/workbenchDom';

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;
const reopen = vi.fn();
const remove = vi.fn();
const onClose = vi.fn();
const flows = [
  { id: 'a', name: 'Morning', closedAt: 2000, tasks: [] },
  { id: 'b', name: 'Evening', closedAt: 1000, tasks: [] },
];

beforeEach(async () => {
  vi.clearAllMocks();
  dom = makeWorkbenchDom();
  const { document } = dom;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', document.defaultView);
  useAppStore.setState({ recentlyClosed: flows, reopenRecentlyClosed: reopen, removeFromRecentlyClosed: remove });
  const { createRoot } = await import('react-dom/client');
  root = createRoot(document.body.appendChild(document.createElement('div')) as unknown as HTMLElement);
});

afterEach(async () => {
  await act(async () => root.unmount());
  useAppStore.setState(useAppStore.getInitialState(), true);
  vi.unstubAllGlobals();
});

async function renderRows(mobile = false) {
  Object.assign(window, {
    matchMedia: () => ({ matches: mobile, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  });
  await act(async () => root.render(createElement(RecentlyClosedPanel, { onClose, anchorRef: { current: null } })));
  const rows = dom.document.body.elements('div').filter(el => el.className.split(' ').includes('group'));
  expect(rows).toHaveLength(useAppStore.getState().recentlyClosed.length);
  return rows.map(row => Object.assign(row, { scrollIntoView: vi.fn() }));
}

// Workbench DOM has no native focus events, input modality or default key actions.
function focus(button: WorkbenchElement, keyboard: boolean) {
  const matches = vi.spyOn(button, 'matches').mockImplementation(selector => selector === ':focus-visible' && keyboard);
  button.focus();
  button.dispatchEvent(new WorkbenchEvent('focusin'));
  matches.mockRestore();
}

it('shows both desktop actions on row focus, hover and devices without hover', async () => {
  for (const row of await renderRows()) {
    const [restore, discard] = row.elements('button');
    expect(discard.parentNode).toBe(restore.parentNode);
    const actions = restore.parentNode as WorkbenchElement;
    expect(actions.className.split(' ')).toEqual(expect.arrayContaining([
      'opacity-0', 'group-hover:opacity-100', '[@media(any-hover:none)]:opacity-100',
      'group-focus-within:opacity-100', 'group-focus-within:transition-none',
    ]));
  }
});

it.each(['zh-CN', 'en-US'])('identifies actions by label and flow name in %s', async language => {
  const previous = i18n.language;
  await i18n.changeLanguage(language);
  try {
    const rows = await renderRows();
    const buttons = rows.flatMap(row => row.elements('button'));
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(flows.flatMap(flow => [
      `${i18n.t('recentlyClosed.reopen')} · ${flow.name}`,
      `${i18n.t('recentlyClosed.remove')} · ${flow.name}`,
    ]));
  } finally {
    await act(async () => { await i18n.changeLanguage(previous); });
  }
});

it.each([
  { names: ['Daily', 'Daily'] },
  { names: ['Daily Run', 'Daily  Run'] },
  { names: ['Daily', 'Daily', 'Daily (1/3)'] },
])('distinguishes actions for colliding flow labels $names', async ({ names }) => {
  const recentlyClosed = names.map((name, index) => ({ ...flows[0], id: String(index), name }));
  useAppStore.setState({ recentlyClosed });
  const rows = await renderRows();
  // Accessible names collapse runs of whitespace, unlike raw aria-label attributes.
  const labels = rows.flatMap(row => row.elements('button').map(button =>
    button.getAttribute('aria-label')!.replace(/\s+/g, ' ').trim(),
  ));
  expect(new Set(labels).size).toBe(names.length * 2);
  for (const label of labels) expect(label).toContain('Daily');
});

it('removes only the targeted duplicate and updates the remaining action labels', async () => {
  useAppStore.setState({
    recentlyClosed: flows.map(flow => ({ ...flow, name: 'Daily' })),
    removeFromRecentlyClosed: useAppStore.getInitialState().removeFromRecentlyClosed,
  });
  const [first, second] = await renderRows();
  const discard = second.elements('button')[1];
  expect(discard.getAttribute('aria-label')).toBe(`${i18n.t('recentlyClosed.remove')} · Daily (2/2)`);
  focus(discard, true);
  await act(async () => discard.click());
  expect(useAppStore.getState().recentlyClosed.map(flow => flow.id)).toEqual(['a']);
  expect(second.isConnected).toBe(false);
  expect(first.elements('button').map(button => button.getAttribute('aria-label'))).toEqual([
    `${i18n.t('recentlyClosed.reopen')} · Daily`,
    `${i18n.t('recentlyClosed.remove')} · Daily`,
  ]);
  expect(reopen).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it('brings the focused row into view on Tab and Shift+Tab without taking over navigation', async () => {
  const rows = await renderRows();
  const stops = dom.document.body.elements('button').filter(el => el.tabIndex >= 0 && !el.matches(':disabled'));
  const buttons = rows.flatMap(row => row.elements('button'));
  const close = stops.find(button => button.getAttribute('aria-label') === i18n.t('common.close'))!;
  close.focus();

  function tab(shiftKey: boolean, expected: WorkbenchElement) {
    const current = dom.document.activeElement;
    const event = Object.assign(new WorkbenchEvent('keydown', 'Tab'), { shiftKey });
    expect(current.dispatchEvent(event)).toBe(true);
    const next = stops[stops.indexOf(current) + (shiftKey ? -1 : 1)];
    expect(next).toBe(expected);
    const row = rows.find(row => row.contains(next))!;
    row.scrollIntoView.mockClear();
    focus(next, true);
    expect(row.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'nearest' }));
  }
  for (const button of buttons) tab(false, button);
  for (const button of buttons.slice(0, -1).reverse()) tab(true, button);
  expect(reopen).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it.each(['reopen', 'remove'])('Enter triggers only %s on the second row', async action => {
  const rows = await renderRows();
  const [restore, discard] = rows[1].elements('button');
  const target = action === 'reopen' ? restore : discard;
  expect(target.getAttribute('type')).toBe('button');
  focus(target, true);
  await act(async () => {
    expect(target.dispatchEvent(new WorkbenchEvent('keydown', 'Enter'))).toBe(true);
    target.click();
  });
  if (action === 'reopen') {
    expect(reopen).toHaveBeenCalledExactlyOnceWith('b');
    expect(remove).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  } else {
    expect(remove).toHaveBeenCalledExactlyOnceWith('b');
    expect(reopen).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  }
});

it.each([false, true])('keeps row clicks separate from pointer removal (mobile=%s)', async mobile => {
  const [first, second] = await renderRows(mobile);
  const discard = second.elements('button')[1];
  if (mobile) {
    const actions = discard.parentNode as WorkbenchElement;
    expect(actions.className.split(' ')).toContain('opacity-100');
    expect(actions.className).not.toContain('opacity-0');
  }
  focus(discard, false);
  expect(second.scrollIntoView).not.toHaveBeenCalled();
  await act(async () => discard.click());
  expect(remove).toHaveBeenCalledExactlyOnceWith('b');
  expect(reopen).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => first.click());
  expect(reopen).toHaveBeenCalledExactlyOnceWith('a');
  expect(onClose).toHaveBeenCalledOnce();
});
