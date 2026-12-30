import { useTranslation } from 'react-i18next';
import {
  flowerKey, getFamilyColorTiers, trialRecipe, type FlowerColorId, type FlowerFamilyId, type FlowerRecipe,
} from '@/catalog/flowerHybrid';
import { getFlowerDetails, isShopFlower, localizeFlowerText } from '@/catalog/handbookFlowers';
import { getFlowerDisplayName } from '@/catalog/flowerLabels';
import { parentNeeds } from '@/records/flowerBreeding';
import { noteOf, type FlowerInventory, type FlowersAtHand, type NoteField } from '@/records/flowerInventory';

type FlowerCopyKey = keyof typeof import('@/i18n/locales/zh-CN').default.flowerWorkbench.copy;

export function useFlowerCopy() {
  const { t } = useTranslation();
  return (key: FlowerCopyKey) => t(`flowerWorkbench.copy.${key}`);
}

export function RouteDetails({ recipe, stock }: { recipe: FlowerRecipe; stock: FlowerInventory }) {
  const l = useFlowerCopy();
  const { t, i18n } = useTranslation();
  const { family, result } = recipe;
  const trial = !!trialRecipe(recipe.id);
  const rule = getFlowerDetails(family, result)?.ruleMeta[0];
  const pending = trial || rule?.confidence === 'candidate';
  const sources = trial && family === 'bellflower' ? 'BWIKI · Gameta · #1037' :
    rule?.sources?.map(source => localizeFlowerText(source, t, i18n.language)).filter(Boolean).join(' · ');
  return <div className="space-y-1 break-words text-xs leading-relaxed text-text-secondary">
    <div>{getFlowerDisplayName(family, result)} · {pending ? l('unverified') : l('catalog')}
      {' · '}{l('version_unspecified')} · {sources || l('project_catalog')}</div>
    {pending && <p className="text-warning">{trial
      ? l('unverified_this_simulation_substitutes_the_selected_product_for_other_results_of_this_pair')
      : (i18n.language === 'zh-CN' && rule?.dispute) || l('sources_disagree_on_parent_compatibility')}</p>}
    {parentNeeds(recipe, stock).map(({ color, need, missing }) =>
      <span key={color} className="mr-3 inline-block">{getFlowerDisplayName(family, color)} × {need} · {missing === null
        ? l('unknown_stock') : missing ? l('short')+missing : l('ready')}</span>)}
  </div>;
}

export function FlowerStock({ family, inventory, ledger, available, required, setNote }: FlowersAtHand & {
  family: FlowerFamilyId; available: FlowerInventory; required: FlowerInventory;
  setNote: (color: FlowerColorId, field: NoteField, value: number | null) => void;
}) {
  const l = useFlowerCopy();
  const { t } = useTranslation();
  const labels = [l('stored'), l('planted'), l('reserve'), l('picked'), l('notify')];
  return <details className="mp-surface space-y-2 p-4 text-xs">
    <summary className="cursor-pointer font-semibold">{l('parent_stock_and_picking_reminders')}</summary>
    <p>{l('blank_means_unknown_available_stored_reserve_planted_is_separate_blue_purple_gold_7_6_5_are_community_reminders_only_set_0_to_disable')}</p>
    {getFamilyColorTiers(family).map(({ color }) => {
      const key = flowerKey(family, color);
      const name = getFlowerDisplayName(family, color);
      const note = noteOf(ledger, family, color);
      // 格连商店能买的花要多少有多少，手头数量不计
      const unlimited = isShopFlower(family, color);
      const spare = available[key];
      const need = required[key] ?? 0;
      return <div key={key} className="space-y-1 border-t border-border pt-2">
        <div>{name} · {l('layout_needs')} {need} · {spare === undefined ? l('unknown_stock') :
          spare < need ? l('short')+(need-spare) : l('available')+(unlimited ? '∞' : spare)}
          {note.reminder > 0 && note.picked >= note.reminder && <strong className="text-warning"> {l('check_regression')}</strong>}</div>
        <div className="grid grid-cols-5 gap-1">
          {(['stock', 'planted', 'reserve', 'picked', 'reminder'] as const).map((field, i) =>
            <label key={field} className="min-w-0 break-words">{labels[i]}
              {unlimited && field === 'stock' ? <input type="text" readOnly value="∞" aria-label={name+' '+labels[i]}
                title={t('flowerWorkbench.shopUnlimited')} data-flower-stock="unlimited"
                className="mt-1 w-full rounded-md border border-border bg-bg-secondary p-1 text-text-secondary" /> :
              <input type="number" min={0} max={99} aria-label={name+' '+labels[i]} placeholder="?"
                className="mt-1 w-full rounded-md border border-border bg-bg-primary p-1"
                value={field === 'stock' ? inventory[key] ?? (note.zero ? 0 : '') : note[field]}
                onChange={e => setNote(color, field, e.target.value === '' ? null : e.target.valueAsNumber)} />}
            </label>)}
        </div>
      </div>;
    })}
  </details>;
}
