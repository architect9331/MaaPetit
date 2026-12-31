import { Beads, type Model } from './engine'
import { Asphalt } from './asphalt'

// Daylight ground appearance is separate from the fixed colour matching palette.
// Centre samples, excluding grass seams, shoulder paint and overlaid ink.
export const Terrain = (() => {
  const sunlight: Record<number, number[]> = {
    2: [210, 150, 31],
    6: [224, 230, 192],
    10: [235, 197, 129],
    11: [226, 199, 144],
    14: [200, 149, 83],
    26: [157, 160, 119],
  }
  const textures: HTMLCanvasElement[] = []
  const directions = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ]

  // Icon alpha includes decorative holes around some roads. Bake an opaque
  // centre patch, then derive actual grass edges from the placed neighbours.
  function prepare(id: number, image: HTMLImageElement) {
    const patch = document.createElement('canvas')
    patch.width = patch.height = 64
    const ctx = patch.getContext('2d')!
    const inset = [26, 14, 21, 24].includes(id) ? 9 : [2, 0].includes(id) ? 6 : 0
    ctx.drawImage(image, inset, inset, image.naturalWidth - 2 * inset, image.naturalHeight - 2 * inset, 0, 0, 64, 64)
    const samples = ctx.getImageData(0, 0, 64, 64)
    const p = samples.data,
      mean = [0, 0, 0]
    let weight = 0
    for (let i = 0; i < p.length; i += 4) {
      weight += p[i + 3]
      for (let k = 0; k < 3; k++) mean[k] += p[i + k] * p[i + 3]
    }
    const target = sunlight[id] || Beads.colors[id].map((v, k) => v * 0.88 + [249, 214, 121][k] * 0.12)
    const contrast = { 2: 0.6, 6: 0.43, 10: 0.55, 11: 0.48, 14: 0.74, 26: 0.28 }[id] ?? 0.58
    for (let i = 0; i < p.length; i += 4) {
      for (let k = 0; k < 3; k++) {
        p[i + k] = target[k] + ((p[i + k] - mean[k] / weight) * contrast * p[i + 3]) / 255
      }
      p[i + 3] = 255
    }
    ctx.putImageData(samples, 0, 0)
    textures[id] = patch
  }

  // Four straight segments and four possible re-entrant corner notches.
  function boundary(model: Model, x: number, y: number, id: number) {
    const same = (a: number, b: number) =>
      a >= 0 && b >= 0 && a < model.w && b < model.h && model.cells[b * model.w + a].tile === id
    const sides = directions.map(([dx, dy]) => !same(x + dx, y + dy))
    const notches = directions.map(([dx, dy], k) => {
      const prev = (k + 3) % 4
      const [a, b] = directions[prev]
      return !sides[prev] && !sides[k] && !same(x + dx + a, y + dy + b)
    })
    return { sides, notches }
  }
  function edging(ctx: CanvasRenderingContext2D, edges: ReturnType<typeof boundary>, width: number, color: string) {
    ctx.fillStyle = color
    for (let k = 0; k < 4; k++) {
      if (edges.sides[k]) ctx.fillRect(-0.5, -0.5, 1, width)
      if (edges.notches[k]) {
        ctx.beginPath()
        ctx.moveTo(-0.5, -0.5)
        ctx.lineTo(-0.5 + width, -0.5)
        ctx.lineTo(-0.5, -0.5 + width)
        ctx.fill()
      }
      ctx.rotate(Math.PI / 2)
    }
  }
  function flowers(ctx: CanvasRenderingContext2D, edges: ReturnType<typeof boundary>, seed: number) {
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    edging(ctx, edges, 0.238, '#83b853')
    const shades = ['#94be59', '#7ca769', '#a4c86c', '#619d83', '#74b796', '#8bb9aa']
    for (let k = 0; k < 4; k++) {
      if (edges.sides[k]) {
        for (let j = 0; j < 14; j++) {
          ctx.fillStyle = shades[Math.floor(random() * shades.length)]
          const radius = 0.042 + random() * 0.04
          ctx.beginPath()
          ctx.arc((j + 0.5) / 16 - 0.44, -0.39 + 0.13 * random(), radius, 0, Math.PI * 2)
          ctx.fill()
        }
      }
      ctx.rotate(Math.PI / 2)
    }
  }

  function draw(ctx: CanvasRenderingContext2D, model: Model, s: number) {
    for (let i = 0; i < model.cells.length; i++) {
      const id = model.cells[i].tile
      if (id < 0) continue
      const x = i % model.w,
        y = Math.floor(i / model.w)
      const period = [2, 6, 14, 26].includes(id) ? 2 : 1
      const src = 64 / period
      ctx.drawImage(textures[id], (x % period) * src, (y % period) * src, src, src, x * s, y * s, s, s)
      const edges = boundary(model, x, y, id)
      if (!edges.sides.some(Boolean) && !edges.notches.some(Boolean)) continue
      ctx.save()
      ctx.translate((x + 0.5) * s, (y + 0.5) * s)
      ctx.scale(s, s)
      if (id === 14) flowers(ctx, edges, i + 71)
      if (id === 21 || id === 24) edging(ctx, edges, 0.19, '#f6cd84ab')
      // Leave the grass in the joint, including the four-way intersections.
      const gap = id === 26 ? 0.05 : 0.073
      edging(ctx, edges, gap + 0.035, '#69873240')
      edging(ctx, edges, gap, '#79b51a')
      if (id === 2) {
        // Soil curves inward where two exposed edges meet.
        for (let k = 0; k < 4; k++) {
          if (edges.sides[k] && edges.sides[(k + 3) % 4]) {
            ctx.beginPath()
            ctx.moveTo(-0.44, -0.44)
            ctx.lineTo(-0.21, -0.44)
            ctx.quadraticCurveTo(-0.42, -0.42, -0.44, -0.21)
            ctx.fill()
          }
          ctx.rotate(Math.PI / 2)
        }
      }
      ctx.restore()
    }
    Asphalt.draw(ctx, model, s)
  }

  function light(ctx: CanvasRenderingContext2D, mode: string) {
    // Spatial light is applied once to the entire scene, including the prints.
    const { width: w, height: h } = ctx.canvas
    ctx.save()
    const shade = ctx.createLinearGradient(0, 0, w, h * 0.05)
    if (mode === 'soft') {
      ctx.fillStyle = 'rgba(198,220,223,.135)'
      ctx.fillRect(0, 0, w, h)
      shade.addColorStop(0, '#342d1a00')
      shade.addColorStop(0.65, '#342d1a00')
      shade.addColorStop(1, '#2b34272e')
    } else {
      shade.addColorStop(0, '#ffe3671a')
      shade.addColorStop(0.35, '#ffdf6e00')
      shade.addColorStop(0.64, '#47362700')
      shade.addColorStop(1, '#20261e64')
    }
    ctx.fillStyle = shade
    ctx.fillRect(0, 0, w, h)
    ctx.restore()
  }
  return { prepare, draw, light, boundary }
})()
