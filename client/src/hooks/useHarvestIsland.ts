import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useExplorationStore } from '@/services/explorationService';
import { useBeachcombingStats } from './useBeachcombingStats';
import { beachIsland } from '@/utils/beachcombingStats';
import { activityLifetime, clockTolerance, nextActivity, readActivity, type ResidentActivity } from '@/utils/harvestIsland';

export function useHarvestIsland(eligible: boolean) {
  const running = useExplorationStore(state => state.enabled && state.status === 'running');
  const watchHarvest = eligible && running;
  const stats = useBeachcombingStats(eligible);
  const [activity, setActivity] = useState<ResidentActivity | null>(null);

  useEffect(() => {
    setActivity(null);
    if (!watchHarvest) return;
    let disposed = false;
    let latest = (Date.now() - clockTolerance) * 1000;
    let timer: number | undefined;
    const subscription = listen('harvest-island', ({ payload }) => {
      if (disposed) return;
      const now = Date.now();
      const next = readActivity(payload, latest, now);
      if (!next) return;
      latest = next.at;
      window.clearTimeout(timer);
      setActivity(previous => nextActivity(previous, next.activity));
      if (next.activity) {
        timer = window.setTimeout(() => setActivity(null), activityLifetime);
      }
    });
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      void subscription.then(off => off());
    };
  }, [watchHarvest]);
  const auto = stats && beachIsland(stats.data?.stats?.kinds?.shore, stats.now);
  const current = (watchHarvest && activity) || auto || null;
  return {
    watchHarvest: watchHarvest || !!auto,
    residentFishing: current?.scene === 'fish',
    harvest: current?.scene === 'fish' ? null : current,
  };
}
