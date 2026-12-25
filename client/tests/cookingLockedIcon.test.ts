import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import type { CuisineRecordView } from '@/records/cuisineRecordService';
import { makeWorkbenchDom, WorkbenchElement } from './stubs/workbenchDom';

const backend = vi.hoisted(() => ({ view: null as unknown }));

vi.mock('@/services/hostClient', () => ({ watchJournal: () => () => {} }));
vi.mock('@/records/cuisineRecordService', () => ({
  fetchCuisineRecord: async () => backend.view,
  updateCuisineRecord: async () => backend.view,
}));
vi.mock('@/components/items/HandbookItemIcon', async () => {
  const { createElement } = await import('react');
  return {
    HandbookItemIcon: ({ name, className }: { name: string; className?: string }) =>
      createElement('i', { 'data-icon': name, className }),
  };
});

import { CookingCatalogList } from '@/features/cooking/CookingCatalogCards';
import { CookingWorkbenchModal } from '@/features/cooking/CookingWorkbenchModal';
import { useCuisineRecordStore } from '@/records/cuisineRecordStore';
import { NO_STATUS_CATEGORIES } from '@/records/cuisineRecipeStatus';
import { CUISINE_RECIPES } from '@/catalog/cuisineRecipes';

const [locked, unlocked, unknown] = CUISINE_RECIPES.filter((recipe) => !NO_STATUS_CATEGORIES.has(recipe.category));
const notApplicable = CUISINE_RECIPES.find((recipe) => NO_STATUS_CATEGORIES.has(recipe.category))!;
const view: CuisineRecordView = {
  selected_key: 'CN:100001',
  active_key: 'CN:100001',
  accounts: [{ key: 'CN:100001', uid: '100001', is_active: true }],
  record: {
    schema_version: 1,
    cooking_level: null,
    recipes: {
      [locked.id]: { state: 'locked', proficiency: null, source: 'manual', updated_at: null },
      [unlocked.id]: { state: 'unlocked', proficiency: 2, source: 'manual', updated_at: null },
    },
    inventory: null,
    updated_at: null,
  } as unknown as CuisineRecordView['record'],
};

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root | null = null;

beforeEach(async () => {
  setLanguage('zh-CN');
  dom = makeWorkbenchDom();
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('HTMLElement', WorkbenchElement);
  vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
  vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  backend.view = view;
  useCuisineRecordStore.setState({ view: null, chosenKey: null, error: null, loading: false });
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});

afterEach(async () => {
  if (root) await React.act(async () => root!.unmount());
  root = null;
  vi.unstubAllGlobals();
  setLanguage('en-US');
});

const isGrey = (holder: string, id: string) =>
  dom.document.body
    .elements()
    .find((element) => element.getAttribute(holder) === id)!
    .elements('i')
    .find((element) => element.getAttribute('data-icon'))!
    .className.split(' ')
    .includes('grayscale');

describe('the dish icon on a recipe card', () => {
  it('is grey only for a locked dish; to-confirm and not-applicable dishes stay bright', { timeout: 15000 }, async () => {
    await React.act(async () => root!.render(React.createElement(CookingWorkbenchModal, { open: true, onClose: () => {} })));
    const grey = [locked, unlocked, unknown, notApplicable].map((recipe) => isGrey('data-cooking-card', recipe.id));
    expect(grey).toEqual([true, false, false, false]);
  });

  it('is grey in the list layout too', async () => {
    await React.act(async () =>
      root!.render(
        React.createElement(CookingCatalogList, {
          recipes: [locked, unlocked],
          onOpen: () => {},
          isLocked: (id: string) => id === locked.id,
        }),
      ),
    );
    expect([locked, unlocked].map((recipe) => isGrey('data-cooking-list-row', recipe.id))).toEqual([true, false]);
  });
});
