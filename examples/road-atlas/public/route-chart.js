// Two imaginary ribbons exist only in screen space. No map coordinates,
// place identifiers or stored observations are derived from this drawing.
const colors = ['#66f3d0', '#ffbb72']
export const junctions = [0.19, 0.51, 0.83]
const tau = 2 * Math.PI
function ribbon(i, u) {
  const mid =
    0.54 - 0.24 * (u - 0.5) + 0.105 * Math.sin(tau * (u + 0.08)) - 0.063 * Math.sin(tau * (2 * u - 0.05))
  const spread = 0.097 + 0.115 * Math.sin((Math.PI * (u - junctions[0])) / 0.32) ** 2
  return { x: 0.095 + 0.81 * u, y: mid + (i ? 1 : -1) * spread, u }
}
function dot(ctx, x, y, r, fill) {
  ctx.beginPath()
  ctx.arc(x, y, r, 0, tau)
  ctx.fillStyle = fill
  ctx.fill()
}
function line(ctx, points, width, color) {
  ctx.beginPath()
  for (const { x, y } of points) ctx.lineTo(x, y)
  ctx.lineWidth = width
  ctx.strokeStyle = color
  ctx.stroke()
}
function streets(ctx, w, h) {
  ctx.save()
  ctx.translate(w / 2, h / 2)
  ctx.rotate(-0.32)
  let seed = 707
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const scale = Math.max(0.64, Math.min(w, h) / 310)
  ctx.scale(scale, scale)
  const n = Math.ceil((w + h) / scale / 52)
  for (let i = -n; i <= n; i++)
    for (let j = -n; j <= n; j++) {
      const x = i * 42,
        y = j * 27
      ctx.fillStyle = ['#192d3a', '#182837', '#172a36', '#152f35'][Math.floor(random() * 4)]
      ctx.fillRect(x, y, i % 4 ? 39 : 36, j % 5 ? 24 : 21)
      for (let k = 0; k < 4; k++) {
        ctx.fillStyle = random() < 0.05 ? '#44646c' : '#203747'
        ctx.fillRect(x + 2 + k * 8, y + 3 + random() * 6, 5 + random() * 2, 5 + random() * 9)
      }
    }
  ctx.restore()
  const river = Array.from({ length: 80 }, (_, i) => ({
    x: w * (0.6 + 0.13 * Math.sin(i / 15) + 0.015 * Math.cos(i / 4)),
    y: h * (i / 70 - 0.08),
  }))
  for (const [s, c] of [
    [0.115, '#314753'],
    [0.103, '#17303b'],
    [0.087, '#09212f'],
    [0.052, '#0a2636'],
  ])
    line(ctx, river, w * s, c)
  const shade = ctx.createRadialGradient(
    w / 2,
    h / 2,
    Math.min(w, h) * 0.12,
    w / 2,
    h / 2,
    Math.max(w, h) * 0.66,
  )
  shade.addColorStop(0, '#0718230a')
  shade.addColorStop(1, '#030c18ad')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, w, h)
}
function graticule(ctx, w, h) {
  ctx.fillStyle = '#0c1a26'
  ctx.fillRect(0, 0, w, h)
  const step = Math.min(w, h) / 8
  for (let i = 0; i < w; i += step)
    line(
      ctx,
      [
        { x: i, y: 0 },
        { x: i, y: h },
      ],
      1,
      '#1a3242',
    )
  for (let i = 0; i < h; i += step)
    line(
      ctx,
      [
        { x: 0, y: i },
        { x: w, y: i },
      ],
      1,
      '#1a3242',
    )
  ctx.fillStyle = '#a1bace'
  ctx.font = 'bold 12px monospace'
  ctx.fillText('↑ N', 12, 20)
}
export function routeChart(canvas, choose) {
  const ctx = canvas.getContext('2d')
  const base = document.createElement('canvas')
  let w, h, project, paths, sim, active, measured
  function resize() {
    w = canvas.clientWidth
    h = canvas.clientHeight
    if (!w || !h) {
      paths = [[], []]
      return
    }
    const dpr = Math.min(devicePixelRatio || 1, 2)
    base.width = canvas.width = Math.round(w * dpr)
    base.height = canvas.height = Math.round(h * dpr)
    const bg = base.getContext('2d')
    bg.scale(dpr, dpr)
    bg.lineJoin = bg.lineCap = 'round'
    const size = Math.max(1, Math.min(w, h - 48))
    project = ({ x, y, u }) => ({
      x: sim ? x * w : (w - size) / 2 + size * x,
      y: sim ? 32 + y * (h - 40) : 16 + (h - size) / 2 + size * y,
      u,
    })
    if (sim) streets(bg, w, h)
    else graticule(bg, w, h)
    paths = measured.map((r, i) =>
      sim
        ? [Array.from({ length: 181 }, (_, k) => project(ribbon(i, k / 180)))]
        : r
          ? r.path.segments.map((s) => s.map((p) => project({ ...p, u: p.t / r.duration })))
          : [],
    )
    if (sim) {
      bg.setLineDash([3, 5])
      for (const u of junctions)
        line(
          bg,
          [0, 1].map((i) => project(ribbon(i, u))),
          2,
          '#d9edf1b5',
        )
      bg.setLineDash([])
    }
    for (const i of [1 - active, active]) {
      const color = colors[i]
      for (const segment of paths[i]) {
        if (segment.length > 1) {
          line(bg, segment, 9, '#081722')
          bg.shadowColor = color
          bg.shadowBlur = 8
          line(bg, segment, 3.25, i === active ? color : color + 'ba')
          bg.shadowBlur = 0
        }
        for (const p of sim ? junctions.map((u) => project(ribbon(i, u))) : segment) {
          if (sim) dot(bg, p.x, p.y, 5.5, color)
          dot(bg, p.x, p.y, sim ? 3 : 1.9, sim ? '#081522' : color)
        }
      }
    }
  }
  function draw(u) {
    if (!w || !h) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(base, 0, 0)
    ctx.scale(canvas.width / w, canvas.height / h)
    for (const i of [1 - active, active]) {
      const route = measured[i]
      const point = sim ? ribbon(i, u) : route?.path.at(u * route.duration)
      if (!point) continue
      const { x, y } = project(point),
        color = colors[i],
        selected = active === i
      dot(ctx, x, y, selected ? 19 : 13, color + '33')
      dot(ctx, x, y, selected ? 13 : 10, selected ? '#fff' : '#0a1625')
      dot(ctx, x, y, selected ? 10 : 8, color)
      ctx.fillStyle = '#071a20'
      ctx.font = 'bold 12px sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(i ? 'B' : 'A', x, y + 4)
    }
  }
  canvas.onclick = (e) => {
    let best = 24 ** 2,
      pick
    for (const i of [active, 1 - active])
      for (const segment of paths[i])
        for (const p of segment) {
          const d = (p.x - e.offsetX) ** 2 + (p.y - e.offsetY) ** 2
          if (d < best) {
            best = d
            pick = { i, u: p.u }
          }
        }
    if (pick) choose(pick.i, pick.u)
  }
  return {
    update(simulated, routes, index) {
      sim = simulated
      measured = routes
      active = index
      resize()
    },
    draw,
    resize,
  }
}
