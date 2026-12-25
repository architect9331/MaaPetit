import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CookingCatalogGridCard, CookingCatalogList } from '@/features/cooking/CookingCatalogCards';
import { setLanguage } from '@/i18n';
import { CUISINE_RECIPES } from '@/catalog/cuisineRecipes';
import { makeWorkbenchDom } from './stubs/workbenchDom';

beforeAll(() => setLanguage('zh-CN'));
afterAll(() => setLanguage('en-US'));

const byName = (name: string) => CUISINE_RECIPES.find((recipe) => recipe.name === name)!;
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

it('writes cost, efficiency and profit on the card and in the list, with the ingredients in the hint', () => {
  const recipe = byName('梦幻星莓漫游派');
  const card = renderToStaticMarkup(createElement(CookingCatalogGridCard, { recipe, onOpen: () => {} }));
  const list = renderToStaticMarkup(createElement(CookingCatalogList, { recipes: [recipe], onOpen: () => {} }));
  for (const html of [card, list]) expect(text(html)).toContain('材料价 350 力气/碎钱 0.49 收益 +70');
  const hint = /data-mp-tooltip="([^"]*完美熟练度卖 420 碎钱)"/.exec(card)?.[1].split('\n');
  expect(hint).toHaveLength(recipe.ingredients.length + 2);
  expect(hint![2]).toMatch(/· 小麦$/);
});

it('opens the dish when the numbers are clicked, on the card and in the list', async () => {
  const dom = makeWorkbenchDom();
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
  const recipe = byName('梦幻星莓漫游派');
  const onOpen = vi.fn();
  for (const view of [createElement(CookingCatalogGridCard, { recipe, onOpen }), createElement(CookingCatalogList, { recipes: [recipe], onOpen })]) {
    await act(async () => root.render(view));
    const [value] = dom.document.body.elements('div').filter((element) => element.getAttribute('data-cooking-value') === recipe.id);
    await act(async () => value.click());
  }
  expect(onOpen).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('writes nothing for a dish without fixed ingredients', () => {
  const recipe = CUISINE_RECIPES.find(({ ingredients }) => !ingredients.length)!;
  expect(renderToStaticMarkup(createElement(CookingCatalogGridCard, { recipe, onOpen: () => {} }))).not.toContain('data-cooking-value');
});
