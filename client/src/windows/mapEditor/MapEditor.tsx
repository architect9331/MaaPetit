import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window';
import { ArrowLeft, ChevronDown, Grid3x3, Map as MapIcon, Minus, Plus, Redo2, Undo2 } from 'lucide-react';
import { draw, baseImage } from './draw';
import {
  footprint,
  hit,
  home,
  rect,
  tools,
  zoomAt,
  replay,
  type Design,
  type Mode,
  type Tool,
  type Simulation,
} from './grid';
import { labels } from './labels';
import './editor.css';

type Source = { id: string; map: number; layers: number };
const checkpointKey = 'maapetit:map-editor-checkpoint';
async function api<T>(action: string, args: Record<string, unknown> = {}): Promise<T> {
  const request = { action, args };
  if (isTauri()) return invoke<T>('map_editor_request', { request });
  const response = await fetch('/editor-api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Map-Editor': location.hash.slice(1) },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw new Error('bridge');
  const result = await response.json();
  if (result.error) throw new Error(result.error);
  return result.value;
}

export function MapEditor({ canvas, back }: { canvas: RefObject<HTMLCanvasElement | null>; back?: () => void }) {
  const { i18n } = useTranslation();
  const lang = i18n.language?.slice(0, 2);
  const t = (key: string) => labels[key]?.[lang === 'vi' ? 0 : lang === 'zh' ? 2 : 1] ?? key;
  const [doc, setDoc] = useState<Design>();
  const [preview, setPreview] = useState<{ id: string; map: Design }>();
  const [sim, setSim] = useState<Simulation>();
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [mode, setMode] = useState<Mode>('design');
  const [tool, setTool] = useState<Tool>('raise');
  const [size, setSize] = useState(1);
  const [level, setLevel] = useState(0);
  const [zone, setZone] = useState('home');
  const [grid, setGrid] = useState(true);
  const [camera, setCamera] = useState(home);
  const [cursor, setCursor] = useState(-1);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [notice, setNotice] = useState('');
  const [panel, setPanel] = useState('');
  const [sources, setSources] = useState<Source[]>([]);
  const [names, setNames] = useState<string[]>([]);
  const [name, setName] = useState('');
  const inReplay = panel === 'simulate' && !!sim;
  const d = useMemo(
    () => (inReplay && doc ? replay(doc, sim, step) : (preview?.map ?? doc)),
    [inReplay, doc, sim, step, preview],
  );
  useEffect(() => {
    if (!inReplay || !doc) return;
    localStorage.setItem(checkpointKey, JSON.stringify([doc.revision, step]));
    if (!playing || step >= sim.groups.length) {
      setPlaying(false);
      return;
    }
    const id = window.setTimeout(() => setStep((s) => s + 1), 750);
    return () => window.clearTimeout(id);
  }, [doc, inReplay, playing, sim, step]);
  const base = useMemo(() => (d ? baseImage(d, mode) : null), [d, mode]);
  const run = useCallback(
    async (action: string, args: Record<string, unknown> = {}) => {
      if (pending.current) return;
      pending.current = true;
      setBusy(true);
      setNotice('');
      try {
        const input = { revision: doc?.revision, ...args };
        if (action === 'trial_raise') {
          setNotice(await api<string>(action, input));
        } else if (action === 'sources') {
          const items = await api<Source[]>(action);
          setSources(items);
          setPanel(action);
        } else if (action === 'list') {
          setNames(await api<string[]>('list'));
          setPanel(action);
        } else if (action === 'simulate') {
          const result = await api<Simulation>(action, { ...input, playback: true });
          let offset = 0;
          try {
            const [revision, index] = JSON.parse(localStorage.getItem(checkpointKey) ?? '[]');
            if (
              revision === doc?.revision &&
              Number.isInteger(index) &&
              index >= 0 &&
              index < result.groups.length
            )
              offset = index;
          } catch {
            /* Ignore broken playback preferences. */
          }
          setStep(offset);
          setPlaying(false);
          setMode('design');
          setSim(result);
          setPanel(action);
        } else if (action === 'preview') {
          setPreview({ id: String(args.id), map: await api<Design>(action, input) });
          setPanel('');
          setMode('design');
        } else {
          const next = await api<Design>(action, input);
          setDoc(next);
          setPreview(undefined);
          setPanel('');
          if (action === 'save') setNotice('saved');
          if (['get', 'open', 'new'].includes(action)) {
            setCamera(home);
            setMode('design');
            setCursor(-1);
            setName(String(args.name ?? ''));
          }
        }
      } catch (e) {
        setNotice(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
        pending.current = false;
      }
    },
    [doc?.revision],
  );
  useEffect(() => {
    if (!doc) void run('get');
  }, [doc, run]);
  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    let restore: undefined | (() => void),
      alive = true;
    void Promise.all([win.innerSize(), win.scaleFactor(), win.outerPosition()])
      .then(([old, scale, pos]) => {
        if (!alive || (old.width / scale >= 940 && old.height / scale >= 600)) return;
        restore = () => {
          void win
            .setSize(old)
            .then(() => win.setPosition(pos))
            .catch(() => {});
        };
        const w = Math.min(1120, window.screen.availWidth * 0.9),
          h = Math.min(800, window.screen.availHeight * 0.9);
        void win
          .setSize(new LogicalSize(w, h))
          .then(() => win.center())
          .catch(() => {});
      })
      .catch(() => {});
    return () => {
      alive = false;
      restore?.();
    };
  }, []);
  useEffect(() => {
    const el = canvas.current;
    if (!el || !d || !base) return;
    let cam = camera;
    let start = -1,
      last = -1,
      pan = false,
      active = false,
      bx = 0,
      by = 0;
    const points = new Set<number>();
    const render = () =>
      draw(
        el,
        d,
        base,
        cam,
        grid,
        mode,
        points,
        active && !pan && tool === 'select' ? rect(start, last, d.width) : undefined,
      );
    let vp = render();
    const observer = new ResizeObserver(() => {
      vp = render();
    });
    observer.observe(el);
    const at = (ev: PointerEvent) => hit(vp, ev.offsetX, ev.offsetY);
    const down = (ev: PointerEvent) => {
      if (active || pending.current) return;
      start = last = at(ev);
      pan = ev.button !== 0 || tool === 'pan';
      if (!pan && (start < 0 || preview || inReplay || mode !== 'design')) return;
      active = true;
      bx = ev.clientX;
      by = ev.clientY;
      el.setPointerCapture(ev.pointerId);
      points.clear();
      if (!pan && tool !== 'select') footprint(points, start, last, size, d);
      render();
    };
    const move = (ev: PointerEvent) => {
      const i = at(ev);
      setCursor(i);
      if (active && pan) {
        cam = { ...cam, x: cam.x + ev.clientX - bx, y: cam.y + ev.clientY - by };
        bx = ev.clientX;
        by = ev.clientY;
      } else {
        if (!active) points.clear();
        if (i >= 0) {
          if (tool !== 'select' && tool !== 'pan' && !preview && !inReplay && mode === 'design')
            footprint(points, active && last >= 0 ? last : i, i, size, d);
          last = i;
        } else if (tool !== 'select') last = -1;
      }
      vp = render();
    };
    const up = (ev: PointerEvent) => {
      if (!active) return;
      move(ev);
      active = false;
      if (pan) setCamera(cam);
      else if (tool === 'select') void run('region', { rect: rect(start, last, d.width) });
      else if (points.size) void run('paint', { ops: [{ tool, cells: [...points], level, zone }] });
      points.clear();
      render();
    };
    const cancel = () => {
      active = false;
      points.clear();
      render();
    };
    const leave = () => {
      if (!active) {
        setCursor(-1);
        cancel();
      }
    };
    const wheel = (ev: WheelEvent) => {
      ev.preventDefault();
      if (!active)
        setCamera((old) =>
          zoomAt(
            old,
            ev.offsetX - el.clientWidth / 2,
            ev.offsetY - el.clientHeight / 2,
            ev.deltaY < 0 ? 1.25 : 0.8,
          ),
        );
    };
    const block = (ev: Event) => ev.preventDefault();
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('contextmenu', block);
    return () => {
      observer.disconnect();
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('contextmenu', block);
    };
  }, [canvas, d, base, mode, grid, camera, tool, preview, inReplay, size, level, zone, run]);
  useEffect(() => {
    const keys = (ev: KeyboardEvent) => {
      if (ev.target instanceof HTMLInputElement) return;
      if (ev.key === 'Escape') {
        setPanel('');
        setPreview(undefined);
      }
      if (!preview && !inReplay && doc && (ev.ctrlKey || ev.metaKey)) {
        if (ev.key.toLowerCase() === 'z') {
          ev.preventDefault();
          void run(ev.shiftKey ? 'redo' : 'undo');
        }
        if (ev.key.toLowerCase() === 'y') {
          ev.preventDefault();
          void run('redo');
        }
      }
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [doc, preview, inReplay, run]);
  const replace = (action: string, args: Record<string, unknown>) => {
    if (!d || !Object.keys(d.cells).length || window.confirm(t('replace'))) void run(action, args);
  };
  const issues = Object.entries(d?.report.errors ?? {});
  const focus = (i: number) => {
    if (!d || !canvas.current) return;
    const el = canvas.current;
    const scale = Math.min((el.clientWidth - 12) / d.width, (el.clientHeight - 12) / d.height) * 6;
    setCamera({
      zoom: 6,
      x: (d.width / 2 - (i % d.width) - 0.5) * scale,
      y: (d.height / 2 - Math.floor(i / d.width) - 0.5) * scale,
    });
    setMode('design');
    setPanel('');
    setCursor(i);
  };
  return (
    <>
      <fieldset className="me-head" disabled={busy || inReplay}>
        <div data-tauri-drag-region="" className="me-row">
          {back && (
            <button onClick={back}>
              <ArrowLeft size={14} />
              {t('back')}
            </button>
          )}
          <strong>
            <MapIcon size={16} />
            {t('title')}
          </strong>
          <span>
            {d?.mapId ?? t('sample')} · {d?.width}×{d?.height}
          </span>
          <button onClick={() => void run('sources')}>
            {t('sources')}
            <ChevronDown size={12} />
          </button>
          <button onClick={() => replace('new', { source: 'sample' })}>{t('sample')}</button>
          {d?.mapId && <button onClick={() => void run('refresh', { source: d.source })}>{t('refresh')}</button>}
          <button onClick={() => void run('list')}>
            {t('open')} / {t('save')}
          </button>
          <button onClick={() => void run('get')} title={t('reload')}>
            MCP ↻ {doc?.proposals.length || ''}
          </button>
          <button className="me-primary" disabled={!d || !!preview} onClick={() => void run('simulate')}>
            {t('simulate')}
          </button>
          {isTauri() && doc && doc.source !== 'sample' && !preview && doc.report.stepCount === 1 &&
            doc.report.preview[0]?.[2] === 'raise' && (
              <button onClick={() => {
                const i = doc.report.preview[0][1];
                const cell = `(${i % doc.width}, ${Math.floor(i / doc.width)})`;
                if (window.confirm(`${cell}\n${t('trial_confirm')}`)) void run('trial_raise');
              }}>
                {t('trial_raise')}
              </button>
            )}
        </div>
        {d && (
          <div className="me-row">
            {(['live', 'design', 'diff'] as Mode[]).map((m) => (
              <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>
                {t(m)}
              </button>
            ))}
            <button title={t('undo')} disabled={!d.canUndo || !!preview} onClick={() => void run('undo')}>
              <Undo2 size={15} />
            </button>
            <button title={t('redo')} disabled={!d.canRedo || !!preview} onClick={() => void run('redo')}>
              <Redo2 size={15} />
            </button>
            <button title={t('grid')} aria-pressed={grid} onClick={() => setGrid(!grid)}>
              <Grid3x3 size={15} />
            </button>
            <button onClick={() => setCamera(zoomAt(camera, 0, 0, 0.8))}>
              <Minus size={14} />
            </button>
            <button onClick={() => setCamera(home)} title={t('fit')}>
              {Math.round(camera.zoom * 100)}%
            </button>
            <button onClick={() => setCamera(zoomAt(camera, 0, 0, 1.25))}>
              <Plus size={14} />
            </button>
            <span>{d.region.join(' · ')}</span>
            <button
              disabled={!!preview}
              onClick={() => void run('region', { rect: [0, 0, d.width - 1, d.height - 1] })}
            >
              {t('all')}
            </button>
          </div>
        )}
        {d && (
          <div className="me-row">
            {tools.map((k) => (
              <button
                key={k}
                aria-pressed={tool === k}
                disabled={!!preview && k !== 'pan'}
                onClick={() => {
                  setTool(k);
                  if (k !== 'pan') setMode('design');
                }}
              >
                {t(k)}
              </button>
            ))}
            {[1, 2, 3].map((i) => (
              <button key={i} aria-pressed={size === i} onClick={() => setSize(i)}>
                {i}×{i}
              </button>
            ))}
            {tool === 'flatten' && (
              <select value={level} onChange={(e) => setLevel(+e.target.value)}>
                {Array.from({ length: 10 }, (_, i) => (
                  <option key={i} value={i}>
                    H {i}
                  </option>
                ))}
              </select>
            )}
            {tool === 'zone' && (
              <select value={zone} onChange={(e) => setZone(e.target.value)}>
                {['home', 'park', 'farm', 'reserve', ''].map((k) => (
                  <option key={k} value={k}>
                    {t(k || 'clear')}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
        {doc && doc.proposals.length > 0 && (
          <div className="me-row">
            {preview ? (
              <>
                <strong>{preview.id}</strong>
                <button onClick={() => void run('accept', { id: preview.id })}>{t('accept')}</button>
                <button onClick={() => void run('dismiss', { id: preview.id })}>{t('dismiss')}</button>
                <button onClick={() => setPreview(undefined)}>{t('cancel')}</button>
              </>
            ) : (
              doc.proposals.map((id) => (
                <button key={id} onClick={() => void run('preview', { id })}>
                  {t('preview')} · {id}
                </button>
              ))
            )}
          </div>
        )}
      </fieldset>
      {panel && (
        <fieldset className={inReplay ? 'me-panel me-simulation' : 'me-panel'} disabled={busy}>
          <button style={{ float: 'right' }} onClick={() => setPanel('')}>
            {t('close')}
          </button>
          {panel === 'sources' && (
            <>
              <h3>{t('sources')}</h3>
              {!sources.length && t('source_missing')}
              {sources.map((s) => (
                <button key={s.id} onClick={() => replace('new', { source: s.id })}>
                  {s.map} · {s.id.slice(0, 6)} · {s.layers}
                </button>
              ))}
            </>
          )}
          {panel === 'list' && (
            <>
              <h3>{t('save')}</h3>
              <input
                placeholder={t('name')}
                maxLength={48}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button
                disabled={!name.trim() || !!preview}
                onClick={() => {
                  const overwrite = names.includes(name.trim());
                  if (!overwrite || window.confirm(t('overwrite')))
                    void run('save', { name: name.trim(), overwrite });
                }}
              >
                {t('save')}
              </button>
              <h3>{t('open')}</h3>
              {!names.length && t('noDesign')}
              {names.map((n) => (
                <button key={n} onClick={() => replace('open', { name: n })}>
                  {n}
                </button>
              ))}
            </>
          )}
          {panel === 'simulate' && sim && (
            <>
              <h3>
                {t('simulate')} · {sim.count} {t('changes')}
              </h3>
              <div className="me-row">
                <button
                  disabled={!step}
                  onClick={() => {
                    setPlaying(false);
                    setStep(step - 1);
                  }}
                >
                  ←
                </button>
                <button
                  disabled={!sim.groups.length}
                  onClick={() => {
                    if (step === sim.groups.length) setStep(0);
                    setPlaying(!playing);
                  }}
                >
                  {playing ? 'Ⅱ' : '▶'}
                </button>
                <button
                  disabled={step === sim.groups.length}
                  onClick={() => {
                    setPlaying(false);
                    setStep(step + 1);
                  }}
                >
                  →
                </button>
                <strong>
                  {step} / {sim.groups.length}
                </strong>
              </div>
              {step > 0 && (
                <p>
                  {t(sim.groups[step - 1][1])} × {sim.groups[step - 1][2]}
                </p>
              )}
              <p>
                {t('unverified')} · {sim.unverified}
              </p>
              {t('readOnly')}
            </>
          )}
          {panel === 'errors' && d && (
            <>
              <h3>{t('errors')}</h3>
              {issues.slice(0, 50).map(([i, k]) => (
                <button key={i} onClick={() => focus(+i)}>
                  {+i % d.width}, {Math.floor(+i / d.width)} · {t(k)}
                </button>
              ))}
            </>
          )}
        </fieldset>
      )}
      <div className="me-foot">
        <div className="me-row">
          <strong>{busy ? t('loading') : notice ? t(notice) : t('draft')}</strong>
          {d && (
            <>
              <span>
                {d.report.changes} {t('changes')} · {d.report.stepCount} {t('steps')}
              </span>
              <button className={issues.length ? 'me-bad' : ''} onClick={() => setPanel('errors')}>
                {issues.length} {t('errors')}
              </button>
              {cursor >= 0 && (
                <span>
                  X {cursor % d.width} · Y {Math.floor(cursor / d.width)} · H {d.cells[cursor]?.[0] ?? 0}
                  {d.mapId
                    ? ' · ' +
                      (d.elevations[cursor] ?? '?') +
                      ' cm · ' +
                      t(d.report.warnings[cursor] ?? 'unverified')
                    : ''}
                  {d.report.errors[cursor] ? ' · ' + t(d.report.errors[cursor]) : ''}
                </span>
              )}
            </>
          )}
        </div>
        <div className="me-row">
          <span>{t('readOnly')}</span>
          <span>{t(d?.mapId ? 'relative' : 'hint')}</span>
        </div>
      </div>
    </>
  );
}

export function MapEditorPreview() {
  const canvas = useRef<HTMLCanvasElement>(null);
  return (
    <div className="me-root">
      <MapEditor canvas={canvas} />
      <canvas ref={canvas} />
    </div>
  );
}
