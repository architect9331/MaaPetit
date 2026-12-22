const $ = (selector) => document.querySelector(selector)
const $$ = (selector) => [...document.querySelectorAll(selector)]
const icons = {
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  photo:
    'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l5-5 4 4 4-5 5 6M10 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v4q0 2 2 2h12q2 0 2-2v-4',
  download: 'M12 3v13m-5-5 5 5 5-5M4 16v3q0 2 2 2h12q2 0 2-2v-3',
  right: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  up: 'M6 15l6-6 6 6',
  close: 'M6 6l12 12M6 18 18 6',
  minus: 'M5 12h14',
  plus: 'M5 12h14M12 5v14',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5Q17 3 12 6v14',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 16v-5m0-4v.2',
  reset: 'M3 4v6h6M3.5 10A9 9 0 1 1 5 18',
  sliders: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  tile: 'M2 9l10-5 10 5-10 5zM2 9v6l10 5 10-5V9M12 14v6',
  stack: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  layers: 'M2 8l10-5 10 5-10 5zM2 13l10 5 10-5M2 17l10 5 10-5',
  print: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2M7 12h10M12 7v10',
  grid: 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 9h18M3 15h18M9 3v18m6-18v18',
  eye: 'M2 12Q12-4 22 12 12 28 2 12ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  expand: 'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5',
  shrink: 'M3 9h6V3m6 0v6h6m0 6h-6v6m-6 0v-6H3',
  fit: 'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5M8 8h8v8H8z',
  size: 'M6 3H3v3m0 12v3h3m12 0h3v-3m0-12V3h-3M7 7h10v10H7z',
  box: 'M12 2 2 7v10l10 5 10-5V7zM2 7l10 5 10-5M12 12v10M7 4.5l10 5',
  list: 'M3 5h2m4 0h12M3 12h2m4 0h12M3 19h2m4 0h12',
  cursor: 'M4 3l15 7-6 2 5 6-3 2-5-6-3 6z',
  sparkles: 'M10 4Q11 12 18 13 11 14 10 22 9 14 2 13 9 12 10 4ZM19 2v6m-3-3h6M4 3v4M2 5h4',
}
const icon = (name) =>
  '<svg class="' + name + '" viewBox="0 0 24 24" aria-hidden="true"><path d="' + icons[name] + '"/></svg>'
$$('[data-i]').forEach((el) => (el.outerHTML = icon(el.dataset.i)))
for (const name of ['width', 'height']) {
  const input = $('#' + name)
  for (const dir of ['up', 'down']) {
    const b = document.createElement('button')
    b.type = 'button'
    b.innerHTML = icon(dir)
    b.ariaLabel = (dir === 'up' ? '增加' : '减少') + (name === 'width' ? '宽度' : '高度')
    b.onclick = (e) => {
      e.preventDefault()
      if (dir === 'up') input.stepUp()
      else input.stepDown()
      dirty()
    }
    input.nextElementSibling.append(b)
  }
}
const ids = tiles.map((_, i) => i)
const { stamps, fit, build, clamp, direction } = Beads
const { canvas, code, css } = Drawing
const board = $('#board'),
  ctx = board.getContext('2d')
const form = $('#controls')
const example = new Image()
const desktop = location.hash === '#desktop' && window.parent !== window
const exampleReady = new Promise((resolve) => {
  if (window.parent === window) {
    resolve('../favicon.png')
    return
  }
  function receive(event) {
    if (event.source !== window.parent || event.data?.type !== 'tile-art:example') return
    window.removeEventListener('message', receive)
    resolve(event.data.blob instanceof Blob ? URL.createObjectURL(event.data.blob) : null)
  }
  window.addEventListener('message', receive)
}).then(async (url) => {
  if (!url) throw Error()
  try {
    example.src = url
    await example.decode()
  } finally {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url)
  }
})
const state = {
  source: null,
  ids,
  base: 26,
  model: null,
  plan: false,
  step: 'tile',
  angle: false,
  lighting: 'sun',
  prints: true,
  zoom: 1,
  pan: { x: 0, y: 0 },
  filters: new Set(),
  hover: -1,
  pinned: -1,
}
const mode = () => form.elements.mode.value
const texReady = Drawing.load()
let raster, projection, frame, timer
function toast(msg) {
  $('#toast').textContent = msg
  $('#toast').hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => ($('#toast').hidden = true), 2800)
}
function menu(button, dropdown) {
  $(button).onclick = (e) => {
    e.stopPropagation()
    const open = $(dropdown).hidden
    closeMenus()
    $(dropdown).hidden = !open
    $(button).setAttribute('aria-expanded', open)
  }
}
function closeMenus() {
  $$('.menu').forEach((m) => {
    m.hidden = true
    m.previousElementSibling.setAttribute('aria-expanded', false)
  })
}
menu('#aspect', '#ratios')
menu('#angle', '#angles')
menu('#lighting', '#lights')
$('#prints').onchange = (e) => {
  state.prints = e.target.checked
  reraster()
}
$$('[data-light]').forEach(
  (b) =>
    (b.onclick = () => {
      state.lighting = b.dataset.light
      reraster()
    }),
)
menu('#export', '#exports')
document.addEventListener('click', closeMenus)
$('#help').onclick = () => $('#guide').showModal()
$$('[data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close()))
$$('dialog').forEach(
  (d) =>
    (d.onclick = (e) => {
      const r = d.getBoundingClientRect()
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close()
    }),
)

function swatch(key) {
  let url
  if (typeof key === 'number') url = key < 0 ? '' : tiles[key].tex
  else {
    const s = canvas(32, 32),
      c = s.getContext('2d')
    c.fillStyle = '#545953'
    c.fillRect(0, 0, 32, 32)
    Drawing.stamp(
      c,
      stamps.findIndex((v) => v.name === key),
      4,
      4,
      24,
    )
    url = s.toDataURL()
  }
  return '<span class="swatch" style="background-color:#94c962;background-image:url(' + url + ')"></span>'
}
function palette() {
  const mono = mode() === 'stamp'
  $('#paletteLabel').textContent = mono ? '印花底色' : '可用地砖'
  const samples = state.ids.length === ids.length ? [1, 4, 17, 6, 8, 9] : state.ids.slice(0, 6)
  $('#samples').innerHTML = (mono ? [state.base] : samples).map(swatch).join('')
  $('#pickLabel').textContent = mono
    ? tiles[state.base]?.name || '草地（不铺）'
    : (state.ids.length === ids.length ? '全部 ' : '已选 ') + state.ids.length + ' 种'
}
let selection
$('#pick').onclick = () => {
  const mono = mode() === 'stamp'
  $('#picker h2 span').textContent = mono ? '选择印花底色' : '选择可用地砖'
  $('#all').hidden = $('#none').hidden = mono
  selection = new Set(mono ? [state.base] : state.ids)
  $('#choices').replaceChildren()
  for (const id of mono ? [-1, ...ids] : ids) {
    const b = document.createElement('button')
    b.innerHTML = swatch(id) + (tiles[id]?.name || '草地（不铺）')
    b.dataset.id = id
    b.onclick = () => {
      if (mono) selection.clear()
      if (selection.has(id)) selection.delete(id)
      else selection.add(id)
      showSelection()
    }
    $('#choices').append(b)
  }
  showSelection()
  $('#picker').showModal()
}
function showSelection() {
  $$('#choices button').forEach((b) => b.setAttribute('aria-pressed', selection.has(+b.dataset.id)))
  $('#confirm').disabled = !selection.size
  $('#confirm').textContent = mode() === 'stamp' ? '确定' : '确定（' + selection.size + '）'
}
$('#all').onclick = () => {
  selection = new Set(ids)
  showSelection()
}
$('#none').onclick = () => {
  selection.clear()
  showSelection()
}
$('#confirm').onclick = () => {
  if (mode() === 'stamp') state.base = [...selection][0]
  else state.ids = ids.filter((id) => selection.has(id))
  palette()
  dirty()
  $('#picker').close()
}
function dirty() {
  if (!state.model) return
  $('#export').disabled = true
  $('#generate').innerHTML = icon('sparkles') + '更新预览'
  $('#dimensions').textContent = state.model.w + ' × ' + state.model.h + ' 格（待更新）'
}
form.oninput = (e) => {
  if (e.target.id === 'file') return
  palette()
  dirty()
}
function applyAspect(keep) {
  const img = state.source
  if (!img || $('#aspect').disabled) return
  const other = keep === 'width' ? 'height' : 'width'
  const fixed = $('#' + keep), target = $('#' + other)
  if (!fixed.reportValidity()) return
  const value = Beads.proportionalSize(fixed.valueAsNumber, img[keep], img[other])
  if (value > +target.max) {
    const limit = Math.floor(+target.max * img[keep] / img[other])
    const suggestion = limit ? '请将' + (keep === 'width' ? '宽' : '高') + '调至 ' + limit + ' 格以内' : '请改为固定另一边'
    toast('按原图比例计算需要 ' + value + ' 格，超过 ' + target.max + ' 格上限。' + suggestion)
    return
  }
  target.value = value
  dirty()
  refreshPreview()
}
$$('[data-keep]').forEach((button) => {
  button.onclick = () => applyAspect(button.dataset.keep)
})
$('#resetSettings').onclick = () => {
  form.reset()
  state.ids = ids
  state.base = 26
  palette()
  generate()
}
function showSource(img, name) {
  const imported = img !== example && img instanceof HTMLCanvasElement
  $('.settings').hidden = imported
  $('#loaded').hidden = !imported
  const original = $('#original')
  const scale = Math.min(1, 800 / Math.max(img.width, img.height))
  original.width = Math.max(1, Math.round(img.width * scale))
  original.height = Math.max(1, Math.round(img.height * scale))
  original.style.imageRendering = imported || img === example ? 'pixelated' : 'auto'
  $('#sourceTitle').textContent = imported ? '清单缩略图' : '原始图片'
  original.getContext('2d').drawImage(img, 0, 0, original.width, original.height)
  state.source = img
  const hasImage = !imported && img !== example
  $('#aspect').disabled = !hasImage
  $('#aspect').title = hasImage ? '保留宽或高，按原图比例计算另一边' : '请先上传图片'
  closeMenus()
  $('#example').hidden = img === example
  $('#tag').hidden = img !== example
  $('#filename').textContent = name || ($('#adminHint').hidden ? '支持拖拽或粘贴图片' : '')
}
let uploadId = 0
async function upload(file) {
  if (!file) return
  const csv = /\.csv$/i.test(file.name)
  if (file.size > (csv ? 4 : 16) * 1024 * 1024) {
    toast(csv ? '逐格清单不能超过 4 MiB' : '图片不能超过 16 MiB')
    return
  }
  if (csv) {
    const id = ++uploadId
    try {
      const model = Beads.readCSV(await file.text(), tiles, code)
      await texReady
      if (id !== uploadId) return
      const thumbnail = canvas(model.w, model.h)
      const ctx = thumbnail.getContext('2d')
      model.cells.forEach(({ tile, stamp }, i) => {
        ctx.fillStyle = css(tile >= 0 ? Beads.colors[tile] : Beads.grass)
        ctx.fillRect(i % model.w, Math.floor(i / model.w), 1, 1)
        if (stamp >= 0) {
          ctx.fillStyle = '#ffffff45'
          ctx.fillRect(i % model.w, Math.floor(i / model.w), 1, 1)
        }
      })
      showSource(thumbnail, file.name)
      state.model = model
      state.plan = false
      state.prints = true
      present()
    } catch {
      toast('请导入完整的逐格清单 CSV')
    }
    return
  }
  if (!/^image\/(png|jpeg|webp|gif|bmp|avif)$/.test(file.type)) {
    toast('请使用 PNG、JPEG、WebP、GIF、BMP 或 AVIF 图片')
    return
  }
  const id = ++uploadId
  try {
    const img = new Image()
    const url = URL.createObjectURL(file)
    try {
      img.src = url
      await img.decode()
    } finally {
      URL.revokeObjectURL(url)
    }
    if (id !== uploadId) return
    showSource(img, file.name)
    if (form.reportValidity()) generate()
    else dirty()
  } catch {
    toast('图片读取失败，请更换图片重试')
  }
}
async function showExample() {
  const id = ++uploadId
  try {
    await exampleReady
    if (id !== uploadId) return
    showSource(example)
    if (form.reportValidity()) await generate()
    else dirty()
  } catch {
    if (id === uploadId) toast('示例图无法加载，可以上传自己的图片')
  }
}
$('#example').onclick = showExample
function chooseFile(kind) {
  if (desktop) window.parent.postMessage({ type: 'tile-art:pick', kind }, '*')
  else $('#file').click()
}
$('#loadCSV').onclick = () => chooseFile('csv')
$('.thumbnail').onclick = $('.upload').onclick = () => chooseFile('image')
$('#file').onchange = (e) => {
  upload(e.target.files[0])
  e.target.value = ''
}
document.addEventListener('paste', (e) => {
  if (!$('dialog[open]')) upload(e.clipboardData.files[0])
})
const dropZone = $('.source')
const canDrop = () => !$('dialog[open]')
const highlightDrop = (active) => dropZone.toggleAttribute('data-drop-active', active && canDrop())

document.addEventListener('dragover', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return
  event.preventDefault()
  const inside = canDrop() && dropZone.contains(event.target)
  event.dataTransfer.dropEffect = inside ? 'copy' : 'none'
  highlightDrop(inside)
})
document.addEventListener('dragleave', (event) => {
  if (!dropZone.contains(event.relatedTarget)) highlightDrop(false)
})
document.addEventListener('drop', (event) => {
  event.preventDefault()
  highlightDrop(false)
  if (canDrop() && dropZone.contains(event.target)) upload(event.dataTransfer.files[0])
})

// In the desktop WebView native drops arrive in the host, outside the
// sandbox. Only share the target rectangle and accept the user-dropped File.
function publishDropZone() {
  if (window.parent === window) return
  const visible = canDrop() && !$('#viewer').classList.contains('expanded')
  const rect = visible ? dropZone.getBoundingClientRect().toJSON() : null
  const drag = desktop && canDrop()
  window.parent.postMessage({
    type: 'tile-art:drop-zone', rect,
    width: drag ? $('#help').getBoundingClientRect().left : 0,
    height: drag ? $('header').offsetHeight : 0,
  }, '*')
}
const layoutObserver = new ResizeObserver(publishDropZone)
for (const node of [dropZone, $('header'), $('.spacer')]) layoutObserver.observe(node)
document.querySelectorAll('dialog').forEach((dialog) => {
  new MutationObserver(publishDropZone).observe(dialog, { attributeFilter: ['open'] })
})
window.addEventListener('scroll', () => {
  document.documentElement.toggleAttribute('data-scrolled', window.scrollY > 0)
  publishDropZone()
}, { passive: true })
window.addEventListener('resize', publishDropZone)
window.addEventListener('message', (event) => {
  if (window.parent === window || event.source !== window.parent) return
  if (event.data?.type === 'tile-art:layout') {
    const root = document.documentElement
    root.dataset.theme = event.data.dark ? 'dark' : 'light'
    for (const [key, value] of Object.entries(event.data.palette || {})) {
      root.style.setProperty('--' + key, value)
    }
    if (desktop) {
      root.dataset.desktop = ''
      root.style.setProperty('--caption-width', event.data.right + 'px')
      root.style.setProperty('--caption-height', event.data.height + 'px')
    }
    publishDropZone()
    draw()
    return
  }
  if (desktop && event.data?.type === 'tile-art:privileges' && event.data.elevated) {
    $('#adminHint').hidden = false
    $('.thumbnail').title = '点击选择图片'
    if (!state.source || state.source === example) $('#filename').textContent = ''
    return
  }
  if (event.data?.type === 'tile-art:save-error') return toast('保存失败，请检查文件扩展名或保存位置')
  if (event.data?.type === 'tile-art:saved') return toast(event.data.saved ? '已保存图纸' : '已取消保存')
  if (!canDrop()) return
  switch (event.data?.type) {
    case 'tile-art:drop-active':
      highlightDrop(event.data.active === true)
      break
    case 'tile-art:drop-file':
      highlightDrop(false)
      if (event.data.file instanceof File) upload(event.data.file)
      break
    case 'tile-art:drop-error':
      highlightDrop(false)
      toast('无法导入，请检查文件权限、格式和大小（图片 ≤ 16 MiB，CSV ≤ 4 MiB）')
      break
  }
})
publishDropZone()
async function generate() {
  await texReady
  if (!state.source || !$('#loaded').hidden) return
  if (!form.reportValidity()) return
  const w = +$('#width').value,
    h = +$('#height').value,
    img = state.source
  const bounds = fit(img.width, img.height, w, h)
  const c = canvas(bounds.cols * 3, bounds.rows * 3)
  const context = c.getContext('2d')
  context.imageSmoothingEnabled = img !== example
  context.imageSmoothingQuality = 'high'
  context.drawImage(img, 0, 0, c.width, c.height)
  const raw = context.getImageData(0, 0, c.width, c.height).data
  state.model = build(raw, bounds, { w, h, mode: mode(), base: state.base, ids: state.ids })
  state.prints = true
  present()
}
function present() {
  const { w, h } = state.model
  state.hover = state.pinned = -1
  state.filters.clear()
  $('#export').disabled = false
  $('#generate').innerHTML = icon('sparkles') + '生成预览'
  $('#dimensions').textContent = w + ' × ' + h + ' 格'
  $('#total').textContent = '地砖 ' + state.model.roads + ' 格  ·  印花 ' + state.model.prints + ' 枚'
  if (!state.model.counts.size) toast('当前图纸为空，请检查图片透明度或更换底色')
  state.step = state.model.roads ? 'tile' : 'stamp'
  materials()
  updateView()
}
async function refreshPreview() {
  try {
    await generate()
    if (window.innerWidth <= 860 && state.model && !$('#export').disabled) {
      $('#viewer').scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  } catch {
    toast('无法生成预览，请检查图片和画布设置后重试')
  }
}

// The host iframe blocks native form submissions. Dispatch the local
// preview action explicitly, including Enter from either size input.
$('#generate').onclick = refreshPreview
form.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing || !['width', 'height'].includes(event.target.id)) return
  event.preventDefault()
  refreshPreview()
})
const sorted = (m) =>
  [...m.counts].sort(
    ([a, x], [b, y]) => Number(typeof a === 'string') - Number(typeof b === 'string') || y - x,
  )
const materialButtons = new Map()
function materials() {
  const entries = sorted(state.model)
  materialButtons.clear()
  $('#list').replaceChildren()
  for (const [key, count] of entries) {
    const b = document.createElement('button')
    const road = typeof key === 'number'
    const name = road ? tiles[key].name : key
    b.innerHTML = swatch(key) + (road ? '<b>' + code(key) + '</b>' : '') + name + '<em>× ' + count + '</em>'
    materialButtons.set(key, b)
    b.onclick = () => {
      if (!state.filters.delete(key)) {
        state.filters.add(key)
        if (!road) state.prints = true
      }
      syncMaterials()
      reraster()
    }
    $('#list').append(b)
  }
  syncMaterials()
}
function syncMaterials() {
  const selected = state.filters
  const names = []
  let tile = false, stamp = false
  for (const [key, button] of materialButtons) {
    const active = selected.has(key)
    button.setAttribute('aria-pressed', active)
    if (!active) continue
    if (typeof key === 'number') tile = true
    else stamp = true
    names.push(tiles[key]?.name || key)
  }
  // A mixed selection needs both symbols at once, just like the combined PNG.
  $('#combined').hidden = !(tile && stamp)
  if (tile && stamp) state.step = 'all'
  else if (tile || stamp) state.step = tile ? 'tile' : 'stamp'
  else if (state.step === 'all') state.step = 'tile'

  const count = selected.size
  $('#summary').textContent = count
    ? '已选 ' + count + ' / ' + materialButtons.size + ' 种'
    : '共 ' + materialButtons.size + ' 种材料'
  $('#clearMaterials').hidden = $('#unfilter').hidden = !count
  $('#unfilter span').textContent = count === 1 ? names[0] : '已选 ' + count + ' 种材料'
  $('#unfilter').title = names.join('、') + '（点击清空高亮）'
}
function clearMaterials() {
  if (!state.model) return
  state.filters.clear()
  syncMaterials()
  reraster()
}
$('#unfilter').onclick = $('#clearMaterials').onclick = clearMaterials
function showCell() {
  const i = state.pinned >= 0 ? state.pinned : state.hover
  const m = state.model
  const location = $('#location')
  if (i < 0) {
    location.innerHTML =
      icon('cursor') +
      (state.plan
        ? state.step === 'tile'
          ? '从左上角开始，按字母铺地砖'
          : state.step === 'stamp'
            ? '对照线条形状和朝向添加印花'
            : '字母表示地砖，线条表示印花'
        : '点击格子查看详情')
    return
  }
  const { tile, stamp } = m.cells[i]
  const label = tile < 0 ? '草地' : code(tile) + ' ' + tiles[tile].name
  const overlay =
    stamp < 0
      ? ''
      : ' + ' + stamps[stamp].name + ' ' + stamps[stamp].symbol + ' ' + direction(stamps[stamp])
  location.textContent =
    '第 ' + (Math.floor(i / m.w) + 1) + ' 行 ' + ((i % m.w) + 1) + ' 列  ·  ' + label + overlay
}
function reraster() {
  if (!state.model) return
  $$('[data-step]').forEach((b) => {
    b.setAttribute('aria-pressed', b.dataset.step === state.step)
    b.disabled =
      (b.dataset.step === 'tile' && !state.model.roads) ||
      (b.dataset.step === 'stamp' && !state.model.prints)
  })
  $('#lighting').parentNode.hidden = state.plan
  $$('[data-light]').forEach((b) => {
    const chosen = b.dataset.light === state.lighting
    b.setAttribute('aria-pressed', chosen)
    if (chosen) $('#lighting span').textContent = b.textContent
  })
  $('#prints').checked = state.prints
  $('#prints').disabled = !state.model.prints
  raster = Drawing.raster(state.model, state.plan, state.filters, state.step, state)
  draw()
}
function updateView() {
  if (!state.model) return
  $$('[data-view]').forEach((b) =>
    b.setAttribute('aria-pressed', state.plan === (b.dataset.view === 'plan')),
  )
  $('#grid').parentNode.hidden = $('#angle').parentNode.hidden = state.plan
  $('#prints').parentNode.hidden = state.plan
  $('#steps').hidden = !state.plan
  $('#angle span').textContent = state.angle && !state.plan ? '透视图' : '俯视图'
  $$('[data-angle]').forEach((b) =>
    b.setAttribute('aria-pressed', state.angle === (b.dataset.angle === 'perspective')),
  )
  resetZoom()
  reraster()
}
$$('[data-view]').forEach(
  (b) =>
    (b.onclick = () => {
      state.plan = b.dataset.view === 'plan'
      updateView()
    }),
)
$$('[data-step]').forEach(
  (b) =>
    (b.onclick = () => {
      state.step = b.dataset.step
      reraster()
    }),
)
$$('[data-angle]').forEach(
  (b) =>
    (b.onclick = () => {
      state.angle = b.dataset.angle === 'perspective'
      updateView()
    }),
)
$('#grid').onchange = draw
function draw() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => {
    if (!state.model) return
    const w = board.clientWidth,
      h = board.clientHeight,
      dpr = window.devicePixelRatio || 1
    if (!w || !h) return
    if (board.width !== Math.round(w * dpr) || board.height !== Math.round(h * dpr)) {
      board.width = Math.round(w * dpr)
      board.height = Math.round(h * dpr)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const { model, plan, zoom, pan, pinned, hover } = state
    const angled = state.angle && !plan
    projection = Drawing.project(model, w, h, angled, zoom, pan)
    const limitX = model.w * projection.step * 0.5,
      limitY = model.h * projection.step * (angled ? Drawing.pitch / 2 : 0.5)
    pan.x = clamp(pan.x, -limitX, limitX)
    pan.y = clamp(pan.y, -limitY, limitY)
    projection = Drawing.project(model, w, h, angled, zoom, pan)
    Drawing.draw(ctx, model, raster, projection, {
      grid: plan || $('#grid').checked,
      plan,
      active: pinned >= 0 ? pinned : hover,
      dark: document.documentElement.dataset.theme === 'dark',
    })
    $('#percent').textContent = Math.round(zoom * 100) + '%'
    $('#minus').disabled = zoom <= 0.5
    $('#plus').disabled = zoom >= 16
    showCell()
  })
}
new ResizeObserver(draw).observe(board)
function resetZoom() {
  state.pan = { x: 0, y: 0 }
  state.zoom = 1
  draw()
}
function setZoom(value, x, y) {
  const next = clamp(value, 0.5, 16)
  const delta = 1 - next / state.zoom
  const cx = board.clientWidth / 2,
    cy = board.clientHeight / 2 - (board.clientWidth < 500 ? 15.5 : 18)
  state.pan.x += delta * ((x ?? cx) - cx - state.pan.x)
  state.pan.y += delta * ((y ?? cy) - cy - state.pan.y)
  state.zoom = next
  draw()
}
$('#minus').onclick = () => setZoom(state.zoom / 1.25)
$('#plus').onclick = () => setZoom(state.zoom * 1.25)
$('#fit').onclick = $('#percent').onclick = resetZoom
board.onwheel = (e) => {
  e.preventDefault()
  setZoom(state.zoom * Math.exp(-0.0018 * e.deltaY), e.offsetX, e.offsetY)
}
$('#expand').onclick = () => {
  const full = $('#viewer').classList.toggle('expanded')
  publishDropZone()
  $('#expand').innerHTML = icon(full ? 'shrink' : 'expand')
  $('#expand').ariaLabel = $('#expand').title = full ? '退出展开' : '展开画布'
  resetZoom()
}
function at(e) {
  if (!projection) return -1
  const [x, y] = projection.inverse(e.offsetX, e.offsetY)
  const { w, h } = state.model
  return x < 0 || y < 0 || x >= w || y >= h ? -1 : Math.floor(y) * w + Math.floor(x)
}
let drag = null
board.onpointerdown = (e) => {
  if (!e.isPrimary || e.button !== 0) return
  board.setPointerCapture(e.pointerId)
  drag = { x: e.clientX, y: e.clientY, pan: { ...state.pan }, moved: false }
}
board.onpointermove = (e) => {
  if (!e.isPrimary) return
  if (drag) {
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y
    if (Math.hypot(dx, dy) > 4) drag.moved = true
    if (drag.moved) {
      state.pan = { x: drag.pan.x + dx, y: drag.pan.y + dy }
      state.hover = -1
      board.style.cursor = 'grabbing'
      draw()
    }
  } else {
    const i = at(e)
    if (state.hover !== i) {
      state.hover = i
      draw()
    }
  }
}
board.onpointerup = (e) => {
  if (!e.isPrimary || !drag) return
  if (!drag.moved) {
    const i = at(e)
    state.pinned = i === state.pinned ? -1 : i
    state.hover = -1
  }
  board.onpointercancel()
}
board.onpointercancel = () => {
  drag = null
  board.style.cursor = ''
  draw()
}
board.onpointerleave = () => {
  state.hover = -1
  draw()
}
board.onkeydown = (e) => {
  if (!state.model) return
  const { w, h } = state.model
  const i = Math.max(0, state.pinned)
  const next = {
    ArrowRight: Math.min(w - 1, (i % w) + 1) - (i % w),
    ArrowLeft: i % w === 0 ? 0 : -1,
    ArrowUp: -w,
    ArrowDown: w,
  }[e.key]
  if (next === undefined) return
  e.preventDefault()
  state.pinned = state.pinned < 0 ? 0 : clamp(i + next, 0, w * h - 1)
  draw()
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('dialog[open]')) return
  if ($('.menu:not([hidden])')) closeMenus()
  else if ($('#viewer').classList.contains('expanded')) $('#expand').click()
  else {
    state.pinned = -1
    clearMaterials()
  }
})

function download(blob, name, model) {
  if (!blob) {
    toast('图片生成失败，请尝试缩小画布')
    return
  }
  const filename = '地砖设计图-' + model.w + 'x' + model.h + '-' + name
  if (desktop) {
    window.parent.postMessage({ type: 'tile-art:save', name: filename, blob }, '*')
    return
  }
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
function exportCSV(model) {
  download(new Blob([Beads.writeCSV(model, tiles)], { type: 'text/csv;charset=utf-8' }), '清单.csv', model)
}
function exportPNG(model, plan) {
  const data = Drawing.raster(model, plan, null, 'all', state)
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
      Drawing.draw(preview.getContext('2d'), model, data, projection, { exporting: true })
    }
    return preview.toBlob((blob) => download(blob, '预览.png', model))
  }
  const entries = sorted(model)
  const width = Math.max(700, data.width + 88)
  const columns = Math.floor((width - 60) / 260)
  const height = data.height + 150 + Math.ceil(entries.length / columns) * 44
  const out = canvas(width, height),
    c = out.getContext('2d')
  c.fillStyle = 'white'
  c.fillRect(0, 0, width, height)
  const proj = Drawing.project(model, width, data.height + 64, false, 1, { x: 0, y: 0 }, 'print')
  Drawing.draw(c, model, data, proj, { plan: true, grid: true, exporting: true })
  c.fillStyle = '#294b3e'
  c.font = 'bold 19px Microsoft YaHei'
  c.fillText(
    '地砖设计图    ' + model.w + ' × ' + model.h + ' 格    先铺字母对应的地砖，再按线条方向放印花',
    30,
    data.height + 93,
  )
  c.font = '16px Microsoft YaHei'
  entries.forEach(([key, count], i) => {
    const x = 30 + (i % columns) * 260,
      y = data.height + 114 + Math.floor(i / columns) * 44
    const road = typeof key === 'number'
    c.fillStyle = road ? css(Beads.colors[key]) : '#534949'
    c.fillRect(x, y, 30, 30)
    if (!road)
      Drawing.stamp(
        c,
        stamps.findIndex((v) => v.name === key),
        x + 4,
        y + 4,
        22,
      )
    c.fillStyle = '#243e35'
    c.fillText((road ? code(key) + '  ' + tiles[key].name : key) + ' × ' + count, x + 40, y + 21)
  })
  out.toBlob((blob) => download(blob, '施工图.png', model))
}
$$('[data-file]').forEach(
  (b) =>
    (b.onclick = () => {
      const model = state.model
      if (!model || $('#export').disabled) return
      if (b.dataset.file === 'csv') exportCSV(model)
      else exportPNG(model, b.dataset.file === 'plan')
    }),
)
palette()
showExample()
