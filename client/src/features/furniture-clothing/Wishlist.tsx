/** 家具和服饰页的「愿望单」页签：想要的物品按怎么获得分三段，下面合计自己做要用的材料 */
import { useMemo } from 'react';
import { Minus, Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { removeWishes, useWishlistStore } from '@/records/wishlist/store';
import { isMarked, type Marked } from '@/records/marks';
import type { Wishes } from '@/records/wishlist';
import { COINS, groupWishes, hasTwoWays, MAX_WISH_COUNT, wishMaterials, wishPrices, type WishRow, type WishSection } from '@/records/wishlist';
import { livingItemName, livingLabel, livingMaterialName, type LivingCatalog } from '@/catalog/livingCatalog';
import { ShopSearchButton } from '@/components/items/ShopSearchButton';
import { NumberInput } from '@/components/ui/FormControls';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';
import { HandbookSection } from '@/components/ui/HandbookUI';
import { HandbookLink } from '@/components/items/HandbookItem';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { undoToast } from '@/components/ui/undoToast';
import { CraftButton } from '@/components/items/CraftButton';
import { livingWaySummary } from '@/components/items/livingCardInfo';
import { WishShops } from './WishShops';

const SECTIONS: readonly WishSection[] = ['craft', 'glenn', 'other'];
const STEP_CLASS =
  'rounded p-1 text-text-secondary hover:bg-bg-hover disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent';

export function Wishlist({ catalog, wishes, browseLabel, owned, onOpen, onSearchAggregator }: {
  catalog: LivingCatalog;
  /** 读到了的愿望单，家具和服饰的都在里面 */
  wishes: Wishes;
  /** 图鉴页签的名字，愿望单为空时提示去那里加 */
  browseLabel: string;
  owned: Marked;
  /** 打开一件物品的详情 */
  onOpen: (id: string) => void;
  onSearchAggregator?: (query: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const change = useWishlistStore((state) => state.change);
  const groups = useMemo(() => groupWishes(catalog, wishes), [catalog, wishes]);
  const materials = useMemo(() => wishMaterials(catalog, groups.craft), [catalog, groups]);
  const rows = SECTIONS.flatMap((section) => groups[section]);
  const collected = rows.filter(({ id }) => isMarked(owned, id));
  const removeCollected = async () => {
    const putBack = await removeWishes(collected.map(({ id }) => id));
    if (putBack) undoToast(t('handbook.living.wishRemoved', { kinds: collected.length }), putBack, t);
  };
  const total = (section: WishSection) => wishPrices(section, groups[section])
    .map(({ currency, amount }) => (currency === COINS
      ? t('handbook.coinsAmount', { price: amount })
      : `${amount} ${livingLabel(currency, language)}`))
    .join(' · ');
  const titles: Record<WishSection, string> = {
    craft: t('handbook.living.craft'),
    glenn: t('handbook.living.glenn'),
    other: t('handbook.living.wishOther'),
  };

  if (!rows.length) {
    return (
      <div
        data-wish-empty
        className="flex min-h-[200px] flex-1 items-center justify-center rounded-md border border-dashed border-border bg-bg-elevated px-4 text-center text-sm text-text-secondary"
      >
        {t('handbook.living.wishEmpty', { tab: browseLabel })}
      </div>
    );
  }

  const row = (section: WishSection, { id, item, count }: WishRow) => {
    const name = livingItemName(item, language);
    const set = (next: number) => void change({ [id]: { ...wishes[id], count: next } });
    const note = section === 'craft'
      ? Object.entries(item.craft ?? {})
        .map(([material, each]) => `${livingMaterialName(catalog.materialName(material), language)} ×${each * count}`)
        .join(' · ')
      : section === 'glenn'
        ? t('handbook.coinsAmount', { price: (item.glenn ?? 0) * count })
        : livingWaySummary(item, language, t, count);
    return (
      <li key={id} data-wish-row={id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
        <HandbookItemIcon name={item.name} size={40} />
        <div className="min-w-[180px] flex-1">
          <div className="flex flex-wrap items-center gap-x-2">
            <button type="button" onClick={() => onOpen(id)} className="text-left text-body font-bold text-text-primary hover:text-accent">
              {name}
            </button>
            {isMarked(owned, id) && (
              <span className="rounded-xs bg-bg-panel px-[5px] py-px text-caption text-text-secondary">
                {t('handbook.labels.owned')}
              </span>
            )}
          </div>
          <p className="text-caption text-text-secondary">{note}</p>
        </div>
        {hasTwoWays(item) && section !== 'other' && (
          <SelectDropdown
            ariaLabel={`${t('handbook.living.howToGet')} · ${name}`}
            value={section}
            onChange={(value) => void change({ [id]: { count, way: value as 'craft' | 'glenn' } })}
            align="end"
            minMenuWidth={132}
            triggerClassName="h-7 rounded-md border border-border bg-bg-elevated px-2 text-xs text-text-primary hover:border-border-strong transition-colors"
            options={(['craft', 'glenn'] as const).map((value) => ({ value, label: titles[value] }))}
          />
        )}
        {section === 'craft' && <CraftButton item={item} name={name} />}
        {section === 'glenn' && onSearchAggregator && <ShopSearchButton name={item.name} onSearch={onSearchAggregator} />}
        <div className="inline-flex items-center gap-1">
          <button type="button" className={STEP_CLASS} disabled={count <= 1} onClick={() => set(count - 1)}
            aria-label={t('cropWorkbench.decreaseCount', { name })}>
            <Minus className="h-3.5 w-3.5" />
          </button>
          <label>
            <span className="sr-only">{`${t('handbook.living.wishHowMany')} · ${name}`}</span>
            <NumberInput value={count} min={1} max={MAX_WISH_COUNT} className="!w-14 !px-1 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none" onChange={(next) => set(Math.round(next))} />
          </label>
          <button type="button" className={STEP_CLASS} disabled={count >= MAX_WISH_COUNT} onClick={() => set(count + 1)}
            aria-label={t('cropWorkbench.increaseCount', { name })}>
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={STEP_CLASS} onClick={() => void change({ [id]: null })}
            data-mp-tooltip={t('handbook.living.wishRemove')} aria-label={`${t('handbook.living.wishRemove')} · ${name}`}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </li>
    );
  };

  return (
    <div className="flex flex-1 flex-col gap-3" data-wish-list>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <p className="text-sm tabular-nums text-text-secondary">
          {t('handbook.living.wishSummary', { kinds: rows.length, pieces: rows.reduce((sum, { count }) => sum + count, 0) })}
        </p>
        {collected.length > 0 && (
          <button type="button" className="mp-btn mp-btn-sm" data-wish-remove-owned
            onClick={() => void removeCollected()}>
            {t('handbook.living.wishRemoveOwned', { kinds: collected.length })}
          </button>
        )}
      </div>
      {SECTIONS.map((section) => groups[section].length > 0 && (
        <HandbookSection key={section} title={titles[section]}>
          {section === 'glenn' && <WishShops />}
          <ul className="divide-y divide-border/60" data-wish-section={section}>
            {groups[section].map((entry) => row(section, entry))}
          </ul>
          {total(section) && (
            <p className="mt-2 text-right text-sm font-semibold tabular-nums text-text-primary" data-wish-total={section}>
              {t('handbook.living.wishTotal', { amount: total(section) })}
            </p>
          )}
        </HandbookSection>
      ))}
      {materials.length > 0 && (
        <HandbookSection title={t('handbook.living.wishMaterials')}>
          <div className="flex flex-wrap gap-2" data-wish-materials>
            {materials.map(({ name, count }) => (
              <HandbookLink key={name} icon={name}>{livingMaterialName(name, language)} ×{count}</HandbookLink>
            ))}
          </div>
        </HandbookSection>
      )}
    </div>
  );
}
