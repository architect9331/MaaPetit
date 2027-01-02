import { useTranslation } from 'react-i18next';
import { Flower2, ScanLine } from 'lucide-react';
import { LivingIconDownloads } from '@/components/items/LivingIconDownloads';
import type { LabelSnapshot } from '@/services/itemLabels';
import { labelFamilies, pairCount, pairRoutes } from '@/features/assist/labelPairs';
import { getFamilyName, getColorName } from '@/catalog/flowerLabels';
import {
  COLOR_SWATCHES,
  getFlowerQualityIndex,
  getFamilyDef,
  TRIAL_RECIPES,
  type FlowerColorId,
  type FlowerFamilyId,
} from '@/catalog/flowerHybrid';

function Color({ family, shade }: { family: FlowerFamilyId; shade: FlowerColorId }) {
  const sw = COLOR_SWATCHES[shade];
  return (
    <span
      className="inline-block min-w-12 rounded-full px-2 py-1 text-center font-semibold"
      style={{ color: sw.fg, backgroundColor: sw.bg }}
    >
      {getColorName(family, shade)}
    </span>
  );
}

type Selection = { family: FlowerFamilyId; setFamily: (id: FlowerFamilyId) => void };

function Pairs({ stock, family, setFamily }: Selection & { stock: Record<string, number> }) {
  const { t } = useTranslation();
  const entries = Object.entries(stock);
  const pending = entries.filter(([name, q]) => q < 0 && name.includes(getFamilyDef(family).name));
  const types = (suffix: string) => entries.filter(([n, q]) => q > 0 && n.endsWith(suffix)).length;
  const quality = [
    '',
    t('residentAssist.itemLabels.blue'),
    t('residentAssist.itemLabels.purple'),
    t('residentAssist.itemLabels.gold'),
  ];
  const count = (n: number | null) => (n === null ? '—' : t('residentAssist.itemLabels.count', { n }));
  const routes = pairRoutes(family);
  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-base font-semibold">
          <Flower2 className="text-accent" size={19} />
          {t('residentAssist.features.AssistFlowerPairs.label')}
        </h3>
        <span className="tabular-nums text-text-secondary">
          {t('residentAssist.itemLabels.seed')} {types('种子')}　{t('residentAssist.itemLabels.bud')}{' '}
          {types('苞')}　{t('residentAssist.itemLabels.plant')} {types('株')}
        </span>
      </header>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {labelFamilies.map(({ id }) => (
          <button
            type="button"
            key={id}
            aria-pressed={id === family}
            onClick={() => setFamily(id)}
            className={
              'grow rounded-lg px-2.5 py-1.5 font-semibold ' +
              (id === family ? 'bg-accent text-on-accent' : 'bg-bg-secondary hover:bg-bg-tertiary')
            }
          >
            {getFamilyName(id)}
          </button>
        ))}
      </div>
      <table className="my-3 w-full text-center tabular-nums">
        <thead className="text-text-secondary">
          <tr>
            {[
              t('residentAssist.itemLabels.tier'),
              t('residentAssist.itemLabels.parents'),
              '',
              t('residentAssist.itemLabels.target'),
              t('residentAssist.itemLabels.now'),
              t('residentAssist.itemLabels.withSeeds'),
            ].map((label, i) => (
              <th key={i} className="px-1 py-2 font-medium">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {routes.map(r => {
            const rank = getFlowerQualityIndex(family, r.result);
            return (
              <tr key={r.id} className="border-t border-border">
                <td className={['', 'text-blue-500', 'text-purple-500', 'text-amber-500'][rank]}>
                  {quality[rank]}
                </td>
                <td className="py-1.5">
                  <Color family={family} shade={r.parentA} /> × <Color family={family} shade={r.parentB} />
                </td>
                <td className="text-text-secondary">→</td>
                <td>
                  <Color family={family} shade={r.result} />
                  {TRIAL_RECIPES.includes(r) && ' *'}
                </td>
                <td className="text-sm font-bold">{count(pairCount(stock, r, false))}</td>
                <td className="text-sm font-bold text-accent">{count(pairCount(stock, r, true))}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {pending.length > 0 && (
        <p className="mb-1 text-warning">
          {pending.map(([n]) => n).join('、')} {t('residentAssist.itemLabels.pending')}
        </p>
      )}
      <p className="leading-5 text-text-secondary">{t('residentAssist.itemLabels.tip')}</p>
      {family === 'bellflower' && (
        <p className="text-text-secondary">* {t('residentAssist.itemLabels.trial')}</p>
      )}
    </>
  );
}

export default function ItemLabelPanel({ data, ...selection }: Selection & { data: LabelSnapshot }) {
  const { t } = useTranslation();
  const state = ['S', 'E', 'B', 'G', 'N', 'waiting', 'background', 'paused'].includes(data.state)
    ? data.state
    : 'idle';
  return (
    <div className="max-h-[calc(100vh-92px)] w-[540px] max-w-full overflow-auto rounded-2xl border border-border bg-bg-primary p-4 text-xs shadow-xl">
      {data.stock && <Pairs stock={data.stock} {...selection} />}
      <details
        className={data.stock ? 'mt-3 border-t border-border pt-3' : ''}
        open={!data.stock || undefined}
      >
        <summary className="cursor-pointer font-medium">
          <ScanLine className="mx-1 inline text-accent" size={15} />
          {t('residentAssist.itemLabels.status')} · {t(`residentAssist.itemLabels.${state}`)} ·{' '}
          {t('residentAssist.itemLabels.tags', { n: data.labels })}
          {data.hover && ' · ' + t('residentAssist.itemLabels.hover')}
        </summary>
        <div className="mt-2 space-y-1 leading-5 text-text-secondary">
          <p>{t('residentAssist.itemLabels.window')}</p>
          <p>{t('residentAssist.itemLabels.keys')}</p>
          {data.unsaved && <p className="text-warning">{t('residentAssist.itemLabels.saveError')}</p>}
          {!!data.keys.length && (
            <p className="text-warning">
              {t('residentAssist.itemLabels.conflict')} {data.keys.join(', ')}
            </p>
          )}
          {!data.complete && (
            <>
              <p>{t('residentAssist.itemLabels.missing')}</p>
              <LivingIconDownloads />
            </>
          )}
        </div>
      </details>
    </div>
  );
}
