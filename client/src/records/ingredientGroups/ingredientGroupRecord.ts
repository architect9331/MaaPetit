/**
 * 自动做菜的自定义食材组。存在应用数据目录 `config/cuisine/ingredient_groups.json`，桌面端和局域网页面
 * 读写同一份，智能体做菜时读它；不分账号。预设组不存，两边各自按食材标签算（见 records/ingredientGroups/ingredientGroups.ts）。
 */
export interface IngredientGroupItem {
  /** 材料 id */
  id: string;
  /** 这种食材最多用到几星；不设时按「默认可用星级」 */
  max_stars?: 1 | 2 | 3;
}

export interface IngredientGroup {
  id: string;
  name: string;
  items: IngredientGroupItem[];
}

export type IngredientGroupChange = Pick<IngredientGroup, 'name' | 'items'> | null;
