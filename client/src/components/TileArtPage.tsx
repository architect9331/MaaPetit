import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, Download, FileSpreadsheet, Grid2X2, Image } from 'lucide-react';
import { toast } from 'sonner';
import { PageFrame, PageHeader } from './ui/PageFrame';
import { ActionMenu } from './ui/ActionMenu';
import { Button } from './ui/Button';
import { DialogFrame } from './ui/DialogFrame';
import { defaults, generate, selectedLayer, toggleMaterial, type Source } from './tileArt/design';
import { exportDesign, type Format } from './tileArt/files';
import type { Material, Model, Settings } from './tileArt/engine';
import type { Appearance, Layer } from './tileArt/render';
import { SettingsPanel } from './tileArt/SettingsPanel';
import { Materials, TilePicker } from './tileArt/Materials';
import { Viewer } from './tileArt/Viewer';
import { modalOpen, useDesignFiles } from './tileArt/useDesignFiles';
import './tileArt/layout.css';

type Design = { source?: Source; model?: Model; settings: Settings; dirty: boolean };

function validSide(value: number) {
  return Number.isInteger(value) && value >= 1 && value <= 160;
}

export default function TileArtPage({ open }: { open: boolean }) {
  const { t } = useTranslation(undefined, { keyPrefix: 'tileArt' });
  const [{ source, model, settings, dirty }, setDesign] = useState<Design>({ settings: defaults, dirty: false });
  const [plan, setPlan] = useState(false);
  const [step, setStep] = useState<Layer>('tile');
  const [appearance, setAppearance] = useState<Appearance>({ lighting: 'sun', angle: false, prints: true });
  const [filters, setFilters] = useState(new Set<Material>());
  const [expanded, setExpanded] = useState(false);
  const [dialog, setDialog] = useState<'guide' | 'picker'>();
  const [reset, setReset] = useState(0);
  const [saving, setSaving] = useState(false);
  const viewer = useRef<HTMLElement>(null);
  const files = useDesignFiles(open && !dialog && !expanded, data => {
    // Commit a replacement only once the new source has a usable model.
    const next = data.model ?? buildPreview(data.source, settings);
    if (!next) return;
    setDialog(current => current === 'picker' ? undefined : current);
    if (data.model) {
      setPlan(false);
      // CSV hides the size controls. Keep valid image edits, but never hide
      // an invalid dimension that would block returning to an image.
      present(data.source, next, {
        ...settings,
        w: validSide(settings.w) ? settings.w : model?.w ?? defaults.w,
        h: validSide(settings.h) ? settings.h : model?.h ?? defaults.h,
      });
    } else {
      present(data.source, next, settings);
    }
  });

  function present(image: Source, next: Model, options: Settings) {
    setDesign({ source: image, model: next, settings: options, dirty: false });
    setStep(next.roads ? 'tile' : 'stamp');
    setFilters(new Set());
    setAppearance(a => ({ ...a, prints: true }));
    if (!next.counts.size) toast.info(t('empty'));
  }

  function buildPreview(image: Source, next: Settings) {
    if (!validSide(next.w) || !validSide(next.h)) {
      toast.error(t('invalidSide'));
      return;
    }
    try { return generate(image, next); }
    catch { toast.error(t('error')); }
  }

  function preview(next: Settings) {
    if (!source || source.kind === 'csv') return;
    const result = buildPreview(source, next);
    if (!result) { change(next); return; }
    present(source, result, next);
    requestAnimationFrame(() => {
      const panel = viewer.current;
      const controls = panel?.previousElementSibling;
      if (panel && controls && panel.getBoundingClientRect().top >= controls.getBoundingClientRect().bottom) {
        panel.scrollIntoView({ block: 'center' });
      }
    });
  }

  function change(patch: Partial<Settings>) {
    // A picker opened during an import can only edit its original image.
    setDesign(current => {
      if (current.source !== source || current.source?.kind === 'csv') return current;
      return { ...current, settings: { ...current.settings, ...patch }, dirty: true };
    });
  }

  function select(next: Set<Material>) {
    setFilters(next);
    setStep(prev => selectedLayer(next, prev));
  }
  const clear = () => select(new Set());
  const close = () => setDialog(undefined);

  useEffect(() => {
    if (!open || dialog) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || modalOpen() || document.querySelector('[role="menu"]:not([inert])')) return;
      if (expanded) setExpanded(false);
      else {
        setReset(n => n + 1);
        setFilters(new Set());
        setStep(prev => prev === 'all' ? 'tile' : prev);
      }
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [open, dialog, expanded]);

  async function save(format: Format) {
    if (!model || dirty || saving) return;
    setSaving(true);
    try {
      const result = await exportDesign(model, format, appearance, t);
      toast(t(result));
    } catch { toast.error(t('saveError')); }
    finally { setSaving(false); }
  }

  return <div className={open ? 'flex flex-col min-h-0 flex-1 select-none' : 'hidden'}>
    <PageFrame as="section" className={expanded ? 'tile-art-expanded' : undefined}>
      <PageHeader title={t('title')} actions={<>
        <Button icon={<BookOpen className="size-4" />} onClick={() => setDialog('guide')} collapseLabel tooltip={t('guide')}>
          {t('guide')}
        </Button>
        {dirty || !model || saving
          ? <Button variant="primary" icon={<Download className="size-4" />} disabled loading={saving}>{t('export')}</Button>
          : <ActionMenu label={t('export')} icon={<Download className="size-4" />} showLabel variant="primary" items={[
            { label: t('exportPlan'), icon: <Grid2X2 className="size-4" />, onSelect: () => save('plan') },
            { label: t('exportPreview'), icon: <Image className="size-4" />, onSelect: () => save('preview') },
            { label: t('exportCsv'), icon: <FileSpreadsheet className="size-4" />, onSelect: () => save('csv') },
          ]} />}
      </>} />
      <div className="tile-art-workspace">
        <SettingsPanel files={files} settings={settings} dirty={dirty} source={source}
          change={change} preview={preview} pick={() => setDialog('picker')}
          reset={() => preview(defaults)} />
        {model && <Viewer ref={viewer} model={model} dirty={dirty} plan={plan} setPlan={setPlan} step={step} setStep={setStep}
          filters={filters} clear={clear} appearance={appearance} change={setAppearance}
          expanded={expanded} expand={() => setExpanded(value => !value)} reset={reset} />}
        {model && <div className="col-span-full">
          <Materials model={model} filters={filters} clear={clear} toggle={key => {
            const next = toggleMaterial(filters, key);
            if (typeof key === 'string' && next.has(key)) setAppearance(a => ({ ...a, prints: true }));
            select(next);
          }} />
        </div>}
      </div>
    </PageFrame>
    {open && dialog === 'picker' && <TilePicker settings={settings} onApply={change} close={close} />}
    <DialogFrame open={open && dialog === 'guide'} title={t('guide')} onClose={close} closeLabel={t('close')} width={580}>
      <ol className="list-decimal pl-5 space-y-3 text-reading leading-relaxed">
        {['guide1', 'guide2', 'guide3', 'guide4'].map(key => <li key={key}>{t(key)}</li>)}
      </ol>
      <p className="mt-4 text-body text-text-secondary">{t('note')}</p>
    </DialogFrame>
  </div>;
}
