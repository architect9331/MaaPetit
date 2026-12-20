import { expect, it, vi } from 'vitest';
import { resolveIslandPanels } from '@/utils/harvestIsland';
import { createFishingOverlayLoader } from '@/utils/fishingOverlayLoader';
import type { FishingStatsResponse } from '@/utils/fishingStats';

const windowConfig = {
  visible: true, uiMode: 'dynamic-island', fishingActive: false,
  harvest: { scene: 'insect', at: 1, caught: false },
} as const;

it('pauses fishing independently of window visibility and gives fishing or preview priority', () => {
  const panels = resolveIslandPanels(windowConfig);
  expect(panels.harvest).toBe(windowConfig.harvest);
  expect(panels.fishing.visible).toBe(false);
  expect(windowConfig.visible).toBe(true);
  for (const patch of [{ preview: true }, { fishingActive: true }, { uiMode: 'classic' }]) {
    const next = resolveIslandPanels({ ...windowConfig, ...patch });
    expect(next.harvest).toBeNull();
    expect(next.fishing.visible).toBe(true);
  }
  expect(resolveIslandPanels({ ...windowConfig, visible: false, harvest: null }).fishing.visible).toBe(false);
});

it('resumes once after switching away and back before the first read settles', async () => {
  const snapshot = (key: string): FishingStatsResponse => ({
    selected_key: key, accounts: [], multi_account_enabled: true,
    stats: { account_key: key, schema_version: 1, scope: 'fishing_stats', days: {} },
  });
  let finish!: (result: FishingStatsResponse) => void;
  const slow = new Promise<FishingStatsResponse>(resolve => { finish = resolve; });
  const read = vi.fn(async (_key: string | null) => snapshot('CN:2')).mockReturnValueOnce(slow);
  const publish = vi.fn();
  const loader = createFishingOverlayLoader(read, publish);
  const first = loader.refresh();
  void loader.refresh();
  loader.invalidate();
  void loader.refresh();
  loader.poll();
  expect(read).toHaveBeenCalledTimes(1);
  finish(snapshot('CN:1'));
  await first;
  expect(read.mock.calls).toEqual([[null], [null]]);
  expect(publish).toHaveBeenCalledExactlyOnceWith(snapshot('CN:2'));
});

it('keeps polling paused across shore and insect until fishing resumes', () => {
  const shore = { scene: 'shore', at: 2, caught: false } as const;
  const panels = [windowConfig.harvest, shore, windowConfig.harvest, null].map(harvest =>
    resolveIslandPanels({ ...windowConfig, harvest }),
  );
  expect(panels.map(panel => panel.harvest?.scene)).toEqual(['insect', 'shore', 'insect', undefined]);
  expect(panels.map(panel => panel.fishing.visible)).toEqual([false, false, false, true]);
});
