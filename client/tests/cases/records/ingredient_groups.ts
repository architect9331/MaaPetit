import type { IngredientGroup } from '@/records/ingredientGroups/ingredientGroupRecord';
import { GROUP_NAME_MAX } from '@/records/ingredientGroups/ingredientGroups';
import { saveIngredientGroup, useIngredientGroupStore } from '@/records/ingredientGroups/ingredientGroupStore';
import type { RecordPages } from '../pages';

const SOUP: IngredientGroup = {
  id: 'u-soup', name: '一二三四五六七八九十'.repeat(9).slice(0, GROUP_NAME_MAX), items: [{ id: '41001', max_stars: 2 }, { id: '30220' }],
};
type Told = { account_key: string; groups: IngredientGroup[] };

export default {
  open: () => useIngredientGroupStore.getState().load(),
  changes: [[() => saveIngredientGroup(SOUP.id, { name: SOUP.name, items: SOUP.items }), { account_key: 'CN:500000001', groups: [SOUP] } satisfies Told]],
  shown: () => {
    const { accountKey, groups } = useIngredientGroupStore.getState().record!;
    return { account_key: accountKey, groups };
  },
} satisfies RecordPages;
