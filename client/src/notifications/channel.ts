import { webhookIssue, type WebhookFields } from './webhook';

type ChannelFields =
  | { type: 'telegram'; botToken: string; chatId: string; messageThreadId: string }
  | { type: 'bark'; deviceKey: string; group: string; level: string }
  | { type: 'qqBot'; appId: string; appSecret: string; userOpenid: string }
  | { type: 'serverChanMax'; sendKey: string }
  | (WebhookFields & { type: 'customWebhook' });

const BARK_LEVELS = new Set(['', 'active', 'timeSensitive', 'passive', 'critical']);
const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

// Local editor feedback only. The host decides automatic eligibility.
export function inspectChannel(config: ChannelFields) {
  if (config.type === 'bark') {
    const key = config.deviceKey.trim();
    const group = config.group.trim();
    const level = config.level;
    if (group && (/[\x00-\x1f\x7f]/.test(group) || Array.from(group).length > 64 || utf8Bytes(group) > 192)) {
      return { issue: 'badBarkGroup' } as const;
    }
    if (!BARK_LEVELS.has(level)) return { issue: 'badBarkLevel' } as const;
    if (!key) return { issue: 'missing' } as const;
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(key) || key.toLowerCase() === 'push') {
      return { issue: 'badBarkDeviceKey' } as const;
    }
    return { summary: undefined };
  }
  if (config.type === 'telegram') {
    const token = config.botToken.trim();
    const chat = config.chatId.trim();
    const topic = config.messageThreadId.trim();
    if (!token || !chat) return { issue: 'missing' } as const;
    if (!/^[1-9]\d{0,19}:[A-Za-z0-9_-]{20,128}$/.test(token)) return { issue: 'badTelegramToken' } as const;
    if (!/^-?[1-9]\d*$/.test(chat) || Math.abs(Number(chat)) >= 2 ** 52) return { issue: 'badTelegramChat' } as const;
    if (topic && (!/^[1-9]\d*$/.test(topic) || Number(topic) > 2147483647)) return { issue: 'badTelegramTopic' } as const;
    return { summary: undefined };
  }
  if (config.type === 'serverChanMax') {
    const key = config.sendKey.trim();
    if (!key) return { issue: 'missing' } as const;
    if (!/^scx-\d{1,20}-[A-Za-z0-9]{24}$/.test(key)) return { issue: 'badSendKey' } as const;
    // Neither the numeric UID nor a suffix of the key belongs in the summary.
    return { summary: undefined };
  }
  if (config.type === 'qqBot') {
    if (!config.appId.trim() || !config.appSecret.trim() || !config.userOpenid.trim()) {
      return { issue: 'missing' } as const;
    }
    return { summary: `AppID ${config.appId} · OpenID …${config.userOpenid.slice(-6)}` };
  }
  if (!config.url.trim()) return { issue: 'missing' } as const;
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
