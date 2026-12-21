import { webhookIssue, type WebhookFields } from './webhook';

// Local completeness only. No transport checks or saved message templates are needed.
type Destination =
  | { type: 'qqBot'; appId: string; appSecret: string; userOpenid: string }
  | { type: 'serverChanMax'; sendKey: string }
  | { type: 'customWebhook'; url: string };

const SERVERCHAN_MAX_SEND_KEY = /^scx-(\d{1,20})-([A-Za-z0-9]{24})$/;

/** Parse the numeric UID from a Server酱 Max SendKey; invalid values return null. */
export function serverChanMaxUid(sendKey: string): string | null {
  return SERVERCHAN_MAX_SEND_KEY.exec(sendKey.trim())?.[1] ?? null;
}

export function isValidServerChanMaxSendKey(sendKey: string): boolean {
  return serverChanMaxUid(sendKey) !== null;
}

export function isChannelConfigured(config: Destination): boolean {
  if (config.type === 'serverChanMax') return isValidServerChanMaxSendKey(config.sendKey);
  return config.type === 'qqBot'
    ? Boolean(config.appId.trim() && config.appSecret.trim() && config.userOpenid.trim())
    : Boolean(config.url.trim());
}

type ChannelFields =
  | Extract<Destination, { type: 'qqBot' | 'serverChanMax' }>
  | (WebhookFields & { type: 'customWebhook' });

export function inspectChannel(config: ChannelFields) {
  if (config.type === 'serverChanMax') {
    const sendKey = config.sendKey.trim();
    if (!sendKey) return { issue: 'missing' } as const;
    const uid = serverChanMaxUid(sendKey);
    if (!uid) return { issue: 'badSendKey' } as const;
    return { summary: `UID ${uid} · SendKey …${sendKey.slice(-4)}` };
  }
  if (!isChannelConfigured(config)) return { issue: 'missing' } as const;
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
