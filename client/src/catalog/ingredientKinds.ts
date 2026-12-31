/**
 * Whole kinds of ingredients, such as 「所有鱼类」: which ingredients belong to one and what it is called. 「单独保留」 takes a
 * kind in one row for all of them. The agent reads the same table (`cooking/catalog.py`): another kind is another row there.
 */
import table from '@resource-data/ingredient_kinds.json';
import { uiLanguage, type SupportedLanguage } from '@/i18n';
import { MATERIAL_PRICES } from './materialPrices';

interface IngredientKind {
  /** An ingredient with one of these cooking tags belongs to it */
  tags: readonly string[];
  label: Record<SupportedLanguage, string>;
}

const KINDS: Readonly<Record<string, IngredientKind>> = table;

const MEMBERS: ReadonlyMap<string, ReadonlySet<string>> = new Map(Object.entries(KINDS).map(([kind, { tags }]) => [
  kind,
  new Set(MATERIAL_PRICES.filter(({ cookingTags = [] }) => cookingTags.some((tag) => tags.includes(tag))).map(({ id }) => String(id))),
]));

export const INGREDIENT_KINDS: readonly string[] = [...MEMBERS.keys()];

/** `id` is a kind, not a single ingredient */
export const isKind = (id: string): boolean => MEMBERS.has(id);

/** The ingredients of a kind, by material id */
export const kindMembers = (kind: string): ReadonlySet<string> => MEMBERS.get(kind)!;

/** The kinds an ingredient belongs to */
export const kindsOf = (id: string): string[] => INGREDIENT_KINDS.filter((kind) => kindMembers(kind).has(id));

export const kindLabel = (kind: string): string => KINDS[kind].label[uiLanguage()];
