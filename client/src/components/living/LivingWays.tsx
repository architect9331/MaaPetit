import { useTranslation } from 'react-i18next';
import {
  CRAFT_WAY,
  GLENN_WAY,
  livingLabel,
  livingMaterialName,
  livingWays,
  type LivingCatalog,
  type LivingItem,
} from '@/utils/livingCatalog';
import { limitedSizes } from '@/utils/handbookGiftTags';
import { neighborVersionId } from '@/utils/neighborVersion';
import { ShopSearchButton } from '../aggregator/ShopSearchButton';
import { HandbookLink } from '../handbook/HandbookUI';
import { BagCount, useBagEntry } from './BagControls';
import { livingWayLabel, neighborWay } from './livingCardInfo';

/**
 * 一件家具或服饰的全部来源：自己做的列出材料，格连商店的可以去聚合站找谁在卖。
 * 有友邻版的，最后写友邻版在哪买；要先有普通款，友邻衣橱才会刷出来，而普通款不能直接送，这两点写在下面。
 */
export function LivingWays({ catalog, item, onSearchAggregator }: {
  catalog: LivingCatalog;
  item: LivingItem;
  onSearchAggregator?: (query: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const sizes = limitedSizes(item);
  const neighborVersion = useBagEntry(item.neighbor ? neighborVersionId(item.id) : null);
  return (
    <ul className="space-y-2">
      {livingWays(item).map((way) => (
        <li key={way} className="flex flex-wrap items-center gap-2 text-sm" data-living-way={way}>
          <span className="font-semibold text-text-primary">{livingWayLabel(way, language, t)}</span>
          {way === CRAFT_WAY && Object.entries(item.craft ?? {}).map(([material, count]) => {
            const name = catalog.materialName(material);
            return (
              <HandbookLink key={material} icon={name}>
                {livingMaterialName(name, language)} ×{count}
              </HandbookLink>
            );
          })}
          {way === GLENN_WAY && (
            <>
              <span className="tabular-nums text-text-secondary">{t('handbook.coinsAmount', { price: item.glenn })}</span>
              {onSearchAggregator && <ShopSearchButton name={item.name} onSearch={onSearchAggregator} />}
            </>
          )}
          {way !== GLENN_WAY && way !== CRAFT_WAY && item.price !== undefined && item.currency && (
            <span className="tabular-nums text-text-secondary">{item.price} {livingLabel(item.currency, language)}</span>
          )}
        </li>
      ))}
      {item.neighbor && (
        <li className="flex flex-wrap items-center gap-2 text-sm" data-living-way="neighbor">
          <span className="font-semibold text-text-primary">{t('handbook.living.neighborOutfits')}</span>
          <span className="tabular-nums text-text-secondary">{neighborWay(item, t)}</span>
          {sizes && <span className="text-text-secondary">{t('handbook.living.neighborSizes', { sizes })}</span>}
          <BagCount entry={neighborVersion} compact />
          <p className="basis-full text-caption text-text-secondary" data-neighbor-note>
            {t(onSearchAggregator && item.glenn !== undefined ? 'handbook.living.neighborMarket' : 'handbook.living.neighborFirst')}
          </p>
        </li>
      )}
    </ul>
  );
}
