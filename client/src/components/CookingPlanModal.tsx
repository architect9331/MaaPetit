import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { Check, Search, X } from 'lucide-react';
import i18n from '@/i18n';
import {
  COOKING_APPLIANCES,
  CUISINE_RECIPES,
  DISH_CATEGORIES,
  PANTRY_OPTIONS,
  getCategoryLabel,
  getPantryOptionLabel,
} from '@/utils/cuisineRecipes';
import { getConfigDir, isTauri, joinPath } from '@/utils/paths';
import { loggers } from '@/utils/logger';

const log = loggers.app;
const PLAN_FILE = 'cooking-plan.json';
const LOCAL_KEY = 'maapetit-cooking-plan-v1';

export interface CookingPlanData {
  version: 1;
  recipes: string[];
  ingredientCategories: string[];
  createdAt: string;
}

const ALL_RECIPE_NAMES = CUISINE_RECIPES.map((recipe) => recipe.name);
const CATEGORY_OPTIONS = PANTRY_OPTIONS.filter((option) => option.isCategory);

function isZh(): boolean {
  return (i18n.resolvedLanguage || i18n.language || 'zh').toLowerCase().startsWith('zh');
}

function label(zh: string, en: string): string {
  return isZh() ? zh : en;
}

export function CookingPlanModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(ALL_RECIPE_NAMES));
  const [categories, setCategories] = useState<Set<string>>(
    () => new Set(CATEGORY_OPTIONS.map((option) => option.id)),
  );
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [appliance, setAppliance] = useState('all');
  const [saving, setSaving] = useState(false);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return CUISINE_RECIPES.filter((recipe) => {
      if (q && !`${recipe.name} ${recipe.tags.join(' ')}`.toLowerCase().includes(q)) return false;
      if (category !== 'all' && recipe.category !== category) return false;
      if (appliance !== 'all' && recipe.appliance !== appliance) return false;
      // A recipe is available only when every fixed ingredient slot accepts at
      // least one of the user-allowed ingredient categories.
      if (!recipe.ingredients.every((slot) => slot.accepts.some((id) => categories.has(id)))) return false;
      return true;
    });
  }, [query, category, appliance, categories]);

  if (!open) return null;

  const toggle = (name: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const toggleCategory = (id: string) => {
    setCategories((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const save = async () => {
    const plan: CookingPlanData = {
      version: 1,
      recipes: CUISINE_RECIPES
        .filter((recipe) => selected.has(recipe.name)
          && recipe.ingredients.every((slot) => slot.accepts.some((id) => categories.has(id))))
        .map((recipe) => recipe.name),
      ingredientCategories: CATEGORY_OPTIONS.map((option) => option.id).filter((id) => categories.has(id)),
      createdAt: new Date().toISOString(),
    };
    setSaving(true);
    try {
      if (isTauri()) {
        const { writeTextFile, mkdir } = await import('@tauri-apps/plugin-fs');
        const dir = await getConfigDir();
        await mkdir(dir, { recursive: true });
        await writeTextFile(joinPath(dir, PLAN_FILE), JSON.stringify(plan, null, 2));
      } else if (typeof localStorage !== 'undefined') {
        localStorage.setItem(LOCAL_KEY, JSON.stringify(plan));
      }
      onClose();
    } catch (error) {
      log.warn('保存自动做菜计划失败:', error);
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/45 p-4">
      <div className="flex max-h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-bg-primary shadow-2xl">
        <div className="flex items-center justify-between border-b border-border bg-bg-secondary px-5 py-4">
          <div>
            <h3 className="text-base font-bold text-text-primary">
              {label('自动做菜计划', 'Auto-Cooking Plan')}
            </h3>
            <p className="mt-0.5 text-xs text-text-secondary">
              {label('默认全选，可筛选后取消不需要的菜谱与食材类别。', 'All selected by default; uncheck recipes or ingredient categories to exclude.')}
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-2 text-text-secondary hover:bg-bg-hover" aria-label={label('关闭', 'Close')}>
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="border-b border-border bg-bg-primary px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={label('搜索菜名或标签', 'Search recipe or tag')}
                className="w-full rounded-lg border border-border bg-bg-secondary py-2 pl-9 pr-3 text-sm text-text-primary focus:border-accent focus:outline-none"
              />
            </div>
            <select value={category} onChange={(event) => setCategory(event.target.value)} className="rounded-lg border border-border bg-bg-secondary px-3 py-2 text-sm">
              <option value="all">{label('全部类别', 'All categories')}</option>
              {DISH_CATEGORIES.map((item) => <option key={item.id} value={item.id}>{getCategoryLabel(item.id)}</option>)}
            </select>
            <select value={appliance} onChange={(event) => setAppliance(event.target.value)} className="rounded-lg border border-border bg-bg-secondary px-3 py-2 text-sm">
              <option value="all">{label('全部厨具', 'All appliances')}</option>
              {COOKING_APPLIANCES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            <button type="button" onClick={() => setSelected(new Set(ALL_RECIPE_NAMES))} className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-bg-hover">
              {label('全部菜谱', 'All recipes')}
            </button>
            <button type="button" onClick={() => setSelected(new Set())} className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-bg-hover">
              {label('清空', 'Clear')}
            </button>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_240px] gap-0">
          <div className="overflow-y-auto p-4">
            <div className="grid grid-cols-2 gap-2">
              {visible.map((recipe) => {
                const checked = selected.has(recipe.name);
                return (
                  <button
                    key={recipe.id}
                    type="button"
                    onClick={() => toggle(recipe.name)}
                    className={clsx(
                      'flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm transition-colors',
                      checked ? 'border-accent/60 bg-accent/10 text-text-primary' : 'border-border bg-bg-secondary text-text-secondary hover:border-accent/40',
                    )}
                  >
                    <span className={clsx('flex h-4 w-4 items-center justify-center rounded border', checked ? 'border-accent bg-accent text-white' : 'border-border')}>
                      {checked && <Check className="h-3 w-3" />}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{recipe.name}</span>
                    <span className="shrink-0 text-[11px] text-text-secondary">{COOKING_APPLIANCES.find((a) => a.id === recipe.appliance)?.label}</span>
                  </button>
                );
              })}
            </div>
            {visible.length === 0 && <p className="py-10 text-center text-sm text-text-secondary">{label('没有匹配的菜谱', 'No matching recipes')}</p>}
          </div>

          <div className="overflow-y-auto border-l border-border bg-bg-secondary/50 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h4 className="text-sm font-bold text-text-primary">{label('允许消耗的食材类别', 'Allowed ingredient categories')}</h4>
              <button type="button" className="text-xs text-accent hover:underline" onClick={() => setCategories(new Set(CATEGORY_OPTIONS.map((o) => o.id)))}>
                {label('全选', 'All')}
              </button>
            </div>
            <p className="mb-3 text-xs text-text-secondary">{label('取消勾选后，包含该类别食材的菜谱不会出现在计划中。', 'Recipes requiring unchecked categories are excluded from the plan.')}</p>
            <div className="space-y-1.5">
              {CATEGORY_OPTIONS.map((option) => {
                const checked = categories.has(option.id);
                return (
                  <button key={option.id} type="button" onClick={() => toggleCategory(option.id)} className={clsx('flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm', checked ? 'bg-accent/10 text-text-primary' : 'text-text-secondary hover:bg-bg-hover')}>
                    <span className={clsx('flex h-4 w-4 items-center justify-center rounded border', checked ? 'border-accent bg-accent text-white' : 'border-border')}>
                      {checked && <Check className="h-3 w-3" />}
                    </span>
                    {getPantryOptionLabel(option)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-border bg-bg-secondary px-5 py-3">
          <span className="text-sm text-text-secondary">
            {label(`已选择 ${selected.size} 道菜谱`, `${selected.size} recipes selected`)}
          </span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm hover:bg-bg-hover">{label('取消', 'Cancel')}</button>
            <button type="button" onClick={() => void save()} disabled={saving || selected.size === 0} className="rounded-lg bg-accent px-5 py-2 text-sm font-semibold text-white disabled:opacity-50">
              {saving ? label('保存中…', 'Saving…') : label('保存做菜计划', 'Save Cooking Plan')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
