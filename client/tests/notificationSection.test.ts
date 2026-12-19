import i18n, { detectSystemLanguage } from '@/i18n';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { inspectChannel } from '@/notifications/channel';
import { reportMarkdownPreview, reportPreview, catchPreviewLanguage } from '@/notifications/reportPreview';
import { NotificationSection } from '@/components/settings/NotificationSection';
import { NotificationHistory } from '@/components/settings/notification/DeliveryReceipt';
import { defaultExternalNotificationSettings } from '@/types/config';

const settings = vi.hoisted(() => ({
  desktop: true,
  body: '{}',
  tasks: false,
  webhook: false,
  locked: false,
  special: undefined as boolean | undefined,
  markdown: false,
  detailLevel: 'detailed' as 'detailed' | 'compact',
}));

function patrol(id: string, minutes: string) {
  return {
    taskName: 'fishing_coastal', id,
    optionValues: {
      CoastalFishing_IntervalNotify: { type: 'switch', value: true },
      CoastalFishing_IntervalMinutes: { type: 'input', values: { minutes } },
    },
  };
}

vi.mock('@/utils/paths', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/utils/paths')>(),
  isTauri: () => settings.desktop,
}));


vi.mock('@/stores/appStore', async () => {
  const { defaultExternalNotificationSettings } = await import('@/types/config');
  return {
    useAppStore: (select: (state: unknown) => unknown) => select({
      activeInstanceId: 'current',
      instances: settings.tasks ? [
        { id: 'other', selectedTasks: [patrol('other', '90')] },
        { id: 'current', selectedTasks: [
          patrol('first', '30'), patrol('second', '60'), patrol('invalid', '0'),
          { taskName: 'fishing_inland_lake', id: 'pond', optionValues: {} },
        ] },
      ] : [],
      lockedSecrets: settings.locked ? [{
        field: 'headers', reason: 'keyMissing',
        scope: { kind: 'externalNotification', channelId: 'second', index: 1 },
      }] : [],
      notificationDeliveryHistory: {
        generation: 0, pendingTests: new Map(), channels: {},
        latest: settings.webhook ? { at: 0, source: 'test', results: [] } : null,
      },
      externalNotification: {
        configs: settings.markdown ? [
          { id: 'sample', type: 'qqBot', appId: '', appSecret: '', userOpenid: '', format: 'markdown' },
        ] : settings.webhook ? ['first', 'second'].map((id) => ({
          id, type: 'customWebhook', enabled: id === 'second',
          url: settings.desktop ? `https://user:private@example.org/private/${id}?token=private` : '', headers: '', body: settings.body,
        })) : [],
        delivery: { ...defaultExternalNotificationSettings.delivery, enable: !settings.desktop, sendOnRadiantCatch: settings.special, detailLevel: settings.detailLevel },
      },
    }),
  };
});

vi.mock('@/components/settings/notification/useNotificationHistory', () => ({
  useNotificationHistory: () => ({ status: 'legacy' }),
}));

function fishingToggle(markup: string): string | undefined {
  const label = i18n.t('notificationReport.includeFishingStats').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return markup.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0];
}

it('keeps a paused channel testable above the results and report without exposing its URL', () => {
  settings.webhook = true;
  try {
    const markup = renderToStaticMarkup(createElement(NotificationSection));
    expect(markup).toContain('https://example.org');
    expect(markup).not.toContain('private');
    const webhook = i18n.t('notification.channelCustomWebhook');
    const automatic = i18n.t('notification.channelAutomatic');
    expect(markup).toContain(`aria-checked="false" aria-label="${webhook} #1 · ${automatic}"`);
    expect(markup).toContain(`aria-checked="true" aria-label="${webhook} #2 · ${automatic}"`);
    expect(markup).toContain(`>${i18n.t('notification.channelCustomWebhook')} #1</span>`);
    expect(markup).toContain(`>${i18n.t('notification.channelCustomWebhook')} #2</span>`);
    const ordered = [
      'notification.channelAutomatic',
      'notification.sendTest',
      'notification.lastSend',
      'notificationReport.detailLevel',
      'notificationReport.includeFishingStats',
      'notificationReport.previewTitle',
    ].map((key) => i18n.t(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    expect(markup).toMatch(new RegExp(ordered.join('.*'), 's'));
  } finally {
    settings.webhook = false;
  }
});

function activeDetailLabel(markup: string): string | undefined {
  for (const key of ['notificationReport.detailCompact', 'notificationReport.detailDetailed'] as const) {
    const label = i18n.t(key);
    if (new RegExp(`aria-pressed="true"[^>]*>${label}</button>`).test(markup)) return label;
  }
  return undefined;
}

it('keeps fishing statistics enabled in both detail modes', () => {
  expect(defaultExternalNotificationSettings.delivery.includeFishingStats).toBe(true);

  settings.detailLevel = 'compact';
  const compact = renderToStaticMarkup(createElement(NotificationSection));
  const compactToggle = fishingToggle(compact);
  expect(compactToggle).toBeDefined();
  expect(compactToggle).toContain('aria-checked="true"');
  expect(compactToggle).not.toContain('disabled=""');
  expect(activeDetailLabel(compact)).toBe(i18n.t('notificationReport.detailCompact'));
  expect(compact).toContain(reportPreview(undefined, 'compact', true, 'failure').content);
  expect(compact).not.toContain('Rainbow Trout');
  expect(compact).not.toContain('<select');
  expect(compact).not.toContain('type="checkbox"');

  settings.detailLevel = 'detailed';
  const detailed = renderToStaticMarkup(createElement(NotificationSection));
  const detailedSample = reportPreview(undefined, 'detailed', true, 'failure');
  expect(detailed).toContain(detailedSample.title);
  expect(detailed).toContain(detailedSample.content.split('\n').find((line) => line.includes('Rainbow Trout')));
  expect(detailed).toContain(i18n.t('aggregator.priceSubscriptions.title'));
  const detailedToggle = fishingToggle(detailed);
  expect(detailedToggle).toBeDefined();
  expect(detailedToggle).toContain('aria-checked="true"');
  expect(detailedToggle).not.toContain('disabled=""');
  expect(activeDetailLabel(detailed)).toBe(i18n.t('notificationReport.detailDetailed'));
});

it('marks the chosen QQ format and shows its experimental preview', () => {
  settings.markdown = true;
  try {
    const markup = renderToStaticMarkup(createElement(NotificationSection));
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Markdown [(]β[)]/);
    expect(markup).toContain(i18n.t('notification.qqExperiment'));
    expect(markup).toContain('QQ Markdown');
    expect(markup).toContain('Webhook JSON');
    expect(markup.match(/<pre /g)).toHaveLength(2);
  } finally {
    settings.markdown = false;
  }
});

it('exposes the offline lab only in explicit validation builds', () => {
  try {
    for (const flag of [undefined, '0', '1']) {
      vi.stubEnv('VITE_CLAWBOT_LAB', flag);
      const markup = renderToStaticMarkup(createElement(NotificationSection));
      expect(markup.includes(i18n.t('notification.addChannel', { name: i18n.t('notification.wxName') }))).toBe(flag !== '1');
      expect(markup.includes(i18n.t('chrome.clawbot.offlineTrigger'))).toBe(flag === '1');
      expect(markup).not.toContain(i18n.t('chrome.clawbot.testSend'));
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([undefined, true, false])('shows the legacy special catch preference %s independently of the master switch', value => {
  settings.special = value;
  try {
    const markup = renderToStaticMarkup(createElement(NotificationSection));
    const special = i18n.t('notification.special').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const toggle = markup.match(new RegExp(`<button[^>]*aria-label="${special}"[^>]*>`))?.[0];
    expect(toggle).toContain(`aria-checked="${value !== false}"`);
    expect(toggle).not.toContain('disabled');
    expect(markup).toContain(i18n.t('notification.noTasks'));
    expect(markup).toContain(i18n.t('notification.addWarning'));
    expect(markup).toContain(i18n.t('notification.compatibility'));
  } finally {
    settings.special = undefined;
  }
});

it('hides all fields and disables testing when only the headers are locked', () => {
  settings.webhook = settings.locked = true;
  try {
    const markup = renderToStaticMarkup(createElement(NotificationSection));
    const [first, locked] = markup.match(/<article.*?<\/article>/gs)!;
    expect(first).toContain('https://example.org');
    expect(locked).toContain(i18n.t('notification.lockedChannelSummary'));
    expect(locked).not.toMatch(/example.org|private|<input|<textarea/);
    expect(locked.match(/<button[^>]+>/g)?.every(button => button.includes('disabled'))).toBe(true);
    expect(markup).not.toContain(i18n.t('notification.addWarning'));
  } finally {
    settings.webhook = settings.locked = false;
  }
});

it('lists each interval in the current profile, including disabled and invalid values', () => {
  settings.tasks = true;
  try {
    const markup = renderToStaticMarkup(createElement(NotificationSection));
    const every = (minutes: number) => i18n.t('notification.every', { minutes });
    const coastal = i18n.t('notification.coastal');
    const lake = i18n.t('notification.inland_lake');
    expect(markup).toMatch(new RegExp(
      `${coastal} #1.*${every(30)}.*${coastal} #2.*${every(60)}.*${coastal} #3.*${i18n.t('notification.invalid')}.*${lake} #1.*${i18n.t('notification.off')}`,
      's',
    ));
    expect(markup).not.toContain(every(90));
  } finally {
    settings.tasks = false;
  }
});

it('does not infer missing credentials or expose desktop-only links on the web', () => {
  settings.desktop = false;
  settings.webhook = true;
  try {
    const markup = renderToStaticMarkup(createElement(NotificationSection));
    expect(markup).toContain(i18n.t('notification.channelsTitle', { count: 2 }));
    expect(markup).toContain(i18n.t('notification.desktopStatus'));
    expect(markup).toContain(i18n.t('notification.channelAutomatic'));
    for (const key of ['missing', 'noTargets', 'receivers', 'manage', 'sendTest', 'setup'] as const) {
      expect(markup).not.toContain(i18n.t(`notification.${key}`));
    }
  } finally {
    settings.desktop = true;
    settings.webhook = false;
  }
});

it('matches the host language fallback and omits disabled statistics', () => {
  const japanese = reportPreview('ja-JP', 'detailed', false);
  expect(japanese).toEqual({
    title: i18n.t('notificationReport.previewSampleFailureTitle', { lng: 'ja-JP' }),
    content: [
      'notificationReport.previewSampleFailureTime',
      'notificationReport.previewSampleConfirmed',
      'notificationReport.previewSampleSucceededJobs',
      'notificationReport.previewSampleFailedDetail',
      'notificationReport.previewSampleCheckHistory',
      'notificationReport.reportSignOff',
    ].map((key) => i18n.t(key, { lng: 'ja-JP' })).join('\n'),
  });
  expect(japanese.content).not.toMatch(/Failed jobs|金鳟|虹鳟/);

  const vietnamese = reportPreview('vi-VN', 'detailed', true, 'failure');
  expect(vietnamese.title).toBe('12-16 · Lịch trình · Tác vụ thất bại');
  expect(vietnamese.content).toContain('Cá Hồi Vân');
  expect(vietnamese.content).toContain('Cá Hồi Đỏ');
  expect(vietnamese.content).toContain('Thân ái, MaaPetit');
  expect(vietnamese.content).not.toMatch(/金鳟|红鲑|虹鳟|Failed jobs|Coastal/);

  expect(reportPreview('zh-CN', 'compact', false).content).toBe(
    '09:00 至 09:35（约 35 分钟）\n成功 1/2\n失败任务 #2\nMaaPetit敬上',
  );
  expect(reportPreview('en-US', 'compact', false).content).toBe(
    '09:00 to 09:35 (about 35 min)\nSucceeded 1/2\nFailed jobs #2\nMaaPetit',
  );
  expect(reportPreview('system', 'compact', false)).toEqual(
    reportPreview(detectSystemLanguage(), 'compact', false),
  );
});

const hook = { type: 'customWebhook' as const, url: 'https://example.org/private', headers: '', body: '{"text":"{title} {content} {time}"}' };
it.each([
  [{ url: 'file:///private' }, 'badUrl'],
  [{ url: 'https://' }, 'badUrl'],
  [{ url: 'https:example.org' }, 'badUrl'],
  [{ headers: 'broken' }, 'badHeaders'],
  [{ headers: 'X-Test: one\nx-test: two' }, 'badHeaders'],
  [{ headers: 'bad key: data' }, 'badHeaders'],
  [{ headers: 'X: a\u0000b' }, 'badHeaders'],
  [{ headers: 'X: 中文' }, 'badHeaders'],
  [{ body: '' }, 'badBody'],
  [{ body: '{"text":{content}}' }, 'badBody'],
  [{ body: '[{"{title}":1}]' }, 'badBody'],
] as const)('rejects an invalid webhook field without echoing it (%j)', (fields, issue) => {
  expect(inspectChannel({ ...hook, ...fields })).toEqual({ issue });
});

it('accepts nested templates, CRLF and colons in header values', () => {
  expect(inspectChannel({ ...hook, headers: 'X-Test: a:b\r\nAccept: application/json' }))
    .toEqual({ summary: 'https://example.org' });
});

it('keeps invalid templates folded and out of manual and automatic delivery', () => {
  settings.webhook = true;
  settings.body = 'private-template';
  try {
    const html = renderToStaticMarkup(createElement(NotificationSection));
    expect(html).toContain(i18n.t('notification.badBody'));
    expect(html).not.toContain('private');
    expect(html).not.toContain(i18n.t('notification.sendTest'));
    expect(html).not.toMatch(new RegExp(`mp-pill[^>]*>${i18n.t('notification.active').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  } finally {
    settings.webhook = false;
    settings.body = '{}';
  }
});

it.each(['system', 'zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'vi-VN'])(
  'uses the host catch language for %s', language => {
    expect(catchPreviewLanguage(language)).toBe(language === 'system' ? detectSystemLanguage() : language);
  },
);

it('formats QQ Markdown previews with escaped titles and bodies', () => {
  expect(reportMarkdownPreview({ title: '[Report] *today*', content: 'Job #1\nMaaPetit' }))
    .toBe('**\\[Report\\] \\*today\\***\n\nJob \\#1\nMaaPetit');
  for (const event of ['progress', 'failure'] as const) {
    const example = reportPreview('zh-CN', 'detailed', true, event);
    expect(reportMarkdownPreview(example)).toMatch(/\nMaaPetit敬上$/);
  }
});

it('renders the current history, including empty, pending and omitted states', () => {
  const empty = renderToStaticMarkup(createElement(NotificationHistory, { snapshot: { automatic: [], tests: [] } }));
  expect(empty).toContain(i18n.t('notification.historyEmpty'));
  const entry = { requestId: 'auto', source: 'completed' as const, runId: null, startedAt: 1,
    finishedAt: null, channels: [
      { type: 'customWebhook' as const, id: 'abcdefgh' },
      { type: 'qqBot' as const, id: 'qqsample' },
      { type: 'clawbotLive' as const, id: 'wxsample' },
      { type: 'other' as const, id: 'fallback' },
    ], omittedChannels: 3 };
  const html = renderToStaticMarkup(createElement(NotificationHistory, { snapshot: {
    automatic: [entry], tests: [{ ...entry, requestId: 'test', source: 'test' }],
  } }));
  expect(html).toContain(i18n.t('notification.historyAutomatic'));
  expect(html).toContain(i18n.t('notification.lastSendTest'));
  expect(html).toContain(i18n.t('notification.historyPending'));
  expect(html).toContain(i18n.t('notification.historyOmittedChannels', { count: 3 }));
  expect(html).toContain(`${i18n.t('notification.channelCustomWebhook')} abcdefgh`);
  expect(html).toContain(`${i18n.t('notification.channelQqBot')} qqsample`);
  expect(html).toContain(`${i18n.t('notification.channelWeixin')} wxsample`);
  expect(html).toContain(`${i18n.t('notification.historyOtherChannel')} fallback`);
});
