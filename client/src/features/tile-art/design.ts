import { Beads, type Material, type Model, type Settings } from './engine';
import { Drawing, type Layer } from './render';
import { tiles } from './tiles';

export const allTiles = tiles.map((_, i) => i);
export const defaults: Settings = { w: 55, h: 55, mode: 'both', base: 26, ids: allTiles };
export type Source = { kind: 'example' | 'image' | 'csv'; image: HTMLImageElement | HTMLCanvasElement; name: string };

export function generate({ image, kind }: Source, settings: Settings) {
  const bounds = Beads.fit(image.width, image.height, settings.w, settings.h);
  const canvas = Drawing.canvas(bounds.cols * 3, bounds.rows * 3);
  const context = canvas.getContext('2d')!;
  context.imageSmoothingEnabled = kind !== 'example';
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return Beads.build(context.getImageData(0, 0, canvas.width, canvas.height).data, bounds, settings);
}

export function thumbnail(model: Model) {
  const image = Drawing.canvas(model.w, model.h);
  const ctx = image.getContext('2d')!;
  model.cells.forEach(({ tile, stamp }, i) => {
    ctx.fillStyle = Drawing.css(tile >= 0 ? Beads.colors[tile] : Beads.grass);
    ctx.fillRect(i % model.w, Math.floor(i / model.w), 1, 1);
    if (stamp >= 0) {
      ctx.fillStyle = '#ffffff45';
      ctx.fillRect(i % model.w, Math.floor(i / model.w), 1, 1);
    }
  });
  return image;
}

export function sorted(model: Model) {
  return [...model.counts].sort(([a, x], [b, y]) => Number(typeof a === 'string') - Number(typeof b === 'string') || y - x);
}

export type Translate = (key: string) => string;

export function materialName(key: Material, t: Translate) {
  return t(typeof key === 'number' ? 'tiles.' + Beads.code(key) : 'patterns.' + key);
}

export function orientation(mask: number, t: Translate) {
  return ['up', 'right', 'down', 'left'].filter((_, i) => mask & (1 << i))
    .map(arm => t('arms.' + arm)).join(' · ');
}

export function selectedLayer(filters: ReadonlySet<Material>, fallback: Layer): Layer {
  const keys = [...filters];
  if (!keys.length) return fallback === 'all' ? 'tile' : fallback;
  const tile = keys.some(key => typeof key === 'number');
  const stamp = keys.some(key => typeof key === 'string');
  return tile && stamp ? 'all' : tile ? 'tile' : 'stamp';
}

export function toggleMaterial(previous: ReadonlySet<Material>, key: Material) {
  const next = new Set(previous);
  if (!next.delete(key)) next.add(key);
  return next;
}

export function swatch(key: Material) {
  if (typeof key === 'number') return tiles[key]?.tex;
  const icon = Drawing.canvas(32, 32);
  const ctx = icon.getContext('2d')!;
  ctx.fillStyle = '#545953';
  ctx.fillRect(0, 0, 32, 32);
  Drawing.stamp(ctx, Beads.stamps.findIndex(s => s.type === key), 4, 4, 24);
  return icon.toDataURL();
}
