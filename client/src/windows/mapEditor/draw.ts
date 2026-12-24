import { renderMinimapCanvas } from '../minimapCanvas';
import { EMPTY_OVERRIDES } from '../minimapTypes';
import { maskColor, viewport, type Camera, type Design, type Mode, type Rect } from './grid';

const colors = [
  '#648e71',
  '#91b975',
  '#b1c778',
  '#d2cd83',
  '#d0b471',
  '#c89a64',
  '#bc8458',
  '#a27260',
  '#946456',
  '#73504c',
];
const zones: Record<string, string> = { home: '#fca5a5', park: '#a3e635', farm: '#fbbf24', reserve: '#c4b5fd' };

export function baseImage(d: Design, mode: Mode) {
  const out = document.createElement('canvas');
  out.width = d.width;
  out.height = d.height;
  const c = out.getContext('2d')!;
  for (let i = 0; i < d.masks.length; i++) {
    const x = i % d.width,
      y = Math.floor(i / d.width),
      v = d.cells[i];
    c.fillStyle = maskColor(d.masks[i]);
    c.fillRect(x, y, 1, 1);
    if (mode === 'live') continue;
    if (mode === 'diff' && !v) {
      c.fillStyle = '#0a17249c';
      c.fillRect(x, y, 1, 1);
    }
    if (!v) continue;
    const [z, s, area, lock] = v;
    if (s !== 'land' || z) {
      c.fillStyle = s === 'water' ? '#3abfed' : s === 'road' ? '#f5d5a1' : colors[z];
      c.fillRect(x, y, 1, 1);
    }
    if (area) {
      c.fillStyle = zones[area] + '88';
      c.fillRect(x, y, 1, 1);
    }
    if (lock) {
      c.fillStyle = '#292842bb';
      c.fillRect(x, y, 1, 1);
    }
    if (mode === 'diff') {
      c.fillStyle = '#2dd4bf80';
      c.fillRect(x, y, 1, 1);
    }
    if (d.report.errors[i]) {
      c.fillStyle = '#da4c57';
      c.fillRect(x, y, 1, 1);
    }
  }
  return out;
}

export function draw(
  canvas: HTMLCanvasElement,
  d: Design,
  base: HTMLCanvasElement,
  cam: Camera,
  grid: boolean,
  mode: Mode,
  hover: Set<number>,
  box?: Rect,
) {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.clientWidth,
    h = canvas.clientHeight,
    dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
  if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
  const vp = viewport(w, h, d, cam);
  renderMinimapCanvas({
    ctx,
    cssW: w,
    cssH: h,
    dpr,
    panoImg: null,
    worldW: d.width,
    worldH: d.height,
    viewMode: 'overview',
    zoom: 1,
    displayPose: null,
    trees: [],
    overrides: EMPTY_OVERRIDES,
    currentPath: [],
    remainingRouteIds: [],
    currentTargetId: null,
    draftRect: null,
    pulsePhase: 0,
    viewport: vp,
  });
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const { scale: s, offsetX: ox, offsetY: oy } = vp;
  ctx.translate(ox, oy);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(base, 0, 0, d.width * s, d.height * s);
  const lines = (step: number, color: string) => {
    ctx.beginPath();
    ctx.strokeStyle = color;
    for (let x = 0; x <= d.width; x += step) {
      ctx.moveTo(x * s, 0);
      ctx.lineTo(x * s, d.height * s);
    }
    for (let y = 0; y <= d.height; y += step) {
      ctx.moveTo(0, y * s);
      ctx.lineTo(d.width * s, y * s);
    }
    ctx.stroke();
  };
  if (grid && s >= 7) lines(1, '#13243542');
  if (grid) lines(16, '#e3fff25c');
  if (s >= 14 && mode !== 'live') {
    ctx.font = 'bold ' + Math.min(16, s * 0.55) + 'px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let y = Math.max(0, Math.floor(-oy / s)); y < Math.min(d.height, (h - oy) / s); y++)
      for (let x = Math.max(0, Math.floor(-ox / s)); x < Math.min(d.width, (w - ox) / s); x++) {
        const i = y * d.width + x,
          v = d.cells[i];
        if (!v) continue;
        ctx.fillStyle = v[3] || v[0] >= 6 || d.report.errors[i] ? 'white' : '#163245';
        ctx.fillText(
          v[3] ? '×' : v[1] === 'water' ? '≈' + v[0] : v[1] === 'road' ? '•' : String(v[0]),
          (x + 0.5) * s,
          (y + 0.5) * s,
        );
      }
  }
  for (const i of hover) {
    ctx.fillStyle = '#fef3c780';
    ctx.strokeStyle = '#fff9d0';
    ctx.fillRect((i % d.width) * s, Math.floor(i / d.width) * s, s, s);
    ctx.strokeRect((i % d.width) * s, Math.floor(i / d.width) * s, s, s);
  }
  const [x, y, u, v] = box ?? d.region;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = box ? '#fcd34d' : '#96f4e4';
  ctx.strokeRect(Math.min(x, u) * s, Math.min(y, v) * s, (Math.abs(u - x) + 1) * s, (Math.abs(v - y) + 1) * s);
  ctx.restore();
  return vp;
}
