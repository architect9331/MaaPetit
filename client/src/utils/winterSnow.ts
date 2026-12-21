import { useEffect, useState } from 'react';

/** Seasonal window for the optional winter snow layer. */
export const WINTER_SNOW_START = Date.UTC(2026, 11, 21);
export const WINTER_SNOW_END = Date.UTC(2027, 1, 3);

export function isWinterSnowSeason(now = Date.now()): boolean {
  return now >= WINTER_SNOW_START && now < WINTER_SNOW_END;
}

export function useWinterSnowSeason() {
  const [active, setActive] = useState(isWinterSnowSeason);
  useEffect(() => {
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      const now = Date.now();
      const current = isWinterSnowSeason(now);
      setActive(current);
      const boundary = current ? WINTER_SNOW_END : WINTER_SNOW_START;
      if (boundary > now) {
        timer = window.setTimeout(refresh, Math.min(boundary - now, 86_400_000));
      }
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return active;
}
