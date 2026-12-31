import { useState } from 'react';
import { neighborText } from '@/catalog/gameNames';
import { giftItem } from '@/catalog/handbookGiftItems';
import type { LivingEntries } from '@/catalog/livingLookup';
import { RecipePeekCard } from '@/components/items/RecipePeekCard';
import { GiftItemPeek } from '@/components/items/GiftItemPeek';
import { LivingPeekCard } from '@/components/items/LivingPeekCard';
import { gameItemName } from '@/catalog/itemNames';
import type { SearchAggregator } from '@/components/items/ShopSearchButton';
import { giftTarget } from '@/catalog/giftTarget';

interface Options {
  /** 家具和服饰的资料，按中文名 */
  living: LivingEntries;
  language: string;
  onJumpToRecipe?: (recipeId: string) => void;
  onSearchAggregator?: SearchAggregator;
  /** 去聚合站或料理页面前，还要关掉的 */
  onLeave?: () => void;
}

/** 点开一样东西弹出的小卡，友邻详情和「礼物推荐」共用；peeks 要放进页面里 */
export function useGiftPeeks({ living, language, onJumpToRecipe, onSearchAggregator, onLeave }: Options) {
  const [recipeId, setRecipeId] = useState<string | null>(null);
  const [livingPeek, setLivingPeek] = useState<{ name: string; gift: boolean } | null>(null);
  const [item, setItem] = useState<string | null>(null);

  /** 物品的名字：友邻资料的译名只覆盖一部分，没有的用聚合站的物品译名 */
  const itemLabel = (text: string) => {
    const own = neighborText(text, language);
    return own !== text ? own : gameItemName(text, language);
  };
  /** 点开一样礼物，不销毁友邻手册；没有资料的返回 undefined，不做假链接 */
  const openGift = (gift: string): (() => void) | undefined => {
    const target = giftTarget(gift, living);
    switch (target?.type) {
      case 'recipe': return () => setRecipeId(target.id);
      case 'living': return () => setLivingPeek({ name: target.name, gift: true });
      case 'item': return () => setItem(target.name);
      default: return undefined;
    }
  };
  const leave = (go: () => void) => {
    setRecipeId(null);
    setLivingPeek(null);
    setItem(null);
    onLeave?.();
    go();
  };
  const searchMarket: SearchAggregator | undefined = onSearchAggregator && ((query, channel) => leave(() => onSearchAggregator(query, channel)));

  const peeks = (
    <>
      <RecipePeekCard
        recipeId={recipeId}
        onClose={() => setRecipeId(null)}
        onOpenWorkbench={onJumpToRecipe && ((id) => leave(() => onJumpToRecipe(id)))}
      />
      <LivingPeekCard
        entry={(livingPeek && living.get(livingPeek.name)) || null}
        gift={livingPeek?.gift}
        onClose={() => setLivingPeek(null)}
        onSearchAggregator={searchMarket}
      />
      <GiftItemPeek
        item={item === null ? null : giftItem(item)}
        label={itemLabel}
        onClose={() => setItem(null)}
        onSearchAggregator={searchMarket}
      />
    </>
  );
  return {
    itemLabel, openGift, searchMarket, peeks,
    openRecipe: setRecipeId,
    /** 不当作礼物，只看这件东西 */
    openLiving: (name: string) => setLivingPeek({ name, gift: false }),
  };
}
