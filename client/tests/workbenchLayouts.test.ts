import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { CookingWorkbenchModal } from '@/components/CookingWorkbenchModal';
import { CreatureWorkbenchModal } from '@/components/CreatureWorkbenchModal';
import { CropWorkbenchModal } from '@/components/CropWorkbenchModal';
import { FlowerWorkbenchModal } from '@/components/FlowerWorkbenchModal';
import { NeighborWorkbenchModal } from '@/components/NeighborWorkbenchModal';
import { StarseaWorkbenchModal } from '@/components/StarseaWorkbenchModal';
import { CUISINE_RECIPES } from '@/utils/cuisineRecipes';
import { makeWorkbenchDom, WorkbenchElement } from './stubs/workbenchDom';

const props = { open: true, onClose: () => {}, variant: 'page' } as const;
const cases = [
  ['cooking', createElement(CookingWorkbenchModal, props), 'list-row'],
  ['creature', createElement(CreatureWorkbenchModal, props), 'l2-loc'],
  ['crop', createElement(CropWorkbenchModal, { ...props, initialTab: 'handbook' }), 'l2-footer'],
  ['flower', createElement(FlowerWorkbenchModal, props), 'l2-price'],
  ['neighbor', createElement(NeighborWorkbenchModal, props), 'l2-countdown'],
  ['starsea', createElement(StarseaWorkbenchModal, props), 'l2-specs'],
] as const;

describe('handbook layout navigation', () => {
  let dom: ReturnType<typeof makeWorkbenchDom>;
  let root: Root;
  const previous = i18n.language;

  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN');
    dom = makeWorkbenchDom();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('window', dom.document.defaultView);
    vi.stubGlobal('HTMLElement', WorkbenchElement);
    vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
    vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
    Object.assign(dom.document.defaultView, { HTMLElement: WorkbenchElement });
    const { createRoot } = await import('react-dom/client');
    root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    await i18n.changeLanguage(previous);
  });

  async function switchTo(mode: 'grid' | 'list') {
    const label = i18n.t(`handbook.${mode}`);
    const button = dom.document.body.elements('button').find(
      (el) => el.getAttribute('aria-label') === label || el.textContent.trim() === label,
    );
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  }

  const matches = (attr: string) => dom.document.body.elements().filter(el => el.getAttribute(attr) !== null);

  it('keeps the dye selection through detail navigation and preselects a flower for lookup', async () => {
    const body = dom.document.body;
    async function click(label: string) {
      const button = body.elements('button').find(el => el.textContent.trimStart().startsWith(label) || el.getAttribute('aria-label') === label);
      expect(button, label).toBeDefined();
      await act(async () => button!.click());
    }
    await act(async () => root.render(createElement(FlowerWorkbenchModal, { ...props, variant: 'modal' })));
    await click('染发速查');
    expect(body.elements('table')).toHaveLength(1);
    expect(body.elements('td')).toHaveLength(100);
    expect(body.elements('td').flatMap(td => td.elements('button'))).toHaveLength(90);
    const palette = body.elements('button').find(button => button.textContent === '蓝色' && button.getAttribute('aria-pressed') !== null);
    expect(palette).toBeDefined();
    await act(async () => palette!.click());
    expect(body.elements('button').filter(el => el.getAttribute('data-match') === 'true')).toHaveLength(8);
    expect(body.textContent).toContain('蓝色系 · 4 种配方');
    await click('紫色 + 青色 → 蓝色');
    expect(body.textContent).toContain('展开全部（15）');
    expect(body.textContent).toContain('展开全部（6）');
    await click('紫色 + 青色 → 蓝色');
    expect(body.textContent).not.toContain('展开全部（15）');
    await act(async () => palette!.click());
    expect(matches('data-match')).toHaveLength(0);
    await click('按发色查');
    expect(body.textContent).toContain('白色系 · 1 种配方');
    await click('蓝色');
    expect(body.textContent).toContain('蓝色系 · 4 种配方');
    await click('展开全部（23）');
    await click('青夏朱顶红');
    expect(body.textContent).toContain('每次 2 朵');
    await click('返回列表');
    expect(body.textContent).toContain('收起');
    await click('青夏朱顶红');
    await click('查看可搭配的染发配方');
    expect(body.textContent).toContain('可用组合与发色');
    await click('选择鲜花 2');
    await click('黑绒百合');
    expect(body.textContent).toContain('黑绒百合');
    expect(body.textContent).toContain('绿色+红色橙色');
    await click('交换鲜花');
    expect(body.textContent).toContain('红色+绿色橙色');
    await click('清空鲜花 1');
    expect(body.textContent).toContain('青夏朱顶红');
    expect(body.elements('input').length).toBeGreaterThan(0);
  });

  it.each(cases)('switches %s between a grid and unique list rows', { timeout: 15000 }, async (name, page, detail) => {
    await act(async () => root.render(page));
    if (name === 'starsea') await switchTo('grid');
    expect(matches(`data-${name}-grid`)).toHaveLength(1);
    if (name === 'cooking') {
      expect(dom.document.body.textContent).toContain(i18n.t('cookingWorkbench.miracleEmptyHint', { tag: '烧烤' }));
      expect(dom.document.body.textContent).toContain(i18n.t('cookingWorkbench.mysteriousEmptyHint'));
    }
    await switchTo('list');
    expect(matches(`data-${name}-grid`)).toHaveLength(0);
    const rowKey = `data-${name}-list-row`;
    const rows = matches(rowKey).map(el => el.getAttribute(rowKey));
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows).size).toBe(rows.length);
    const details = matches(`data-${name}-${detail}`);
    expect(details.length).toBeGreaterThan(0);
    if (name === 'crop') {
      for (const label of ['cropWorkbench.listColBasePrice', 'cropWorkbench.listColKingPrice']) {
        expect(details[0].textContent).toContain(i18n.t(label));
        expect(details[0].textContent.split(i18n.t(label))[1]).toMatch(/^\s*\d+/);
      }
    }
    if (name === 'flower') {
      const value = details[0].textContent.trim();
      expect(value).toMatch(/^\d+/);
      expect(value).toBe(i18n.t('flowerWorkbench.priceCoins', { price: parseInt(value, 10) }));
    }
    if (name === 'cooking') expect(rows).toHaveLength(CUISINE_RECIPES.length);
  });

  it('distinguishes a hybrid without a known formula from a base parent', async () => {
    await act(async () => root.render(createElement(FlowerWorkbenchModal, {
      ...props, initialTarget: { family: 'petunia', color: 'light_purple' },
    })));
    await switchTo('list');
    const key = 'data-flower-l2-footer';
    const footer = matches(key).find(el => el.getAttribute(key) === 'light_purple');
    expect(footer?.textContent).toContain(i18n.t('handbook.pendingFormula'));
    expect(footer?.textContent).not.toContain(i18n.t('flowerWorkbench.baseParent'));
  });
});
