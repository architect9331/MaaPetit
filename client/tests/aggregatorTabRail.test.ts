import { describe, expect, it } from 'vitest';
import { computeVisibleTabCount } from '@/components/aggregator/AggregatorTabRail';
import { normalizeAggregatorRequest } from '@/services/aggregatorService';

describe('AggregatorTabRail Priority+ overflow layout', () => {
  const vietnameseWidths = [142, 130, 96, 102, 118, 178, 186]; // 7 long tabs (e.g. vi-VN)

  it('shows all tabs horizontally with no dropdown when the viewport is wide enough', () => {
    const res = computeVisibleTabCount({
      tabWidths: vietnameseWidths,
      availableWidth: 1100,
      compactTriggerWidth: 64,
      activeTriggerWidth: 168,
      activeIndex: 0,
    });
    expect(res).toEqual({ visibleCount: 7, hasOverflow: false, activeInOverflow: false });
  });

  it('keeps unclipped leading tabs visible and moves overflowing tabs into the dropdown', () => {
    // Budget for visible tabs + compact trigger (64) + railPadding (12):
    // available = 560 -> budget = 484
    // tab0 (142+4=146), tab1 (130+4=134 -> 280), tab2 (96+4=100 -> 380), tab3 (102+4=106 -> 486 > 484)
    const res = computeVisibleTabCount({
      tabWidths: vietnameseWidths,
      availableWidth: 560,
      compactTriggerWidth: 64,
      activeTriggerWidth: 168,
      activeIndex: 1,
    });
    expect(res).toEqual({ visibleCount: 3, hasOverflow: true, activeInOverflow: false });
  });

  it('reserves activeTriggerWidth when the selected tab is inside the overflow menu without clipping', () => {
    // available = 560, activeIndex = 5 (in overflow), activeTriggerWidth = 168:
    // budget = 560 - 12 - 168 = 380 -> tab0 (146) + tab1 (134) = 280 <= 380, tab2 (+100 = 380 <= 380) -> 3 visible!
    const fit3 = computeVisibleTabCount({
      tabWidths: vietnameseWidths,
      availableWidth: 560,
      compactTriggerWidth: 64,
      activeTriggerWidth: 168,
      activeIndex: 5,
    });
    expect(fit3).toEqual({ visibleCount: 3, hasOverflow: true, activeInOverflow: true });

    // Slightly narrower (540): budget = 540 - 12 - 168 = 360 -> drops tab2 so nothing clips (2 visible + active trigger).
    const fit2 = computeVisibleTabCount({
      tabWidths: vietnameseWidths,
      availableWidth: 540,
      compactTriggerWidth: 64,
      activeTriggerWidth: 168,
      activeIndex: 5,
    });
    expect(fit2).toEqual({ visibleCount: 2, hasOverflow: true, activeInOverflow: true });
  });

  it('falls back cleanly to 0 inline tabs (full dropdown) on very narrow containers', () => {
    const res = computeVisibleTabCount({
      tabWidths: vietnameseWidths,
      availableWidth: 180,
      compactTriggerWidth: 64,
      activeTriggerWidth: 168,
      activeIndex: 0,
    });
    expect(res).toEqual({ visibleCount: 0, hasOverflow: true, activeInOverflow: true });
  });
});

describe('normalizeAggregatorRequest source alignment', () => {
  it('rejects invalid or padded source strings matching Rust AggregatorSource validation', () => {
    expect(() =>
      normalizeAggregatorRequest({ endpoint: 'shop_items', source: ' gameta_asia ' as never }),
    ).toThrow('Invalid aggregator source');
    expect(() =>
      normalizeAggregatorRequest({ endpoint: 'shop_items', source: 'invalid' as never }),
    ).toThrow('Invalid aggregator source');
  });

  it('includes search in vegetable_prices cache key only for external gameta sources', () => {
    const cn = normalizeAggregatorRequest({
      endpoint: 'vegetable_prices',
      source: 'cn',
      search: '番茄',
    });
    expect(cn.query.search).toBeUndefined();
    expect(cn.key.startsWith('vegetable_prices:')).toBe(true);

    const asia = normalizeAggregatorRequest({
      endpoint: 'vegetable_prices',
      source: 'gameta_asia',
      search: '番茄',
    });
    expect(asia.query.search).toBe('番茄');
    expect(asia.key.startsWith('gameta_asia:vegetable_prices:')).toBe(true);
  });
});
