import { computeViewportTransform, screenToWorld } from '../minimapCanvas';
import type { ViewportTransform } from '../minimapTypes';

export type Rect = [number, number, number, number];
export type Cell = [number, 'land' | 'water' | 'road', string, boolean];
export interface Design {
  revision: string;
  source: string;
  mapId?: number;
  width: number;
  height: number;
  masks: number[];
  elevations: (number | null)[];
  cells: Record<string, Cell>;
  region: Rect;
  canUndo: boolean;
  canRedo: boolean;
  proposals: string[];
  report: {
    changes: number;
    errors: Record<string, string>;
    warnings: Record<string, string>;
    stepCount: number;
    preview: [number, number, string][];
  };
}
export const tools = [
  'pan',
  'select',
  'raise',
  'lower',
  'flatten',
  'water',
  'fill',
  'road',
  'unroad',
  'zone',
  'protect',
  'unlock',
  'reset',
] as const;
export type Tool = (typeof tools)[number];
export type Mode = 'live' | 'design' | 'diff';
export type Camera = { zoom: number; x: number; y: number };
export const home = { zoom: 1, x: 0, y: 0 };

export function viewport(w: number, h: number, doc: Design, cam: Camera): ViewportTransform {
  const vp = computeViewportTransform(w, h, doc.width, doc.height, 'overview', 1, null);
  const scale = vp.scale * cam.zoom;
  return {
    ...vp,
    scale,
    offsetX: (w - doc.width * scale) / 2 + cam.x,
    offsetY: (h - doc.height * scale) / 2 + cam.y,
  };
}
export function zoomAt(cam: Camera, x: number, y: number, factor: number): Camera {
  const zoom = Math.min(48, Math.max(1, cam.zoom * factor));
  const k = zoom / cam.zoom;
  return zoom === 1 ? home : { zoom, x: x + (cam.x - x) * k, y: y + (cam.y - y) * k };
}
export function hit(v: ViewportTransform, x: number, y: number) {
  const [a, b] = screenToWorld(x, y, v).map(Math.floor);
  return a >= 0 && b >= 0 && a < v.worldW && b < v.worldH ? b * v.worldW + a : -1;
}
export function footprint(out: Set<number>, from: number, to: number, size: number, d: Design) {
  if (from < 0 || to < 0) return;
  const w = d.width,
    x = from % w,
    y = Math.floor(from / w);
  const dx = (to % w) - x,
    dy = Math.floor(to / w) - y,
    n = Math.max(Math.abs(dx), Math.abs(dy), 1);
  const [l, t, r, b] = d.region;
  // The 2x2 cursor anchors its north-west cell.
  for (let j = 0; j <= n; j++) {
    const a = x + Math.round((j * dx) / n) - Number(size === 3),
      c = y + Math.round((j * dy) / n) - Number(size === 3);
    for (let u = a; u < a + size; u++)
      for (let v = c; v < c + size; v++) if (u >= l && u <= r && v >= t && v <= b) out.add(v * w + u);
  }
}
export function rect(a: number, b: number, w: number): Rect {
  return [a % w, Math.floor(a / w), b % w, Math.floor(b / w)];
}
export interface Simulation {
  groups: [number, string, number][];
  batches: number[][];
  count: number;
  unverified: number;
}

/** Reconstruct a checkpoint from the unchanged design and ordered batches. */
export function replay(d: Design, sim: Simulation, cursor: number): Design {
  const cells: Record<string, Cell> = {};
  sim.groups.slice(0, cursor).forEach(([, tool], batch) => {
    for (const i of sim.batches[batch]) {
      const [z] = cells[i] ?? [0];
      cells[i] = [
        z + Number(tool === 'raise') - Number(tool === 'lower'),
        tool === 'road' || tool === 'water' ? tool : 'land',
        '',
        false,
      ];
    }
  });
  return { ...d, cells };
}

export function maskColor(m: number) {
  if (m & 4) return '#28566f';
  if (m & 2) return '#d8bd85';
  if (m & 64) return '#b59062';
  if (m & 16) return '#7c837c';
  if (m & 8) return '#609898';
  if (m & 32) return '#3d839e';
  if (m & 1) return '#648e71';
  return '#233f50';
}
