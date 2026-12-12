// Orthographic atlas. The only map layer is bundled Natural Earth 1:110m land.
// Positions on the unit sphere are independent of the current viewing angle.
const rad = Math.PI / 180,
  tau = 2 * Math.PI
const { sin, cos, atan2, asin, sqrt, hypot, abs, min, max, round } = Math
const clamp = (n, lo, hi) => min(hi, max(lo, n))
const wrap = (a) => a - tau * Math.floor((a + Math.PI) / tau)
const polar = (x) => clamp(x, -Math.PI / 2, Math.PI / 2)
const midnight = '#090f19'
const mint = '#83ffe0'
const gold = '#ffd08c'
const sphere = (lon, lat) => [cos(lon) * cos(lat), sin(lon) * cos(lat), sin(lat)]
const labelCoord = (n, a, b) => abs(n).toFixed(2) + '°' + (n < 0 ? a : b)
const projectAt = (lon, lat) => {
  const c = cos(lon),
    s = sin(lon),
    t = sin(lat),
    u = cos(lat)
  return ([x, y, z]) => {
    const f = c * x + s * y
    return [c * y - s * x, t * f - u * z, u * f + t * z]
  }
}

function geography(collection) {
  return collection.features.flatMap(({ geometry }) =>
    geometry.coordinates.map((ring, i) => ({
      hole: i > 0,
      points: ring.slice(0, -1).map(([lon, lat]) => sphere(lon * rad, lat * rad)),
    })),
  )
}

// Keep only visible coastline. Pair exits with the adjacent entries along the
// limb in ring order, so no stray closing lines cut across the Pacific.
function continents(rings, project, x, y, r) {
  const land = new Path2D(),
    coast = new Path2D()
  for (const { points, hole } of rings) {
    const p = points.map(project)
    const hidden = p.findIndex((a) => a[2] < 0)
    if (hidden === -1) {
      for (const path of [land, coast]) {
        path.moveTo(x + r * p[0][0], y + r * p[0][1])
        for (const [u, v] of p) path.lineTo(x + r * u, y + r * v)
        path.closePath()
      }
      continue
    }
    const edges = []
    let a = p[hidden],
      fragment
    for (let j = 1; j <= p.length; j++) {
      const b = p[(hidden + j) % p.length]
      if (a[2] < 0 !== b[2] < 0) {
        const q = a[2] / (a[2] - b[2])
        const angle = atan2(a[1] + q * (b[1] - a[1]), a[0] + q * (b[0] - a[0]))
        const boundary = [x + r * cos(angle), y + r * sin(angle)]
        if (b[2] >= 0) {
          fragment = { start: angle, line: [boundary] }
          edges.push(fragment)
          coast.moveTo(...boundary)
        } else {
          fragment.end = angle
          fragment.line.push(boundary)
          coast.lineTo(...boundary)
        }
      }
      if (b[2] >= 0) {
        const point = [x + r * b[0], y + r * b[1]]
        fragment.line.push(point)
        coast.lineTo(...point)
      }
      a = b
    }
    for (const start of edges) {
      if (start.seen) continue
      land.moveTo(...start.line[0])
      let current = start
      while (!current.seen) {
        current.seen = true
        for (const point of current.line) land.lineTo(...point)
        const delta = (e) => ((hole ? -1 : 1) * (e.start - current.end) + tau) % tau
        const next = edges.reduce((best, e) => (delta(e) < delta(best) ? e : best))
        land.arc(x, y, r, current.end, next.start, hole)
        current = next
      }
      land.closePath()
    }
  }
  return { land, coast }
}

function circle(ctx, x, y, r, fill, edge, weight = 1) {
  ctx.beginPath()
  ctx.arc(x, y, r, 0, tau)
  if (fill) {
    ctx.fillStyle = fill
    ctx.fill()
  }
  if (edge) {
    ctx.lineWidth = weight
    ctx.strokeStyle = edge
    ctx.stroke()
  }
}

function gradient(ctx, x, y, r, stops) {
  const paint = ctx.createRadialGradient(x, y, 0, x, y, r)
  for (const [n, color] of stops) paint.addColorStop(n, color)
  return paint
}

// Constant angular steps, with longitude density corrected for latitude.
// Cull to the visible cap before sampling so the work stays bounded at high zoom.
function parallels(view, x, y, r, spacing, draw) {
  const extent = asin(min(1, hypot(x, y) / r))
  const start = Math.ceil(polar(view.lat - extent) / spacing)
  const end = Math.floor(polar(view.lat + extent) / spacing)
  for (let i = start; i <= end; i++) {
    const lat = i * spacing
    const c = cos(lat),
      s = sin(lat)
    let arc = Math.PI
    if (abs(view.lat) + extent < Math.PI / 2) arc = asin(min(1, sin(extent) / cos(view.lat)))
    draw(c, s, i, arc)
  }
}

function stipple(ctx, view, x, y, r) {
  const u = cos(view.lat),
    t = sin(view.lat)
  const spacing = (rad * 0.66) / 2 ** Math.floor(Math.log2(view.zoom))
  const size = clamp(spacing * r * 0.36, 0.94, 1.52)
  ctx.fillStyle = '#a7ffeb83'
  parallels(view, x, y, r, spacing, (c, s, i, arc) => {
    const step = tau / max(1, round((tau * c) / spacing))
    const start = Math.ceil((view.lon - arc) / step)
    const end = Math.floor((view.lon + arc) / step)
    const shift = (i & 1) * 0.5 * step - view.lon
    for (let j = start; j <= end; j++) {
      const a = j * step + shift,
        d = c * cos(a)
      const depth = u * d + t * s
      if (depth < 0.045) continue
      const px = x + r * c * sin(a),
        py = y + r * (t * d - u * s)
      if (px < 0 || py < 0 || px > 2 * x || py > 2 * y) continue
      const w = size * min(1, depth * 2.8)
      ctx.fillRect(px - w / 2, py - w / 2, w, w)
    }
  })
}

function grid(ctx, view, x, y, r) {
  const u = cos(view.lat),
    t = sin(view.lat)
  const delta = (15 * rad) / 2 ** Math.floor(Math.log2(view.zoom))
  const extent = asin(min(1, hypot(x, y) / r))
  const arc = abs(view.lat) + extent >= Math.PI / 2 ? Math.PI : asin(min(1, sin(extent) / u))
  const bottom = polar(view.lat - extent),
    top = polar(view.lat + extent)
  ctx.beginPath()
  const meridian = min(15 * rad, delta * 2 ** Math.floor(-Math.log2(max(0.00001, u, sin(extent)))))
  for (let j = Math.ceil((view.lon - arc) / meridian); j * meridian <= view.lon + arc; j++) {
    const a = j * meridian - view.lon,
      q = cos(a),
      p = sin(a)
    const n = Math.ceil(((top - bottom) * r) / 5)
    let pen = false
    for (let k = 0; k <= n; k++) {
      const lat = bottom + ((top - bottom) * k) / n,
        c = cos(lat),
        s = sin(lat)
      if (u * q * c + t * s < 0) {
        pen = false
        continue
      }
      const px = x + r * p * c,
        py = y + r * (t * q * c - u * s)
      if (pen) ctx.lineTo(px, py)
      else ctx.moveTo(px, py)
      pen = true
    }
  }
  parallels(view, x, y, r, delta, (c, s) => {
    let pen = false
    const n = max(1, Math.ceil((2 * arc * c * r) / 5))
    for (let k = 0; k <= n; k++) {
      const a = arc * ((2 * k) / n - 1),
        d = c * cos(a)
      if (u * d + t * s < 0) {
        pen = false
        continue
      }
      const px = x + r * c * sin(a),
        py = y + r * (t * d - u * s)
      if (pen) ctx.lineTo(px, py)
      else ctx.moveTo(px, py)
      pen = true
    }
  })
  ctx.lineWidth = 0.65
  ctx.strokeStyle = '#85d8df45'
  ctx.stroke()
}

// A quiet instrument scale around the limb. The dots outside it are decorative.
function surround(ctx, x, y, r) {
  if (r > hypot(x, y)) return
  let seed = 2931
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let i = 0; i < (x * y) / 180; i++) {
    const px = random() * 2 * x,
      py = random() * 2 * y,
      a = random()
    if (hypot(px - x, py - y) < r) continue
    ctx.fillStyle = a > 0.94 ? '#c4e0ef66' : '#92bfe32c'
    ctx.fillRect(px, py, a + 0.22, a + 0.22)
  }
  ctx.fillStyle = gradient(ctx, x, y, r * 1.41, [
    [0, '#112536'],
    [0.696, '#337f9395'],
    [0.72, '#23637f58'],
    [0.76, '#1a526f32'],
    [0.87, '#18406417'],
    [1, '#17426900'],
  ])
  ctx.fillRect(0, 0, x * 2, y * 2)
  circle(ctx, x, y, r + 8, null, '#7bcadd45', 0.6)
  for (let i = 0; i < 180; i++) {
    const c = cos((i * tau) / 180),
      s = sin((i * tau) / 180)
    const big = i % 15 === 0
    const d = r + (big ? 18 : i % 5 === 0 ? 13 : 10.5)
    ctx.strokeStyle = big ? '#9ddbdab0' : '#7dcbd754'
    ctx.lineWidth = big ? 1 : 0.7
    ctx.beginPath()
    ctx.moveTo(x + c * (r + 8), y + s * (r + 8))
    ctx.lineTo(x + c * d, y + s * d)
    ctx.stroke()
  }
}

function drawEarth(ctx, view, x, y, r, rings, project) {
  ctx.fillStyle = midnight
  ctx.fillRect(0, 0, x * 2, y * 2)
  surround(ctx, x, y, r)
  ctx.save()
  if (r < hypot(x, y) + 2) {
    circle(ctx, x, y, r)
    ctx.clip()
  }
  const wash = (paint) => {
    ctx.fillStyle = paint
    ctx.fillRect(0, 0, 2 * x, 2 * y)
  }
  wash(
    gradient(ctx, x - 0.56 * r, y - 0.72 * r, 1.65 * r, [
      [0, '#205874'],
      [0.38, '#113951'],
      [0.65, '#102c43'],
      [1, '#0a1b32'],
    ]),
  )
  // This world-scale layer has no local detail. Ease into a graticule-only
  // view at high magnification rather than imply street-level coast accuracy.
  const alpha = clamp(3 - Math.log2(view.zoom) * 0.5, 0, 1)
  ctx.save()
  ctx.globalAlpha = alpha
  if (alpha) landLayer(ctx, view, rings, project, x, y, r)
  ctx.restore()
  grid(ctx, view, x, y, r)
  wash(
    gradient(ctx, x - 0.51 * r, y - 0.57 * r, 1.71 * r, [
      [0, '#89e9dd0e'],
      [0.45, '#09183500'],
      [0.8, '#020b2549'],
      [1, '#01081bbd'],
    ]),
  )
  wash(
    gradient(ctx, x, y, r, [
      [0, '#050c1e00'],
      [0.72, '#050f2000'],
      [0.92, '#06142844'],
      [0.986, '#13648040'],
      [1, '#4ec4cf70'],
    ]),
  )
  ctx.restore()
  if (r < hypot(x, y) + 2) {
    const rim = ctx.createLinearGradient(x - 0.5 * r, y - 0.85 * r, x + 0.5 * r, y + 0.85 * r)
    rim.addColorStop(0, '#c9fffd')
    rim.addColorStop(0.45, '#80cedcb0')
    rim.addColorStop(1, '#418caa52')
    circle(ctx, x, y, r - 0.4, null, rim, 1.3)
  }
}

function landLayer(ctx, view, rings, project, x, y, r) {
  const { land, coast } = continents(rings, project, x, y, r)
  ctx.fillStyle = gradient(ctx, x - r * 0.55, y - r * 0.7, r * 1.72, [
    [0, '#539b95'],
    [0.36, '#306e72'],
    [0.67, '#1b4c5a'],
    [1, '#132f41'],
  ])
  ctx.fill(land)
  ctx.save()
  ctx.clip(land)
  stipple(ctx, view, x, y, r)
  ctx.restore()
  ctx.lineJoin = 'round'
  ctx.strokeStyle = '#75ffd81b'
  ctx.lineWidth = 4.5
  ctx.stroke(coast)
  ctx.strokeStyle = '#9ffbe2c9'
  ctx.lineWidth = 0.87
  ctx.stroke(coast)
}

// Scale at the center of the orthographic projection, where a radian on
// the Earth projects to r CSS pixels to first order.
function distanceScale(ctx, r, width, height) {
  if (height < 180 || width < 220) return
  const length = ((width < 520 ? 74 : 106) * 6371) / r
  const base = 10 ** Math.floor(Math.log10(length))
  const km = [5, 2, 1].find((n) => n * base <= length) * base
  const x = width < 520 ? 16 : 24,
    y = height - x
  const end = x + (km * r) / 6371
  ctx.save()
  ctx.shadowBlur = 4
  ctx.shadowColor = '#000'
  ctx.font = '10px ui-monospace, Menlo, monospace'
  ctx.fillStyle = ctx.strokeStyle = '#c4dfec'
  ctx.fillText((km >= 1 ? km + ' km' : round(km * 1000) + ' m') + ' · center', x, y - 9)
  ctx.beginPath()
  ctx.moveTo(x, y - 4)
  ctx.lineTo(x, y)
  ctx.lineTo(end, y)
  ctx.lineTo(end, y - 4)
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.restore()
}

function marker(ctx, p, active, compact) {
  const { x, y } = p
  const size = active ? 5 : min(5, 3.2 + Math.log2(max(1, p.count || 1)) * 0.38)
  const color = active ? gold : mint
  circle(
    ctx,
    x,
    y,
    active ? 33 : 16,
    gradient(ctx, x, y, active ? 33 : 16, [
      [0, color + 'aa'],
      [0.35, color + '40'],
      [1, color + '00'],
    ]),
  )
  if (active) {
    circle(ctx, x, y, compact ? 16 : 20, '#ffae521d', '#ffd39967', 0.85)
    circle(ctx, x, y, 10, null, '#ffda9ae0', 1.1)
  }
  circle(ctx, x, y, size + 0.9, '#092330')
  circle(ctx, x, y, size, color, active ? '#fff7c8' : '#d8fff7', 1)
}

function caption(ctx, p, width, height, pins) {
  if (width < 195 || height < 125) return
  const compact = width < 520
  const coords = labelCoord(p.lat, 'S', 'N') + '  ' + labelCoord(p.lon, 'W', 'E')
  const small = (compact ? 10 : 11) + 'px ui-monospace, Menlo, monospace'
  const large = (compact ? 16 : 19) + 'px Georgia, serif'
  ctx.font = small
  const minWidth = ctx.measureText(coords).width
  ctx.font = large
  const maxWidth = max(minWidth, min(210, width * 0.37))
  let title = Array.from(String(p.title || '').slice(0, 120))
  while (title.length > 1 && ctx.measureText(title.join('')).width > maxWidth) title.splice(-2, 2, '…')
  title = title.join('')
  const w = Math.ceil(max(minWidth, ctx.measureText(title).width)) + 24,
    h = compact ? 53 : 60
  const margin = compact ? 9 : 16,
    run = compact ? 26 : 47,
    rise = compact ? 38 : 61
  const options = []
  for (const side of [1, -1])
    for (const up of [-1, 1]) {
      const x = clamp(p.x + side * run - (side > 0 ? 0 : w), margin, width - w - margin)
      const y = clamp(p.y + up * rise - h / 2, margin, height - h - margin)
      const penalty = pins.reduce(
        (score, pin) =>
          score +
          (pin.x > x - 14 && pin.x < x + w + 14 && pin.y > y - 14 && pin.y < y + h + 14
            ? pin === p
              ? 100
              : 10
            : 0),
        0,
      )
      options.push({
        x,
        y,
        side,
        penalty:
          penalty +
          abs((side > 0 ? x : x + w) - p.x - side * run) / run +
          abs(y + h / 2 - p.y - up * rise) / rise,
      })
    }
  const { x, y, side } = options.sort((a, b) => round(100 * a.penalty) - round(100 * b.penalty))[0]
  const tip = side > 0 ? x : x + w
  const mid = tip - side * (compact ? 8 : 14)
  const a = atan2(y + h / 2 - p.y, mid - p.x)
  ctx.strokeStyle = '#ffda9ad9'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(p.x + 11 * cos(a), p.y + 11 * sin(a))
  ctx.lineTo(mid, y + h / 2)
  ctx.lineTo(tip, y + h / 2)
  ctx.stroke()
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, 6)
  ctx.fillStyle = '#0a1829f5'
  ctx.fill()
  ctx.strokeStyle = '#f1ca8e5c'
  ctx.stroke()
  ctx.fillStyle = '#fff0ce'
  ctx.fillText(title, x + 12, y + (compact ? 22 : 25))
  ctx.font = small
  ctx.fillStyle = '#b7d2d7'
  ctx.fillText(coords, x + 12, y + h - 12)
}

export function createGlobe(element, onSelect) {
  const canvas = element instanceof HTMLCanvasElement ? element : document.createElement('canvas')
  if (canvas !== element) element.appendChild(canvas)
  canvas.style.cssText += ';display:block;width:100%;height:100%;touch-action:none;cursor:grab'
  canvas.tabIndex = 0
  canvas.setAttribute('role', 'img')
  const ctx = canvas.getContext('2d', { alpha: false })
  const controller = new AbortController()
  const { signal } = controller
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const pointers = new Map()
  const origin = { lon: 124 * rad, lat: 27 * rad, zoom: 1 }
  let view = origin,
    flight,
    frame,
    drag,
    active
  let width = 0,
    height = 0,
    base = 1,
    scale = 1
  let places = [],
    pins = [],
    rings = []
  const at = (point, zoom = 1) =>
    point
      ? {
          lon: wrap((point.lon - 15 / zoom) * rad),
          lat: polar((point.lat - 8 / zoom) * rad),
          zoom,
        }
      : origin

  function schedule() {
    if (!frame && !signal.aborted) frame = requestAnimationFrame(render)
  }
  function resize() {
    width = canvas.clientWidth
    height = canvas.clientHeight
    if (!width || !height) return
    base = max(1, min(width, height) * 0.5 - (width < 520 ? 18 : 25))
    scale = min(window.devicePixelRatio || 1, 2.5)
    canvas.width = round(scale * width)
    canvas.height = round(scale * height)
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    schedule()
  }
  function render(time) {
    frame = 0
    if (flight) {
      const { from, to, start, duration } = flight
      const q = clamp((time - start) / duration, 0, 1)
      const k = q * q * (3 - 2 * q)
      const dlon = wrap(to.lon - from.lon),
        dlat = to.lat - from.lat
      const zoom = from.zoom * (to.zoom / from.zoom) ** k
      // Keep the target stable across a large zoom, and pull back during a
      // long flight so that moving between distant pins remains legible.
      const blend =
        abs(to.zoom - from.zoom) < 0.001 ? k : (1 / from.zoom - 1 / zoom) / (1 / from.zoom - 1 / to.zoom)
      const travel = max(0, hypot(dlat, dlon * cos(from.lat)) * min(from.zoom, to.zoom) - 1)
      view = {
        lon: wrap(from.lon + dlon * blend),
        lat: from.lat + dlat * blend,
        zoom: max(1, zoom / (1 + travel * sin(Math.PI * k) ** 2)),
      }
      if (q < 1) schedule()
      else flight = null
    }
    if (!width || !height) return
    const x = width / 2,
      y = height / 2,
      r = base * view.zoom
    const project = projectAt(view.lon, view.lat)
    drawEarth(ctx, view, x, y, r, rings, project)
    if (view.zoom > 1.1) distanceScale(ctx, r, width, height)
    pins = []
    let selected
    for (const point of places) {
      const [u, v, z] = project(point.xyz)
      if (z < 0 || abs(u * r) > x || abs(v * r) > y) continue
      const pin = { ...point, x: x + r * u, y: y + r * v }
      pins.push(pin)
      if (point === active) selected = pin
      else marker(ctx, pin, false, width < 520)
    }
    if (selected) {
      marker(ctx, selected, true, width < 520)
      caption(ctx, selected, width, height, pins)
    }
  }

  function go(to, duration = 760) {
    flight = null
    if (reduced.matches || !duration) view = to
    else flight = { from: view, to, start: performance.now(), duration }
    schedule()
  }
  function update(next, selectedId) {
    const previous = active
    places = next
      .filter(
        (p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && abs(p.lat) <= 90 && abs(p.lon) <= 180,
      )
      .map((p) => ({ ...p, xyz: sphere(p.lon * rad, p.lat * rad) }))
    active = places.find((p) => p.id === selectedId)
    canvas.setAttribute(
      'aria-label',
      'Globe' +
        (active ? ', ' + active.title : '') +
        '. Drag or use arrow keys to rotate. Use plus and minus to zoom. Home to reset.',
    )
    if (
      active &&
      (!previous || previous.id !== active.id || previous.lat !== active.lat || previous.lon !== active.lon)
    ) {
      go(at(active, view.zoom), previous ? 820 : 0)
    } else schedule()
  }
  function home() {
    go(at(active))
  }

  function zoom(factor) {
    if (!Number.isFinite(factor) || factor <= 0) return
    const current = flight?.to || view
    const next = clamp(current.zoom * factor, 1, 16384)
    const [u, v, z] = active ? projectAt(current.lon, current.lat)(active.xyz) : [0, 0, -1]
    const visible =
      z >= 0 && abs(u * base * current.zoom) < width / 2 && abs(v * base * current.zoom) < height / 2
    go(visible ? at(active, next) : { ...current, zoom: next }, 290)
  }

  function move(dx, dy) {
    flight = null
    const r = base * view.zoom
    view = {
      ...view,
      lon: wrap(view.lon - dx / (r * max(0.08, cos(view.lat)))),
      lat: polar(view.lat + dy / r),
    }
    schedule()
  }

  // Pinch and scroll zoom toward the geographic position under the pointer.
  function magnify(factor, px, py) {
    flight = null
    const zoom = clamp(view.zoom * factor, 1, 16384)
    const x = (px - width / 2) / (base * view.zoom),
      y = (height / 2 - py) / (base * view.zoom)
    const z = sqrt(max(0, 1 - x * x - y * y))
    const k = x * x + y * y > 1 ? 0 : clamp(1 - view.zoom / zoom, -1, 1)
    const latitude = asin(clamp(z * sin(view.lat) + y * cos(view.lat), -1, 1))
    view = {
      lon: wrap(view.lon + k * atan2(x, z * cos(view.lat) - y * sin(view.lat))),
      lat: polar(view.lat + k * (latitude - view.lat)),
      zoom,
    }
    schedule()
  }
  function position(event) {
    const box = canvas.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }
  function hit({ x, y }, range = 14) {
    let nearest
    for (const p of pins) {
      const d = hypot(p.x - x, p.y - y)
      if (d < range) {
        nearest = p
        range = d
      }
    }
    if (!nearest) return
    // Distinct places can share a rounded coordinate. Cycle on repeated taps
    // rather than displacing a marker to a fictitious position.
    const stack = pins.filter((p) => hypot(p.x - nearest.x, p.y - nearest.y) < 4)
    return stack[(stack.findIndex((p) => p.id === active?.id) + 1) % stack.length]
  }
  function gesture() {
    const [a, b] = pointers.values()
    return b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: max(1, hypot(b.x - a.x, b.y - a.y)) } : a
  }
  function listen(name, fn, options = {}) {
    canvas.addEventListener(name, fn, { ...options, signal })
  }
  listen('pointerdown', (e) => {
    if (e.button !== 0) return
    flight = null
    canvas.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, position(e))
    drag = { start: gesture(), moved: pointers.size > 1 }
    canvas.style.cursor = 'grabbing'
  })
  listen('pointermove', (e) => {
    const point = position(e)
    if (!pointers.has(e.pointerId)) {
      if (!pointers.size) canvas.style.cursor = hit(point) ? 'pointer' : 'grab'
      return
    }
    const old = gesture()
    pointers.set(e.pointerId, point)
    const now = gesture()
    const last = drag.moved ? old : drag.start
    const dx = now.x - last.x,
      dy = now.y - last.y
    if (!drag.moved && hypot(dx, dy) < 4) return
    drag.moved = true
    if (now.distance && last.distance) magnify(now.distance / last.distance, now.x, now.y)
    move(dx, dy)
  })
  function release(e) {
    if (!pointers.delete(e.pointerId) || pointers.size) return
    canvas.style.cursor = 'grab'
    if (!drag.moved && e.type === 'pointerup') {
      const pin = hit(position(e), e.pointerType === 'touch' ? 23 : 14)
      if (pin) onSelect(pin.id)
    }
  }
  listen('pointerup', release)
  listen('pointercancel', release)
  listen('lostpointercapture', release)
  listen(
    'wheel',
    (e) => {
      e.preventDefault()
      const { x, y } = position(e)
      magnify(Math.exp(-clamp(e.deltaY * (e.deltaMode ? 0.04 : 0.0025), -0.7, 0.7)), x, y)
    },
    { passive: false },
  )
  listen('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    switch (e.key) {
      case 'ArrowLeft':
        move(-30, 0)
        break
      case 'ArrowRight':
        move(30, 0)
        break
      case 'ArrowUp':
        move(0, -30)
        break
      case 'ArrowDown':
        move(0, 30)
        break
      case '=':
      case '+':
        zoom(2)
        break
      case '-':
        zoom(0.5)
        break
      case 'Home':
        home()
        break
      default:
        return
    }
    e.preventDefault()
  })

  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  window.addEventListener('resize', resize, { signal })
  resize()
  fetch(new URL('./land.json', import.meta.url), { signal })
    .then((response) => response.json())
    .then((data) => {
      rings = geography(data)
      schedule()
    })
    .catch((error) => {
      if (!signal.aborted) console.warn('Could not load Natural Earth land', error)
    })
  function destroy() {
    controller.abort()
    observer.disconnect()
    cancelAnimationFrame(frame)
    if (element !== canvas) canvas.remove()
  }
  return { update, zoom, home, destroy }
}
