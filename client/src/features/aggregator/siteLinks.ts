/** Where the same list is on the site itself */
import { isGametaSource, type AggregatorSource } from '@/catalog/aggregatorSource';
import type { AggregatorChannel } from '@/catalog/listing';

export const CHANNEL_SITE_URLS: Readonly<Record<AggregatorChannel, string>> = {
  shop: 'https://xbgd.sanha2333.cn/trade/shop',
  vegetable_price: 'https://xbgd.sanha2333.cn/trade/vegetable-price',
  featured_flower: 'https://xbgd.sanha2333.cn/trade/shop/flowers',
  consignment: 'https://xbgd.sanha2333.cn/trade/consignment',
  wanted: 'https://xbgd.sanha2333.cn/trade/wanted',
};

export function getChannelSiteUrl(
  channel: AggregatorChannel,
  source: AggregatorSource | undefined,
  language = 'en-US',
): string {
  if (!isGametaSource(source)) return CHANNEL_SITE_URLS[channel];
  const lang = language.toLowerCase();
  const prefix = lang.startsWith('vi')
    ? 'vi/'
    : lang.startsWith('ja')
      ? 'ja/'
      : lang.startsWith('ko')
        ? 'ko/'
        : lang === 'zh-tw' || lang === 'zh-hk' || lang === 'zh-hant'
          ? 'zh-hant/'
          : lang.startsWith('zh')
            ? 'zh-hans/'
            : '';
  return `https://gameta.gg/petit-planet/${prefix}greenmarket/`;
}
