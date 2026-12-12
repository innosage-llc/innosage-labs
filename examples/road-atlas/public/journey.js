import { camera, pointRenderer, trackedCamera, liftCamera } from './journey-renderer.js'
import { attachTrack } from './journey-track.js'
const clamp = (x, a, b) => Math.max(a, Math.min(b, x))
const number = (n) => String(n).padStart(2, '0')
const time = (t) => number(Math.floor(Math.round(t) / 60)) + ':' + number(Math.round(t) % 60)
export function sample(route, t) {
  let i = 0,
    j = route.length - 1
  while (j - i > 1) {
    const m = (i + j) >> 1
    if (route[m].t < t) i = m
    else j = m
  }
  const a = route[i],
    b = route[j],
    w = clamp((t - a.t) / (b.t - a.t), 0, 1)
  const v = { t }
  for (const k of ['x', 'y', 'z', 'speed', 'distance', 'heading']) v[k] = a[k] + (b[k] - a[k]) * w
  // The first sample of a calibrated window may follow an uncalibrated sample.
  if (w === 1 && b.rx != null) return { ...b, t }
  if (w === 0 && a.rx != null) return { ...a, t }
  if (a.rx != null && b.rx != null) {
    for (const k of ['rx', 'ry', 'rz', 'fx', 'fy', 'fz']) v[k] = a[k] + (b[k] - a[k]) * w
  }
  return v
}

function paintRoute(ctx, view, route, segments, now, dpr) {
  const { width: w, height: h } = ctx.canvas
  ctx.clearRect(0, 0, w, h)
  const side = view.overview
  let prev = null,
    prevZone = -1,
    index = 0
  ctx.lineJoin = ctx.lineCap = 'round'
  const paths = [new Path2D(), new Path2D(), new Path2D(), new Path2D()]
  const hit = []
  // The stops remain on the media clock, even when several samples share one location.
  const stride = Math.ceil(route.length / 1900)
  for (let i = 0; i < route.length + stride - 1; i += stride) {
    const p = route[Math.min(route.length - 1, i)]
    const xy = view.project(p)
    while (index < segments.length && segments[index].end < p.t) index++
    const strong = segments[index]?.start <= p.t
    const zone = (p.t <= now.t ? 2 : 0) + (strong ? 1 : 0)
    if (xy) {
      const path = paths[zone]
      if (!prev || prevZone !== zone) path.moveTo(...(prev || xy))
      path.lineTo(...xy)
      if (side) hit.push([xy[0], xy[1], p.t])
    }
    prev = xy
    prevZone = zone
  }
  for (const [i, path] of paths.entries()) {
    const main = i % 2 === 1
    ctx.lineWidth = dpr * (main ? 3 : 1.8)
    ctx.strokeStyle = i >= 2 ? '#ffd38b' : main ? '#84ffe2' : '#76bbd2'
    ctx.shadowColor = ctx.strokeStyle
    ctx.shadowBlur = dpr * 7
    if (!main) ctx.setLineDash([dpr * 5, dpr * 5])
    ctx.stroke(path)
    ctx.setLineDash([])
  }
  ctx.shadowBlur = 0
  if (side && segments.length <= 18) {
    ctx.font = '600 ' + Math.round(12 * dpr) + 'px monospace'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const used = []
    segments.forEach(({ start, end }, i) => {
      const [x, y] = view.project(sample(route, (start + end) / 2))
      const cy = clamp(y + (y < h * 0.5 ? -32 : 32) * dpr, 16 * dpr, h - 16 * dpr)
      if (used.some((q) => Math.hypot(x - q[0], cy - q[1]) < 35 * dpr)) return
      used.push([x, cy])
      ctx.strokeStyle = '#8debd7'
      ctx.lineWidth = dpr
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x, cy)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(x, cy, 13 * dpr, 0, Math.PI * 2)
      ctx.fillStyle = '#0c2832'
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = '#aeffeb'
      ctx.fillText(number(i + 1), x, cy + dpr)
      hit.push([x, cy, start])
    })
  }
  const pos = view.project(now)
  if (pos) {
    const [x, y] = pos
    const ring = ctx.createRadialGradient(x, y, 1, x, y, dpr * 32)
    ring.addColorStop(0, '#ffac46be')
    ring.addColorStop(1, '#ffad4000')
    ctx.fillStyle = ring
    ctx.fillRect(x - dpr * 32, y - dpr * 32, dpr * 64, dpr * 64)
    ctx.strokeStyle = '#fff0c5'
    ctx.lineWidth = dpr * 1.5
    ctx.beginPath()
    ctx.arc(x, y, dpr * 10, 0, Math.PI * 2)
    ctx.stroke()
    ctx.fillStyle = '#ffe0a3'
    ctx.beginPath()
    ctx.arc(x, y, dpr * 4.5, 0, Math.PI * 2)
    ctx.fill()
    if (side) {
      const q = (now.heading * Math.PI) / 180
      const b = view.project({ ...now, x: now.x - Math.sin(q), y: now.y + Math.cos(q) })
      const a = Math.atan2(b[1] - y, b[0] - x)
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(a)
      ctx.scale(dpr, dpr)
      ctx.beginPath()
      ctx.moveTo(21, 0)
      ctx.lineTo(13, -4)
      ctx.lineTo(13, 4)
      ctx.fill()
      ctx.restore()
    }
  }
  return hit
}

export function mountJourney(root, { route, segments, points, relative }, seek, signal, rear, pause) {
  const el = document.createElement('div')
  el.id = 'journeyView'
  el.innerHTML = `
  <div class="j-space">
    <canvas class="j-cloud"></canvas>
    <canvas class="j-overlay" tabindex="0" aria-label="Local route. Drag to orbit. Arrow keys rotate, plus and minus zoom."></canvas>
  </div>
  <div class="j-copy">
    <div class="j-label">Local route</div>
    <div class="j-values"><b id="j-speed"></b> km/h <i></i> <strong id="j-distance"></strong> m</div>
    <div id="j-section"></div>
    <div class="j-caption">Estimated position · No GPS</div>
  </div>
  <div class="j-tools">
    <button type="button" id="j-overview" aria-pressed="false">Full route</button>
    <button type="button" id="j-compare" title="Compare or fly (C)" hidden aria-pressed="false">Compare</button>
    <button type="button" id="j-next">Next section &nbsp; ↗</button>
    <button type="button" id="j-gps" hidden>Add GPS</button>
    <button type="button" id="j-local" hidden>Local route</button>
    <button type="button" id="j-reset" aria-label="Recenter view" title="Recenter">◎</button>
  </div>
  <div class="j-hint"></div>
  <div id="j-split" hidden>
    <span class="j-from">Rear camera</span>
    <span class="j-to">Reconstruction</span>
    <div class="j-divider"><b>‹ &nbsp; ›</b></div>
    <input id="j-wipe" type="range" min="1" max="99" step=".1" value="50" aria-label="Reveal rear image over projected points">
  </div>`
  const get = (s) => el.querySelector(s)
  const layer = get('.j-overlay'),
    cloud = get('.j-cloud')
  const ctx = layer.getContext('2d'),
    makeView = camera(route)
  const overview = get('#j-overview'),
    next = get('#j-next')
  const hint = get('.j-hint'),
    speed = get('#j-speed'),
    dist = get('#j-distance'),
    section = get('#j-section')
  const compare = get('#j-compare'),
    split = get('#j-split'),
    wipe = get('#j-wipe')
  if (relative) {
    get('.j-values').remove()
    get('.j-from').textContent = 'Source view'
    wipe.setAttribute('aria-label', 'Reveal source image over projected points')
  }
  const calibrated = rear && segments.some((s) => s.f && Math.abs(s.aspect - rear.aspect) < 0.002)
  let comparing = false,
    lens,
    flight,
    track
  const gps = get('#j-gps'),
    local = get('#j-local')
  const caption = get('.j-caption'),
    label = get('.j-label')
  let usingTrack = false
  const openTrack = attachTrack(
    el,
    route.at(-1).t,
    pause,
    (chart) => {
      track = chart
      usingTrack = !!track
      refresh()
      update(pose.t, moving)
    },
    signal,
  )
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let gpu = pointRenderer(cloud, points),
    pose = sample(route, 0),
    hit = []
  const state = {
    overview: !gpu || !segments.length || segments[0].start > 5,
    yaw: -0.34,
    elevation: 0.47,
    radius: 23,
  }
  let moving = false,
    raf = 0,
    dirty = true,
    drag,
    last = 0,
    detail = 1,
    slow = 0
  el.hidden = true
  root.prepend(el)
  function draw(now) {
    raf = 0
    if (el.hidden || signal.aborted || !layer.clientWidth || !layer.clientHeight) return
    const dpr = Math.min(
      window.devicePixelRatio || 1,
      1.6,
      2048 / layer.clientWidth,
      1600 / layer.clientHeight,
    )
    const w = Math.max(1, Math.round(layer.clientWidth * dpr)),
      h = Math.max(1, Math.round(layer.clientHeight * dpr))
    if (w !== layer.width || h !== layer.height) {
      layer.width = cloud.width = w
      layer.height = cloud.height = h
      dirty = true
    }
    let view = comparing ? trackedCamera(pose, lens, w, h) : makeView(pose, w, h, state)
    if (flight) {
      const elapsed = (now - flight.start) / 1850
      const progress = clamp(flight.landing ? 1 - elapsed : elapsed, 0, 1)
      const u = clamp((progress - 0.21) / 0.79, 0, 1)
      const t = u * u * (3 - 2 * u)
      const cut = clamp(1 - progress / 0.235, 0, 1)
      root.style.setProperty('--j-cut', wipe.valueAsNumber * cut * cut * (3 - 2 * cut) + '%')
      view = liftCamera(trackedCamera(pose, lens, w, h), view, t, w, h)
      ctx.globalAlpha = t
      if (elapsed >= 1) {
        const landing = flight.landing
        stopFlight()
        setCompare(landing)
      } else schedule()
    }
    if (state.overview && usingTrack) {
      hit = track.draw(ctx, pose.t, dpr)
      return
    }
    if (gpu && (!state.overview || dirty)) {
      // Recover detail on pause. Limit work on software renderers during playback.
      if (moving && !state.overview && last) {
        slow = clamp(slow + (now - last > 38 ? 1 : -0.35), 0, 10)
        if (slow > 8) {
          detail = Math.min(8, detail * 2)
          slow = 0
        }
      }
      gpu.draw(view, moving ? detail : 1)
    }
    last = moving ? now : 0
    dirty = false
    if (comparing) ctx.clearRect(0, 0, w, h)
    else hit = paintRoute(ctx, view, route, segments, pose, dpr)
    ctx.globalAlpha = 1
  }
  function schedule() {
    if (!raf && !el.hidden && !signal.aborted) raf = requestAnimationFrame(draw)
  }
  function refresh() {
    const chart = state.overview && usingTrack
    cloud.hidden = chart
    el.classList.toggle('j-chart', chart)
    gps.hidden = !state.overview
    local.hidden = !state.overview || !track
    gps.textContent = track ? 'Edit GPS' : 'Add GPS'
    local.textContent = chart ? 'Local route' : 'GPS chart'
    label.textContent = chart ? 'GPS · North up' : 'Local route'
    if (!chart)
      caption.textContent = relative
        ? 'Relative scale · Local estimate'
        : track
          ? 'Estimated position'
          : 'Estimated position · No GPS'
    overview.hidden = !gpu
    overview.setAttribute('aria-pressed', String(state.overview))
    overview.textContent = state.overview ? 'Explore 3D' : 'Full route'
    next.hidden = relative || !segments.length || (state.overview && !!track)
    get('#j-reset').hidden = state.overview || comparing || !!flight
    compare.hidden = !calibrated || !gpu || !lens || (state.overview && !!track)
    compare.setAttribute('aria-pressed', String(comparing))
    compare.textContent = comparing ? 'Fly out ↗' : state.lifted ? 'Fly back' : 'Compare'
    compare.disabled = !!flight
    split.hidden = !comparing
    layer.tabIndex = comparing ? -1 : 0
    root.classList.toggle('j-comparing', comparing || !!flight)
    root.classList.toggle('j-flying', !!flight)
    layer.setAttribute(
      'aria-label',
      chart
        ? 'GPS track. Select a point to seek.'
        : state.overview
          ? 'Relative route. Select a point to seek.'
          : 'Drag to orbit. Arrow keys rotate, plus and minus zoom.',
    )
    cloud.dataset.renderer = gpu ? 'webgl' : 'map'
    el.classList.toggle('j-map', state.overview)
    hint.textContent = chart
      ? 'Select a recorded fix to seek  ·  Gaps stay blank'
      : comparing
        ? 'Drag the divider to compare the camera view and the estimated geometry'
        : state.overview
          ? 'Select a point to seek  ·  Solid line shows primary sections'
          : 'Drag to orbit  ·  Scroll to zoom  ·  Double-click to recenter'
    dirty = true
    describe()
    schedule()
  }
  function describe() {
    if (usingTrack && state.overview) {
      const fix = track.fix(pose.t)
      section.textContent = fix
        ? fix.lat.toFixed(6) + '°, ' + fix.lon.toFixed(6) + '°'
        : 'No GPS at this time'
      caption.textContent = fix ? 'Fix at ' + fix.t.toFixed(3) + ' s · Unverified' : 'Recorded fixes only'
    } else {
      const n = segments.findIndex((s) => s.start <= pose.t && pose.t <= s.end)
      section.textContent =
        n < 0
          ? 'Estimated link'
          : 'Section ' + number(n + 1) + '  ·  ' + time(segments[n].start) + ' – ' + time(segments[n].end)
    }
  }
  function stopFlight() {
    if (!flight) return
    flight = null
    root.style.setProperty('--j-cut', wipe.value + '%')
    refresh()
  }
  function reset() {
    stopFlight()
    Object.assign(state, { yaw: -0.34, elevation: 0.47, radius: 23, shot: null, lifted: false })
    refresh()
  }
  // An offline film can hand its camera to the viewer. Keep the orbit pivot and
  // the delivered view until leaving that section or choosing a new mode.
  function setView(shot) {
    if (!gpu) return
    if (!shot) state.overview = true
    else {
      state.overview = false
      state.shot = { ...shot, section: segments.find((s) => s.start <= pose.t && pose.t <= s.end) }
      state.radius = shot.radius
      state.yaw = Math.atan2(shot.forward[0], -shot.forward[1])
      state.elevation = Math.asin(clamp(-shot.forward[2], -1, 1))
    }
    setCompare(false)
  }
  function fly() {
    if (flight || !lens) return
    if (!comparing && !state.lifted) return setCompare(true)
    pause()
    const landing = !comparing
    if (!landing) {
      state.overview = false
      state.shot = null
      // Back away along the rear sight line and bank to the side.
      const mid = sample(route, (lens.start + lens.end) / 2)
      const bend = sample(route, lens.end).heading - sample(route, lens.start).heading
      state.yaw = bend < -8 ? 0.94 : -0.89
      state.elevation = 0.69
      state.radius = clamp(52 + Math.abs(mid.distance - pose.distance) * 0.9, 54, 85)
      state.lifted = true
    } else rear.focus()
    if (reduced.matches) return setCompare(landing)
    flight = { start: performance.now(), landing }
    comparing = false
    refresh()
  }
  function setCompare(value) {
    stopFlight()
    comparing = !!(value && calibrated && gpu && lens && !el.hidden)
    if (comparing) {
      if (state.shot || state.lifted) reset()
      state.overview = false
      rear.focus()
    }
    refresh()
  }
  function go(t, match = comparing) {
    state.overview = !gpu
    seek(t)
    reset()
    setCompare(match)
  }
  function update(t, playing) {
    if (flight && (playing || Math.abs(t - pose.t) > 0.001)) stopFlight()
    pose = sample(route, t)
    moving = playing
    if (el.hidden) return
    speed.textContent = String(Math.round(pose.speed))
    dist.textContent = Math.round(pose.distance).toLocaleString('en-US')
    const sectionAtTime = segments.find((s) => s.start <= t && t <= s.end)
    if (state.shot && state.shot.section !== sectionAtTime) reset()
    const was = !!lens
    lens =
      sectionAtTime?.f &&
      calibrated &&
      pose.rx != null &&
      Math.abs(sectionAtTime.aspect - rear.aspect) < 0.002
        ? sectionAtTime
        : null
    if (was !== !!lens) {
      if (!lens) {
        comparing = false
        state.lifted = false
      }
      refresh()
    }
    describe()
    schedule()
  }
  const on = (node, event, fn, options = {}) => node.addEventListener(event, fn, { ...options, signal })
  on(gps, 'click', () => openTrack(!!track))
  on(local, 'click', () => {
    usingTrack = !usingTrack
    refresh()
  })
  on(next, 'click', () => go((segments.find((s) => s.start > pose.t + 0.05) || segments[0]).start))
  on(overview, 'click', () => {
    stopFlight()
    comparing = false
    state.lifted = false
    state.overview = !state.overview
    refresh()
  })
  on(compare, 'click', fly)
  on(wipe, 'input', () => root.style.setProperty('--j-cut', wipe.value + '%'))
  on(wipe, 'keydown', (e) => {
    if (e.key.startsWith('Arrow')) e.stopPropagation()
  })
  on(get('#j-reset'), 'click', reset)
  on(layer, 'dblclick', reset)
  on(layer, 'pointerdown', (e) => {
    stopFlight()
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, yaw: state.yaw, elevation: state.elevation }
    layer.setPointerCapture(e.pointerId)
  })
  on(layer, 'pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id || state.overview) return
    if (state.lifted) {
      state.lifted = false
      compare.textContent = 'Compare'
    }
    state.yaw = drag.yaw + (e.clientX - drag.x) * 0.007
    state.elevation = clamp(drag.elevation + (e.clientY - drag.y) * 0.005, 0.03, 1.53)
    schedule()
  })
  on(layer, 'pointerup', (e) => {
    if (!drag || e.pointerId !== drag.id) return
    if (state.overview && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8) {
      const r = layer.getBoundingClientRect(),
        dpr = layer.width / r.width
      let best = 26 * dpr,
        t = null
      for (const [x, y, a] of hit) {
        const d = Math.hypot(x - (e.clientX - r.left) * dpr, y - (e.clientY - r.top) * dpr)
        if (d < best) {
          best = d
          t = a
        }
      }
      if (t !== null) seek(t)
    }
    drag = null
  })
  on(layer, 'lostpointercapture', () => {
    drag = null
  })
  function zoom(step) {
    stopFlight()
    state.lifted = false
    compare.textContent = 'Compare'
    state.radius = clamp(state.radius * Math.exp(step), 5, state.shot ? 145 : 92)
    schedule()
  }
  on(
    layer,
    'wheel',
    (e) => {
      if (state.overview || e.ctrlKey) return
      e.preventDefault()
      zoom(clamp(e.deltaY * 0.0018, -0.28, 0.28))
    },
    { passive: false },
  )
  on(layer, 'keydown', (e) => {
    if (state.overview || e.ctrlKey || e.metaKey || e.altKey) return
    const step = reduced.matches ? 0.08 : 0.15
    if (e.key === 'ArrowLeft') state.yaw -= step
    else if (e.key === 'ArrowRight') state.yaw += step
    else if (e.key === 'ArrowUp') state.elevation = clamp(state.elevation + step, 0.03, 1.53)
    else if (e.key === 'ArrowDown') state.elevation = clamp(state.elevation - step, 0.03, 1.53)
    else if (['+', '='].includes(e.key)) zoom(-0.18)
    else if (e.key === '-') zoom(0.18)
    else return
    stopFlight()
    state.lifted = false
    compare.textContent = 'Compare'
    e.preventDefault()
    schedule()
  })
  on(cloud, 'webglcontextlost', () => {
    stopFlight()
    gpu = null
    comparing = false
    state.overview = true
    refresh()
  })
  const ro = new ResizeObserver(() => {
    dirty = true
    schedule()
  })
  ro.observe(layer)
  signal.addEventListener(
    'abort',
    () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      gpu?.dispose()
      el.remove()
      root.classList.remove('rp-spatial', 'j-comparing', 'j-flying')
      root.style.removeProperty('--j-cut')
    },
    { once: true },
  )
  return {
    update,
    show(open) {
      if (!open && (comparing || flight)) setCompare(false)
      el.hidden = !open
      root.classList.toggle('rp-spatial', open)
      if (open) {
        refresh()
        update(pose.t, moving)
      }
    },
    get active() {
      return !el.hidden
    },
    get comparing() {
      return comparing || !!flight
    },
    setCompare,
    setView,
    exitLift() {
      if (state.lifted) {
        state.lifted = false
        refresh()
      }
    },
    go,
  }
}
