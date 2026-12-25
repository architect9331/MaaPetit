import type { Model } from './engine'

// The street markings sit half a tile inside a wide road. The shoulder also
// runs along single-tile spurs where there isn't room for a painted line.
export const Asphalt = (() => {
  const patches = new Map<number, { shade: Path2D; rim: Path2D; line: Path2D }>()
  const directions = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ]

  // Local coordinates are centred on the current tile. Each direction points
  // outwards, with the tangent following its edge clockwise.
  function point(edge: number, tangent: number, radius = 0.5): [number, number] {
    const [dx, dy] = directions[edge % 4]
    return [dx * radius - dy * tangent, dy * radius + dx * tangent]
  }

  function shoulder(sides: boolean[], corners: boolean[], width: number) {
    const path = new Path2D()
    for (let k = 0; k < 4; k++) {
      const prev = sides[(k + 3) % 4]
      if (!sides[k]) {
        // Leave the outermost 5% for the grass seam shared by unlike roads.
        const left = prev ? -0.5 : -0.45
        const right = sides[(k + 1) % 4] ? 0.5 : 0.45
        path.moveTo(...point(k, left, 0.45))
        path.lineTo(...point(k, right, 0.45))
        path.lineTo(...point(k, right, 0.5 - width))
        path.lineTo(...point(k, left, 0.5 - width))
        path.closePath()
      } else if (prev && !corners[k]) {
        // The two sides continue but their shared diagonal is another tile.
        path.moveTo(...point(k, -0.5))
        path.lineTo(...point(k, width - 0.5))
        path.lineTo(...point(k, -0.5, 0.5 - width))
        path.closePath()
      }
    }
    return path
  }

  function stripe(sides: boolean[], corners: boolean[]) {
    const path = new Path2D()
    const count = corners.filter(Boolean).length
    if (count === 1) {
      // A convex road corner normally turns at the tile centre. An adjoining
      // narrow branch pushes the turn out to the midpoint of its open edge.
      const k = corners.indexOf(true)
      const next = sides[(k + 1) % 4]
      const opposite = sides[(k + 2) % 4]
      path.moveTo(...point(k, 0))
      if (!next && !opposite) path.lineTo(0, 0)
      if (next) path.lineTo(...point(k + 1, 0))
      if (opposite) path.lineTo(...point(k + 2, 0))
      path.lineTo(...point(k + 3, 0))
    } else if (count === 2 && corners[0] !== corners[2]) {
      const k = corners.findIndex((value, i) => value && corners[(i + 1) % 4])
      path.moveTo(...point(k + 1, 0))
      path.lineTo(...point(k + 3, 0))
    } else if (count === 2 || count === 3) {
      // Diagonal neighbours leave one or two 45-degree cut corners.
      for (let k = 0; k < 4; k++) {
        if (corners[k]) continue
        path.moveTo(...point(k, 0))
        path.lineTo(...point(k + 3, 0))
      }
    }
    return path
  }

  function draw(ctx: CanvasRenderingContext2D, model: Model, s: number) {
    const { w, h, cells } = model
    const road = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && cells[y * w + x].tile === 26
    ctx.save()
    ctx.scale(s, s)
    ctx.lineWidth = 0.095
    ctx.lineJoin = ctx.lineCap = 'round'
    ctx.strokeStyle = '#ece8ce'
    for (let i = 0; i < cells.length; i++) {
      if (cells[i].tile !== 26) continue
      const x = i % w
      const y = Math.floor(i / w)
      const sides = directions.map(([dx, dy]) => road(x + dx, y + dy))
      // A corner is solid only when all four cells at that vertex are asphalt.
      // Clockwise from NW, shared vertices guarantee matching stripe endpoints.
      const corners = directions.map(([dx, dy], k) => {
        const prev = (k + 3) % 4
        const [px, py] = directions[prev]
        return sides[k] && sides[prev] && road(x + dx + px, y + dy + py)
      })
      if (corners.every(Boolean)) continue
      const key = sides.concat(corners).reduce((mask, value) => mask * 2 + Number(value), 0)
      if (!patches.has(key)) {
        patches.set(key, {
          shade: shoulder(sides, corners, 0.32),
          rim: shoulder(sides, corners, 0.26),
          line: stripe(sides, corners),
        })
      }
      const patch = patches.get(key)!
      ctx.save()
      ctx.translate(x + 0.5, y + 0.5)
      ctx.fillStyle = '#444d364d'
      ctx.fill(patch.shade)
      ctx.fillStyle = '#989f7b'
      ctx.fill(patch.rim)
      ctx.stroke(patch.line)
      ctx.restore()
    }
    ctx.restore()
  }

  return { draw }
})()
