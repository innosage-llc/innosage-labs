import { renderer } from './street-renderer.js'
import { demo, label, paint } from './visits.js'
import { offerPanorama } from './panorama.js'
import { parseTrack } from './locate.js'
import { driveFingerprint } from './identity.js'
import { gpsHint } from './gps-hints.js'
import { gpsLayout } from './route-gps.js'
import { routeChart, junctions } from './route-chart.js'

const letter = (i) => (i ? 'B' : 'A')
const clamp = (u) => Math.max(0, Math.min(1, u))
const time = (t) => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0')
const examples = [demo[2], demo[1]].map((v) => ({ ...v, place: null, example: true }))
const controls = `
<div class="rd" data-drive="a">
 <div class="rd-stage">
   <div id="rd-lens">
    <canvas id="rd-view" aria-label="Illustrated view. Drag to look around."></canvas>
    <div id="rd-media"></div>
   </div>
   <div class="rd-bar">
     <button id="rd-close" aria-label="Return to atlas">← Atlas</button>
     <span id="rd-source"></span>
   </div>
   <div class="rd-caption">
     <div id="rd-pano" hidden><button id="ra-panorama">360°</button><button id="ra-recenter">Recenter</button><small></small></div>
     <div id="rd-credit"></div>
     <h1 id="rd-title"></h1>
     <div id="rd-detail"></div>
   </div>
   <div class="rd-player">
     <button id="rd-play" aria-label="Play" title="Play / pause (Space)">▶</button>
     <input id="rd-seek" type="range" min="0" max="10000" value="0" aria-label="Shared progress">
     <span id="rd-clock"></span>
   </div>
 </div>
 <section class="rd-panel" aria-label="Route explorer">
   <div class="rd-heading"><h2 id="rd-heading">Neighbor drives</h2><button id="rd-add">＋ Contribute</button></div>
   <div class="rd-map">
    <canvas id="rd-map" aria-label="Route diagram. Select a line to switch drives and seek."></canvas>
    <span id="rd-mode"></span>
    <span id="rd-empty" hidden></span>
   </div>
   <div id="rd-guide"></div>
   <div class="rd-pair">
    <button id="rd-a"><b>A</b><span><strong></strong><small></small></span></button>
    <button id="rd-b"><b>B</b><span><strong></strong><small></small></span></button>
   </div>
   <div class="rd-actions">
    <button id="rd-switch" class="primary" title="Switch at the same percentage (S)">⇄ Switch drive</button>
    <button id="rd-next">Next link →</button>
   </div>
   <div id="rd-published" hidden>
    <select id="rd-list" aria-label="Select a reviewed neighbor"></select>
    <button id="rd-shape">View 3D</button>
   </div>
   <div class="rd-files">
    <input type="file" id="rd-files" accept="video/*" multiple hidden>
    <button id="rd-open">Open local videos</button>
    <button id="rd-gps">＋ GPS</button>
   </div>
   <div id="rd-align" hidden>
    <div class="rd-heading"><strong id="rd-align-title"></strong><button id="rd-done">Done</button></div>
    <small>GPX needs the video start with time zone. CSV or JSON can use elapsed seconds (t, lat, lon).</small>
    <label>Video start<input id="rd-start" placeholder="2026-01-20T09:00:00+08:00" autocomplete="off"></label>
    <label>Offset in seconds<input id="rd-offset" type="number" value="0" step="any"></label>
    <label>GPS file<input type="file" id="rd-track" accept=".gpx,.csv,.json"></label>
   </div>
   <p id="rd-message" role="status"></p>
   <small id="rd-help"></small>
 </section>
</div>`

export function mountRoutes(
  root,
  { visits = [], initialFiles = [], sameDrive = false, placedDrives = [], close, contribute, openShape } = {},
) {
  root.innerHTML = controls
  const $ = (id) => root.querySelector('#rd-' + id)
  const box = root.querySelector('.rd')
  const approved = visits.filter((v) => v.source === 'neighbor' && v.place === null)
  const first = approved[0] || examples[0]
  const second = approved.find((v) => v.alias !== first.alias) || approved[1] || examples[1]
  const slots = [first, second].map((visit) => ({ visit, duration: 20 }))
  const lifecycle = new AbortController()
  const { signal } = lifecycle
  const chart = routeChart($('map'), (i, u) => {
    setPlaying(false)
    focus(i, u)
  })
  let active = 0,
    u = initialFiles.length ? 0 : 0.19,
    playing = false,
    world,
    panorama,
    frame = 0,
    prev = 0,
    yaw = 0,
    pitch = 0,
    drag
  let canvas = $('view'),
    flat = false,
    measured = [null, null]
  const slot = () => slots[active]
  const simulated = () => !slots.some((s) => s.gps || s.checking || s.hint)
  const ready = (s) => !s.video || !!s.duration
  const videoSlot = (s) => s.video && s.duration
  const volumeTitle = (s, i) =>
    s.video ? (sameDrive ? 'Excerpt ' : 'Local video ') + letter(i) : '@' + s.visit.alias
  const detail = (s) =>
    s.video
      ? s.error
        ? 'Unreadable video'
        : s.duration
          ? time(s.duration) + ' · Private'
          : 'Opening…'
      : [label[s.visit.light], label[s.visit.weather], s.visit.example ? 'Example' : 'Reviewed'].join(' · ')
  $('close').hidden = !close
  $('close').onclick = close || null
  $('add').hidden = !contribute
  $('add').onclick = () => {
    const s = slot()
    // Hand a local File reference to the editor only after a deliberate click.
    // The two comparison slots are independent trips, never a single camera set.
    if (!s.file) return contribute?.({ neighbor: true })
    contribute?.({
      neighbor: !(s.gps || s.hint),
      fromRoute: {
        file: s.file,
        seconds: u * s.duration,
        gps: !!(s.gps || s.hint),
        track: s.track,
        start: s.start,
        offset: s.offset,
      },
    })
  }
  $('open').onclick = () => $('files').click()
  $('play').onclick = () => setPlaying(!playing)
  $('switch').onclick = () => focus(1 - active)
  $('next').onclick = () => {
    if (!simulated()) return
    const target = junctions.find((n) => n > u + 0.001) ?? junctions[0]
    focus(1 - active, target)
  }
  $('seek').oninput = () => {
    const target = $('seek').valueAsNumber / 10000
    setPlaying(false)
    seek(target)
    draw()
  }
  for (const i of [0, 1]) $('ab'[i]).onclick = () => focus(i)
  $('list').onchange = () => {
    const visit = approved.find((v) => v.id === $('list').value)
    if (!visit || slots[1 - active].visit.id === visit.id) return
    slot().visit = visit
    update()
  }
  $('shape').onclick = () => openShape?.(slot().visit)
  function prepare() {
    if (world || flat) return
    try {
      world = renderer(canvas, { id: 'place-0', title: 'Sora Crossing' })
      canvas.addEventListener('webglcontextlost', fallback, { signal })
    } catch {
      fallback()
    }
  }
  function fallback() {
    if (flat || signal.aborted) return
    flat = true
    world?.destroy()
    world = null
    const next = canvas.cloneNode(false)
    canvas.replaceWith(next)
    canvas = next
    if (!slot().video) paint(canvas, slot().visit)
  }
  function size() {
    if (flat) return
    const w = $('lens').clientWidth,
      h = $('lens').clientHeight
    const scale = Math.min(devicePixelRatio || 1, 1.6, Math.sqrt(1450000 / Math.max(w * h, 1)))
    if (w && h) {
      canvas.width = Math.round(w * scale)
      canvas.height = Math.round(h * scale)
    }
  }
  function draw() {
    const s = slot()
    $('seek').value = Math.round(u * 10000)
    $('clock').textContent = time(u * s.duration) + ' / ' + time(s.duration)
    if (!s.video && world) {
      const k = u * u * (3 - 2 * u)
      world.render({
        eye: [active ? -1.8 : 1.8, -30 + k * 17.5, 2.04],
        yaw: yaw + Math.sin(u * Math.PI) * 0.047,
        pitch: pitch + 0.063,
        t: u * 20,
        visit: s.visit,
      })
    }
    chart.draw(u)
    if (!simulated()) {
      const fix = measured[active]?.path.at(u * s.duration)
      $('guide').textContent = fix
        ? letter(active) +
          ' · ' +
          fix.lat.toFixed(6) +
          '°, ' +
          fix.lon.toFixed(6) +
          '° · fix at ' +
          fix.t.toFixed(2) +
          's'
        : letter(active) + (s.gps || s.hint || s.checking ? ' · No recorded fix here' : ' · No GPS · off map')
    }
  }
  function tick(now) {
    frame = 0
    if (!playing || signal.aborted || document.hidden) return
    const s = slot()
    if (videoSlot(s)) u = clamp(s.video.currentTime / s.duration)
    else if (prev) u = clamp(u + Math.min(160, now - prev) / (s.duration * 1000))
    prev = now
    draw()
    if (u >= 1) setPlaying(false)
    else frame = requestAnimationFrame(tick)
  }
  function seek(progress) {
    u = clamp(progress)
    const s = slot()
    if (videoSlot(s)) s.video.currentTime = u * s.duration
  }
  function setPlaying(value) {
    const s = slot()
    playing = value && ready(s)
    if (frame) cancelAnimationFrame(frame)
    frame = prev = 0
    $('play').textContent = playing ? 'Ⅱ' : '▶'
    $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play')
    if (playing) {
      if (u >= 1) seek(0)
      if (s.video)
        s.video.play().catch((e) => {
          if (!signal.aborted && s === slot() && e.name !== 'AbortError') setPlaying(false)
        })
      frame = requestAnimationFrame(tick)
    } else s.video?.pause()
  }
  function align(show) {
    $('align').hidden = !show
    if (!show) root.querySelector('.rd-panel').scrollTop = 0
    if (!show) return
    const s = slot()
    $('align-title').textContent = 'GPS · ' + letter(active)
    $('start').value = s.start || ''
    $('offset').value = s.offset ?? '0'
    $('track').value = ''
    $('align').scrollIntoView({ block: 'nearest' })
  }
  function showMedia() {
    panorama?.abort()
    const s = slot()
    for (const item of slots) if (item.video) item.video.hidden = s !== item
    canvas.hidden = !!s.video
    if (videoSlot(s)) {
      panorama = new AbortController()
      offerPanorama(s.video, $('pano'), panorama.signal)
    }
    if (!s.video) {
      prepare()
      size()
    }
  }
  function focus(i, target = u) {
    const resume = playing
    setPlaying(false)
    active = i
    align(false)
    seek(target)
    showMedia()
    update()
    setPlaying(resume)
  }
  function update() {
    const s = slot(),
      sim = simulated(),
      local = slots.some((v) => v.video)
    box.dataset.drive = 'ab'[active]
    box.dataset.mode = sim ? 'simulated' : 'gps'
    $('heading').textContent = sim ? 'Neighbor drives' : 'Recorded routes'
    $('mode').textContent = sim
      ? 'Simulated · No GPS'
      : slots.some((v) => v.checking)
        ? 'Checking clips…'
        : 'GPS only · North up'
    $('next').hidden = !sim
    $('switch').textContent = '⇄ Switch to ' + letter(1 - active)
    $('play').disabled = !ready(s)
    $('add').disabled = !ready(s) || !!s.checking
    $('add').textContent = s.video ? '＋ Contribute ' + letter(active) : '＋ Contribute'
    $('source').textContent = s.video
      ? sameDrive
        ? 'One drive · two excerpts'
        : 'Private · on device'
      : (s.visit.example ? 'Fictional example' : 'Reviewed report') + ' · Illustration'
    $('credit').textContent = 'DRIVE ' + letter(active) + (s.video ? '' : '   /   @' + s.visit.alias)
    $('title').textContent = s.video
      ? s.error
        ? 'Choose a new video'
        : sameDrive
          ? 'Excerpt ' + letter(active)
          : 'Local drive ' + letter(active)
      : label[s.visit.light] + ' · ' + label[s.visit.weather]
    $('detail').textContent = s.video
      ? sim
        ? 'Simulated routes · synced by progress'
        : 'Recorded fixes only · synced by progress'
      : label[s.visit.feature] + ' · ' + label[s.visit.condition] + '   /   ' + s.visit.day
    if (!s.video && flat) paint(canvas, s.visit)
    for (const [i, item] of slots.entries()) {
      const button = $('ab'[i])
      button.setAttribute('aria-pressed', i === active)
      button.querySelector('strong').textContent = volumeTitle(item, i)
      button.querySelector('small').textContent = sim
        ? detail(item)
        : item.points
          ? item.count + ' GPS samples'
          : item.gps || item.hint || item.checking
            ? 'GPS unavailable'
            : 'Off map · no GPS'
    }
    const tracked = slots.filter((r) => r.points)
    const projected = tracked.length ? gpsLayout(tracked) : []
    measured = slots.map((r) =>
      r.points ? { duration: r.duration, path: projected[tracked.indexOf(r)] } : null,
    )
    chart.update(sim, measured, active)
    $('empty').hidden = sim || tracked.length > 0
    $('empty').textContent = 'No usable GPS fixes'
    $('guide').textContent = sim ? 'Tap a line to jump. Links match playback progress only.' : ''
    const available = approved.filter((v) => v.id !== slots[1 - active].visit.id)
    $('list').replaceChildren(
      ...available.map((v) => new Option('@' + v.alias + ' · ' + v.day, v.id, false, v === s.visit)),
    )
    $('list').hidden = !!s.video || available.length < 2
    $('shape').hidden = !!s.video || !openShape || s.visit.scene?.status !== 'approved'
    $('published').hidden = $('list').hidden && $('shape').hidden
    $('open').textContent = local ? 'Replace ' + letter(active) + ' or both' : 'Open local videos'
    $('gps').disabled = !videoSlot(s) || slots.some((v) => v.checking)
    $('gps').textContent = (s.gps ? 'Edit GPS ' : '＋ GPS ') + letter(active)
    $('message').textContent =
      s.error ||
      s.gpsError ||
      (s.hint && !s.points
        ? s.placed
          ? 'This drive has GPS history. Attach the original track to replay its positions.'
          : 'Possible GPS or telemetry tags. Export a timed track and attach it here.'
        : '')
    $('help').textContent = local
      ? 'Local only. Attach GPX, CSV or JSON for each drive. Embedded tracks require export.'
      : 'Choose one video for ' + letter(active) + ' or two for A + B. Video and GPS stay on this device.'
    draw()
  }

  function drop(s) {
    if (!s.video) return
    s.video.onloadedmetadata = s.video.onerror = s.video.onended = null
    s.video.pause()
    s.video.removeAttribute('src')
    s.video.load()
    s.video.remove()
    URL.revokeObjectURL(s.url)
  }
  function loadVideo(i, file) {
    drop(slots[i])
    const video = document.createElement('video')
    const s = (slots[i] = { file, video, visit: slots[i].visit, duration: 0, url: URL.createObjectURL(file) })
    // The absence of a supported metadata marker cannot prove there is no
    // GPS. A positive hint blocks all ribbons until a timed track is supplied.
    s.checking = true
    const known = placedDrives.length
      ? driveFingerprint([file]).then(
          (id) => placedDrives.includes(id),
          () => false,
        )
      : false
    Promise.all([gpsHint(file), known]).then(([hint, placed]) => {
      if (signal.aborted || slots[i] !== s) return
      s.checking = false
      s.hint = hint || placed
      s.placed = placed
      update()
    })
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    video.hidden = i !== active
    video.onerror = () => {
      if (slots[i] !== s || signal.aborted) return
      s.error = 'Use a playable local video such as H.264 MP4.'
      s.duration = 0
      s.points = null
      if (s === slot()) setPlaying(false)
      update()
    }
    video.onloadedmetadata = () => {
      if (slots[i] !== s || signal.aborted) return
      if (!Number.isFinite(video.duration) || video.duration <= 0) return video.onerror()
      s.duration = video.duration
      if (s === slot()) {
        seek(u)
        showMedia()
      }
      update()
    }
    video.onended = () => {
      if (s === slot() && !signal.aborted) {
        u = 1
        setPlaying(false)
        draw()
      }
    }
    $('media').append(video)
    video.src = s.url
  }
  function load(files) {
    if (!files.length) return
    if (files.length > 2) {
      $('message').textContent = 'Choose one or two videos.'
      return
    }
    setPlaying(false)
    align(false)
    panorama?.abort()
    if (files.length === 2) active = 0
    for (const [i, file] of files.entries()) loadVideo(files.length === 2 ? i : active, file)
    u = 0
    showMedia()
    update()
  }
  $('files').onchange = (e) => {
    const files = Array.from(e.target.files)
    e.target.value = ''
    if (files.length && files.length <= 2) sameDrive = false
    load(files)
  }
  $('gps').onclick = () => {
    setPlaying(false)
    align($('align').hidden)
  }
  $('done').onclick = () => align(false)
  function parse(s) {
    s.points = null
    if (s.gpsText != null)
      try {
        const points = parseTrack(s.gpsText, { videoStartUtc: s.start || null, offsetS: s.offset || 0 })
        gpsLayout([{ points, duration: s.duration }])
        s.count = points.filter((p) => p.t >= 0 && p.t <= s.duration).length
        s.points = points
        s.gpsError = ''
      } catch (error) {
        s.gpsError = error.message
      }
    update()
  }
  for (const id of ['start', 'offset'])
    $(id).oninput = () => {
      const s = slot()
      s[id] = $(id).value.trim()
      if (s.gps) parse(s)
    }
  $('track').onchange = async (event) => {
    const file = event.target.files[0],
      s = slot(),
      i = active
    if (!file || !videoSlot(s)) return
    // Selection immediately invalidates the previous geometry, even if the
    // file is malformed, too large or no fix falls inside this clip.
    const request = (s.gps = Symbol())
    s.track = file
    s.gpsText = s.points = null
    s.gpsError = 'Reading GPS…'
    update()
    try {
      if (file.size > 8 * 1024 * 1024) throw Error()
      const text = await file.text()
      if (signal.aborted || s !== slots[i] || request !== s.gps) return
      s.gpsText = text
      parse(s)
      if (s === slot() && s.points) {
        seek(s.points.find((p) => p.t >= 0).t / s.duration)
        draw()
        align(false)
      }
    } catch {
      if (signal.aborted || s !== slots[i] || request !== s.gps) return
      s.gpsError = 'Choose a readable GPS file up to 8 MiB.'
      update()
    }
  }
  $('lens').onpointerdown = (e) => {
    if (slot().video || flat) return
    drag = { x: e.clientX, y: e.clientY, yaw, pitch }
    $('lens').setPointerCapture(e.pointerId)
  }
  $('lens').onpointermove = (e) => {
    if (!drag) return
    yaw = drag.yaw + (drag.x - e.clientX) * 0.005
    pitch = Math.max(-1.42, Math.min(1.42, drag.pitch + (e.clientY - drag.y) * 0.005))
    draw()
  }
  $('lens').onlostpointercapture = () => {
    drag = null
  }
  $('lens').ondblclick = () => {
    yaw = pitch = 0
    draw()
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.altKey || e.metaKey || e.ctrlKey || e.target.matches('input,select,textarea,canvas')) return
      if (e.code === 'KeyS') focus(1 - active)
      else if (e.code === 'Space' && !e.target.matches('button')) setPlaying(!playing)
      else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        setPlaying(false)
        seek(u + (e.code === 'ArrowLeft' ? -0.025 : 0.025))
        draw()
      } else return
      e.preventDefault()
    },
    { signal },
  )
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) setPlaying(false)
    },
    { signal },
  )
  if (initialFiles.length) load(initialFiles)
  else {
    showMedia()
    update()
    setPlaying(!matchMedia('(prefers-reduced-motion: reduce)').matches)
  }
  const observer = new ResizeObserver(() => {
    size()
    chart.resize()
    draw()
  })
  observer.observe($('lens'))
  observer.observe($('map'))
  return () => {
    lifecycle.abort()
    observer.disconnect()
    setPlaying(false)
    panorama?.abort()
    slots.forEach(drop)
    world?.destroy()
    root.replaceChildren()
  }
}
