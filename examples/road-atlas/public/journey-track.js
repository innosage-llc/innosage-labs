// An optional second, north-up chart. It never distorts the reconstruction to
// fit GPS and never sets a shared pin or fills a gap with estimated positions.
import { locate, parseTrack } from './locate.js'
const radians = Math.PI / 180
const east = (lon, origin) => ((lon - origin + 540) % 360) - 180
export function trackChart(points, duration) {
  const inside = points.filter((p) => p.t >= 0 && p.t <= duration)
  const start = locate(points, 0)
  const end = locate(points, duration)
  if (start && inside[0]?.t !== 0) inside.unshift({ ...start, t: 0 })
  if (end && inside.at(-1)?.t !== duration) inside.push({ ...end, t: duration })
  if (inside.length < 2)
    throw new Error('No GPS interval overlaps this drive. Check the start time and offset.')
  const center = inside[0]
  const scale = Math.cos(center.lat * radians)
  const xy = (p) => [east(p.lon, center.lon) * scale, center.lat - p.lat]
  const path = inside.map((p, i) => {
    const [x, y] = xy(p)
    const linked = i > 0 && !!locate(points, (p.t + inside[i - 1].t) / 2)
    return { x, y, t: p.t, linked }
  })
  if (!path.some((p) => p.linked))
    throw new Error('No connected GPS fixes during playback. Check gaps and segment IDs.')
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity
  for (const p of path) {
    x0 = Math.min(x0, p.x)
    x1 = Math.max(x1, p.x)
    y0 = Math.min(y0, p.y)
    y1 = Math.max(y1, p.y)
  }
  const draw = (ctx, now, dpr) => {
    const { width: w, height: h } = ctx.canvas
    ctx.clearRect(0, 0, w, h)
    // Reserve top corners on wide screens for the clock and camera inset.
    const s = Math.min((w * 0.76) / Math.max(0.0001, x1 - x0), (h * 0.58) / Math.max(0.0001, y1 - y0))
    const project = (x, y) => [w * 0.5 + (x - (x0 + x1) / 2) * s, h * 0.5 + (y - (y0 + y1) / 2) * s]
    const hit = []
    const space = Math.max(10 * dpr, (w * path.length) / 100000)
    ctx.strokeStyle = '#83ecd4'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 2.5 * dpr
    ctx.beginPath()
    let previous
    for (const p of path) {
      const pt = project(p.x, p.y)
      if (p.linked) {
        ctx.lineTo(...pt)
        const steps = Math.min(64, Math.ceil(Math.hypot(pt[0] - previous.x, pt[1] - previous.y) / space))
        for (let i = 1; i < steps; i++) {
          const k = i / steps
          hit.push([
            previous.x + (pt[0] - previous.x) * k,
            previous.y + (pt[1] - previous.y) * k,
            previous.t + (p.t - previous.t) * k,
          ])
        }
      } else ctx.moveTo(...pt)
      hit.push([...pt, p.t])
      previous = { x: pt[0], y: pt[1], t: p.t }
    }
    ctx.stroke()
    ctx.fillStyle = '#cbfff5'
    for (let i = 0; i < hit.length; i += Math.ceil(hit.length / 2000))
      ctx.fillRect(hit[i][0] - dpr, hit[i][1] - dpr, 2 * dpr, 2 * dpr)
    const fix = locate(points, now)
    if (fix) {
      const [x, y] = project(...xy(fix))
      ctx.strokeStyle = '#ffcb75'
      ctx.lineWidth = 2 * dpr
      ctx.beginPath()
      ctx.arc(x, y, dpr * 12, 0, Math.PI * 2)
      ctx.stroke()
      ctx.fillStyle = '#ffcf87'
      ctx.beginPath()
      ctx.arc(x, y, 5 * dpr, 0, Math.PI * 2)
      ctx.fill()
    }
    return hit
  }
  return { draw, fix: (t) => locate(points, t) }
}

export function attachTrack(host, duration, pause, select, signal) {
  const modal = document.createElement('dialog')
  modal.className = 'j-gps'
  modal.setAttribute('aria-labelledby', 'j-gps-title')
  modal.innerHTML = `
    <h2 id="j-gps-title">Add a GPS track</h2>
    <p>See this drive on a separate north-up chart. The 3D route stays as estimated. Check the time and place yourself. This track stays in this replay until you close it.</p>
    <label>GPX, CSV or JSON<input type="file" accept=".gpx,.csv,.json" id="j-track"></label>
    <small>Use WGS84 fixes. For elapsed seconds, use t, lat, lon.</small>
    <label>Video start for absolute GPS times<input id="j-start" type="text" placeholder="YYYY-MM-DDTHH:mm:ssZ" autocomplete="off"></label>
    <label>Offset in seconds · positive moves fixes later<input id="j-offset" type="number" step="any" value="0"></label>
    <p role="status"></p>
    <div><button type="button" id="j-use">Show GPS</button><button type="button" id="j-cancel">Cancel</button><button type="button" id="j-remove" hidden>Remove</button></div>`
  host.append(modal)
  const get = (id) => modal.querySelector('#j-' + id)
  let token = 0
  const message = modal.querySelector('[role=status]')
  modal.onclose = () => {
    token++
  }
  modal.onkeydown = (e) => e.stopPropagation()
  modal.oninput = () => {
    token++
    message.textContent = ''
  }
  // Ignore asynchronous file reads when another replay replaces this one.
  signal.addEventListener(
    'abort',
    () => {
      token++
      modal.close()
    },
    { once: true },
  )
  get('cancel').onclick = () => modal.close()
  get('remove').onclick = () => {
    select(null)
    get('track').value = get('start').value = ''
    get('offset').value = '0'
    modal.close()
  }
  get('use').onclick = async () => {
    const request = ++token
    const file = get('track').files[0]
    const offsetS = get('offset').value
    const videoStartUtc = get('start').value.trim() || null
    if (!file || file.size > 8 * 1024 * 1024) {
      message.textContent = 'Choose one GPS track up to 8 MiB.'
      return
    }
    try {
      const text = await file.text()
      if (token !== request || signal.aborted || !modal.open) return
      select(trackChart(parseTrack(text, { videoStartUtc, offsetS }), duration))
      modal.close()
    } catch (e) {
      if (token === request && !signal.aborted) message.textContent = e.message
    }
  }
  return (loaded) => {
    pause()
    get('remove').hidden = !loaded
    message.textContent = ''
    modal.showModal()
  }
}
