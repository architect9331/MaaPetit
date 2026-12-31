import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SelectDropdownProps } from '@/components/ui/SelectDropdown';
import i18n, { setLanguage } from '@/i18n';
import { defaultFlowerPlan, FLOWER_PLAN_KEY, readFlowers } from './stubs/flowers';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

vi.mock('@/components/items/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));
vi.mock('@/utils/hostClient', async (original) => (await import('./stubs/marksHost')).withMarks(await original<object>()));
vi.mock('@/features/flowers/FlowerBreedingChart', () => ({ FlowerBreedingChart: () => null }));
// The real dropdown portals its menu, which the test DOM does not support: options become buttons.
vi.mock('@/components/ui/SelectDropdown', async original => ({
  ...await original<typeof import('@/components/ui/SelectDropdown')>(),
  SelectDropdown: (props: SelectDropdownProps) =>
    React.createElement(
      'div',
      { 'data-select': props.ariaLabel, 'data-value': props.value },
      props.options.map((option) =>
        React.createElement(
          'button',
          { key: option.value, 'data-option': option.value, onClick: () => props.onChange(option.value) },
          option.label,
        ),
      ),
    ),
}));

import { CreatureWorkbenchModal } from '@/features/creatures/CreatureWorkbenchModal';
import { FlowerWorkbenchModal } from '@/features/flowers/FlowerWorkbenchModal';
import { FLOWER_FAMILIES, getFamilyColorTiers } from '@/catalog/flowerHybrid';
import { creatures, type Creature } from '@/catalog/handbookCreatures';
import { creatureGiftReactions, flowerGiftReactions, usesWikiCreatures } from '@/catalog/giftReactions';

const creature = (name: string) => creatures.find((entry) => entry.names['zh-CN'] === name)!;
const having = (neighbor: string, reaction: string) =>
  creatures.filter((entry) => creatureGiftReactions(entry, neighbor).some((found) => found === reaction));

describe('gift reactions of creatures and flowers', () => {
  it('reads creatures by the fish, shore and beetle tags and by name', () => {
    expect(having('isaki', 'dislike')).toEqual(creatures.filter((entry) => entry.kind === 'fish'));
    expect(having('medowlyn', 'dislike')).toEqual(creatures.filter((entry) => entry.kind === 'shore'));
    // 伊佐奇: 独角仙 is named among the loved gifts and is a beetle (liked by tag).
    expect(creatureGiftReactions(creature('独角仙'), 'isaki')).toEqual(['love', 'like']);
    expect(creatureGiftReactions(creature('独角仙'), 'dorjelang')).toEqual(['dislike']);
    expect(having('isaki', 'like').every((entry: Creature) => entry.kind === 'insect')).toBe(true);
    expect(creatures.some((entry) => creatureGiftReactions(entry, 'manna').length > 0)).toBe(false);
  });

  it('says which neighbors go by the player-compiled beetle list', () => {
    expect(['isaki', 'dorjelang', 'medowlyn'].map(usesWikiCreatures)).toEqual([true, true, false]);
  });

  it('reads flowers from their own gift data', () => {
    expect(flowerGiftReactions('lily', 'white', 'manna')).toEqual(['like']);
    expect(flowerGiftReactions('lily', 'yellow', 'manna')).toEqual([]);
  });
});

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;

beforeEach(async () => {
  setLanguage('zh-CN');
  dom = makeWorkbenchDom();
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
  vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  vi.unstubAllGlobals();
  setLanguage('en-US');
});

const select = (label: string) => dom.document.body.elements('div').find((entry) => entry.getAttribute('data-select') === i18n.t(label));
const options = (label: string) => (select(label)?.elements('button') ?? []).map((entry) => entry.getAttribute('data-option'));
const choose = async (label: string, value: string) => {
  const option = select(label)!.elements('button').find((entry) => entry.getAttribute('data-option') === value)!;
  await React.act(async () => option.click());
  dom.flushFrames();
};
const withAttribute = (name: string): WorkbenchElement[] =>
  dom.document.body.elements().filter((entry) => entry.getAttribute(name) !== null);
const summary = (count: number) => i18n.t('handbook.poolSummary', { total: count, missing: count, rare: 0, avgPrice: 0 }).split('·')[0].trim();

describe('the creature handbook filtered by neighbor and season', () => {
  // The less common filters are behind the button, which counts those in use.
  const more = () => withAttribute('data-creature-filters-toggle')[0];
  const openMore = () => React.act(async () => more().click());

  it('lists only neighbors that react to creatures, splits by reaction, and resets', { timeout: 20_000 }, async () => {
    vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 0, 15).getTime());
    await React.act(async () => root.render(React.createElement(CreatureWorkbenchModal, { open: true, onClose: () => {} })));
    expect(withAttribute('role').some((el) => el.getAttribute('role') === 'switch')).toBe(false);
    expect(select('handbook.neighborFilter')).toBeUndefined();
    await openMore();
    expect(select('handbook.labels.season')).toBeUndefined();
    expect(options('handbook.neighborFilter')).toEqual(['any', 'medowlyn', 'isaki', 'dorjelang']);
    expect(select('handbook.neighborReaction')).toBeUndefined();

    await choose('handbook.neighborFilter', 'isaki');
    expect(options('handbook.neighborReaction')).toEqual(['any', 'love', 'like', 'dislike']);
    expect(more().textContent).toBe(`${i18n.t('handbook.filters')}1`);
    expect(withAttribute('data-neighbor-beetles')).toHaveLength(1);
    await choose('handbook.neighborReaction', 'love');
    const text = dom.document.body.textContent;
    expect(text).toContain(summary(1));
    expect(text).toContain('独角仙');

    // 绵朵莉 only dislikes shore creatures: a single reaction needs no second choice.
    await choose('handbook.neighborFilter', 'medowlyn');
    expect(select('handbook.neighborReaction')).toBeUndefined();
    expect(dom.document.body.textContent).toContain(summary(65));

    const reset = dom.document.body.elements('button').find((entry) => entry.textContent.includes(i18n.t('handbook.resetFilters')))!;
    await React.act(async () => reset.click());
    expect(select('handbook.neighborFilter')!.getAttribute('data-value')).toBe('any');
    expect(dom.document.body.textContent).toContain(summary(255));
  });

  it('intersects the local season, reaction and islet without narrowing other areas to the islet', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 0, 15).getTime());
    await React.act(async () => root.render(React.createElement(CreatureWorkbenchModal, {
      open: true, onClose: () => {}, variant: 'page',
    })));
    await openMore();
    const counts = () => select('handbook.labels.area')!.elements('button').map((entry) => entry.textContent);
    expect(select('handbook.labels.season')).toBeUndefined();
    expect(select('handbook.currentSeason')).toBeUndefined();
    expect(counts()).toEqual(['全部地区 (255)', '禾夏星球 (128)', '塔法星球 (127)', '星海探索 (133)']);
    await choose('handbook.labels.area', 'starsea');
    await choose('handbook.starseaIsletFilter', 'night-bamboo');
    expect(counts()).toEqual(['全部地区 (255)', '禾夏星球 (128)', '塔法星球 (127)', '星海探索 (21)']);
    expect(withAttribute('data-creature-card')).toHaveLength(21);
    await choose('handbook.neighborFilter', 'isaki');
    await choose('handbook.neighborReaction', 'dislike');
    expect(counts()).toEqual(['全部地区 (117)', '禾夏星球 (53)', '塔法星球 (52)', '星海探索 (10)']);
    expect(withAttribute('data-creature-card')).toHaveLength(10);
    expect(dom.document.body.textContent).toContain(summary(10));
    await choose('handbook.neighborFilter', 'any');
    expect(withAttribute('data-creature-card')).toHaveLength(21);
  });

  it('shows a searched creature only during its season and keeps other filters on rollover', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 0, 15).getTime());
    const timer = vi.spyOn(window, 'setTimeout');
    await React.act(async () => root.render(React.createElement(CreatureWorkbenchModal, {
      open: true, onClose: () => {}, variant: 'page',
    })));
    const body = dom.document.body;
    const search = body.elements('input').find((entry) =>
      entry.getAttribute('placeholder') === i18n.t('handbook.creatureSearchPlaceholder'))!;
    await openMore();
    await choose('handbook.labels.time', 'night');
    await choose('handbook.matchMode', 'exclusive');
    await React.act(async () => search.input('红纹刺鳅'));
    expect(body.textContent).toContain(summary(0));
    expect(body.textContent).toContain(i18n.t('handbook.noResults'));
    expect(body.elements('nav')).toHaveLength(0);

    const advanceTo = async (month: number) => {
      clock.mockReturnValue(new Date(2026, month, 1).getTime());
      const tick = timer.mock.calls.filter(([, delay]) => delay === 60_000).at(-1)![0] as () => void;
      await React.act(async () => tick());
    };
    await advanceTo(2);
    expect(body.textContent).toContain(summary(1));
    expect(withAttribute('data-creature-card')[0].getAttribute('data-creature-card')).toBe('41009');
    expect(select('handbook.matchMode')!.getAttribute('data-value')).toBe('exclusive');
    expect(select('handbook.labels.time')!.getAttribute('data-value')).toBe('night');
    await advanceTo(8);
    expect(body.textContent).toContain(summary(0));
    await React.act(async () => body.elements('button').find((entry) => entry.textContent === i18n.t('handbook.resetFilters'))!.click());
    expect(body.textContent).toContain(summary(210));
  });
});

describe('the flower handbook filtered by neighbor', () => {
  it.each(['page', 'modal'] as const)('clears filters only on the explicit inventory shortcut (%s)', async variant => {
    const plan = { ...defaultFlowerPlan(), simFamily: 'winter_adonis', activeTargets: ['cream'] };
    const values = new Map([[FLOWER_PLAN_KEY, JSON.stringify({ plan, showSimulator: false })]]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: values.set.bind(values) });
    readFlowers(values);
    Object.assign(dom.document.defaultView, { setTimeout, clearTimeout });
    await React.act(async () => root.render(React.createElement(FlowerWorkbenchModal, { open: true, variant, onClose: vi.fn() })));
    const search = () => dom.document.body.elements('input').find(el =>
      el.getAttribute('placeholder') === i18n.t('flowerWorkbench.searchPlaceholder'))!;
    const click = (key: string) => React.act(async () => dom.document.body.elements('button')
      .find(el => el.textContent.trim().startsWith(i18n.t(`flowerWorkbench.${key}`)))!.click());
    const filters = () => [search().value, select('handbook.progress')!.getAttribute('data-value'),
      select('handbook.neighborFilter')!.getAttribute('data-value')];
    await React.act(async () => search().input('百合'));
    await choose('handbook.neighborFilter', 'manna');
    await choose('handbook.progress', 'missing');
    await click('tabSimulator');
    await click('tabRecipes');
    expect(filters()).toEqual(['百合', 'missing', 'manna']);
    await click('tabSimulator');
    await click('editInventory');
    expect(filters()).toEqual(['', 'all', 'any']);
    const cards = withAttribute('data-flower-card');
    expect(cards.map(card => card.getAttribute('data-flower-card'))).toEqual(
      getFamilyColorTiers('winter_adonis').map(({ color }) => color));
    const orange = cards.find(card => card.getAttribute('data-flower-card') === 'orange')!;
    await React.act(async () => orange.elements('button').find(el => el.getAttribute('data-flower-stock') !== null)!.click());
    expect(withAttribute('data-flower-stock-input')).toHaveLength(1);
  });

  it('keeps the families and colors the neighbor likes and moves to one of them', { timeout: 20_000 }, async () => {
    await React.act(async () => root.render(React.createElement(FlowerWorkbenchModal, { open: true, onClose: () => {} })));
    const families = () =>
      withAttribute('data-flower-family-group').flatMap((group) => group.elements('button')).length;
    expect(families()).toBe(FLOWER_FAMILIES.length);
    await choose('handbook.neighborFilter', 'tika');
    const liked = FLOWER_FAMILIES.map(({ id }) => getFamilyColorTiers(id).filter(({ color }) => flowerGiftReactions(id, color, 'tika').length))
      .filter((colors) => colors.length > 0);
    expect(liked.length).toBeGreaterThan(0);
    expect(families()).toBe(liked.length);
    expect(withAttribute('data-flower-card').map((card) => card.getAttribute('data-flower-card'))).toEqual(liked[0].map(({ color }) => color));
    await choose('handbook.neighborFilter', 'any');
    expect(families()).toBe(FLOWER_FAMILIES.length);
  });
});
