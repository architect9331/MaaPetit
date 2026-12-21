import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useExplorationStore } from '@/services/explorationService';
import { useBeachcombingStats } from './useBeachcombingStats';
import { beachIsland } from '@/utils/beachcombingStats';
import type { ResidentActivity } from '@/utils/harvestIsland';
import type { HarvestStatsResponse } from '@/utils/harvestStats';
import type { SessionCommit } from '@/utils/harvestSnapshot';
import { residentSnapshot } from '@/utils/residentSnapshot';

export function useHarvestIsland(eligible: boolean) {
  const running = useExplorationStore(state => state.enabled && state.status === 'running');
  const runId = useExplorationStore(state => state.runId);
  const watchHarvest = eligible && running;
  const stats = useBeachcombingStats(eligible && !watchHarvest);
  const [state, setState] = useState<{ runId?: string; activity: ResidentActivity | null }>();

  useEffect(() => {
    setState(undefined);
    if (!watchHarvest) return;
    const snapshot = residentSnapshot(runId,
      accountKey => invoke<HarvestStatsResponse>('get_harvest_stats', { accountKey }),
      activity => setState({ runId, activity }),
    );
    const packets = listen('harvest-island', ({ payload }) => snapshot.activity(payload));
    const commits = listen<SessionCommit>('harvest-session-committed', ({ payload }) => snapshot.committed(payload));
    // The window controller survives a WebView reload. Only reuse a recent,
    // run-bound activity, never infer a scene from the latest modified journal.
    if (runId) void Promise.all([packets, commits])
      .then(() => invoke<{ harvest?: unknown }>('get_fishing_overlay_config'))
      .then(config => snapshot.activity(config.harvest, true))
      .catch(() => { /* The next live packet remains authoritative. */ });
    return () => {
      snapshot.dispose();
      for (const subscription of [packets, commits]) void subscription.then(off => off(), () => {});
    };
  }, [watchHarvest, runId]);
  const current = watchHarvest
    ? (state?.runId === runId ? state?.activity ?? null : null)
    : (stats && beachIsland(stats.data?.stats?.kinds?.shore, stats.now)) ?? null;
  return {
    watchHarvest: watchHarvest || !!current, runId,
    residentFishing: current?.scene === 'fish',
    harvest: current?.scene === 'fish' ? null : current,
  };
}
