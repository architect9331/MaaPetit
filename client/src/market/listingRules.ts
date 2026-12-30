import type { AggregatorEndpoint } from './contract';

import { SERVER_UTC_HOURS, serverForSource, type AggregatorSource } from '@/types/config';

const offsetMs = (source?: AggregatorSource) => SERVER_UTC_HOURS[serverForSource(source)] * 3_600_000;

export function aggregatorWindowKey(endpoint: AggregatorEndpoint, now = Date.now(), source?: AggregatorSource): string {
  const start = aggregatorWindowStartMs(endpoint, now, source);
  if (!start) return '';
  const local = new Date(start + offsetMs(source)).toISOString();
  return endpoint === 'shop_items' ? local.slice(0, 10) : `${local.slice(0, 10)}#${local.slice(11, 13)}`;
}
export function aggregatorWindowStartMs(endpoint: AggregatorEndpoint, now = Date.now(), source?: AggregatorSource): number {
  const offset = offsetMs(source);
  const local = now + offset, day = Math.floor(local / 86_400_000) * 86_400_000, hour = new Date(local).getUTCHours();
  if (endpoint === 'shop_items') return day + 6 * 3_600_000 - (hour < 6 ? 86_400_000 : 0) - offset;
  if (['vegetable_prices', 'vegetable_preset', 'vegetable_export'].includes(endpoint)) return day + (hour >= 20 ? 20 : hour >= 12 ? 12 : -4) * 3_600_000 - offset;
  return 0;
}

export const normalizeStarCode = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
/** Prefer snake_case star_code, but fall back to starCode when the former is missing or blank. */
export function pickItemStarCode(item: { star_code?: unknown; starCode?: unknown }): string {
  for (const raw of [item.star_code, item.starCode]) {
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return '';
}
export const isValidStarCode = (value: string) => /^[A-Z0-9]{8}$/.test(value) && /[A-Z]/.test(value);

const INTERNATIONAL_STAR_CODE_RE = /^[A-Z]{2,6}-[A-Z0-9]{6,16}$/;

/**
 * Normalizes a star code for read-only alerts/reminders across both CN (8-char alphanumeric)
 * and international Gameta servers (e.g. `ASIA-XCRREENR`, `US-ABCD1234`, `EU-12AB34CD`).
 */
export function normalizeAlertStarCode(value: string): string {
  const trimmed = value.normalize('NFKC').trim().toUpperCase();
  if (INTERNATIONAL_STAR_CODE_RE.test(trimmed)) return trimmed;
  const cn = normalizeStarCode(trimmed);
  return isValidStarCode(cn) ? cn : '';
}

export const CROP_PRICE_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  '小麦': [6, 24], '辣椒': [6, 24], '水稻': [6, 24], '大蒜': [6, 24], '火龙果': [6, 24],
  '番茄': [12, 48], '菠萝': [12, 48], '卷心菜': [12, 48], '玉米': [12, 48], '土豆': [12, 48],
  '甜瓜': [12, 48], '胡萝卜': [12, 48], '茄子': [12, 48], '黄瓜': [12, 48], '草莓': [12, 48],
  '百香果': [12, 48], '蓝莓': [12, 48],
};
export function isValidCropPrice(crop: string, price: number) {
  const [min, max] = Object.prototype.hasOwnProperty.call(CROP_PRICE_RANGES, crop) ? CROP_PRICE_RANGES[crop] : [0, 48];
  return Number.isFinite(price) && price >= min && price <= max;
}

export interface CropPrice { crop: string; price: number; pct?: number }
/** Accept the site's crop:price strings and JSON forms without evaluating content. */
export function parseCropsData(value: unknown): CropPrice[] {
  if (typeof value === 'string') {
    try { const parsed: unknown = JSON.parse(value); if (parsed && typeof parsed === 'object') return parseCropsData(parsed); } catch { /* compact text format */ }
    return value.split(/[,，;；\n|]+/).flatMap(part => {
      const match = part.trim().match(/^(.+?)\s*[:：]\s*(\d+(?:\.\d+)?)$/);
      return match ? [{ crop: match[1].trim(), price: Number(match[2]) }] : [];
    });
  }
  if (Array.isArray(value)) return value.flatMap(parseCropsData);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.crop === 'string' && Number.isFinite(Number(record.price))) {
      const entry: CropPrice = { crop: record.crop, price: Number(record.price) };
      if (typeof record.pct === 'number' && Number.isFinite(record.pct)) entry.pct = record.pct;
      return [entry];
    }
    return Object.entries(record).flatMap(([crop, price]) => Number.isFinite(Number(price)) && Number(price) >= 0 ? [{ crop, price: Number(price) }] : []);
  }
  return [];
}
