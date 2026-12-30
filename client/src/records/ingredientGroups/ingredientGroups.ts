/**
 * 自动做菜的食材组。清单里写 `group:<组 id>`，和单种食材的材料 id 放在一起：
 * - 预设组按食材标签分类（`group:freshwater_fish`），成员由资料算出，不能改；
 * - 自定义组（`group:u-…`）存在后端，见 records/ingredientGroups/ingredientGroupRecord.ts。
 * 智能体按同一份材料表展开（`cooking/plans/l4/groups.py`），有哪些预设组只看这里。
 */
import type { IngredientGroup, IngredientGroupItem } from './ingredientGroupRecord';
import { getPantryOptionLabel, PANTRY_OPTIONS } from '@/catalog/recipes';
import { cookingItems } from '@/catalog/handbookCooking';
import { getMaterialById } from '@/catalog/materialPrices';

export const GROUP_PREFIX = 'group:';
export const GROUP_NAME_MAX = 24;
export const GROUPS_MAX = 50;

/** 预设组的食材标签，按列出的顺序 */
export const PRESET_TAGS = [
  'any_fish', 'freshwater_fish', 'sea_fish', 'any_seafood', 'crab', 'shrimp', 'shellfish',
  'any_veg', 'any_fruit', 'any_grain', 'flower',
] as const;

export interface GroupInfo {
  /** 清单里写的 `group:…` */
  ref: string;
  name: string;
  preset: boolean;
  items: readonly IngredientGroupItem[];
}

export const isGroupRef = (value: string): boolean => value.startsWith(GROUP_PREFIX);
export const groupRef = (id: string): string => `${GROUP_PREFIX}${id}`;

const presetItems = new Map(
  PRESET_TAGS.map((tag) => [
    tag,
    Object.keys(cookingItems)
      .filter((id) => (getMaterialById(Number(id))?.cookingTags as readonly string[] | undefined)?.includes(tag))
      .map((id): IngredientGroupItem => ({ id })),
  ]),
);
const presetOption = new Map(PANTRY_OPTIONS.map((option) => [option.id as string, option]));

/** 全部食材组：自定义的在前，预设的在后；名字随界面语言，所以每次渲染时取 */
export function listGroups(custom: readonly IngredientGroup[] | null): GroupInfo[] {
  return [
    ...(custom ?? []).map(({ id, name, items }) => ({ ref: groupRef(id), name, preset: false, items })),
    ...PRESET_TAGS.map((tag) => ({
      ref: groupRef(tag),
      name: getPantryOptionLabel(presetOption.get(tag)!),
      preset: true,
      items: presetItems.get(tag)!,
    })),
  ];
}

/** 组的成员，按 `group:…` 查；没有这个组（删掉了）时没有这一项 */
export type GroupMembers = ReadonlyMap<string, readonly IngredientGroupItem[]>;

export function groupMembers(custom: readonly IngredientGroup[]): GroupMembers {
  return new Map([
    ...PRESET_TAGS.map((tag) => [groupRef(tag), presetItems.get(tag)!] as const),
    ...custom.map(({ id, items }) => [groupRef(id), items] as const),
  ]);
}

/** 预设的成员由资料算出，自定义的一个都还没读到时也知道 */
export const presetMembers: GroupMembers = groupMembers([]);

/** 新组的 id：后端只收 `u-` 开头的小写字母和数字 */
export function newGroupId(taken: ReadonlySet<string>): string {
  for (;;) {
    const id = `u-${Math.random().toString(36).slice(2, 10)}`;
    if (id.length > 4 && !taken.has(id)) return id;
  }
}
