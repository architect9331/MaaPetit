import { webhookIssue, type WebhookFields } from './webhook';

type ChannelFields =
  | { type: 'qqBot'; appId: string; appSecret: string; userOpenid: string }
  | { type: 'serverChanMax'; sendKey: string }
  | (WebhookFields & { type: 'customWebhook' });

// Local editor feedback only. The host decides automatic eligibility.
export function inspectChannel(config: ChannelFields) {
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
