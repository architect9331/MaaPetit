export type Mode = 'tile' | 'stamp' | 'both'
export type StampType = 'line' | 'tee' | 'cross' | 'corner' | 'arc'
export type Material = number | StampType
export type Settings = { w: number; h: number; mode: Mode; ids: number[]; base: number }
export type Cell = { tile: number; stamp: number }
type Sample = Cell & { l: number; inside: boolean }
type Palette = { name: string }[]
type Candidate = { tile: number; color: number[]; strokes: number[]; cost: number }
export type Model = ReturnType<typeof Beads.build>

// Browser-independent sampling and matching. Tile IDs follow tiles.ts. -1 leaves grass.
export const Beads = (() => {
  const colors = [
    'c69657',
    'f1a34e',
    '884920',
    '6087a4',
    'e7af64',
    'f4dfb0',
    'c0c5b6',
    'fff2ce',
    'c6e1d5',
    '80c1aa',
    'e2a366',
    '927260',
    'ed91a0',
    'f8d357',
    'a26940',
    'd0ac77',
    'd95242',
    'a04d35',
    'e8db9a',
    'baa0a0',
    '50947b',
    'da854e',
    '37babb',
    'b98b74',
    'a86453',
    'ccd0ac',
    '514646',
    'd67658',
    '378373',
  ].map((hex) => hex.match(/../g)!.map((part) => parseInt(part, 16)))
  const grass = [150, 202, 104]
  const ink = [255, 255, 241]
  // Connections are N E S W. Rotation is represented by choosing an oriented pattern.
  const stamps = ([
    ['line', '│', 5],
    ['line', '─', 10],
    ['tee', '├', 7],
    ['tee', '┬', 14],
    ['tee', '┤', 13],
    ['tee', '┴', 11],
    ['cross', '┼', 15],
    ['corner', '┌', 6],
    ['corner', '┐', 12],
    ['corner', '┘', 9],
    ['corner', '└', 3],
    ['arc', '╭', 6],
    ['arc', '╮', 12],
    ['arc', '╯', 9],
    ['arc', '╰', 3],
  ] as const).map(([type, symbol, mask]) => ({ type, symbol, mask }))

  const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v))
  function proportionalSize(fixed: number, sourceFixed: number, sourceOther: number) {
    return Math.max(1, Math.round(fixed * sourceOther / sourceFixed))
  }
  function fit(w: number, h: number, width: number, height: number) {
    const scale = Math.min(width / w, height / h)
    const cols = clamp(Math.round(w * scale), 1, width)
    const rows = clamp(Math.round(h * scale), 1, height)
    return { cols, rows, x: Math.floor((width - cols) / 2), y: Math.floor((height - rows) / 2) }
  }
  function light([r, g, b]: number[]) {
    return (0.26 * r + 0.65 * g + 0.09 * b) / 255
  }
  function distance([r, g, b]: number[], other: number[]) {
    const dr = r - other[0],
      dg = g - other[1],
      db = b - other[2]
    const dl = 0.26 * dr + 0.65 * dg + 0.09 * db
    return 2 * dr * dr + 3 * dg * dg + db * db + dl * dl
  }
  function candidates(ids: number[], mixed: boolean) {
    const options: Candidate[] = ids.map((tile) => ({ tile, color: colors[tile], strokes: [], cost: 0 }))
    if (!mixed) return options
    // A straight line is 0.19 cells wide. Count intersections only once.
    for (const tile of ids) {
      for (const [coverage, strokes] of [
        [0.19, [0, 1, 7, 8, 9, 10]],
        [0.267, [2, 3, 4, 5]],
        [0.344, [6]],
        [0.149, [11, 12, 13, 14]],
      ] as [number, number[]][]) {
        const color = colors[tile].map((v, j) => v + (ink[j] - v) * coverage)
        options.push({ tile, color, strokes, cost: 65 })
      }
    }
    return options
  }

  // Each pattern is a sparse white line. Estimate coverage on a 3x3 subgrid.
  const arms = [1, 3, 5, 7]
  const bits = [1, 8, 2, 4]
  const masks = stamps.map(({ type, mask }) => {
    const m = new Array<number>(9).fill(0)
    m[4] = type === 'arc' ? 0.12 : 0.68
    arms.forEach((p, i) => {
      if (mask & bits[i]) m[p] = type === 'arc' ? 0.29 : 0.53
    })
    return m
  })
  function match(cell: Sample, rgb: number[], samples: number[], options: Candidate[]) {
    let best = Infinity,
      strokes: number[] = []
    for (const option of options) {
      const loss = distance(rgb, option.color) + option.cost
      if (loss < best) {
        best = loss
        cell.tile = option.tile
        strokes = option.strokes
      }
    }
    let score = -Infinity
    for (const i of strokes) {
      let alignment = 0
      for (let j = 0; j < 9; j++) alignment += masks[i][j] * (samples[j] - cell.l)
      if (alignment > score) {
        score = alignment
        cell.stamp = i
      }
    }
  }

  // Halftone mode uses neighbouring brightness to direct strokes along contours.
  function hatch(cells: Sample[], i: number, w: number) {
    const l = cells[i].l
    if (l < 0.18) return -1
    if (l >= 0.83) return 6
    const n = cells[i - w]?.l ?? 0,
      s = cells[i + w]?.l ?? 0
    const e = i % w === w - 1 ? 0 : cells[i + 1].l
    const a = i % w === 0 ? 0 : cells[i - 1].l
    const corner = s >= n ? (e >= a ? 0 : 1) : e >= a ? 3 : 2
    if (l < 0.34) return 11 + corner
    if (l < 0.46 || (l < 0.62 && Math.min(Math.abs(n - s), Math.abs(e - a)) > 0.24)) return 7 + corner
    if (l < 0.65) return Math.abs(e - a) > Math.abs(n - s) ? 0 : 1
    const neighbors = [a, n, e, s]
    return 2 + neighbors.indexOf(Math.min(...neighbors))
  }

  // Stretch the middle 94% of the tones, ignoring transparent margins.
  function halftone(cells: Sample[], w: number) {
    const levels = cells
      .filter((c) => c.inside)
      .map((c) => c.l)
      .sort((a, b) => a - b)
    if (!levels.length) return
    const low = levels[Math.floor(levels.length * 0.03)]
    const high = levels[Math.floor(levels.length * 0.97)]
    if (high - low > 0.25) {
      for (const c of cells) if (c.inside) c.l = clamp((c.l - low) / (high - low))
    }
    cells.forEach((c, i) => {
      if (c.inside) c.stamp = hatch(cells, i, w)
    })
  }

  // rgba is a 3x supersampled image, without the free margins.
  function build(rgba: Uint8ClampedArray, bounds: ReturnType<typeof fit>, settings: Settings) {
    const { w, h, mode, ids, base } = settings
    if (![w, h].every((v) => Number.isInteger(v) && v >= 1 && v <= 160))
      throw Error('宽高需为 1 到 160 的整数')
    if (!ids.length && mode !== 'stamp') throw Error('请至少选择一种地砖')
    const cells = Array.from({ length: w * h }, () => ({ tile: -1, stamp: -1, l: 0, inside: false }))
    const options = candidates(ids, mode === 'both')
    for (let y = 0; y < bounds.rows; y++)
      for (let x = 0; x < bounds.cols; x++) {
        let alpha = 0,
          r = 0,
          g = 0,
          b = 0
        const samples = []
        for (let dy = 0; dy < 3; dy++)
          for (let dx = 0; dx < 3; dx++) {
            const k = ((y * 3 + dy) * bounds.cols * 3 + x * 3 + dx) * 4
            const a = rgba[k + 3] / 255
            alpha += a
            r += rgba[k] * a
            g += rgba[k + 1] * a
            b += rgba[k + 2] * a
            if (mode === 'both') samples.push(a * light([rgba[k], rgba[k + 1], rgba[k + 2]]))
          }
        if (alpha < 3.6) continue
        const rgb = [r / alpha, g / alpha, b / alpha]
        const cell = cells[(y + bounds.y) * w + x + bounds.x]
        cell.inside = true
        cell.l = light(rgb)
        if (mode === 'stamp') cell.tile = base
        else match(cell, rgb, samples, options)
      }
    if (mode === 'stamp') halftone(cells, w)
    return summarize(cells, w, h, mode)
  }
  function summarize(cells: Cell[], w: number, h: number, mode: Mode | 'csv') {
    const counts = new Map<Material, number>()
    let roads = 0,
      prints = 0
    function add(key: Material) {
      counts.set(key, (counts.get(key) || 0) + 1)
    }
    for (const c of cells) {
      if (c.tile >= 0) {
        roads++
        add(c.tile)
      }
      if (c.stamp >= 0) {
        prints++
        add(stamps[c.stamp].type)
      }
    }
    return { w, h, mode, cells, counts, roads, prints }
  }
  // Fixed legacy CSV vocabulary. Display labels are translated independently.
  const csvStampNames: Record<StampType, string> = {
    line: '绿茵直线印花', tee: '绿茵连接印花', cross: '绿茵交叉印花', corner: '绿茵倒角印花', arc: '绿茵弧线印花',
  }
  function direction(p: { mask: number }) {
    return p ? [...'上右下左'].filter((_, j) => p.mask & (1 << j)).join('') : ''
  }
  const csvHeader = '行,列,地砖编号,地砖名称,印花,朝向（上右下左）'
  function code(id: number) {
    return id < 0 ? '' : (id >= 26 ? 'A' : '') + String.fromCharCode(65 + (id % 26))
  }
  function writeCSV(model: { w: number; cells: Cell[] }, tiles: Palette) {
    const rows = [csvHeader]
    model.cells.forEach(({ tile, stamp }, i) => {
      const p = stamps[stamp]
      rows.push(
        [
          Math.floor(i / model.w) + 1,
          (i % model.w) + 1,
          code(tile),
          tiles[tile]?.name || '草地',
          p ? csvStampNames[p.type] : '',
          direction(p),
        ].join(','),
      )
    })
    return '\ufeff' + rows.join('\r\n')
  }
  // Only accept the complete, fixed-vocabulary grid exported by PetitBeads.
  function readCSV(text: string, tiles: Palette, code: (id: number) => string) {
    const lines = text.trim().split(/\r?\n/)
    const invalid = () => {
      throw Error('请导入完整的逐格清单 CSV')
    }
    if (lines.shift() !== csvHeader || !lines.length || lines.length > 160 * 160) invalid()
    const grid = new Map<number, Cell>()
    let w = 0,
      h = 0
    for (const line of lines) {
      const fields = line.split(',')
      if (fields.length !== 6) invalid()
      const [r, c, letter, name, print, arms] = fields
      if (![r, c].every((v) => /^[1-9]\d{0,2}$/.test(v) && +v <= 160)) invalid()
      const tile = tiles.findIndex((t) => t.name === name)
      const stamp = stamps.findIndex((s) => csvStampNames[s.type] === print && direction(s) === arms)
      if ((tile < 0 && name !== '草地') || code(tile) !== letter || (stamp < 0 && (print || arms)))
        invalid()
      const key = (+r - 1) * 160 + (+c - 1)
      if (grid.has(key)) invalid()
      grid.set(key, { tile, stamp })
      w = Math.max(w, +c)
      h = Math.max(h, +r)
    }
    if (grid.size !== w * h) invalid()
    return summarize(
      Array.from({ length: w * h }, (_, i) => grid.get(Math.floor(i / w) * 160 + (i % w))!),
      w,
      h,
      'csv',
    )
  }
  return { colors, grass, ink, stamps, fit, proportionalSize, build, light, clamp, direction, code, csvHeader, readCSV, writeCSV }
})()
