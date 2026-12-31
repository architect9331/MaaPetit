/**
 * 目标菜价提醒: tell the player when somebody buys a crop for so much or more. One for each crop, and it goes out once in each time between two
 * changes of the prices, on each server by its own clock. `flows/priceAlerts.ts` does it.
 */
import type { AggregatorSource } from '@/catalog/aggregatorSource';
import { aggregatorWindowKey, CROP_PRICE_RANGES, getItemStarCode, isStillOpen, isValidCropPrice, parseCropsData, type AggregatorItem } from '@/catalog/listing';
import { normalizeAlertStarCode } from '@/catalog/starCode';

export interface PriceAlert {
  id: string;
  crop: string;
  target: number;
  /** For which prices it went out last: those since 12:00 or 20:00 on one server (`priceWindow`) */
  lastNotifiedWindow?: string;
  lastNotifiedPrice?: number;
  /** The same for the other servers, one each */
  otherWindows?: string[];
  /** The message it went out with, as long as that has no answer */
  pendingRequestId?: string;
}

/** A crop has reached its price, and who pays it */
export interface ReachedPrice {
  alert: PriceAlert;
  windowKey: string;
  price: number;
  starCodes: string[];
}

export const MAX_PRICES_PER_MESSAGE = 5;
export const MAX_STAR_CODES_PER_PRICE = 3;

const hasPrice = (crop: string) => Object.prototype.hasOwnProperty.call(CROP_PRICE_RANGES, crop);

export function readPriceAlert(stored: unknown): PriceAlert | null {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const raw = stored as Record<string, unknown>;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const crop = typeof raw.crop === 'string' ? raw.crop.trim() : '';
  if (!hasPrice(crop)) return null;
  // Old subscriptions had no target. Default to the maximum for this crop.
  const target = raw.target ?? CROP_PRICE_RANGES[crop][1];
  if (typeof target !== 'number' || !Number.isInteger(target) || !isValidCropPrice(crop, target)) return null;
  const alert: PriceAlert = { id: raw.id.slice(0, 96), crop, target };
  if (Array.isArray(raw.otherWindows)) alert.otherWindows = raw.otherWindows.filter((key) => typeof key === 'string' && key.length <= 32).slice(0, 8);
  if (typeof raw.lastNotifiedWindow === 'string' && raw.lastNotifiedWindow.length <= 32) alert.lastNotifiedWindow = raw.lastNotifiedWindow;
  if (typeof raw.lastNotifiedPrice === 'number' && Number.isFinite(raw.lastNotifiedPrice) && raw.lastNotifiedPrice >= 0) {
    alert.lastNotifiedPrice = raw.lastNotifiedPrice;
    if (alert.lastNotifiedWindow && typeof raw.pendingRequestId === 'string' && raw.pendingRequestId.length <= 64) alert.pendingRequestId = raw.pendingRequestId;
  }
  return alert;
}

/** One for each crop, the first one of it */
export const eachCropOnce = (alerts: readonly PriceAlert[]): PriceAlert[] =>
  alerts.reduce<PriceAlert[]>((kept, alert) => (kept.some(({ id, crop }) => id === alert.id || crop === alert.crop) ? kept : [...kept, alert]), []);

/** Why there cannot be another one; null when there can */
export function refusedAlert(alerts: readonly PriceAlert[], crop: string, target: number): 'duplicate' | 'invalid' | null {
  if (!hasPrice(crop) || !Number.isInteger(target) || !isValidCropPrice(crop, target)) return 'invalid';
  return alerts.some((alert) => alert.crop === crop) ? 'duplicate' : null;
}

/** The prices that count now on the server of this source, by a name of their own */
export function priceWindow(now: number, source: AggregatorSource = 'cn'): string {
  const key = aggregatorWindowKey('vegetable_prices', now, source);
  return source === 'cn' ? key : `${key}:${source}`;
}

const wentOut = ({ target, lastNotifiedWindow, lastNotifiedPrice = 0, otherWindows }: PriceAlert, window: string) =>
  (lastNotifiedWindow === window && lastNotifiedPrice >= target) || !!otherWindows?.includes(window);

/** Those that have not gone out for these prices */
export const waitingAlerts = (alerts: readonly PriceAlert[], window: string): PriceAlert[] => alerts.filter((alert) => !wentOut(alert, window));

/** The prices that a listing names in its own fields. What stands in the title alone is not looked at here */
function pricesOf(item: AggregatorItem) {
  const prices = parseCropsData(item.crops_data);
  if (!prices.length && typeof item.related_name === 'string' && Number.isFinite(Number(item.related_value))) {
    prices.push({ crop: item.related_name, price: Number(item.related_value) });
  }
  return prices.filter(({ crop, price }) => crop && isValidCropPrice(crop, price));
}

/** Which of them a crop has reached in these listings, with who pays the most for it */
export function reachedPrices(alerts: readonly PriceAlert[], listings: readonly AggregatorItem[], now = Date.now(), source: AggregatorSource = 'cn'): ReachedPrice[] {
  const window = priceWindow(now, source);
  const offers = listings.filter(isStillOpen).flatMap((item) => pricesOf(item).map((offer) => ({ ...offer, starCode: normalizeAlertStarCode(getItemStarCode(item)) })));
  return waitingAlerts(alerts, window).flatMap((alert) => {
    const ofCrop = offers.filter(({ crop }) => crop === alert.crop);
    const price = Math.max(...ofCrop.map((offer) => offer.price));
    if (!ofCrop.length || price < alert.target) return [];
    const highest = ofCrop.filter((offer) => offer.price === price);
    return [{ alert, windowKey: window, price, starCodes: [...new Set(highest.map(({ starCode }) => starCode).filter(Boolean))].slice(0, MAX_STAR_CODES_PER_PRICE) }];
  });
}

/** Those that the player still wants, as many as go into one message, and whether there are more */
export function nextMessage(reached: readonly ReachedPrice[], alerts: readonly PriceAlert[], limit = MAX_PRICES_PER_MESSAGE): { batch: ReachedPrice[]; hasMore: boolean } {
  const wanted = reached.filter(({ alert, price, windowKey }) => alerts.some((now) =>
    now.id === alert.id && now.crop === alert.crop && now.target === alert.target && price >= now.target && !wentOut(now, windowKey)));
  return { batch: wanted.slice(0, limit), hasMore: wanted.length > limit };
}

/** With a note that these went out with this message; null when the player has changed one of them meanwhile */
export function markedSent(alerts: readonly PriceAlert[], batch: readonly ReachedPrice[], requestId: string): PriceAlert[] | null {
  if (nextMessage(batch, alerts, batch.length).batch.length !== batch.length) return null;
  const sent = new Map(batch.map((reached) => [reached.alert.id, reached]));
  return alerts.map((alert) => {
    const reached = sent.get(alert.id);
    if (!reached) return alert;
    // Different regions can be in different local periods at the same instant.
    const latest = new Map<string, string>();
    for (const key of [reached.windowKey, alert.lastNotifiedWindow, ...(alert.otherWindows ?? [])]) {
      if (!key) continue;
      const region = key.split(':')[1] ?? 'cn';
      if (!latest.has(region)) latest.set(region, key);
    }
    return { ...alert, otherWindows: [...latest.values()].slice(1), lastNotifiedWindow: reached.windowKey, lastNotifiedPrice: reached.price, pendingRequestId: requestId };
  });
}

/** With what became of that message: taken, or refused, and then they are as they were `before` */
export function settledAlerts(alerts: readonly PriceAlert[], before: readonly PriceAlert[], requestId: string, taken: boolean): PriceAlert[] {
  return alerts.map((alert) => {
    if (alert.pendingRequestId !== requestId) return alert;
    return taken ? { ...alert, pendingRequestId: undefined } : before.find(({ id }) => id === alert.id) ?? alert;
  });
}
