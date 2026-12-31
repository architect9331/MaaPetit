/** 材料、果子和生物的小卡：友邻手册里点开看怎么获得、卖多少钱、背包里有几个 */
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { loadBackpack } from '@/records/inventory/store';
import { handbookName } from '@/catalog/gameNames';
import type { GiftItem } from '@/catalog/handbookGiftItems';
import { ShopSearchButton, type SearchAggregator } from './ShopSearchButton';
import { BackpackBadge, useBackpackEntry } from './BackpackControls';
import { creatureCardInfo } from './creatureCardInfo';
import { HandbookItemIcon } from './HandbookItemIcon';
import { PeekDialog } from '@/components/ui/PeekDialog';

interface Props {
  /** 要看的东西；传 null 表示不显示 */
  item: GiftItem | null;
  /** 把中文名转成当前界面语言 */
  label: (zhText: string) => string;
  onClose: () => void;
  onSearchAggregator?: SearchAggregator;
}

export function GiftItemPeek({ item, ...props }: Props) {
  return item && <PeekCard key={item.id} item={item} {...props} />;
}

function PeekCard({ item, label, onClose, onSearchAggregator }: Props & { item: GiftItem }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const inBag = useBackpackEntry(item.id);
  useEffect(() => { void loadBackpack(); }, []);
  const { creature, material } = item;
  const info = creature && creatureCardInfo(creature, language, t);
  const places = info ? [info.locText, info.seasonPart, info.timePart]
    : (material?.places ?? []).map((names) => handbookName(names, language));
  return (
    <PeekDialog
      name={label(item.name)}
      icon={<BackpackBadge entry={inBag}><HandbookItemIcon name={item.name} size={56} /></BackpackBadge>}
      note={item.price !== null && t('handbook.price', { price: item.price })}
      onClose={onClose}
      data-gift-item-peek={item.id}
    >
      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-text-secondary">{t('handbook.living.howToGet')}</p>
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          {material && <span className="font-semibold">{t(`handbook.giftWays.${material.way}`)}</span>}
          {places.map((place) => <span key={place} className="mp-badge mp-badge-neutral">{place}</span>)}
          {onSearchAggregator && <ShopSearchButton name={item.name} onSearch={onSearchAggregator} channel="consignment" />}
        </div>
      </div>
    </PeekDialog>
  );
}
