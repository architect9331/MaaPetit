import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, string>) =>
      opts ? key + ':' + Object.values(opts).join(',') : key,
    i18n: { language: 'zh-CN' },
  }),
}));

import { FlowerBreedingChart, buildFamilyTree } from '../src/components/FlowerBreedingChart';
import {
  FLOWER_FAMILIES,
  canToggleMultiRecipe,
  getFamilyRecipes,
  type FlowerRecipe,
} from '../src/utils/flowerHybrid';

describe('buildFamilyTree', () => {
  it('covers every flower family and returns an empty tree for recipe-less petunia', () => {
    for (const fam of FLOWER_FAMILIES) {
      const recipes = getFamilyRecipes(fam.id);
      const tree = buildFamilyTree(fam.id);
      if (recipes.length === 0) {
        expect(tree.nodes, fam.id).toEqual([]);
        expect(tree.edges, fam.id).toEqual([]);
        continue;
      }
      expect(tree.edges.length, fam.id).toBeGreaterThan(0);
      expect(tree.nodes.length, fam.id).toBeGreaterThan(0);
      const resultColors = new Set(tree.nodes.filter((n) => n.recipe).map((n) => n.color));
      for (const recipe of recipes) {
        expect(resultColors.has(recipe.result), fam.id + ':' + recipe.id).toBe(true);
      }
      const maxCol = Math.max(...tree.nodes.map((n) => n.col));
      const gens = tree.nodes.map((n) => n.col);
      expect(maxCol).toBeGreaterThanOrEqual(0);
      expect(new Set(gens).size).toBe(maxCol + 1);
    }
    expect(getFamilyRecipes('petunia')).toEqual([]);
    expect(buildFamilyTree('petunia')).toEqual({ nodes: [], edges: [] });
  });

  it('attaches recipes to stub product nodes so they stay selectable', () => {
    const withStubs = FLOWER_FAMILIES.map((f) => buildFamilyTree(f.id)).find((tree) =>
      tree.nodes.some((n) => n.kind === 'stub'),
    );
    expect(withStubs).toBeDefined();
    const stubs = withStubs!.nodes.filter((n) => n.kind === 'stub');
    for (const stub of stubs) {
      expect(stub.recipe, stub.key).toBeDefined();
      expect(stub.recipe?.result).toBe(stub.color);
    }
  });
});

describe('FlowerBreedingChart multi-recipe UI', () => {
  it('shows pending formula for petunia', () => {
    const html = renderToStaticMarkup(
      createElement(FlowerBreedingChart, {
        family: 'petunia',
        activeRecipes: [],
        onSelectRecipe: () => undefined,
      }),
    );
    expect(html).toContain('handbook.pendingFormula');
  });

  it('keeps single-select body click and exposes multi toggle affordance', () => {
    let primary: FlowerRecipe | undefined;
    let candidate: FlowerRecipe | undefined;
    let family = FLOWER_FAMILIES[0].id;
    for (const fam of FLOWER_FAMILIES) {
      const recipes = getFamilyRecipes(fam.id);
      for (const recipe of recipes) {
        const other = recipes.find((r) => r.id !== recipe.id && canToggleMultiRecipe([recipe], r));
        if (other) {
          family = fam.id;
          primary = recipe;
          candidate = other;
          break;
        }
      }
      if (primary && candidate) break;
    }
    expect(primary).toBeDefined();
    expect(candidate).toBeDefined();

    const html = renderToStaticMarkup(
      createElement(FlowerBreedingChart, {
        family,
        activeRecipes: [primary!],
        onSelectRecipe: (_recipe: FlowerRecipe) => undefined,
        onToggleMultiRecipe: (_recipe: FlowerRecipe) => undefined,
      }),
    );

    expect(html).toContain('flowerWorkbench.multiRecipeAddTitle');
    expect(html).toContain('flowerWorkbench.breedingChartRarityLegend');
    expect(html).toContain('handbook.labels.common');
    expect(html).toContain('handbook.labels.gold');
    expect(canToggleMultiRecipe([primary!], candidate!)).toBe(true);
    expect(canToggleMultiRecipe([primary!, candidate!], candidate!)).toBe(true);
  });
});
