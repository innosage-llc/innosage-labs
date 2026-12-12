import { renderer } from './street-renderer.js'
import { createSound } from './sound.js'
import { label, paint } from './visits.js'

const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
const date = (v) =>
  new Date(v.day + 'T00:00:00Z').toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
const smooth = (x) => x * x * (3 - 2 * x)
export function mountStreet(root, { place, visit, example, close, tour = false, openDrive }) {
  const other =
    place.visits.find((v) => v.alias !== visit.alias && v.condition !== visit.condition) ||
    place.visits.find((v) => v.id !== visit.id)
  root.innerHTML = `
    <div class="street">
      <canvas id="streetCanvas" tabindex="0" aria-label="Illustrated street. Drag or use arrow keys to look around."></canvas>
      <header class="street-top">
        <button id="leave" aria-label="Return to atlas">← <span>Atlas</span></button>
        <div class="street-title"><small id="kind"></small><h1 id="streetTitle"></h1></div>
        <button id="sound" aria-pressed="false">Sound off</button>
      </header>
      <div class="moment-pair">
        <label><select id="firstDate" aria-label="First visit"></select><span id="firstInfo"></span></label>
        <label id="second"><select id="secondDate" aria-label="Second visit"></select><span id="secondInfo"></span></label>
      </div>
      <div id="divider"><i>‹ ›</i></div>
      <input id="wipe" type="range" min="4" max="96" value="50" aria-label="Reveal visits">
      <div class="street-dock">
        <div class="street-tools">
          <button id="wipeMode" aria-pressed="false">Split visits</button>
          <button id="above" aria-pressed="false">Aerial view</button>
          <button id="resetView">Recenter</button>
          ${tour && openDrive ? '<button id="tourDrive">Try my footage</button>' : ''}
        </div>
        <div class="street-player">
          <button id="motion"></button>
          <input id="travel" type="range" min="0" max="24" step="0.1" value="0" aria-label="Journey in seconds">
          <output id="elapsed"></output>
        </div>
        <div id="guidance"></div>
      </div>
    </div>`
  const $ = (id) => root.querySelector('#' + id)
  const controller = new AbortController()
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  let first = visit,
    second = other,
    split = !!(tour && other),
    t = tour ? 3 : 0,
    playing = !reduced,
    high = false,
    elevation = 0
  let lastHeard,
    audio,
    raf = 0,
    prev = 0,
    pointer = null,
    yaw = 0,
    pitch = 0,
    disposed = false
  $('streetTitle').textContent = place.title
  $('kind').textContent = (example ? 'Fictional · ' : '') + '3D illustration'
  let canvas = $('streetCanvas'),
    scene
  try {
    scene = renderer(canvas, place)
  } catch (error) {
    console.warn('Using illustrated fallback', error)
  }
  const fallback = new Map()
  function card(v) {
    if (!fallback.has(v.id)) {
      const c = document.createElement('canvas')
      paint(c, v)
      fallback.set(v.id, c)
    }
    return fallback.get(v.id)
  }
  function render() {
    const w = canvas.width,
      h = canvas.height
    const portion = split ? $('wipe').valueAsNumber / 100 : 1
    $('divider').style.left = portion * 100 + '%'
    if (!scene) {
      const ctx = canvas.getContext('2d')
      const a = card(first)
      const scale = Math.max(w / a.width, h / a.height)
      const draw = (v) =>
        ctx.drawImage(
          card(v),
          (w - a.width * scale) / 2,
          (h - a.height * scale) / 2,
          a.width * scale,
          a.height * scale,
        )
      draw(first)
      if (split) {
        ctx.save()
        ctx.beginPath()
        ctx.rect(portion * w, 0, w, h)
        ctx.clip()
        draw(second)
        ctx.restore()
      }
      return
    }
    // Brake before the crosswalk. The aerial camera follows a gentle arc
    // above the boulevard. Both dates share the same pose and vehicle clock.
    const k = smooth(elevation)
    const progress = smooth(Math.min(1, t / 16))
    const arc = 0.29 * Math.sin((t * Math.PI) / 12)
    const streetY = -29 + 16.6 * progress
    const pose = {
      eye: [0.4 + Math.sin(arc) * 13 * k, streetY * (1 - k) - Math.cos(arc) * 19 * k, 2.05 + 24 * k],
      yaw: yaw - arc * k,
      pitch: clamp(0.063 + pitch - k * 0.99, -1.49, 1.49),
      t,
    }
    scene.render({ ...pose, visit: first, clip: [0, portion] })
    if (split) scene.render({ ...pose, visit: second, clip: [portion, 1] })
  }
  function request() {
    if (!raf && !disposed && !document.hidden) raf = requestAnimationFrame(frame)
  }
  function frame(now) {
    raf = 0
    const dt = prev ? clamp((now - prev) / 1000, 0, 0.16) : 0
    prev = now
    if (playing) t = Math.min(24, t + dt)
    if (t >= 24 && playing) {
      playing = false
      update()
    }
    elevation = reduced ? +high : clamp(elevation + (high ? 1 : -1) * dt * 0.8, 0, 1)
    $('elapsed').textContent = '0:' + String(Math.floor(t)).padStart(2, '0') + ' / 0:24'
    $('travel').value = t
    render()
    if (playing || elevation !== +high) request()
    else prev = 0
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas
    if (!w || !h) return
    const scale = Math.min(devicePixelRatio || 1, 2, Math.sqrt(2050000 / (w * h)))
    canvas.width = Math.round(w * scale)
    canvas.height = Math.round(h * scale)
    request()
  }
  const observer = new ResizeObserver(resize)
  function fallbackMode() {
    if (disposed) return
    scene?.destroy()
    scene = null
    const next = canvas.cloneNode(false)
    observer.unobserve(canvas)
    canvas.replaceWith(next)
    canvas = next
    canvas.dataset.renderer = 'illustration'
    canvas.setAttribute('aria-label', 'Flat illustrated comparison')
    $('kind').textContent = (example ? 'Fictional · ' : '') + '2D illustration'
    $('resetView').hidden = $('above').hidden = $('travel').parentNode.hidden = true
    $('guidance').textContent = '3D unavailable here. Showing illustrated postcards.'
    high = false
    playing = false
    observer.observe(canvas)
    resize()
    update()
  }
  function update() {
    $('second').hidden = $('wipe').hidden = $('divider').hidden = !split
    $('wipeMode').hidden = !other
    $('wipeMode').textContent = split ? 'Single visit' : 'Split visits'
    $('wipeMode').setAttribute('aria-pressed', split)
    $('above').textContent = high ? 'Street view' : 'Aerial view'
    $('above').setAttribute('aria-pressed', high)
    $('motion').textContent = playing ? 'Pause' : t >= 24 ? 'Replay' : 'Play'
    $('sound').textContent = audio ? 'Sound on' : 'Sound off'
    $('sound').setAttribute('aria-pressed', !!audio)
    for (const [key, v] of [
      ['first', first],
      ['second', second],
    ])
      if (v) {
        $(key + 'Date').value = v.id
        $(key + 'Info').textContent =
          '@' + v.alias + ' · ' + [v.light, v.weather, v.condition].map((x) => label[x]).join(' · ')
      }
    if (scene)
      $('guidance').textContent = split
        ? 'Drag the divider to compare dates · Scenes are illustrative'
        : 'Drag to look around · Scene geometry is illustrative'
    lastHeard = heard()
    audio?.pause(document.hidden || Boolean(scene && !playing && !reduced))
    request()
  }
  function heard() {
    return split && $('wipe').valueAsNumber < 50 ? second : first
  }
  for (const key of ['first', 'second']) {
    const sel = $(key + 'Date')
    for (const v of place.visits) sel.add(new Option(date(v) + ' · @' + v.alias, v.id))
    sel.disabled = !other
    sel.onchange = () => {
      const next = place.visits.find((v) => v.id === sel.value)
      if (key === 'first') {
        if (next === second) second = first
        first = next
      } else {
        if (next === first) first = second
        second = next
      }
      audio?.setVisit(heard())
      update()
    }
  }
  if ($('tourDrive')) $('tourDrive').onclick = openDrive
  $('wipeMode').onclick = () => {
    split = !split
    audio?.setVisit(heard())
    update()
  }
  $('wipe').oninput = () => {
    const v = heard()
    if (v !== lastHeard) {
      audio?.setVisit(v)
      lastHeard = v
    }
    request()
  }
  $('motion').onclick = () => {
    if (t >= 24) t = 0
    playing = !playing
    prev = 0
    update()
  }
  $('travel').oninput = () => {
    playing = false
    t = $('travel').valueAsNumber
    update()
  }
  $('above').onclick = () => {
    high = !high
    yaw = pitch = 0
    update()
  }
  $('resetView').onclick = () => {
    yaw = pitch = 0
    request()
  }
  $('leave').onclick = close
  $('sound').onclick = async () => {
    if (audio) {
      audio.destroy()
      audio = null
      update()
      return
    }
    const engine = (audio = createSound())
    try {
      if (scene && !playing && !reduced) {
        if (t >= 24) t = 0
        playing = true
      }
      const start = engine.enable(heard())
      update()
      await start
    } catch {
      if (!disposed && audio === engine) {
        audio = null
        update()
        $('sound').textContent = 'Unavailable'
        $('sound').disabled = true
      }
    }
  }
  function turn(dx, dy) {
    yaw += dx
    pitch = clamp(pitch + dy, -1.14, 1.23)
    request()
  }
  canvas.onpointerdown = (e) => {
    if (pointer) return
    canvas.setPointerCapture(e.pointerId)
    pointer = { x: e.clientX, y: e.clientY, id: e.pointerId }
  }
  canvas.onpointermove = (e) => {
    if (pointer?.id !== e.pointerId) return
    turn((pointer.x - e.clientX) * 0.005, (e.clientY - pointer.y) * 0.005)
    pointer.x = e.clientX
    pointer.y = e.clientY
  }
  canvas.onlostpointercapture = () => {
    pointer = null
  }
  canvas.onkeydown = (e) => {
    const dir = { ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowDown: [0, -0.12], ArrowUp: [0, 0.12] }[
      e.key
    ]
    if (dir) {
      e.preventDefault()
      turn(...dir)
    }
    if (e.key === 'Home') $('resetView').click()
    if (e.key === ' ') {
      e.preventDefault()
      $('motion').click()
    }
  }
  document.addEventListener(
    'visibilitychange',
    () => {
      prev = 0
      if (document.hidden) {
        cancelAnimationFrame(raf)
        raf = 0
      }
      update()
    },
    { signal: controller.signal },
  )
  if (!scene) fallbackMode()
  else {
    canvas.dataset.renderer = 'webgl'
    canvas.addEventListener('webglcontextlost', fallbackMode, { once: true, signal: controller.signal })
    observer.observe(canvas)
    resize()
    update()
  }
  $('leave').focus()
  return () => {
    disposed = true
    controller.abort()
    observer.disconnect()
    cancelAnimationFrame(raf)
    audio?.destroy()
    scene?.destroy()
  }
}
