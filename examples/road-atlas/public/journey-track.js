// An optional second, north-up chart. It never distorts the reconstruction to
// fit GPS and never sets a shared pin or fills a gap with estimated positions.
import { parseTrack } from './locate.js'
import { gpsLayout } from './route-gps.js'

export function trackChart(points, duration) {
  const [{ segments, at }] = gpsLayout([{ points, duration }])
  // Fit the centered, north-up projection to a rectangular canvas without
  // stretching either axis. Reserve room for the clock and camera inset.
  let dx = 0,
    dy = 0
  for (const segment of segments) {
    for (const p of segment) {
      dx = Math.max(dx, Math.abs(p.x - 0.5))
      dy = Math.max(dy, Math.abs(p.y - 0.5))
    }
  }
  const draw = (ctx, now, dpr) => {
    const { width: w, height: h } = ctx.canvas
    ctx.clearRect(0, 0, w, h)
    const s = Math.min((w * 0.38) / Math.max(0.001, dx), (h * 0.29) / Math.max(0.001, dy))
    const project = (p) => [w * 0.5 + (p.x - 0.5) * s, h * 0.5 + (p.y - 0.5) * s]
    const hit = []
    ctx.strokeStyle = '#83ecd4'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 2.5 * dpr
    ctx.fillStyle = '#cbfff5'
    ctx.beginPath()
    for (const segment of segments) {
      for (const [i, p] of segment.entries()) {
        const [x, y] = project(p)
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
        // A singleton has no stroke. Keep it visible and selectable on its own.
        if (segment.length === 1) ctx.fillRect(x - 2 * dpr, y - 2 * dpr, 4 * dpr, 4 * dpr)
        hit.push([x, y, p.t])
      }
    }
    ctx.stroke()
    for (let i = 0; i < hit.length; i += Math.ceil(hit.length / 2000))
      ctx.fillRect(hit[i][0] - dpr, hit[i][1] - dpr, 2 * dpr, 2 * dpr)
    const fix = at(now)
    if (fix) {
      const [x, y] = project(fix)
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
  return { draw, fix: at }
}

export function attachTrack(host, duration, pause, select, signal) {
  const modal = document.createElement('dialog')
  modal.className = 'j-gps'
  modal.setAttribute('aria-labelledby', 'j-gps-title')
  modal.innerHTML = `
    <h2 id="j-gps-title">Add a GPS track</h2>
    <p>The north-up chart shows the last recorded fix between samples and leaves gaps blank. Check the time and place yourself. This track stays in this replay and leaves the 3D route unchanged.</p>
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
