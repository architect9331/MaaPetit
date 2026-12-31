/** How the page writes a listing: when it was put up, what somebody buys, and all prices of a page to be copied */
import { getItemAuthorName, getItemAuthorUid, getItemStarCode, siteTime, vegetablePrices, type AggregatorItem } from '@/catalog/listing';
import type { AggregatorListing } from '@/records/listingFilters';

/** Format timestamp to concise local MM-DD HH:mm or HH:mm if today. */
export function formatItemTimestamp(iso?: unknown, now = Date.now()): string {
  const ms = siteTime(iso);
  if (ms === null) return '';
  const date = new Date(ms);
  const current = new Date(now);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const sameDay =
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate();
  if (sameDay) return `${hh}:${mm}`;
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}-${day} ${hh}:${mm}`;
}

/** Price listings store their crop names separately from other aggregator items. */
export function getVegetableReportTarget(
  item: AggregatorItem,
  fallback: string,
  formatName: (name: string) => string = (name) => name,
  separator = '、',
): string {
  const crops = vegetablePrices(item).map(entry => `${formatName(entry.crop)} ${entry.price}`);
  if (crops.length) return [...new Set(crops)].join(separator);
  const related = String(item.related_name ?? '').trim();
  return related ? formatName(related) : fallback;
}

export function formatPagePrices(listings: readonly AggregatorListing[], localName: (name: string) => string): string[] {
  return listings.flatMap(({ item, crops }) => {
    if (!crops?.length) return [];
    const player = getItemStarCode(item) || getItemAuthorUid(item) || getItemAuthorName(item);
    const prices = crops.map(({ crop, price }) => localName(crop) + ' ' + price);
    return [[player, ...prices].filter(Boolean).map(value => value.replace(/\s+/g, ' ')).join('  ')];
  });
}
