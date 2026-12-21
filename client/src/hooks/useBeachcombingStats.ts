import { useEffect, useState } from 'react';
import { query } from '@/services/hostClient';
import { buildHarvestStatsApiPath, type HarvestStatsResponse } from '@/utils/harvestStats';
import { getSelectedFishingAccountKey } from '@/utils/fishingAccounts';
import { withReadTimeout } from '@/utils/harvestSnapshot';

// The background runner can be in a different desktop session. It writes to
// the same ledger, but never sets the local task runner's isRunning flag.
export function useBeachcombingStats(enabled: boolean) {
  const [snapshot, setSnapshot] = useState<{ data?: HarvestStatsResponse; now: number; error?: boolean }>();
  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    let timer: number;
    const update = async () => {
      if (typeof document !== 'undefined' && document.hidden) {
        if (!closed) timer = window.setTimeout(update, 5000);
        return;
      }
      const accountKey = getSelectedFishingAccountKey();
      const current = () => !closed && accountKey === getSelectedFishingAccountKey();
      try {
        const data = await withReadTimeout(query<HarvestStatsResponse>(
          'get_harvest_stats', buildHarvestStatsApiPath('/harvest-stats', accountKey, 'shore'), { accountKey },
        ));
        if (current()) setSnapshot({ data, now: Date.now() });
      } catch {
        if (current()) setSnapshot({ error: true, now: Date.now() });
      } finally {
        if (!closed) timer = window.setTimeout(update, 5000);
      }
    };
    void update();
    return () => {
      closed = true;
      window.clearTimeout(timer);
    };
  }, [enabled]);
  return enabled ? snapshot : undefined;
}
