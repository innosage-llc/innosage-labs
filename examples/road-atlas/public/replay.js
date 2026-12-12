import { driveFingerprint } from './identity.js'
import { decodeJourney, matchesModel, MAX_JOURNEY_BYTES } from './journey-data.js'
import { surround } from './surround.js'
import { mountJourney } from './journey.js'
import { offerPanorama } from './panorama.js'

const glyphs = {
  pin: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  replay: '<rect x="2" y="4" width="20" height="16" rx="4"/><path d="M6 8v8m12-8v8m-8-7 4 3-4 3z"/>',
  open: '<path d="M3 18v-6m18 6v-6M3 12l2-5h5l2 2h7l2 3M3 12h5l2 3h4l2-3h5M3 18a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v3"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  grid: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.6"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.6"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.6"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.6"/>',
  focus: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m10 9 4 3-4 3z"/>',
  fit: '<path d="M8 4v4H4m12-4v4h4M8 20v-4H4m12 4v-4h4"/>',
  fill: '<path d="M4 8V4h4m12 4V4h-4M4 16v4h4m12-4v4h-4"/>',
  hide: '<path d="M3 8V4h4m10 0h4v4m0 8v4h-4M7 20H3v-4M4 12h16"/>',
  show: '<path d="M3 8h18M3 16h18"/><circle cx="8" cy="8" r="2.5" fill="currentColor"/><circle cx="16" cy="16" r="2.5" fill="currentColor"/>',
  play: '<path d="M7 4.7v14.6L19 12z" fill="currentColor"/>',
  pause: '<path d="M8 5v14m8-14v14" stroke-width="4"/>',
  sound: '<path d="M3 9v6h4l5 4V5L7 9zM16 9q3 3 0 6m3-9q6 6 0 12"/>',
  mute: '<path d="M3 9v6h4l5 4V5L7 9zM16 9l6 6m0-6-6 6"/>',
  back: '<path d="M4 9a9 9 0 1 1 0 7M4 4v5h5m5 0h-4v3h2a2 2 0 0 1 0 4h-2"/>',
  ahead: '<path d="M20 9a9 9 0 1 0 0 7m0-12v5h-5m-1 0h-4v3h2a2 2 0 0 1 0 4h-2"/>',
  sphere: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  center: '<circle cx="12" cy="12" r="7"/><path d="M12 2v5m0 10v5M2 12h5m10 0h5"/>',
}
const icon = (name) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${glyphs[name]}</svg>`

function clock(t) {
  const n = Math.max(0, Math.floor(t)),
    pad = (x) => String(x).padStart(2, '0')
  return (n >= 3600 ? Math.floor(n / 3600) + ':' : '') + pad(Math.floor(n / 60) % 60) + ':' + pad(n % 60)
}

function angle(file, i) {
  const match = file.name.match(/(?:^|[^a-z])(front|left|right|rear|back)(?=[^a-z]|$)/i)
  if (!match) return 'View ' + (i + 1)
  const face = match[1].toLowerCase()
  return face === 'back' ? 'Rear' : face[0].toUpperCase() + face.slice(1)
}

// One object URL and decoder per local clip. No copies for the thumbnails.
function openClip(video, file, signal, previewUrl) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      clearTimeout(timer)
      signal.removeEventListener('abort', failed)
      video.removeEventListener('error', failed)
      video.removeEventListener('loadeddata', ready)
      if (error) reject(new Error('Unsupported video'))
      else resolve()
    }
    const failed = () => finish(true)
    const ready = () => finish(!video.videoWidth || !Number.isFinite(video.duration) || video.duration <= 0)
    const timer = setTimeout(failed, 25000)
    video.addEventListener('loadeddata', ready)
    video.addEventListener('error', failed)
    signal.addEventListener('abort', failed)
    video.src = previewUrl || URL.createObjectURL(file)
  })
}

/** A guest player. It never joins a pilot or interacts with contribution state. */
export function mountReplay(element, { close, localPreview }) {
  const root = document.createElement('div')
  root.className = 'rp'
  root.tabIndex = -1
  const lifetime = new AbortController()
  const button = (id, symbol, label, text = '') =>
    `<button type="button" id="rp-${id}" aria-label="${label}" title="${label}">${icon(symbol)}${text ? '<span>' + text + '</span>' : ''}</button>`
  root.innerHTML = `
    <div class="rp-stage" hidden></div>
    <div class="rp-entry">
      <div class="rp-drop">
        <svg class="rp-night" viewBox="0 0 500 152" fill="none" aria-hidden="true">
          <defs>
            <radialGradient id="rp-sunset"><stop stop-color="#ffb65c" stop-opacity=".38"/><stop offset="1" stop-color="#ffb65c" stop-opacity="0"/></radialGradient>
            <linearGradient id="rp-pass" x2="0" y2="1"><stop stop-color="#82ebcc"/><stop offset="1" stop-color="#82ebcc" stop-opacity="0"/></linearGradient>
          </defs>
          <circle cx="250" cy="98" r="94" fill="url(#rp-sunset)"/>
          <g stroke="#82ebcc" stroke-opacity=".22" stroke-dasharray="2 5">
            <path d="M74 105a176 91 0 0 1 352 0M114 105a136 75 0 0 1 272 0M162 105a88 58 0 0 1 176 0"/>
          </g>
          <circle cx="250" cy="80" r="20" fill="#ffc877"/>
          <path fill="#142637" d="M0 99l43-23 52 9 49-20 66 20 21-4 54 9 71-33 44 17 32-5 68 30v10H0z"/>
          <path fill="#0a1825" d="M0 102l80-21 48 11 22-7 73 12 78-13 24 3 41-12 50 14 36-2 48 16v8H0z"/>
          <path d="M0 107l75-27 46 15 27-6 58 13 74-8 53 3 37-17 58 19 34-5 38 13" stroke="#78b9c4" opacity=".65"/>
          <path d="M235 93c90 0 43 9-5 15s-71 19-1 44M235 93c118 0 53 13 21 19s-26 24 54 40" stroke="url(#rp-pass)" stroke-width="2"/>
          <path d="M235 93c95 0 61 10 10 17s-59 19 23 42" stroke="#ffca84" stroke-dasharray="7 7"/>
          <circle cx="288" cy="98" r="3" fill="#fff2b9"/>
        </svg>
        <h2>Replay a drive</h2>
        <p>Open up to four camera clips that start together, or one stitched 2:1 panorama.</p>
        <input id="rp-clips" type="file" multiple accept=".roadatlas,.mp4,.m4v,.mov,.webm,video/mp4,video/quicktime,video/webm" hidden>
        <button id="rp-choose" type="button">${icon('open')} Choose videos</button>
        <small>Videos open in replay. For 3D, include a matching .roadatlas file. <a class="atlas-link" target="_blank" rel="noopener noreferrer" href="https://github.com/innosage-llc/innosage-labs/blob/main/examples/road-atlas/MODEL.md">Build from video ↗</a></small>
        <p class="rp-message" role="status"></p>
      </div>
      <div class="rp-privacy">${icon('lock')} Local playback only. No upload or account needed.</div>
    </div>
    <div class="rp-top">
      <div class="rp-title">${icon('replay')} <span>Road Atlas</span> <b>Local replay</b></div>
      <div class="rp-tools">
        ${button('around', 'replay', 'Look around four cameras (L)', 'Look around')}
        ${button('journey', 'sphere', 'Toggle route (R)', 'Route')}
        ${button('pin', 'pin', 'Save a private bookmark', 'Bookmark')}
        ${button('open', 'open', 'Open other videos', 'Open')}
        ${button('hide', 'hide', 'Hide controls (H)')}
        ${button('close', 'close', 'Close replay')}
      </div>
    </div>
    <dialog class="rp-save" aria-label="Private bookmark">
      <h2>Remember this moment</h2>
      <p class="rp-point"></p>
      <label>What did you see?
        <select id="rp-feature">
          <option value="">Choose a feature</option><option value="crosswalk">Crosswalk</option>
          <option value="lane">Lane markings</option><option value="surface">Road surface</option><option value="sign">Road sign</option>
        </select>
      </label>
      <p>The file contains a private clip fingerprint, elapsed time and feature. Keep it with the originals. No images, GPS or account required.</p>
      <p>In an invited pilot, choose Add drive or Revisit this place. Select these same videos and load your bookmark.</p>
      <p class="rp-error" role="alert"></p>
      <button type="button" id="rp-cancel">Cancel</button>
      <button type="button" id="rp-download" disabled>Save bookmark</button>
    </dialog>
    <div class="rp-dock" hidden>
      <div class="rp-notice" role="status"></div>
      <div class="rp-pan" hidden>
        <button id="ra-panorama" type="button">${icon('sphere')} Look around in 360°</button>
        <button id="ra-recenter" type="button">${icon('center')} Recenter</button>
        <small></small>
      </div>
      <div class="rp-thumbs" role="group" aria-label="Camera angles"></div>
      <div class="rp-deck">
        <div class="rp-line">
          <output id="rp-now" for="rp-seek">00:00</output>
          <input type="range" id="rp-seek" min="0" max="1" step="0.01" value="0" aria-label="Playback position">
          <span id="rp-end"></span>
        </div>
        <div class="rp-bar">
          <div class="rp-info">
            <strong></strong>
            <small></small>
          </div>
          <div class="rp-transport">
            ${button('back', 'back', 'Back five seconds')}
            ${button('play', 'play', 'Play')}
            ${button('ahead', 'ahead', 'Forward five seconds')}
          </div>
          <div class="rp-layout">
            ${button('mute', 'mute', 'Turn on sound (M)')}
            ${button('fit', 'fit', 'Fit full frame (F)')}
            ${button('grid', 'grid', 'Tile views (G)', 'Tile')}
          </div>
        </div>
      </div>
    </div>`
  element.replaceChildren(root)
  const $ = (s) => root.querySelector(s)
  const stage = $('.rp-stage'),
    entry = $('.rp-entry'),
    dock = $('.rp-dock'),
    thumbs = $('.rp-thumbs')
  const input = $('#rp-clips'),
    range = $('#rp-seek')
  const listen = (target, event, fn, signal = lifetime.signal) =>
    target.addEventListener(event, fn, { signal })
  let journey,
    around,
    clips = [],
    session,
    duration = 0,
    selected = 0,
    grid = false,
    fitted = false,
    sound = false
  let ready = false,
    playing = false,
    collapsed = false,
    frame = 0,
    lastPaint = -Infinity,
    action = 0

  function control(id, glyph, label, text) {
    const node = $('#rp-' + id)
    node.title = label
    node.setAttribute('aria-label', label)
    node.innerHTML = icon(glyph) + (text ? '<span>' + text + '</span>' : '')
  }
  function collapse(value) {
    collapsed = value
    root.classList.toggle('rp-quiet', value)
    dock.hidden = !ready || value
    for (const clip of clips) clip.label.hidden = value || !grid
    $('#rp-pin').hidden = !ready || value || !!localPreview || clips[0]?.name === 'Source'
    $('#rp-open').hidden = !ready || value || !!localPreview
    $('#rp-hide').hidden = !ready
    control('hide', value ? 'show' : 'hide', value ? 'Show controls (H)' : 'Hide controls (H)')
  }
  function reset() {
    ready = false
    playing = false
    action++
    cancelAnimationFrame(frame)
    session?.abort()
    if ($('.rp-save').open) $('.rp-save').close()
    journey = around = undefined
    $('#rp-around').hidden = true
    $('#rp-journey').hidden = true
    $('#rp-journey').setAttribute('aria-pressed', 'false')
    $('#rp-mute').hidden = false
    for (const { video } of clips) {
      video.pause()
      const url = video.src
      video.removeAttribute('src')
      video.load()
      if (url.startsWith('blob:')) URL.revokeObjectURL(url)
    }
    stage.replaceChildren()
    thumbs.replaceChildren()
    stage.hidden = true
    entry.hidden = false
    clips = []
    duration = selected = 0
    grid = fitted = sound = false
    $('.rp-notice').textContent = ''
    $('.rp-message').textContent = ''
    collapse(false)
  }

  function updateTime(time) {
    journey?.update(time, playing)
    range.value = String(time)
    range.style.setProperty('--elapsed', (100 * time) / duration + '%')
    $('#rp-now').textContent = clock(time)
    range.setAttribute('aria-valuetext', clock(time) + ' of ' + clock(duration))
  }

  function paint(clip) {
    if (!clip.ctx || clip.video.readyState < 2 || clip.video.seeking) return
    const v = clip.video
    const w = Math.min(v.videoWidth, (v.videoHeight * 16) / 9),
      h = (w * 9) / 16
    clip.ctx.drawImage(v, (v.videoWidth - w) / 2, (v.videoHeight - h) * clip.horizon, w, h, 0, 0, 256, 144)
  }

  function layout() {
    $('#rp-around').hidden = !around
    $('#rp-around').setAttribute('aria-pressed', String(!!around?.active))
    $('#rp-journey').hidden = !journey
    $('#rp-journey').setAttribute('aria-pressed', String(!!journey?.active))
    stage.classList.toggle('rp-grid', grid)
    stage.classList.toggle('rp-fit', fitted)
    thumbs.hidden = grid || clips.length === 1
    $('#rp-grid').hidden = clips.length === 1
    control(
      'grid',
      grid ? 'focus' : 'grid',
      grid ? 'Focus one angle (G)' : 'Tile views (G)',
      grid ? 'Focus' : 'Tile',
    )
    control('fit', fitted ? 'fill' : 'fit', fitted ? 'Fill the screen (F)' : 'Fit full frame (F)')
    control('mute', sound ? 'sound' : 'mute', sound ? 'Mute sound (M)' : 'Turn on sound (M)')
    for (const [i, clip] of clips.entries()) {
      clip.tile.classList.toggle('rp-current', i === selected)
      clip.tile.setAttribute('aria-hidden', String(!grid && !around?.active && i !== selected))
      clip.video.muted = !sound || i !== selected
      clip.tab?.setAttribute('aria-pressed', String(i === selected))
      clip.label.hidden = !grid || collapsed
      if (!grid) paint(clip)
    }
    $('.rp-info strong').textContent = grid ? 'All angles' : clips[selected].name
    $('.rp-info small').textContent =
      clips.length === 1
        ? clips[0].video.videoWidth + ' × ' + clips[0].video.videoHeight
        : clips.length + ' views · ' + (grid ? 'Tap to focus' : 'Keys 1–' + clips.length)
  }

  function toggleAround() {
    if (!ready || !around) return
    grid = false
    journey?.show(false)
    around.show(!around.active, selected)
    layout()
  }
  function toggleJourney() {
    if (!ready || !journey) return
    grid = false
    around?.show(false)
    journey.show(!journey.active)
    layout()
  }
  function focusAngle(i) {
    if (!ready || !clips[i]) return
    grid = false
    if (journey?.comparing && !['Rear', 'Source'].includes(clips[i].name)) journey.setCompare(false)
    if (journey?.active && !['Rear', 'Source'].includes(clips[i].name)) journey.exitLift()
    selected = i
    if (around?.active) around.select(i)
    layout()
  }

  function paused() {
    action++
    playing = false
    cancelAnimationFrame(frame)
    journey?.update(range.valueAsNumber, false)
    for (const { video } of clips) {
      video.pause()
      video.playbackRate = 1
    }
    control('play', 'play', 'Play')
  }

  function seek(t) {
    if (!ready) return
    const target = Math.max(0, Math.min(t, duration))
    if (target >= duration) paused()
    for (const { video } of clips) video.currentTime = target
    updateTime(target)
  }

  function tick(now) {
    if (!playing) return
    const master = clips[0].video,
      t = master.currentTime
    if (t >= duration || master.ended) {
      seek(duration)
      return
    }
    updateTime(t)
    if (now - lastPaint >= 90) {
      lastPaint = now
      for (const { video } of clips.slice(1)) {
        if (video.seeking || master.seeking) continue
        const lag = t - video.currentTime
        if (Math.abs(lag) > 0.18) video.currentTime = t
        const rate = Math.abs(lag) > 0.04 ? 1 + Math.sign(lag) * 0.05 : 1
        if (video.playbackRate !== rate) video.playbackRate = rate
      }
      if (!dock.hidden && !thumbs.hidden) clips.forEach(paint)
    }
    frame = requestAnimationFrame(tick)
  }

  async function play() {
    if (!ready) return
    if (playing) {
      paused()
      seek(clips[0].video.currentTime)
      return
    }
    if (clips[0].video.currentTime >= duration - 0.025) seek(0)
    const token = ++action
    playing = true
    $('.rp-notice').textContent = ''
    control('play', 'pause', 'Pause')
    frame = requestAnimationFrame(tick)
    try {
      await Promise.all(clips.map((clip) => clip.video.play()))
    } catch {
      if (token !== action) return
      paused()
      $('.rp-notice').textContent = 'Playback paused by this browser. Try Play again or open fewer views.'
    }
  }

  function problem(message) {
    reset()
    $('.rp-message').textContent = message
    localPreview?.error?.(message)
    $('#rp-choose').focus({ preventScroll: true })
  }

  async function load(files, preview) {
    if (!files.length || lifetime.signal.aborted || (localPreview && !preview && files !== localPreview.pair))
      return
    reset()
    if (files.length > 5) return problem('Choose up to four videos and one optional route file.')
    const paths = files.filter((file) => /\.roadatlas$/i.test(file.name))
    files = files.filter((file) => !paths.includes(file))
    if (!files.length || paths.length > 1)
      return problem('Open one route file together with its camera videos.')
    if (files.length > 4) return problem('Choose up to four clips that start at the same moment.')
    if (files.some((file) => !file.size || !/\.(?:mp4|mov|m4v|webm)$/i.test(file.name))) {
      return problem('Choose a local MP4, MOV or WebM video file.')
    }
    const error = 'This browser could not decode a clip. Try H.264 MP4 or open the views individually.'
    session = new AbortController()
    const { signal } = session
    $('.rp-message').textContent =
      'Opening ' + files.length + ' local ' + (files.length === 1 ? 'view' : 'views') + '…'
    let data
    if (paths.length || preview) {
      try {
        if (paths[0]?.size > MAX_JOURNEY_BYTES) throw new Error()
        const bytes = preview ? preview.buffer : await paths[0].arrayBuffer()
        if (signal.aborted) return
        data = decodeJourney(bytes)
        if (!(await matchesModel(data, files))) {
          if (!signal.aborted)
            problem(
              'This model requires its exact Scene.mp4. Choose the two files from the same model folder on HTTPS or localhost.',
            )
          return
        }
        if (signal.aborted) return
      } catch {
        if (!signal.aborted)
          problem('Cannot read this .roadatlas route. Check the file or open the videos alone.')
        return
      }
    }
    try {
      clips = files.map((file, i) => {
        const tile = document.createElement('div'),
          video = document.createElement('video')
        const name = data?.relative ? 'Source' : angle(file, i)
        tile.className = 'rp-tile'
        video.muted = true
        video.playsInline = true
        video.preload = 'auto'
        video.disableRemotePlayback = true
        video.disablePictureInPicture = true
        video.setAttribute('aria-label', name)
        const label = document.createElement('button')
        label.type = 'button'
        label.textContent = i + 1 + ' · ' + name
        label.setAttribute('aria-label', 'Focus ' + name)
        tile.append(video, label)
        stage.append(tile)
        // Surround-camera lenses often point down at the road. Preserve
        // the top of those frames in both the thumbnail and the stage.
        const horizon = name === 'Rear' ? 0.14 : name.startsWith('View ') ? 0.4 : 0
        tile.style.setProperty('--rp-horizon', horizon * 100 + '%')
        const clip = { video, tile, label, name, horizon, file }
        if (files.length > 1) {
          const tab = document.createElement('button')
          tab.type = 'button'
          tab.dataset.angle = i
          tab.setAttribute('aria-label', 'View ' + (i + 1) + ' · ' + name)
          tab.innerHTML = `<canvas width="256" height="144" aria-hidden="true"></canvas><span><b>${i + 1}</b>${name}</span>`
          thumbs.append(tab)
          clip.ctx = tab.querySelector('canvas').getContext('2d', { alpha: false })
          clip.tab = tab
          listen(tab, 'click', () => focusAngle(i), signal)
        }
        listen(
          tile,
          'click',
          (e) => {
            if (!ready || around?.active || tile.classList.contains('ra-immersive')) return
            if (journey?.active) toggleJourney()
            else if (grid) focusAngle(i)
            else if (collapsed) collapse(false)
            else if (e.target !== label) play()
          },
          signal,
        )
        listen(video, 'seeked', () => paint(clip), signal)
        listen(
          video,
          'ended',
          () => {
            if (playing) seek(duration)
          },
          signal,
        )
        listen(
          video,
          'error',
          () => {
            if (ready) problem(error)
          },
          signal,
        )
        return clip
      })
      await Promise.all(clips.map(({ video }, i) => openClip(video, files[i], signal, preview?.sources[i])))
      if (signal.aborted) return
      duration = Math.min(...clips.map((clip) => clip.video.duration))
      $('.rp-message').textContent = ''
      if (data && (data.route[0].t > 0.25 || Math.abs(data.route.at(-1).t - duration) > 0.25)) {
        return problem('Route timing differs from these videos. Choose the matching full-length clips.')
      }
      range.max = String(duration)
      $('#rp-end').textContent = clock(duration)
      entry.hidden = true
      stage.hidden = false
      stage.dataset.count = clips.length
      ready = true
      if (clips.length === 1) offerPanorama(clips[0].video, $('.rp-pan'), signal)
      if (clips.some((clip) => clip.video.duration - duration > 0.5)) {
        $('.rp-notice').textContent = 'Playing the shared duration of all views.'
      }
      if (clips.length === 4) around = surround(root, stage, clips, focusAngle, signal)
      if (data) {
        const backs = clips.filter((c) => c.name === 'Rear')
        const rear = data.relative ? clips[0] : backs.length === 1 ? backs[0] : null
        journey = mountJourney(
          root,
          data,
          seek,
          signal,
          rear && {
            aspect: rear.video.videoWidth / rear.video.videoHeight,
            focus: () => focusAngle(clips.indexOf(rear)),
          },
          () => {
            if (playing) {
              paused()
              seek(range.valueAsNumber)
            }
          },
        )
        journey.show(true)
        if (data.relative) $('#rp-mute').hidden = true
        if (preview) {
          selected = Math.max(
            0,
            clips.findIndex((c) => c.name === 'Rear'),
          )
          $('#rp-mute').hidden = !!preview.silent
        }
      }
      updateTime(0)
      if (data?.relative) journey.go((data.segments[0].start + data.segments[0].end) / 2, true)
      else if (preview?.start != null) journey.go(preview.start, preview.compare)
      if (preview?.camera || preview?.overview) journey.setView(preview.camera)
      paused()
      collapse(false)
      layout()
      root.focus({ preventScroll: true })
      preview?.ready?.()
    } catch {
      if (!signal.aborted) problem(error)
    }
  }

  const toggleGrid = () => {
    if (ready && clips.length > 1) {
      journey?.show(false)
      around?.show(false)
      grid = !grid
      layout()
    }
  }
  const toggleFit = () => {
    if (ready && !around?.active && !journey?.active) {
      fitted = !fitted
      layout()
    }
  }
  const toggleSound = () => {
    if (ready && !$('#rp-mute').hidden) {
      sound = !sound
      layout()
    }
  }
  const skip = (d) => seek(Number(range.value) + d)
  const save = $('.rp-save')
  const feature = $('#rp-feature')
  const download = $('#rp-download')
  let markTime = 0
  listen($('#rp-pin'), 'click', () => {
    if (!ready || localPreview || save.open) return
    paused()
    markTime = Math.min(Math.floor(duration * 10), Math.round(range.valueAsNumber * 10)) / 10
    $('.rp-point').textContent = markTime.toFixed(1) + ' seconds into the source recording.'
    $('.rp-error').textContent = ''
    feature.value = ''
    download.disabled = true
    save.showModal()
  })
  listen($('#rp-cancel'), 'click', () => save.close())
  listen(feature, 'change', () => {
    download.disabled = !feature.value
  })
  listen(download, 'click', async () => {
    if (!ready || localPreview || !feature.value || !save.open || download.disabled) return
    const { signal } = session
    const moment = markTime
    const choice = feature.value
    download.disabled = true
    try {
      const fingerprint = await driveFingerprint(clips.map((c) => c.file))
      if (signal.aborted || !save.open || choice !== feature.value || moment !== markTime) return
      const data = { schema: 'road-atlas/bookmark/1', fingerprint, moment, feature: choice }
      const link = document.createElement('a')
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
      link.href = url
      link.download = 'road-atlas-' + moment.toFixed(1) + 's.bookmark.json'
      save.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
      save.close()
    } catch (e) {
      if (!signal.aborted && save.open) {
        $('.rp-error').textContent = e.message
        download.disabled = false
      }
    }
  })
  listen($('#rp-choose'), 'click', () => input.click())
  listen($('#rp-open'), 'click', () => input.click())
  listen(input, 'change', () => {
    const files = Array.from(input.files)
    input.value = ''
    load(files)
  })
  listen($('#rp-close'), 'click', close)
  listen($('#rp-play'), 'click', play)
  listen($('#rp-hide'), 'click', () => {
    collapse(!collapsed)
    if (!collapsed) layout()
  })
  listen($('#rp-around'), 'click', toggleAround)
  listen($('#rp-journey'), 'click', toggleJourney)
  listen($('#rp-grid'), 'click', toggleGrid)
  listen($('#rp-fit'), 'click', toggleFit)
  listen($('#rp-mute'), 'click', toggleSound)
  listen($('#rp-back'), 'click', () => skip(-5))
  listen($('#rp-ahead'), 'click', () => skip(5))
  listen(range, 'input', () => seek(range.valueAsNumber))
  listen(document, 'visibilitychange', () => {
    if (document.hidden && playing) paused()
  })
  listen(document, 'keydown', (e) => {
    if (save.open || root.querySelector('.j-gps[open]')) return
    if (e.target.id === 'rp-seek' && e.key.startsWith('Arrow')) return
    if (!ready || e.defaultPrevented || e.metaKey || e.shiftKey || e.altKey || e.ctrlKey || !root.isConnected)
      return
    const key = e.key.toLowerCase()
    if (key === ' ' && e.target instanceof HTMLButtonElement) return
    if (/^[1-4]$/.test(key)) focusAngle(Number(key) - 1)
    else if (key === 'l' && around) toggleAround()
    else if (key === 'c' && journey?.active) {
      const button = $('#j-compare')
      if (!button.hidden) button.click()
    } else if (key === 'r' && journey) toggleJourney()
    else if (key === 'g') toggleGrid()
    else if (key === 'm') toggleSound()
    else if (key === 'f') toggleFit()
    else if (key === 'h') $('#rp-hide').click()
    else if (key === ' ' || key === 'k') play()
    else if (key === 'arrowleft') skip(-5)
    else if (key === 'arrowright') skip(5)
    else return
    e.preventDefault()
  })
  for (const event of ['dragover', 'dragleave', 'drop']) {
    listen(root, event, (e) => {
      e.preventDefault()
      if (event === 'dragleave' && root.contains(e.relatedTarget)) return
      root.classList.toggle('rp-drag', event === 'dragover')
      if (event === 'drop') load(Array.from(e.dataTransfer.files))
    })
  }
  reset()
  $('#rp-choose').focus({ preventScroll: true })
  if (localPreview?.pair && location.protocol === 'file:') load(localPreview.pair)
  else if (
    localPreview &&
    location.protocol === 'file:' &&
    localPreview.sources.every((url) => /^media\/[a-z]+\.mp4$/i.test(url))
  ) {
    load(
      localPreview.sources.map((name) => ({ name, size: 1 })),
      localPreview,
    )
  }
  return () => {
    lifetime.abort()
    reset()
    root.remove()
  }
}
