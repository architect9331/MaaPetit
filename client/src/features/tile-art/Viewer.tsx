import { useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { CloudSun, Expand, Eye, Grid2X2, Layers, Shrink, Sun } from 'lucide-react';
import { ActionMenu } from '@/components/ui/ActionMenu';
import { Button } from '@/components/ui/Button';
import { Segmented } from '@/components/ui/Segmented';
import { SwitchTrack } from '@/components/ui/SwitchTrack';
import { Board } from './Board';
import { selectedLayer } from './design';
import type { Model, Material } from './engine';
import type { Appearance, Layer } from './render';

function Toggle({ checked, label, disabled, change }: {
  checked: boolean; label: string; disabled?: boolean; change: (value: boolean) => void;
}) {
  return <button type="button" role="switch" aria-checked={checked} disabled={disabled}
    className="inline-flex gap-1.5 items-center text-body text-text-secondary hover:text-text-primary disabled:opacity-45 min-h-8"
    onClick={() => change(!checked)}>
    <SwitchTrack compact checked={checked} />{label}
  </button>;
}

type Props = {
  ref: Ref<HTMLElement>;
  model: Model;
  dirty: boolean;
  plan: boolean;
  setPlan: (value: boolean) => void;
  appearance: Appearance;
  change: (next: Appearance) => void;
  filters: Set<Material>;
  clear: () => void;
  step: Layer;
  setStep: (value: Layer) => void;
  expanded: boolean;
  expand: () => void;
  reset: number;
};

export function Viewer(props: Props) {
  const { t } = useTranslation(undefined, { keyPrefix: 'tileArt' });
  const [grid, setGrid] = useState(true);
  const { model, plan, setPlan, appearance, change, filters, step, setStep, expanded } = props;
  const { lighting, angle, prints } = appearance;
  return <section ref={props.ref} className="mp-card flex flex-col min-w-0 tile-art-viewer">
    <div className="flex items-center flex-wrap px-3 py-2 gap-x-2 gap-y-1">
      <Segmented<'preview' | 'plan'> size="sm" value={plan ? 'plan' : 'preview'} ariaLabel={t('title')}
        onChange={value => setPlan(value === 'plan')} options={[
          { value: 'preview', label: <span className="flex items-center gap-1.5"><Eye className="size-4" />{t('preview')}</span> },
          { value: 'plan', label: <span className="flex items-center gap-1.5"><Grid2X2 className="size-4" />{t('plan')}</span> },
        ]} />
      <div className="tile-art-tools flex flex-wrap items-center ml-auto gap-x-2 gap-y-1">
        {plan ? <Segmented<Layer> value={step} size="sm" ariaLabel={t('plan')} onChange={setStep}
          options={[
            { value: 'tile', label: t('place'), disabled: !model.roads },
            { value: 'stamp', label: t('print'), disabled: !model.prints },
            ...(selectedLayer(filters, step) === 'all' ? [{ value: 'all' as const, label: t('overlay') }] : []),
          ]} /> : <>
          <Toggle label={t('grid')} checked={grid} change={setGrid} />
          <Toggle label={t('showStamps')} checked={prints} disabled={!model.prints}
            change={value => change({ ...appearance, prints: value })} />
          <div className="flex items-center">
            <ActionMenu size="sm" label={t(lighting)} icon={lighting === 'sun' ? <Sun className="size-4" /> : <CloudSun className="size-4" />}
              items={(['sun', 'soft'] as const).map(value => ({
                label: t(value), checked: lighting === value, onSelect: () => change({ ...appearance, lighting: value }),
              }))} />
            <ActionMenu size="sm" label={t(angle ? 'perspective' : 'top')} showLabel icon={<Layers className="size-4" />}
              items={[false, true].map(value => ({
                label: t(value ? 'perspective' : 'top'), checked: angle === value,
                onSelect: () => change({ ...appearance, angle: value }),
              }))} />
          </div>
        </>}
        <Button iconOnly size="sm" icon={expanded ? <Shrink className="size-4" /> : <Expand className="size-4" />}
          tooltip={t(expanded ? 'shrink' : 'expand')} onClick={props.expand} />
      </div>
    </div>
    <Board {...props} grid={grid} />
  </section>;
}
