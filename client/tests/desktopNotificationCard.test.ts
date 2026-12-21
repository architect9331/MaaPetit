import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { makeWorkbenchDom } from './stubs/workbenchDom';
import i18n from '@/i18n';

it.each([false, true])('keeps permission, test and delete actions inside the desktop editor (expanded=%s)', async expanded => {
  const { DesktopNotificationCard } = await import('@/components/settings/notification/DesktopNotificationCard');
  const html = renderToStaticMarkup(createElement(DesktopNotificationCard, {
    expanded, onToggle: () => {}, enabled: false, capability: 'ready', busy: false, update: async () => {},
  }));
  expect(html).toContain(`aria-checked="false" aria-label="${i18n.t('notification.desktop.name')} · ${i18n.t('notification.channelAutomatic')}"`);
  expect(html).toContain(`aria-expanded="${expanded}"`);
  expect(html).toContain(i18n.t(expanded ? 'notification.collapse' : 'notification.edit'));
  expect(html).toContain(i18n.t('notification.desktop.ready'));
  expect(html).toContain(i18n.t('notification.desktop.summary'));
  expect(html.includes(i18n.t('common.delete'))).toBe(expanded);
  for (const key of ['check', 'test', 'hint'] as const) {
    expect(html.includes(i18n.t(`notification.desktop.${key}`))).toBe(expanded);
  }
});

it('blocks deletion while a desktop operation is pending', async () => {
  const { DesktopNotificationCard } = await import('@/components/settings/notification/DesktopNotificationCard');
  const html = renderToStaticMarkup(createElement(DesktopNotificationCard, {
    expanded: true, onToggle: () => {}, enabled: true, capability: 'ready', busy: true, update: async () => {},
  }));
  expect(html).toContain(`disabled="">${i18n.t('common.delete')}</button>`);
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

let root: import('react-dom/client').Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.mocked(invoke).mockReset();
  vi.unstubAllGlobals();
});

async function openEditor() {
  const { useDesktopNotification } = await import('@/components/settings/notification/useDesktopNotification');
  const { document } = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', document.defaultView);
  const { createRoot } = await import('react-dom/client');
  function Harness() {
    const local = useDesktopNotification(true);
    return local.visible ? local.panel : createElement('button', { onClick: local.add }, 'Add');
  }
  vi.mocked(invoke).mockResolvedValueOnce([false, 'ready', null]);
  root = createRoot(document.body.appendChild(document.createElement('div')) as unknown as HTMLElement);
  await act(async () => root!.render(createElement(Harness)));
  const click = (text: string) => act(async () => {
    document.body.elements('button').find(button => button.textContent === text)!.click();
  });
  await click('Add');
  const toggle = document.body.elements('button').find(button => button.getAttribute('role') === 'switch')!;
  return { body: document.body, click, toggle };
}

it.each(['denied', 'unavailable', 'unregistered'] as const)(
  'shows %s without a save error when the host declines enabling notifications', async status => {
    const { body, toggle } = await openEditor();
    vi.mocked(invoke).mockResolvedValueOnce([false, status, null]);
    await act(async () => toggle.click());
    expect(invoke).toHaveBeenLastCalledWith('desktop_notification', expect.objectContaining({ enabled: true }));
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(body.textContent).toContain(i18n.t(`notification.desktop.${status}`));
    expect(body.textContent).not.toContain(i18n.t('notification.desktop.saveFailed'));
  },
);

it.each(['write error', 'still enabled'])('keeps the card after removal fails (%s) until confirmed off', async reason => {
  const { body, click } = await openEditor();
  const remove = i18n.t('common.delete');
  if (reason === 'write error') vi.mocked(invoke).mockRejectedValueOnce(new Error('Save failed'));
  else vi.mocked(invoke).mockResolvedValueOnce([true, 'ready', null]);
  await click(remove);
  expect(invoke).toHaveBeenLastCalledWith('desktop_notification', expect.objectContaining({ enabled: false }));
  expect(body.textContent).toContain(i18n.t('notification.desktop.saveFailed'));
  vi.mocked(invoke).mockResolvedValueOnce([false, 'denied', null]);
  await click(i18n.t('notification.desktop.check'));
  expect(body.textContent).toContain(i18n.t('notification.desktop.saveFailed'));
  vi.mocked(invoke).mockResolvedValueOnce([false, 'denied', null]);
  await click(remove);
  expect(body.textContent).toBe('Add');
  await click('Add');
  expect(body.textContent).not.toContain(i18n.t('notification.desktop.saveFailed'));
});

it('reports a failed enable write and clears it when the host confirms the retry', async () => {
  const { body, toggle } = await openEditor();
  vi.mocked(invoke).mockRejectedValueOnce(new Error('Save failed'));
  await act(async () => toggle.click());
  expect(body.textContent).toContain(i18n.t('notification.desktop.saveFailed'));
  vi.mocked(invoke).mockResolvedValueOnce([true, 'pending', null]);
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(body.textContent).toContain(i18n.t('notification.desktop.pending'));
  expect(body.textContent).not.toContain(i18n.t('notification.desktop.saveFailed'));
});

it('keeps an initially enabled collapsed card visible after turning off automatic delivery', async () => {
  const { useDesktopNotification } = await import('@/components/settings/notification/useDesktopNotification');
  const { document } = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', document.defaultView);
  const { createRoot } = await import('react-dom/client');
  function Harness() {
    const local = useDesktopNotification(true);
    return local.visible ? local.panel : createElement('button', { onClick: local.add }, 'Add');
  }
  vi.mocked(invoke).mockResolvedValueOnce([true, 'ready', null]);
  root = createRoot(document.body.appendChild(document.createElement('div')) as unknown as HTMLElement);
  await act(async () => root!.render(createElement(Harness)));
  const toggle = document.body.elements('button').find(button => button.getAttribute('role') === 'switch')!;
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  vi.mocked(invoke).mockResolvedValueOnce([false, 'ready', null]);
  await act(async () => toggle.click());
  expect(document.body.textContent).toContain(i18n.t('notification.desktop.name'));
  expect(document.body.textContent).not.toBe('Add');
  const nextToggle = document.body.elements('button').find(button => button.getAttribute('role') === 'switch')!;
  expect(nextToggle.getAttribute('aria-checked')).toBe('false');
});

it('shows one unknown receipt without a save error when desktop test IPC fails', async () => {
  const { body, click } = await openEditor();
  vi.mocked(invoke).mockRejectedValueOnce(new Error('private IPC details'));
  await click(i18n.t('notification.desktop.test'));
  expect(vi.mocked(invoke).mock.calls.filter(([, args]) => (args as { test?: boolean })?.test)).toHaveLength(1);
  expect(body.textContent.split(i18n.t('notification.deliveryStatus.unknown'))).toHaveLength(2);
  expect(body.textContent).not.toContain('private IPC details');
  expect(body.textContent).not.toContain(i18n.t('notification.desktop.saveFailed'));
});
