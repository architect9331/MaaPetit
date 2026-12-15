// Local completeness only. No transport checks or saved message templates are needed.
type Destination =
  | { type: 'qqBot'; appId: string; appSecret: string; userOpenid: string }
  | { type: 'customWebhook'; url: string };

export function isChannelConfigured(config: Destination): boolean {
  return config.type === 'qqBot'
    ? Boolean(config.appId.trim() && config.appSecret.trim() && config.userOpenid.trim())
    : Boolean(config.url.trim());
}
