import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ChevronRight, Proportions, RotateCcw, Sparkles, Upload } from 'lucide-react';
import { NumberInput } from '@/components/ui/FormControls';
import { ActionMenu } from '@/components/ui/ActionMenu';
import { Button } from '@/components/ui/Button';
import { Segmented } from '@/components/ui/Segmented';
import { HelpTip } from '@/components/ui/HelpTip';
import { Beads, type Mode, type Settings } from './engine';
import { allTiles, materialName, type Source } from './design';
import { Swatch } from './Materials';
import type { useDesignFiles } from './useDesignFiles';

function Thumbnail({ source }: { source: Source }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = ref.current!, { image } = source;
    const scale = Math.min(1, 800 / Math.max(image.width, image.height));
    c.width = Math.max(1, Math.round(image.width * scale));
    c.height = Math.max(1, Math.round(image.height * scale));
    c.getContext('2d')!.drawImage(image, 0, 0, c.width, c.height);
  }, [source]);
  return <canvas ref={ref} className="size-full object-contain"
    style={{ imageRendering: source.kind === 'image' ? 'auto' : 'pixelated' }} />;
}

type Props = {
  files: ReturnType<typeof useDesignFiles>;
  source?: Source;
  settings: Settings;
  dirty: boolean;
  change: (patch: Partial<Settings>) => void;
  preview: (next: Settings) => void;
  pick: () => void;
  reset: () => void;
};

export function SettingsPanel({ files, source, settings, dirty, change, preview, pick, reset }: Props) {
  const { t } = useTranslation(undefined, { keyPrefix: 'tileArt' });
  const { ids, mode, base, w, h } = settings;
  const single = mode === 'stamp';
  const samples = single ? [base] : ids.length === allTiles.length ? [1, 4, 17, 6, 8, 9] : ids.slice(0, 6);
  const csv = source?.kind === 'csv';
  const label = t(single ? 'base' : 'palette');

  function match(keepWidth: boolean) {
    if (source?.kind !== 'image') return;
    const { width, height } = source.image;
    const fixed = keepWidth ? w : h;
    if (!Number.isInteger(fixed)) return toast.error(t('invalidSide'));
    const n = Beads.proportionalSize(fixed, keepWidth ? width : height, keepWidth ? height : width);
    if (n > 160) return toast.error(t('overflow', { n }));
    preview(keepWidth ? { ...settings, h: n } : { ...settings, w: n });
  }

  return <aside className="mp-card min-w-0 p-4 space-y-4 self-start">
    <section ref={files.zone} className="space-y-2">
      <div className="flex items-center justify-between gap-1 min-h-8">
        <h2 className="mp-card-title">{t(csv ? 'thumb' : 'source')}</h2>
        {source?.kind !== 'example' &&
          <Button size="sm" onClick={() => files.receive()}>{t('restore')}</Button>}
      </div>
      <input hidden ref={files.input} type="file" onChange={e => {
        const file = e.target.files?.[0];
        if (file) void files.receive(file);
        e.target.value = '';
      }} />
      <button type="button" aria-label={t('upload')} disabled={files.picking} onClick={() => files.choose('image')}
        className={'tile-art-source flex items-center justify-center w-full h-28 rounded-md hover:bg-bg-hover ' +
          (files.dragging ? 'ring-2 ring-accent' : '')}>
        {source && <Thumbnail source={source} />}
      </button>
      <div className="flex items-center justify-between gap-1 flex-wrap">
        <Button variant="secondary" size="sm" icon={<Upload className="size-4" />} disabled={files.picking}
          onClick={() => files.choose('image')}>{t('upload')}</Button>
        <Button size="sm" disabled={files.picking} onClick={() => files.choose('csv')}>{t('csv')}</Button>
      </div>
      {(source?.name || !files.admin) && <p className="truncate text-body text-text-secondary"
        data-mp-tooltip={source?.name || undefined}>{source?.name || t('drop')}</p>}
      {files.admin && <p className="text-caption text-text-muted">* {t('admin')}</p>}
    </section>
    {csv ? <p className="text-reading text-text-secondary">{t('loaded')}</p> :
      <section className="space-y-3 border-t border-border pt-3">
        <div className="flex items-center justify-between">
          <h2 className="mp-card-title">{t('settings')}</h2>
          <Button size="sm" icon={<RotateCcw className="size-4" />} onClick={reset}>{t('reset')}</Button>
        </div>
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="inline-flex items-center gap-1 text-reading">{t('area')}
              <HelpTip content={t('areaTip')} alwaysVisible />
            </span>
            {source?.kind === 'image' && <ActionMenu showLabel label={t('ratio')} size="sm" icon={<Proportions className="size-4" />}
              items={[{ label: t('keepW'), onSelect: () => match(true) }, { label: t('keepH'), onSelect: () => match(false) }]} />}
          </div>
          <div className="flex items-center gap-2" onFocus={event => {
            if (event.target instanceof HTMLInputElement) event.target.select();
          }} onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) preview(settings);
          }}>
            {(['w', 'h'] as const).map(dim =>
              <label key={dim} className="flex-1 min-w-0 flex items-center gap-2 text-body text-text-secondary">
                {t(dim === 'w' ? 'width' : 'height')}
                <NumberInput className="min-w-0 flex-1" value={settings[dim]} min={1} max={160}
                  onChange={value => change({ [dim]: value })} />
              </label>)}
          </div>
        </div>
        <div className="space-y-1.5">
          <p className="text-reading">{t('mode')}</p>
          <Segmented<Mode> value={mode} ariaLabel={t('mode')} className="w-full" size="sm"
            options={(['tile', 'stamp', 'both'] as const).map(value => ({ value, label: t(value) }))}
            onChange={value => change({ mode: value })} />
        </div>
        <div className="space-y-1.5">
          <p className="text-reading">{label}</p>
          <button type="button" aria-label={label} onClick={pick} className="mp-choice w-full">
            <span className="flex -space-x-1">{samples.map(id => <Swatch key={id} id={id} />)}</span>
            <span className="ml-auto text-body">{single ? base < 0 ? t('grass') : materialName(base, t) : ids.length + ' / ' + allTiles.length}</span>
            <ChevronRight className="size-4" />
          </button>
        </div>
        <Button variant="primary" className="w-full" disabled={!source} icon={<Sparkles className="size-4" />}
          onClick={() => preview(settings)}>{t(dirty ? 'update' : 'generate')}</Button>
      </section>}
  </aside>;
}
