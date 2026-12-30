import { useMemo } from 'react';
import { GiftPlanPanel } from './GiftPlanPanel';
import type { SearchAggregator } from '@/components/items/ShopSearchButton';
import type { MetNeighbors } from '@/records/neighbors';
import { handbookName, neighborText } from '@/catalog/gameNames';
import { neighbors } from '@/catalog/handbookNeighbors';
import { useLivingEntries } from './useLivingEntries';
import { useGiftPeeks } from './useGiftPeeks';

interface Props {
  open: boolean;
  known: MetNeighbors;
  language: string;
  onJumpToRecipe?: (recipeId: string) => void;
  onSearchAggregator?: SearchAggregator;
}

/** 「礼物推荐」页签：推荐的东西点开和详情里一样弹小卡 */
export function NeighborGiftPlan({ open, known, language, onJumpToRecipe, onSearchAggregator }: Props) {
  const living = useLivingEntries(open);
  const met = useMemo(() => neighbors.filter(({ id }) => (known.met ?? known.certain).has(id)), [known]);
  const { itemLabel, openGift, searchMarket, peeks } = useGiftPeeks({ living, language, onJumpToRecipe, onSearchAggregator });
  return (
    <>
      <GiftPlanPanel
        met={met}
        whole={known.count !== null}
        living={living}
        neighborLabel={(item) => handbookName(item.names, language)}
        tagLabel={(text) => neighborText(text, language)}
        itemLabel={itemLabel}
        opener={openGift}
        onSearch={searchMarket}
      />
      {peeks}
    </>
  );
}
