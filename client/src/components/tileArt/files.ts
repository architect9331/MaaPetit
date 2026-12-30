import { isTauri } from '@/utils/paths';
import { saveDrawing } from '@/utils/tileArtDesktop';
import { Beads, type Model } from './engine';
import { Drawing, type Appearance } from './render';
import { tiles } from './tiles';
import { materialName, sorted, thumbnail, type Source, type Translate } from './design';

export class TextureError extends Error {}

let textures: Promise<void> | undefined;
function ensureTextures() {
  if (!textures) {
    const pending = Drawing.load().catch(() => {
      if (textures === pending) textures = undefined;
      throw new TextureError();
    });
    textures = pending;
  }
  return textures;
}

export async function importDesign(file?: File): Promise<{ source: Source; model?: Model }> {
  const csv = file && /\.csv$/i.test(file.name);
  if (file && (!file.size || file.size > (csv ? 4 : 16) * 1024 * 1024)) throw Error('size');
  if (csv) {
    const model = Beads.readCSV(await file.text(), tiles, Beads.code);
    await ensureTextures();
    return { source: { kind: 'csv', image: thumbnail(model), name: file.name }, model };
  }
  if (file && !/^image\/(png|jpeg|webp|gif|bmp|avif)$/.test(file.type)) throw Error('format');
  const image = new Image();
  const url = file ? URL.createObjectURL(file) : import.meta.env.BASE_URL + 'favicon.png';
  try {
    image.src = url;
    await Promise.all([image.decode(), ensureTextures()]);
    return { source: { kind: file ? 'image' : 'example', image, name: file?.name ?? '' } };
  } finally {
    if (file) URL.revokeObjectURL(url);
  }
}

export type Format = 'csv' | 'preview' | 'plan';

export function exportName(model: Pick<Model, 'w' | 'h'>, format: Format, t: Translate) {
  const ext = format === 'csv' ? '.csv' : '.png';
  return t('title') + '-' + model.w + 'x' + model.h + '-' + t('filename.' + format) + ext;
}

export async function exportDesign(model: Model, format: Format, appearance: Appearance, t: Translate) {
  // Neither the filter nor the active construction step changes the complete export.
  const name = exportName(model, format, t);
  const blob = format === 'csv'
    ? new Blob([Beads.writeCSV(model, tiles)], { type: 'text/csv;charset=utf-8' })
    : await new Promise<Blob | null>(resolve => png(model, format === 'plan', appearance, t).toBlob(resolve));
  if (!blob) throw Error('png');
  if (isTauri()) return (await saveDrawing(name, blob)) ? 'saved' : 'cancelled';
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  return 'download';
}

function png(model: Model, plan: boolean, state: Appearance, t: Translate) {
  const { canvas, code, css } = Drawing
  const { stamps } = Beads
  const data = Drawing.raster(model, plan, 'all', state)
  if (!plan) {
    let preview = data
    if (state.angle) {
      preview = canvas(data.width, Math.ceil(data.height * Drawing.pitch))
      const projection = Drawing.project(
        model,
        preview.width,
        preview.height,
        true,
        1,
        { x: 0, y: 0 },
        'image',
      )
      Drawing.draw(preview.getContext('2d')!, model, data, projection, { exporting: true })
    }
    return preview
  }
  const font = '16px "Segoe UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
  const heading = 'bold 19px "Segoe UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
  const caption = t('title') + '    ' + model.w + ' × ' + model.h + '    ' + t('instruction')
  const entries = sorted(model).map(([key, count]) => ({
    key, label: (typeof key === 'number' ? code(key) + '  ' : '') + materialName(key, t) + ' × ' + count,
  }))
  const out = canvas(1, 1)
  const c = out.getContext('2d')!
  c.font = font
  const columnWidth = Math.max(260, ...entries.map(e => Math.ceil(c.measureText(e.label).width) + 60))
  c.font = heading
  const width = Math.max(700, data.width + 88, Math.ceil(c.measureText(caption).width) + 60, columnWidth + 60)
  const columns = Math.floor((width - 60) / columnWidth)
  out.width = width
  out.height = data.height + 150 + Math.ceil(entries.length / columns) * 44
  c.fillStyle = 'white'
  c.fillRect(0, 0, width, out.height)
  const proj = Drawing.project(model, width, data.height + 64, false, 1, { x: 0, y: 0 }, 'print')
  Drawing.draw(c, model, data, proj, { plan: true, grid: true, exporting: true })
  c.fillStyle = '#294b3e'
  c.font = heading
  c.fillText(caption, 30, data.height + 93)
  c.font = font
  entries.forEach(({ key, label }, i) => {
    const x = 30 + (i % columns) * columnWidth
    const y = data.height + 114 + Math.floor(i / columns) * 44
    const road = typeof key === 'number'
    c.fillStyle = road ? css(Beads.colors[key]) : '#534949'
    c.fillRect(x, y, 30, 30)
    if (!road) Drawing.stamp(c, stamps.findIndex(v => v.type === key), x + 4, y + 4, 22)
    c.fillStyle = '#243e35'
    c.fillText(label, x + 40, y + 21)
  })
  return out
}
