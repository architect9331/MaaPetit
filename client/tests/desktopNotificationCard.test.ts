import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import i18n from '@/i18n';

it.each([false, true])('keeps permission and test actions inside the desktop editor (expanded=%s)', async expanded => {
  const { DesktopNotificationCard } = await import('@/components/settings/notification/DesktopNotificationCard');
  const html = renderToStaticMarkup(createElement(DesktopNotificationCard, {
    expanded, onToggle: () => {}, enabled: false, capability: 'ready', busy: false, update: async () => {},
  }));
  expect(html).toContain(`aria-checked="false" aria-label="${i18n.t('notification.desktop.name')} · ${i18n.t('notification.channelAutomatic')}"`);
  expect(html).toContain(`aria-expanded="${expanded}"`);
  expect(html).toContain(i18n.t(expanded ? 'notification.collapse' : 'notification.edit'));
  expect(html).toContain(i18n.t('notification.desktop.ready'));
  expect(html).toContain(i18n.t('notification.desktop.summary'));
  for (const key of ['check', 'test', 'hint'] as const) {
    expect(html.includes(i18n.t(`notification.desktop.${key}`))).toBe(expanded);
  }
});
