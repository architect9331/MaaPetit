import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';

import {
  buildFishingOverlayViewModel,
  splitRadiantOverlaySpecies,
} from '@/utils/fishingOverlayStats';
import { normalizeFishingOverlaySettings, useAppStore } from '@/stores/appStore';
import { defaultFishingOverlaySettings } from '@/types/config';
import type { FishingStatsResponse } from '@/components/FishingReportPanel';

function makeEmptyVm() {
  return buildFishingOverlayViewModel(null, new Date('2026-12-16T10:30:00+08:00'));
}

describe('buildFishingOverlayViewModel display language', () => {
  it('formats the mode, duration and game-day badge in the active language', () => {
    const vm = makeEmptyVm();
    expect(vm.primaryModeLabel).toBe(i18n.t('fishingIsland.modeShortCoastal'));
    expect(vm.primaryModeDurationLabel).toBe(i18n.t('fishingIsland.durationSeconds', { count: 0 }));
    expect(vm.dateBadge).toContain(i18n.t('fishingIsland.dayStartsAt'));
    expect(vm.dateBadge).not.toMatch(/[周週]/);
  });
});

describe('shared overlay statistics and settings', () => {
  it('computes hourly failures and estimatedCph in fishing overlay view model', () => {
    const res: FishingStatsResponse = {
      selected_key: 'acc',
      accounts: [],
      stats: {
        days: {
          '2026-12-16': {
            summary: {
              sessions: 1,
              completed: 1,
              casts: 45,
              catches: 40,
              gold_catches: 4,
              purple_catches: 10,
              gold_rarity_catches: 4,
              radiant_catches: 1,
              new_catches: 0,
              unidentified_catches: 0,
              eats: 0,
              escaped: 3,
              timeouts: 2,
              duration_secs: 3600,
              by_mode: {},
            },
            fish: { 彩虹仙女龙鱼: 4 },
            hourly: {
              '10': { catches: 20, active_secs: 1800 },
              '11': { catches: 20, active_secs: 1800 },
            },
            sessions: [
              {
                id: 's1',
                session_id: 's1',
                mode: 'coastal',
                started_at: '2026-12-16T10:00:00+08:00',
                ended_at: '2026-12-16T11:30:00+08:00',
                duration_secs: 3600,
                status: 'completed',
                casts: 45,
                catches: 40,
                gold_catches: 4,
                new_catches: 0,
                unidentified_catches: 0,
                eats: 0,
                escaped: 3,
                timeouts: 2,
                hourly: {
                  '10': { catches: 20, active_secs: 1800 },
                  '11': { catches: 20, active_secs: 1800 },
                },
              },
            ],
          },
        },
      },
    };

    const vm = buildFishingOverlayViewModel(res, new Date('2026-12-16T11:30:00+08:00'));
    expect(vm.hourlySlots).toHaveLength(2);
    expect(vm.hourlySlots[0].failures + vm.hourlySlots[1].failures).toBe(5);
    expect(vm.hourlySlots[0].estimatedCph).toBeGreaterThan(0);
  });

  it('splits radiant catches into standalone rows without merging with regular fish', () => {
    const rows = splitRadiantOverlaySpecies([
      {
        name: '太阳鱼',
        count: 11,
        rarity: 'normal',
        radiantCount: 1,
        estimatedRevenue: 110,
        hasPrice: false,
      },
      {
        name: '彩虹仙女龙鱼',
        count: 2,
        rarity: 'gold',
        radiantCount: 2,
        estimatedRevenue: 330,
        hasPrice: true,
      },
      {
        name: '香鱼',
        count: 5,
        rarity: 'normal',
        radiantCount: 0,
        estimatedRevenue: 64,
        hasPrice: true,
      },
    ]);

    const radiantSunfish = rows.find((r) => r.name === '太阳鱼' && r.isRadiant);
    const regularSunfish = rows.find((r) => r.name === '太阳鱼' && !r.isRadiant);
    expect(radiantSunfish?.count).toBe(1);
    expect(radiantSunfish?.estimatedRevenue).toBe(10);
    expect(regularSunfish?.count).toBe(10);
    expect(regularSunfish?.estimatedRevenue).toBe(100);

    // 纯焕彩鱼不生成数量为 0 的普通行
    const dragonRows = rows.filter((r) => r.name === '彩虹仙女龙鱼');
    expect(dragonRows).toHaveLength(1);
    expect(dragonRows[0].isRadiant).toBe(true);
    expect(dragonRows[0].count).toBe(2);

    // 焕彩行整体排在普通行之前
    expect(rows[0].isRadiant).toBe(true);
    expect(rows[1].isRadiant).toBe(true);
    expect(rows[2].isRadiant).toBe(false);
  });

  it('defaults to a top-right island and preserves saved positions and legacy mode', () => {
    expect(defaultFishingOverlaySettings.uiMode).toBe('dynamic-island');
    expect(defaultFishingOverlaySettings.position).toBe('top-right');
    expect(defaultFishingOverlaySettings.islandCollapseMode).toBe('pinned-header');
    expect(normalizeFishingOverlaySettings(undefined).islandCollapseMode).toBe('pinned-header');
    for (const islandCollapseMode of ['never', 'hover-only', 'auto-dot', 'pinned-header'] as const) {
      expect(normalizeFishingOverlaySettings({ islandCollapseMode }).islandCollapseMode)
        .toBe(islandCollapseMode);
    }
    expect(defaultFishingOverlaySettings.islandAutoExpandOnFishing).toBe(false);

    // New user (no persisted fishingOverlay)
    const fresh = normalizeFishingOverlaySettings(undefined);
    expect(fresh.uiMode).toBe('dynamic-island');
    expect(fresh.position).toBe('top-right');
    expect(normalizeFishingOverlaySettings({ uiMode: 'dynamic-island' }).position).toBe('top-right');
    expect(normalizeFishingOverlaySettings({ uiMode: 'dynamic-island', position: 'top-center' }).position)
      .toBe('top-center');

    // Legacy user (persisted object without uiMode) stays on classic with zero breaking change
    const legacy = normalizeFishingOverlaySettings({
      enabled: true,
      position: 'top-right',
      opacity: 84,
    });
    expect(legacy.uiMode).toBe('classic');
    expect(legacy.position).toBe('top-right');
  });

  it('resets only the current placement and preserves custom coordinates across style changes', () => {
    const store = useAppStore.getState();
    const settings = () => useAppStore.getState().fishingOverlay;
    try {
      store.setFishingOverlay({
        uiMode: 'classic', placementMode: 'game', position: 'custom',
        customX: 200, customY: 80, desktopCustomX: 800, desktopCustomY: 140,
      });
      store.setFishingOverlay({ uiMode: 'dynamic-island' });
      expect(settings()).toMatchObject({ position: 'custom', customX: 200, customY: 80 });
      store.resetFishingOverlayPosition();
      expect(settings()).toMatchObject({ position: 'top-right', desktopCustomX: 800, desktopCustomY: 140 });
      expect(settings().customX).toBeUndefined();
      expect(settings().customY).toBeUndefined();
      store.setFishingOverlay({ placementMode: 'desktop', position: 'custom' });
      store.resetFishingOverlayPosition();
      expect(settings().position).toBe('top-right');
      expect(settings().desktopCustomX).toBeUndefined();
      expect(settings().desktopCustomY).toBeUndefined();
      store.setFishingOverlay({ uiMode: 'classic', position: 'bottom-left' });
      store.resetFishingOverlayPosition();
      expect(settings().position).toBe('top-right');
    } finally {
      useAppStore.setState(store);
    }
  });
});
