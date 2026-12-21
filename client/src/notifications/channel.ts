import { webhookIssue, type WebhookFields } from './webhook';

// Local completeness only. No transport checks or saved message templates are needed.
type Destination =
  | { type: 'qqBot'; appId: string; appSecret: string; userOpenid: string }
  | { type: 'serverChanMax'; sendKey: string }
  | { type: 'customWebhook'; url: string };

export function isChannelConfigured(config: Destination): boolean {
  if (config.type === 'serverChanMax') return /^scx-\d{1,20}-[A-Za-z0-9]{24}$/.test(config.sendKey.trim());
  return config.type === 'qqBot'
    ? Boolean(config.appId.trim() && config.appSecret.trim() && config.userOpenid.trim())
    : Boolean(config.url.trim());
}

type ChannelFields =
  | Extract<Destination, { type: 'qqBot' | 'serverChanMax' }>
  | (WebhookFields & { type: 'customWebhook' });

export function inspectChannel(config: ChannelFields) {
  if (!isChannelConfigured(config)) {
    if (config.type === 'serverChanMax' && config.sendKey.trim()) return { issue: 'badSendKey' } as const;
    return { issue: 'missing' } as const;
  }
  // Neither the numeric UID nor a suffix of the key belongs in the summary.
  if (config.type === 'serverChanMax') return { summary: undefined };
  if (config.type === 'qqBot') {
    return { summary: `AppID ${config.appId} · OpenID …${config.userOpenid.slice(-6)}` };
  }
  const issue = webhookIssue(config);
  if (issue) return { issue };
  return { summary: new URL(config.url.trim()).origin };
}

export function duplicateChannelIds(configs: readonly { id: string }[]) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { id } of configs) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return duplicates;
}

/** Channels eligible for user initiated reminders and other direct notifications. */
export function getConfiguredExternalNotificationConfigs<T extends ChannelFields & { id: string; enabled?: boolean }>(
  settings: { delivery: { enable: boolean }; configs: readonly T[] },
): T[] {
  if (!settings.delivery.enable) return [];
  const duplicates = duplicateChannelIds(settings.configs);
  return settings.configs.filter(config => !duplicates.has(config.id) && config.enabled !== false && !inspectChannel(config).issue);
}
