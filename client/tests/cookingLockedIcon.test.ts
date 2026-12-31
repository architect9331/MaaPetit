import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import type { CookingRecord } from '@/records/cooking/cookingRecord';
import { forget, toldRecord } from './stubs/accountRecord';
import { inventoryOf } from './stubs/inventory';
import { makeWorkbenchDom, WorkbenchElement } from './stubs/workbenchDom';

vi.mock('@/utils/hostClient', async () => (await import('./stubs/accountRecord')).withRecords({
  read: (name) => toldRecord('CN:100001', name === 'backpack' ? { inventory: inventoryOf() } : record),
}));
vi.mock('@/components/items/HandbookItemIcon', async () => {
  const { createElement } = await import('react');
  return {
    HandbookItemIcon: ({ name, className }: { name: string; className?: string }) =>
      createElement('i', { 'data-icon': name, className }),
  };
});

import { RecipeList } from '@/features/cooking/RecipeCards';
import { CookingWorkbenchModal } from '@/features/cooking/CookingWorkbenchModal';
import { useCookingRecordStore } from '@/records/cooking/cookingRecordStore';
import { useBackpack } from '@/records/inventory/backpackStore';
import { NO_STATUS_CATEGORIES } from '@/records/recipeStatus/recipeStatus';
import { RECIPES } from '@/catalog/recipes';

const [locked, unlocked, unknown] = RECIPES.filter((recipe) => !NO_STATUS_CATEGORIES.has(recipe.category));
const notApplicable = RECIPES.find((recipe) => NO_STATUS_CATEGORIES.has(recipe.category))!;
const record: CookingRecord = {
  cooking_level: null,
  recipes: {
    [locked.id]: { state: 'locked', proficiency: null, source: 'manual', updated_at: null },
    [unlocked.id]: { state: 'unlocked', proficiency: 2, source: 'manual', updated_at: null },
  },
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
  forget(useCookingRecordStore);
  forget(useBackpack);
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
        React.createElement(RecipeList, {
          recipes: [locked, unlocked],
          onOpen: () => {},
          isLocked: (id: string) => id === locked.id,
        }),
      ),
    );
    expect([locked, unlocked].map((recipe) => isGrey('data-cooking-list-row', recipe.id))).toEqual([true, false]);
  });
});
