import { Beads, type Material, type Model } from './engine'
import { Terrain } from './terrain'
import { tiles } from './tiles'

export type Layer = 'tile' | 'stamp' | 'all'
export type Appearance = { lighting: 'sun' | 'soft'; prints: boolean; angle: boolean }
type Point = [number, number]
type DrawOptions = { mask?: HTMLCanvasElement | null; grid?: boolean; plan?: boolean; active?: number; exporting?: boolean; dark?: boolean }

export const Drawing = (() => {
  const { colors, grass, stamps, light, ink } = Beads
  const pitch = 0.85
  const css = (color: number[]) => 'rgb(' + color.join(',') + ')'
  function canvas(w: number, h: number) {
    const el = document.createElement('canvas')
    el.width = w
    el.height = h
    return el
  }
  const { code } = Beads
  async function load() {
    await Promise.all(
      tiles.map(async ({ tex }, id) => {
        const im = new Image()
        im.src = tex
        await im.decode()
        Terrain.prepare(id, im)
      }),
    )
  }
  function stamp(ctx: CanvasRenderingContext2D, id: number, x: number, y: number, size: number, tint = css(ink)) {
    const { mask, type } = stamps[id]
    ctx.save()
    ctx.translate(x + size / 2, y + size / 2)
    ctx.scale(size, size)
    ctx.strokeStyle = tint
    ctx.lineWidth = 0.19
    ctx.beginPath()
    const ends = ([
      [0, -0.505],
      [0.505, 0],
      [0, 0.505],
      [-0.505, 0],
    ] as Point[]).filter((_, i) => mask & (1 << i))
    if (type === 'arc') {
      ctx.moveTo(...ends[0])
      ctx.bezierCurveTo(...ends[0].map((v) => v * 0.45) as Point, ...ends[1].map((v) => v * 0.45) as Point, ...ends[1])
    } else {
      ends.forEach((point) => {
        ctx.moveTo(...point)
        ctx.lineTo(0, 0)
      })
      ctx.fillStyle = tint
      ctx.fillRect(-0.095, -0.095, 0.19, 0.19)
    }
    ctx.stroke()
    ctx.restore()
  }
  function lawn(ctx: CanvasRenderingContext2D, w: number, h: number, s: number) {
    ctx.fillStyle = css(grass)
    ctx.fillRect(0, 0, w * s, h * s)
    let seed = 55
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const gradient = ctx.createLinearGradient(0, 0, w * s * 0.3, h * s)
    gradient.addColorStop(0, '#dbed613f')
    gradient.addColorStop(0.6, '#4ea0581a')
    gradient.addColorStop(1, '#31895f33')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, w * s, h * s)
    for (let i = 0; i < w * h * 2; i++) {
      const x = random() * w * s,
        y = random() * h * s
      ctx.fillStyle = random() < 0.5 ? '#4277350a' : '#efff990d'
      ctx.beginPath()
      ctx.ellipse(x, y, s * 0.75, s * 0.43, -0.35, 0, 7)
      ctx.fill()
      if (random() < 0.075) {
        ctx.fillStyle = random() < 0.5 ? '#448c3f4a' : '#ffffad70'
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(x - s * 0.14, y - s * 0.2)
        ctx.lineTo(x + s * 0.04, y - s * 0.08)
        ctx.lineTo(x + s * 0.2, y - s * 0.25)
        ctx.lineTo(x + s * 0.11, y)
        ctx.fill()
      }
    }
  }
  function raster(model: Model, plan: boolean,
    layer: Layer = 'all', { lighting = 'sun', prints = true }: Partial<Appearance> = {}) {
    const { w, h, cells } = model
    const s = Math.min(plan ? 56 : 40, Math.floor(4800 / Math.max(w, h)))
    const out = canvas(w * s, h * s),
      ctx = out.getContext('2d')!
    if (!plan) {
      if (model.roads !== w * h) lawn(ctx, w, h, s)
      Terrain.draw(ctx, model, s)
    }
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i],
        col = i % w,
        row = Math.floor(i / w),
        x = col * s,
        y = row * s
      const id = plan && layer === 'stamp' ? -1 : c.tile
      if (!plan) {
        if (prints && c.stamp >= 0) stamp(ctx, c.stamp, x, y, s, '#fffddfea')
      } else {
        const hasStamp = layer !== 'tile' && c.stamp >= 0
        ctx.fillStyle = id >= 0 ? css(colors[id]) : hasStamp ? '#476359' : '#fbfdfa'
        ctx.fillRect(x, y, s, s)
        const tint = id < 0 || light(colors[id]) < 0.605 ? '#ffffff' : '#233831'
        if (id >= 0) {
          const size = hasStamp ? 0.32 : 0.56
          ctx.fillStyle = tint
          ctx.font = 'bold ' + s * size + 'px Arial'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(
            code(id),
            x + s * (hasStamp ? 0.265 : 0.5),
            y + s * 0.53,
            s * (hasStamp ? 0.395 : 0.9),
          )
        }
        if (hasStamp) {
          if (id >= 0) stamp(ctx, c.stamp, x + s * 0.55, y + s * 0.315, s * 0.37, tint)
          else stamp(ctx, c.stamp, x + s * 0.18, y + s * 0.18, s * 0.64, tint)
        }
      }
    }
    if (!plan) Terrain.light(ctx, lighting)
    return out
  }

  // One translucent pixel per cell. The projection places the mask over the cached raster.
  function selectionMask(model: Pick<Model, 'w' | 'h' | 'cells'>, filters: ReadonlySet<Material>,
    layer: Layer, prints: boolean) {
    if (!filters.size) return null
    const visible = new Set([...filters].filter(key =>
      typeof key === 'number' ? layer !== 'stamp' : layer !== 'tile' && prints))
    if (!visible.size) return null
    const out = canvas(model.w, model.h)
    const ctx = out.getContext('2d')!
    const image = ctx.createImageData(model.w, model.h)
    model.cells.forEach((c, i) => {
      if (visible.has(c.tile) || (c.stamp >= 0 && visible.has(stamps[c.stamp].type))) return
      const j = 4 * i
      image.data[j] = 242
      image.data[j + 1] = 247
      image.data[j + 2] = 242
      image.data[j + 3] = 217
    })
    ctx.putImageData(image, 0, 0)
    return out
  }

  // A planar projection and its inverse share the same origin, pitch and zoom.
  function project(model: Pick<Model, 'w' | 'h'>, width: number, height: number, perspective: boolean,
    zoom: number, pan: { x: number; y: number }, format: 'screen' | 'image' | 'print' = 'screen') {
    const { w, h } = model
    const [side, top, bottom] =
      format === 'image'
        ? [0, 0, 0]
        : format === 'print'
          ? [44, 42, 22]
          : width < 500
            ? [24, 27, 58]
            : [38, 35, 71]
    const ratio = perspective ? pitch : 1,
      depth = perspective ? 0.12 : 0
    const step = zoom * Math.min((width - 2 * side) / w, (height - top - bottom) / h / ratio)
    const cx = width / 2 + pan.x,
      y0 = top + (height - top - bottom - step * h * ratio) / 2 + pan.y
    function point(x: number, y: number): Point {
      const scale = (1 - depth) / (1 - (depth * y) / h)
      return [cx + (x - w / 2) * step * scale, y0 + y * step * ratio * scale]
    }
    function inverse(x: number, y: number): Point {
      const dy = (y - y0) / step / ratio
      const scale = 1 - depth + (depth * dy) / h
      return [(x - cx) / step / scale + w / 2, dy / scale]
    }
    return { point, inverse, step, depth }
  }
  function draw(ctx: CanvasRenderingContext2D, model: Model, base: HTMLCanvasElement, projection: ReturnType<typeof project>,
    { grid, plan, mask, active = -1, exporting = false, dark = false }: DrawOptions) {
    const { w, h } = model,
      { point, step, depth } = projection
    const outline = (x: number, y: number, w: number, h: number) => {
      ctx.beginPath()
      ctx.moveTo(...point(x, y))
      ctx.lineTo(...point(x + w, y))
      ctx.lineTo(...point(x + w, y + h))
      ctx.lineTo(...point(x, y + h))
      ctx.closePath()
    }
    const [left, top] = point(0, 0),
      [, bottom] = point(w, h)
    ctx.save()
    if (!exporting) {
      ctx.shadowColor = '#27533c25'
      ctx.shadowOffsetY = 3
      ctx.shadowBlur = 13
      ctx.fillStyle = '#a2ca79'
      outline(0, 0, w, h)
      ctx.fill()
      ctx.shadowColor = 'transparent'
    }
    ctx.imageSmoothingEnabled = true
    // Each perspective scanline samples the same canvas. Chromium can rebuild
    // costly mipmaps per strip for >4K sources. Keep interpolation, skip mipmaps.
    ctx.imageSmoothingQuality = depth && Math.max(base.width, base.height) > 4096 ? 'low' : 'medium'
    function projectSurface(surface: HTMLCanvasElement) {
      if (!depth) ctx.drawImage(surface, left, top, step * w, step * h)
      else {
        const dpr = ctx.getTransform().a
        for (let y = Math.max(top, 0); y < Math.min(bottom, ctx.canvas.height / dpr); y += 1 / dpr) {
          const r = projection.inverse(0, y)[1],
            end = projection.inverse(0, y + 1 / dpr)[1]
          const a = point(0, r)[0],
            b = point(w, r)[0]
          ctx.drawImage(
            surface,
            0,
            (r * surface.height) / h,
            surface.width,
            ((end - r) * surface.height) / h,
            a,
            y,
            b - a,
            1.1 / dpr,
          )
        }
      }
    }
    projectSurface(base)
    if (mask) {
      ctx.imageSmoothingEnabled = false
      projectSurface(mask)
    }
    if (grid) {
      const interval = step < 7 ? 5 : 1
      for (const heavy of [false, true]) {
        ctx.beginPath()
        for (let i = interval; i < w; i += interval)
          if ((i % 5 === 0) === heavy) {
            ctx.moveTo(...point(i, 0))
            ctx.lineTo(...point(i, h))
          }
        for (let i = interval; i < h; i += interval)
          if ((i % 5 === 0) === heavy) {
            ctx.moveTo(...point(0, i))
            ctx.lineTo(...point(w, i))
          }
        if (plan) {
          ctx.lineWidth = heavy ? 2.25 : 1.3
          ctx.strokeStyle = '#ffffffa8'
          ctx.stroke()
        }
        ctx.lineWidth = heavy ? 1.15 : 0.75
        ctx.strokeStyle = plan ? (heavy ? '#152e29aa' : '#172f2955') : heavy ? '#26482042' : '#28462429'
        ctx.stroke()
      }
      const font = exporting ? 14 : step < 11 ? 10 : 12
      ctx.font = '500 ' + font + 'px Segoe UI, sans-serif'
      const dim = dark && !exporting
      const axisColor = exporting ? '#627b70' : dim ? '#cacaca' : '#535353'
      const axisBacking = dim ? '#242424ed' : '#ffffffde'
      ctx.fillStyle = axisColor
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      const every = step >= 26 || exporting ? 1 : step < 3 ? 20 : step < 6 ? 10 : 5
      const show = (i: number, count: number) => i === 1 || i % every === 0 || (i === count && (i % every) * step >= 26)
      for (let i = 1; i <= w; i++)
        if (show(i, w)) {
          const [x, y] = point(i - 0.5, 0)
          if (y < 26) {
            ctx.fillStyle = axisBacking
            ctx.fillRect(x - 12, 0, 24, 20)
            ctx.fillStyle = exporting ? '#36574b' : dim ? axisColor : '#333333'
          }
          ctx.fillText(String(i), x, Math.max(10, y - 15))
        }
      ctx.textAlign = 'right'
      for (let i = 1; i <= h; i++)
        if (show(i, h)) {
          const [x, y] = point(0, i - 0.5)
          if (x < 28) {
            ctx.fillStyle = axisBacking
            ctx.fillRect(0, y - 9, 24, 18)
            ctx.fillStyle = exporting ? '#36574b' : dim ? axisColor : '#333333'
          }
          ctx.fillText(String(i), Math.max(21, x - 10), y)
        }
    }
    outline(0, 0, w, h)
    ctx.strokeStyle = plan ? '#94a49c' : '#36632952'
    ctx.lineWidth = 1
    ctx.stroke()
    if (active >= 0) {
      outline(active % w, Math.floor(active / w), 1, 1)
      ctx.strokeStyle = '#2563eb'
      ctx.lineWidth = 4
      ctx.stroke()
      ctx.strokeStyle = 'white'
      ctx.lineWidth = 2
      ctx.stroke()
    }
    ctx.restore()
  }
  return { canvas, code, load, stamp, css, raster, selectionMask, project, draw, pitch }
})()
