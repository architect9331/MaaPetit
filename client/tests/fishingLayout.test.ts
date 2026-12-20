import { expect, it } from 'vitest';
import { normalizeLayout, sections } from '../src/utils/fishingLayout';

it('shows details directly after the calendar by default', () => {
  expect(normalizeLayout().order.slice(0, 2)).toEqual(['charts', 'detail']);
});
it('repairs stale layouts and appends new modules once', () => {
  expect(normalizeLayout({ order: ['profit', 'profit', 'old'], hidden: ['charts', 'old'] }))
    .toEqual({ order: ['profit', 'charts', 'detail', 'ranking', 'comparison'], hidden: ['charts'] });
  expect(normalizeLayout({ hidden: sections }).hidden).toEqual([]);
});
