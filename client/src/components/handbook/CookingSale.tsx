import { cookingMaterialName } from '@/utils/cookingMaterialName';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { perfectSale } from '@/utils/cookingSale';
import { getMaterialSellPrice, type MaterialPriceEntry, type MaterialStar } from '@/utils/materialPrices';
import { uiLanguage } from '@/i18n';

export function CookingSale({ items }: { items: (MaterialPriceEntry | undefined)[] }) {
  const { t, i18n } = useTranslation();
  const [stars, setStars] = useState<Record<string, MaterialStar>>({});
  const lang = uiLanguage(i18n.resolvedLanguage ?? i18n.language);
  const prices = items.map((item, i) => item && getMaterialSellPrice(item, stars[`${i}:${item.id}`] ?? 1));
  const total = prices.reduce<number>((sum, price) => sum + (price ?? 0), 0);
  const { tenths, sale, adjustment } = perfectSale(total);
  if (items.some(item => !item)) {
    return <p className="pt-2">{t('cookingWorkbench.saleSelect')}</p>;
  }
  return (
    <div className="space-y-2 pt-2 tabular-nums">
      {items.map((item, i) => {
        if (!item) return null;
        const name = cookingMaterialName(item.id, item.name, lang);
        return (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <span>{i + 1} · {name}</span>
            {item.sellPrices.length === 3 && (
              <div role="group" aria-label={`${i + 1} · ${name}`} className="mp-segmented">
                {([1, 2, 3] as const).map(star => {
                  const active = (stars[`${i}:${item.id}`] ?? 1) === star;
                  return (
                    <button key={star} type="button" aria-pressed={active}
                      className={active ? 'mp-seg-item active' : 'mp-seg-item'}
                      onClick={() => setStars(prev => ({ ...prev, [`${i}:${item.id}`]: star }))}>
                      {star}★
                    </button>
                  );
                })}
              </div>
            )}
            <span className="ml-auto">{t('cookingWorkbench.priceLabel', { price: prices[i] })}</span>
          </div>
        );
      })}
      <div aria-live="polite" className="flex flex-wrap items-baseline gap-2 rounded-lg bg-bg-elevated p-2">
        <span>{total} × 1.2 = {tenths / 10} →</span>
        <strong className="text-sm text-accent">{t('cookingWorkbench.priceLabel', { price: sale })}</strong>
        <span>{t('cookingWorkbench.saleRound', { delta: (adjustment > 0 ? '+' : '') + adjustment })}</span>
      </div>
      {items.length === 2 && items.some((item, i) => item?.cookingTags?.includes('any_fish') && prices[1 - i] === 2) && (
        <p>{t('cookingWorkbench.saleFish')}</p>
      )}
      <p className="leading-relaxed text-text-muted">{t('cookingWorkbench.saleRule')}</p>
    </div>
  );
}
