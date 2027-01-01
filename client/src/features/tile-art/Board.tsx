import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize, Minus, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Beads, type Material, type Model } from './engine';
import { Drawing, type Appearance, type Layer } from './render';
import { materialName, orientation } from './design';

type Props = {
  model: Model;
  dirty: boolean;
  plan: boolean;
  grid: boolean;
  step: Layer;
  appearance: Appearance;
  expanded: boolean;
  filters: Set<Material>;
  clear: () => void;
  reset: number;
};

const origin = () => ({ x: 0, y: 0, zoom: 1 });
type Drag = { x: number; y: number; start: ReturnType<typeof origin>; moved: boolean };

export function Board({ model, dirty, plan, grid, step, appearance, filters, clear, expanded, reset }: Props) {
  const { t } = useTranslation(undefined, { keyPrefix: 'tileArt' });
  const canvas = useRef<HTMLCanvasElement>(null);
  const projection = useRef<ReturnType<typeof Drawing.project> | null>(null);
  const drag = useRef<Drag | null>(null);
  const [view, setView] = useState(origin);
  const [hover, setHover] = useState(-1);
  const [pinned, setPinned] = useState(-1);
  const active = pinned >= 0 ? pinned : hover;
  const angled = !plan && appearance.angle;
  // Keep the full raster out of React state. Pointer moves only redraw the projection.
  const raster = useRef<HTMLCanvasElement | null>(null);
  const mask = useRef<HTMLCanvasElement | null>(null);
  const layer = plan ? step : 'all';
  const lighting = plan ? 'sun' : appearance.lighting;
  const prints = plan || appearance.prints;
  useLayoutEffect(() => {
    const base = Drawing.raster(model, plan, layer, { lighting, prints });
    raster.current = base;
    return () => {
      base.width = 0;
      raster.current = null;
    };
  }, [model, plan, layer, lighting, prints]);
  useLayoutEffect(() => {
    mask.current = Drawing.selectionMask(model, filters, layer, prints);
  }, [model, filters, layer, prints]);
  useLayoutEffect(() => { setView(origin()); }, [plan, angled, expanded, model]);
  useEffect(() => { setPinned(-1); setHover(-1); }, [reset, model]);

  const frame = useRef(0);
  const draw = useEffectEvent(() => {
    const board = canvas.current;
    if (!board) return;
    const w = board.clientWidth, h = board.clientHeight;
    if (w <= 76 || h <= 106 || !raster.current) return;
    const dpr = window.devicePixelRatio || 1;
    if (board.width !== Math.round(w * dpr)) board.width = Math.round(w * dpr);
    if (board.height !== Math.round(h * dpr)) board.height = Math.round(h * dpr);
    const ctx = board.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const { step: scale } = Drawing.project(model, w, h, angled, view.zoom, view);
    const dx = model.w * scale / 2, dy = model.h * scale * (angled ? Drawing.pitch : 1) / 2;
    const x = Beads.clamp(view.x, -dx, dx), y = Beads.clamp(view.y, -dy, dy);
    if (x !== view.x || y !== view.y) setView(current => current === view ? { ...view, x, y } : current);
    projection.current = Drawing.project(model, w, h, angled, view.zoom, { x, y });
    Drawing.draw(ctx, model, raster.current, projection.current, {
      mask: mask.current, grid: plan || grid, plan, active, dark: document.documentElement.classList.contains('dark'),
    });
  });
  const scheduleDraw = useEffectEvent(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(draw);
  });
  useLayoutEffect(() => {
    scheduleDraw();
  }, [active, angled, lighting, prints, filters, grid, model, plan, layer, view]);
  useLayoutEffect(() => {
    const size = new ResizeObserver(scheduleDraw);
    size.observe(canvas.current!);
    const theme = new MutationObserver(scheduleDraw);
    theme.observe(document.documentElement, { attributeFilter: ['class'] });
    return () => { size.disconnect(); theme.disconnect(); cancelAnimationFrame(frame.current); };
  }, []);

  useEffect(() => {
    const board = canvas.current!;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const x = event.offsetX - board.clientWidth / 2;
      const y = event.offsetY - board.clientHeight / 2 + (board.clientWidth < 500 ? 15.5 : 18);
      setView(v => zoomAt(v, Math.exp(-0.0018 * event.deltaY), x, y));
    };
    board.addEventListener('wheel', wheel, { passive: false });
    return () => board.removeEventListener('wheel', wheel);
  }, []);

  function at(e: PointerEvent<HTMLCanvasElement>) {
    if (!projection.current) return -1;
    const [x, y] = projection.current.inverse(e.nativeEvent.offsetX, e.nativeEvent.offsetY);
    if (x < 0 || y < 0 || x >= model.w || y >= model.h) return -1;
    return Math.floor(y) * model.w + Math.floor(x);
  }

  const cell = model.cells[active];
  const stamp = cell && Beads.stamps[cell.stamp];
  const names = [...filters].map(key => materialName(key, t));
  return <>
    <div className="relative flex-1 min-h-0 tile-art-grid">
      <canvas ref={canvas} tabIndex={0} aria-label={t(plan ? 'plan' : 'preview')}
        className="absolute inset-0 size-full cursor-crosshair touch-none active:cursor-grabbing"
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, start: view, moved: false };
        }}
        onPointerMove={e => {
          if (!e.isPrimary) return;
          const d = drag.current;
          if (!d) { setHover(at(e)); return; }
          const dx = e.clientX - d.x, dy = e.clientY - d.y;
          if (Math.hypot(dx, dy) > 4) d.moved = true;
          if (!d.moved) return;
          setHover(-1);
          setView({ ...d.start, x: d.start.x + dx, y: d.start.y + dy });
        }}
        onPointerUp={e => {
          if (!e.isPrimary || !drag.current) return;
          if (!drag.current.moved) {
            const i = at(e);
            setPinned(prev => prev === i ? -1 : i);
            setHover(-1);
          }
          drag.current = null;
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onPointerLeave={() => setHover(-1)}
        onKeyDown={e => {
          const i = Math.max(0, pinned), w = model.w;
          const shift: Record<string, number> = {
            ArrowRight: i % w === w - 1 ? 0 : 1, ArrowLeft: i % w ? -1 : 0,
            ArrowUp: i < w ? 0 : -w,
            ArrowDown: i >= model.cells.length - w ? 0 : w,
          };
          if (typeof shift[e.key] !== 'number') return;
          e.preventDefault();
          setPinned(pinned < 0 ? 0 : i + shift[e.key]);
        }} />
      {!!filters.size && <div className="absolute top-2 left-2 mp-surface">
        <Button size="sm" tooltip={names.join(' · ')} icon={<X className="size-4" />} ariaLabel={t('clear')} onClick={clear}>
          {names.length === 1 ? names[0] : t('selected', { n: names.length, total: model.counts.size })}
        </Button>
      </div>}
      <div className="mp-surface absolute bottom-2 left-1/2 -translate-x-1/2 flex items-center p-0.5">
        <Button size="sm" iconOnly icon={<Minus className="size-4" />} tooltip={t('zoomOut')} disabled={view.zoom <= 0.5}
          onClick={() => setView(zoomAt(view, 0.8))} />
        <Button size="sm" className="tabular-nums min-w-16" onClick={() => setView(origin())} tooltip={t('reset')}>
          {Math.round(view.zoom * 100)}%
        </Button>
        <Button size="sm" iconOnly icon={<Plus className="size-4" />} tooltip={t('zoomIn')} disabled={view.zoom >= 16}
          onClick={() => setView(zoomAt(view, 1.25))} />
        <Button size="sm" iconOnly icon={<Maximize className="size-4" />} tooltip={t('fit')} onClick={() => setView(origin())} />
      </div>
    </div>
    <div className="px-4 py-2.5 text-body text-text-secondary flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
      <b>{model.w} × {model.h}</b>
      {dirty && <span className="text-warning">{t('pending')}</span>}
      <span>{t('total', { roads: model.roads, prints: model.prints })}</span>
      <span className="ml-auto">{cell ? <>
        {t('cell', { row: Math.floor(active / model.w) + 1, col: active % model.w + 1 })} · {' '}
        {cell.tile < 0 ? t('grass') : Beads.code(cell.tile) + ' ' + materialName(cell.tile, t)}
        {stamp && ' + ' + materialName(stamp.type, t) + ' ' + stamp.symbol + ' ' + orientation(stamp.mask, t)}
      </> : t(plan ? step + 'Hint' : 'inspect')}</span>
    </div>
  </>;
}

function zoomAt(view: ReturnType<typeof origin>, factor: number, x = 0, y = 0) {
  const zoom = Beads.clamp(view.zoom * factor, 0.5, 16);
  const delta = 1 - zoom / view.zoom;
  return { x: view.x + delta * (x - view.x), y: view.y + delta * (y - view.y), zoom };
}
