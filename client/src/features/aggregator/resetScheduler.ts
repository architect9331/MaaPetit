/** When a list begins anew with other goods or prices: how long that is still, and that it is read again then */
import { nextCropPrices, nextGameDay } from '@/catalog/gameClock';
import type { AggregatorChannel } from '@/catalog/listing';

/** Next reset Unix ms for channels that have a hard reset boundary. */
export function nextChannelResetMs(channel: AggregatorChannel, now = Date.now()): number | null {
  if (channel === 'shop') return nextGameDay(now);
  if (channel === 'vegetable_price') return nextCropPrices(now);
  return null;
}

export function resetDuration(ms: number, language: string): string {
  const unit = (value: number, name: string) => new Intl.NumberFormat(language, {
    style: 'unit', unit: name, unitDisplay: 'narrow',
  }).format(value);
  if (ms < 60_000) return unit(Math.max(0, Math.ceil(ms / 1000)), 'second');
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return unit(minutes, 'minute');
  const hours = unit(Math.floor(minutes / 60), 'hour');
  return minutes % 60 ? hours + ' ' + unit(minutes % 60, 'minute') : hours;
}

/** Keep cache-clear latency and the one-second clock sampler out of the jitter. */
export function scheduleResetReload(targetAt: number, cleared: Promise<unknown>, reload: () => void): () => void {
  let cancelled = false;
  let timeout: number | undefined;
  void cleared.then(() => {
    if (cancelled) return;
    timeout = window.setTimeout(() => { if (!cancelled) reload(); }, Math.max(0, targetAt - Date.now()));
  });
  return () => { cancelled = true; if (timeout !== undefined) window.clearTimeout(timeout); };
}
