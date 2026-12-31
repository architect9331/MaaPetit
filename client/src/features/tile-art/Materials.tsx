import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { DialogFrame } from '@/components/ui/DialogFrame';
import { GroupSelection } from '@/components/ui/GroupSelection';
import { allTiles, materialName, sorted, swatch } from './design';
import { Beads, type Material, type Model, type Settings } from './engine';

export const Swatch = memo(function Swatch({ id }: { id: Material }) {
  const url = useMemo(() => swatch(id), [id]);
  return <span className="size-6 shrink-0 rounded-sm bg-cover" aria-hidden
    style={{ backgroundImage: url ? 'url(' + url + ')' : undefined, backgroundColor: '#94c962' }} />;
});

type PickerProps = {
  settings: Settings;
  onApply: (patch: Partial<Settings>) => void;
  close: () => void;
};

export function TilePicker({ settings, onApply, close }: PickerProps) {
  const { t } = useTranslation(undefined, { keyPrefix: 'tileArt' });
  const single = settings.mode === 'stamp';
  const [ids, setIds] = useState(single ? [settings.base] : settings.ids);
  const label = t(single ? 'base' : 'palette');
  return <DialogFrame open title={label} onClose={close} width={760} closeLabel={t('close')}
    headerMeta={!single && <GroupSelection label={label} selected={ids.length} total={allTiles.length}
      selectLabel={t('all')} clearLabel={t('none')} onChange={checked => setIds(checked ? allTiles : [])} />}
    footer={<>
      {!single && <Button className="mr-auto" onClick={() => setIds([])}>{t('none')}</Button>}
      <Button onClick={close}>{t('cancel')}</Button>
      <Button variant="primary" disabled={!ids.length} onClick={() => {
        onApply(single ? { base: ids[0] } : { ids: allTiles.filter(i => ids.includes(i)) });
        close();
      }}>{t('confirm')}{!single && ' (' + ids.length + ')'}</Button>
    </>}>
    <div className="grid gap-1.5 select-none grid-cols-[repeat(auto-fit,minmax(min(100%,185px),1fr))]">
      {(single ? [-1, ...allTiles] : allTiles).map(id => (
        <button key={id} type="button" className="mp-choice" aria-pressed={ids.includes(id)}
          onClick={() => setIds(old => single ? [id] : old.includes(id) ? old.filter(i => i !== id) : [...old, id])}>
          <Swatch id={id} />
          {id < 0 ? t('grass') : materialName(id, t)}
          {ids.includes(id) && <Check className="size-4 shrink-0 ml-auto text-accent" />}
        </button>
      ))}
    </div>
  </DialogFrame>;
}

export function Materials({ model, filters, toggle, clear }: {
  model: Model; filters: Set<Material>; toggle: (key: Material) => void; clear: () => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: 'tileArt' });
  return <section className="mp-card p-4 space-y-3">
    <div className="flex items-center flex-wrap gap-2 min-h-8">
      <h2 className="mp-card-title">{t('materials')}</h2>
      <span aria-live="polite" className="text-body text-text-secondary">
        {filters.size ? t('selected', { n: filters.size, total: model.counts.size }) : model.counts.size}
      </span>
      <div className="ml-auto">
        {filters.size ? <Button size="sm" icon={<X className="size-4" />} onClick={clear}>{t('clear')}</Button>
          : <span className="text-body text-text-secondary">{t('filter')}</span>}
      </div>
    </div>
    <div className="grid gap-1.5 grid-cols-[repeat(auto-fill,minmax(min(100%,212px),1fr))]">
      {sorted(model).map(([key, count]) =>
        <button type="button" key={key} aria-pressed={filters.has(key)} onClick={() => toggle(key)} className="mp-choice">
          <Swatch id={key} />
          {typeof key === 'number' && <b>{Beads.code(key)}</b>}
          {materialName(key, t)}
          <span className="ml-auto tabular-nums text-text-secondary">× {count}</span>
        </button>)}
    </div>
  </section>;
}
