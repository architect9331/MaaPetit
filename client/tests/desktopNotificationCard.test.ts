import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import i18n from '@/i18n';

it('keeps desktop controls visible and details closed by default', async () => {
  const { DesktopNotificationCard } = await import('@/components/settings/notification/DesktopNotificationCard');
  const html = renderToStaticMarkup(createElement(DesktopNotificationCard, {
    enabled: false, capability: 'ready', busy: false, update: async () => {},
  }));
  expect(html).toContain(`aria-checked="false" aria-label="${i18n.t('notification.desktop.name')} · ${i18n.t('notification.channelAutomatic')}"`);
  expect(html).toContain(i18n.t('notification.desktop.test'));
  expect(html).toContain(i18n.t('notification.desktop.summary'));
  expect(html).toContain(i18n.t('notification.desktop.hint'));
  expect(html).not.toMatch(/<details[^>]* open/);
});
