import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '@/i18n';
import { CookingInventoryPanel } from '@/components/CookingInventoryPanel';
import type { CuisineInventory } from '@/services/cuisineRecordService';

vi.mock('@/components/handbook/HandbookItemIcon', () => ({
  HandbookItemIcon: ({ name }: { name: string }) => createElement('span', { 'data-icon': name }),
}));

vi.mock('@/services/cuisineScanService', () => ({
  cuisineScanAvailable: () => false,
  startInventoryScan: vi.fn(),
  stopCuisineScan: vi.fn(),
  useCuisineScan: (select: (state: { kind: null; messageKind: null; message: string }) => unknown) =>
    select({ kind: null, messageKind: null, message: '' }),
}));

/** renderToStaticMarkup 会转义引号等字符 */
const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

beforeEach(() => setLanguage('zh-CN'));

const render = (inventory: CuisineInventory) => renderToStaticMarkup(createElement(CookingInventoryPanel, { inventory }));

describe('inventory panel', () => {
  it('shows an old record as before, with no notes', () => {
    const html = render({ items: { 41002: [1, 0, 2] }, source: 'scan', updated_at: null });
    expect(html).toContain('data-stock-item="41002"');
    expect(html).toContain('data-stock-state="counted"');
    expect(html).not.toContain('data-cooking-inventory-notes');
    expect(html).not.toContain('data-cooking-inventory-unresolved');
  });

  it('marks unread counts, levels outside the scan and unrecognized stacks apart', () => {
    const html = render({
      items: { 41002: [1, 0, 0] },
      source: 'scan',
      updated_at: '2026-12-18T08:00:00Z',
      coverage: 'partial',
      carried: { 41002: [0, 0, 4], 41006: [3] },
      carried_at: '2026-12-01T08:00:00Z',
      unresolved: [
        { rank: 0, stars: 2, count: null, material: '41002' },
        { rank: 1, stars: 1, count: 5 },
        { rank: 1, stars: 1, count: 5 },
        { rank: null, stars: 0, count: null },
      ],
    });
    expect(html).toContain('data-cooking-inventory-partial');
    expect(html).toContain(escapeHtml(i18n.t('cookingWorkbench.inventoryUnresolvedNote', { count: 4 })));
    expect(html).toContain('data-stock-level="unknown"'); // 41002 at 2 stars
    expect(html).toContain('data-stock-level="carried"'); // 41002 at 3 stars, 41006
    expect(html).toMatch(/data-stock-item="41006"[^>]*data-stock-state="carried"/);
    expect(html).toContain('data-stock-unresolved="1"');
    expect(html).toContain(i18n.t('cookingWorkbench.inventoryUnresolvedCells', { count: 2 }));
    expect(html).toContain('data-stock-unresolved="slot"');
  });
});
