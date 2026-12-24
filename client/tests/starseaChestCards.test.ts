import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import zhCN from '@/i18n/locales/zh-CN';
import { IsletChestRow } from '@/components/handbook/IsletChest';
import {
  chestCardByIsletId,
  chestIsletIds,
  filterIslets,
  getIsletChestCard,
  isletById,
} from '@/utils/handbookStarsea';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string>) => {
      const parts = key.split('.');
      let cur: unknown = zhCN;
      for (const p of parts) {
        if (cur && typeof cur === 'object' && p in cur) {
          cur = (cur as Record<string, unknown>)[p];
        } else {
          return key;
        }
      }
      if (typeof cur !== 'string') return key;
      return cur.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => params?.[k] ?? '');
    },
  }),
}));

describe('starsea bountiful chest creation cards', () => {
  it('maps 32 unique creation cards exclusively to chest-bearing islets', () => {
    const entries = Object.entries(chestCardByIsletId);
    expect(entries).toHaveLength(32);

    const cardNames = new Set<string>();
    for (const [isletId, cardName] of entries) {
      expect(isletById.has(isletId), `unknown islet ${isletId}`).toBe(true);
      expect(chestIsletIds.has(isletId), `${isletId} should have a chest`).toBe(true);
      expect(cardName.trim().length).toBeGreaterThan(0);
      expect(cardNames.has(cardName), `duplicate card ${cardName}`).toBe(false);
      cardNames.add(cardName);
      expect(getIsletChestCard(isletId)).toBe(cardName);
    }
  });

  it('returns null for seasonal islets without creation cards and encounter islets', () => {
    for (const id of ['glasswater', 'bamboo-brook', 'dragonfly-night', 'boardwalk-maze-luca', 'insect-chorus']) {
      expect(getIsletChestCard(id)).toBeNull();
    }
  });

  it('matches islets when searching by creation card name', () => {
    expect(filterIslets('hexia-h83', '拾穗黄昏秋千').map((i) => i.id)).toEqual(['heartsea']);
    expect(filterIslets('taffeh-t31', '向日葵水井').map((i) => i.id)).toEqual(['orevale']);
    expect(filterIslets('hexia-h84', '青带凤蝶挂画').map((i) => i.id)).toEqual(['nightmoor']);
    expect(filterIslets('hexia-h84', '挂画')).toHaveLength(8);
  });

  it('renders the creation card name or empty label inside IsletChestRow', () => {
    const withCard = renderToStaticMarkup(
      createElement(IsletChestRow, { opened: false, onToggle: () => {}, card: '拾穗阳伞' }),
    );
    expect(withCard).toContain('data-islet-chest-card="拾穗阳伞"');
    expect(withCard).toContain('创想卡：拾穗阳伞');

    const withoutCard = renderToStaticMarkup(
      createElement(IsletChestRow, { opened: true, onToggle: () => {}, card: null }),
    );
    expect(withoutCard).toContain('data-islet-chest-card=""');
    expect(withoutCard).toContain('无创想卡');
  });
});
