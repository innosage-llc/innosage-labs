import { readBookmark } from './bookmark.js'
import { parseTrack } from './locate.js'
import { gpsHint } from './gps-hints.js'
import { gpsLayout } from './route-gps.js'
import { offerPanorama } from './panorama.js'
import { driveFingerprint } from './identity.js'
export { driveFingerprint }

const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}

function clock(seconds) {
  const deci = Math.round(seconds * 10)
  return (
    String(Math.floor(deci / 600)).padStart(2, '0') + ':' + ((deci % 600) / 10).toFixed(1).padStart(4, '0')
  )
}

function waitVideo(video, event, signal) {
  return new Promise((resolve, reject) => {
    const end = (error) => {
      clearTimeout(timer)
      video.removeEventListener(event, ready)
      video.removeEventListener('error', fail)
      signal.removeEventListener('abort', fail)
      if (error) reject(new Error('This clip could not be decoded. Try an H.264 MP4 in this browser.'))
      else resolve()
    }
    const ready = () => end(false),
      fail = () => end(true)
    const timer = setTimeout(fail, 20000)
    video.addEventListener(event, ready)
    video.addEventListener('error', fail)
    signal.addEventListener('abort', fail)
    if (signal.aborted || video.error) fail()
  })
}

const choices = {
  feature: { crosswalk: 'Crosswalk', lane: 'Lane markings', surface: 'Road surface', sign: 'Road sign' },
  condition: { uncertain: 'Uncertain', visible: 'Visible', obscured: 'Obscured' },
  approach: { unknown: 'Unknown', N: 'Northbound', E: 'Eastbound', S: 'Southbound', W: 'Westbound' },
  weather: { unknown: 'Unknown', dry: 'Dry', rain: 'Rain', snow: 'Snow', fog: 'Fog' },
  light: { unknown: 'Unknown', day: 'Day', dusk: 'Dusk', night: 'Night' },
  source: {
    unplaced: 'Place later',
    neighbor: 'Simulated neighbor',
    manual: 'Approximate coordinates',
    gps: 'GPS file',
    revisit: 'Existing place',
  },
}

function coarse(lat, lon) {
  return { lat: Number(lat.toFixed(2)), lon: Number(lon.toFixed(2)) }
}
const position = (p) => p.lat.toFixed(2) + '°, ' + p.lon.toFixed(2) + '°'

function abstractFrame(videos) {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 48
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const bars = Array(32).fill(0)
  for (const video of videos) {
    ctx.drawImage(video, 0, video.videoHeight * 0.1, video.videoWidth, video.videoHeight * 0.7, 0, 0, 128, 48)
    const pixels = ctx.getImageData(0, 0, 128, 48).data
    for (let i = 0; i < pixels.length; i += 4) {
      bars[(i >>> 4) % 32] += 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]
    }
  }
  canvas.width = 0
  return bars.map((v) => Math.round(v / (4 * 48 * videos.length * 17)))
}

export function mountEditor(
  element,
  { api, state, drive, visit, place, restore, neighbor, fromRoute, done, cancel },
) {
  const seed = restore || visit
  const prior = state.mine.find((v) => v.id === visit?.id) || visit
  const publishedNeighbors = new Set(state.neighbors?.map((v) => v.id))
  const neighboringDrives = new Set(
    state.mine
      .filter(
        (v) =>
          v.id !== visit?.id &&
          (publishedNeighbors.has(v.id) || (v.source === 'neighbor' && v.status === 'pending')),
      )
      .map((v) => v.driveId),
  )
  let identity = drive || state.drives.find((d) => d.id === visit?.driveId)
  let moment = seed?.moment ?? 0,
    profile = seed?.profile ?? null
  let videos = [],
    media = new AbortController(),
    seek = new AbortController()
  let playing = false,
    busy = false,
    closed = false,
    pending = false,
    seeking = false
  let seconds = identity?.duration || 0,
    seekTimer,
    trackToken = 0,
    trackFile = null
  let embedded = false
  let track = null,
    trackError = '',
    fileLoading = false,
    trackText = ''
  const places = new Map()
  for (const item of [
    ...state.live.map((v) => v.place && { ...v.place, feature: v.feature }),
    seed?.place && { ...seed.place, feature: seed.feature },
    place,
  ]) {
    if (item?.id) places.set(item.id, item)
  }

  // Only static template text enters innerHTML. All variable content is text or a property.
  const root = document.createElement('div')
  root.className = 'ra-editor'
  root.innerHTML = `
    <header>
      <span class="ra-kicker" data-role="caption"></span>
      <h2 id="ra-heading"></h2>
      <p data-role="intro"></p>
    </header>
    <section aria-label="Drive and moment">
      <div class="ra-row">
        <h3>Recording</h3>
        <span class="ra-chip">Local preview</span>
      </div>
      <label class="ra-drop" for="ra-clips">
        <span aria-hidden="true" class="ra-add">＋</span>
        <span><strong data-role="cliplabel"></strong><small>One to four clips that start together</small></span>
        <input type="file" id="ra-clips" multiple accept="video/*,.mov,.mp4,.webm,.m4v">
      </label>
      <p class="ra-status" role="status" data-role="media"></p>
      <div class="ra-panorama" data-role="panorama" hidden>
        <button type="button" id="ra-panorama" aria-pressed="false">360° view</button>
        <button type="button" id="ra-recenter" hidden>Recenter</button>
        <small role="status"></small>
      </div>
      <div class="ra-videos" data-role="videos" hidden></div>
      <div class="ra-scrub" data-role="scrub" hidden>
        <button type="button" id="ra-play">Play</button>
        <input aria-label="Scrub all views" id="ra-moment" type="range" min="0" max="1" step="0.1" value="0">
        <label class="ra-time"><input id="ra-seconds" aria-label="Moment in seconds" type="number" step="0.1" min="0" value="0"> s</label>
      </div>
      <div data-role="pointer" hidden>
        <label>Load a local bookmark (optional)
          <input type="file" id="ra-bookmark" accept=".json">
        </label>
        <small role="status" data-role="bookmark-status"></small>
      </div>
      <div class="ra-beat" data-role="beat" hidden>
        <div><strong data-role="clock"></strong><small data-role="length"></small></div>
        <div class="ra-bars" role="img" aria-label="32 brightness levels from the selected moment" data-role="bars"></div>
      </div>
    </section>
    <section aria-label="Observation details">
      <h3>What did you see?</h3>
      <div class="ra-grid">
        <label>Capture day<input id="ra-day" type="date" min="1900-01-01" required></label>
        <label>Feature<select id="ra-feature"></select></label>
        <label>Visibility<select id="ra-condition"></select></label>
        <label>Direction of travel<select id="ra-approach"></select></label>
        <label>Weather<select id="ra-weather"></select></label>
        <label>Light<select id="ra-light"></select></label>
      </div>
    </section>
    <section aria-label="Location">
      <div class="ra-row"><h3>Where was it?</h3><span class="ra-chip" data-role="precision"></span></div>
      <div class="ra-pair">
        <label>Location source<select id="ra-source"></select></label>
        <label data-role="titlebox" hidden>Place name<input id="ra-title" placeholder="Public crossing or landmark" maxlength="48" autocomplete="off"></label>
        <label data-role="existingbox" hidden>Join this place<select id="ra-existing"></select></label>
      </div>
      <div class="ra-neighbor" data-role="neighbor" hidden>
        <div>
          <strong>No GPS? Ride beside another drive</strong>
          <small id="ra-neighbor-info">After independent review, members can explore your observation beside another drive. This simulated route stays off the geographic map and never counts as a revisit. You can add GPS later.</small>
        </div>
        <button type="button" id="ra-neighbor" aria-describedby="ra-neighbor-info">Use simulated route</button>
      </div>
      <div class="ra-pair" data-role="manual" hidden>
        <label>Latitude<input id="ra-lat" type="number" step="any" min="-90" max="90" placeholder="−90 to 90"></label>
        <label>Longitude<input id="ra-lon" type="number" step="any" min="-180" max="180" placeholder="−180 to 180"></label>
      </div>
      <div data-role="gps" hidden>
        <div class="ra-pair">
          <label>Video start with time zone<input id="ra-start" type="text" placeholder="2025-01-01T10:00:00+02:00" autocomplete="off" spellcheck="false"></label>
          <label>Clock correction in seconds<input id="ra-offset" type="number" step="any" value="0"></label>
        </div>
        <label class="ra-drop" for="ra-track">
          <span aria-hidden="true" class="ra-add">＋</span>
          <span><strong>Choose a GPS track</strong><small>GPX, CSV or JSON · Up to 8 MiB</small></span>
          <input id="ra-track" type="file" accept=".gpx,.csv,.json">
        </label>
        <small>GPX and other absolute times need a zoned start. For relative seconds use t, lat, lon. A positive correction moves fixes later in the video. We use the last recorded fix within the current segment and round it to 0.01° before sharing.</small>
      </div>
      <p class="ra-status" data-role="placement" aria-live="polite"></p>
      <p class="ra-warning" data-role="removal" aria-live="polite"></p>
    </section>
    <section class="ra-preview" aria-label="Contribution preview">
      <h3>Record preview</h3>
      <p class="ra-claim" data-role="summary"></p>
      <p data-role="outgoing"></p>
      <small>Video, audio, filenames, precise fixes and clock times stay on this device. Avoid addresses, personal names and sensitive places.</small>
      <label class="ra-check"><input id="ra-consent" type="checkbox">
        <span>I have permission to share the structured record and brightness profile under CC BY 4.0 after review. Others may reuse them with credit. No original media is licensed or sent.</span>
      </label>
    </section>
    <div class="ra-actions">
      <p class="ra-status" role="alert" data-role="error" tabindex="-1"></p>
      <div class="ra-buttons">
        <button type="button" id="ra-cancel">Cancel</button>
        <button type="button" id="ra-private">Save privately</button>
        <button type="button" id="ra-submit" class="primary">Submit for review</button>
      </div>
    </div>`
  element.replaceChildren(root)
  const $ = (id) => root.querySelector('#ra-' + id)
  const part = (role) => root.querySelector('[data-role="' + role + '"]')
  const status = (role, text, error = false) => {
    part(role).textContent = text
    part(role).classList.toggle('ra-warning', error)
  }
  function option(list, value, text) {
    const node = document.createElement('option')
    node.value = value
    node.textContent = text
    list.append(node)
  }
  part('caption').textContent = restore
    ? 'Version history'
    : visit
      ? 'Your observation'
      : 'Field contribution'
  $('heading').textContent = restore
    ? 'Restore an earlier record'
    : visit
      ? 'Edit observation'
      : place
        ? 'Revisit this place'
        : identity
          ? 'Add another moment'
          : 'Add a drive'
  part('intro').textContent = publishedNeighbors.has(visit?.id)
    ? 'Your approved simulation stays visible during review. Saving with any other location source removes it immediately.'
    : visit?.publishedRevision
      ? 'The approved version stays public until a reviewer accepts your changes or you withdraw it.'
      : visit
        ? 'Correct the details or attach a track. The saved brightness profile stays with this moment.'
        : 'Review after parking. Choose a moment and save privately, even if the location comes later.'
  part('cliplabel').textContent = visit
    ? 'Reopen the same clips to change the moment'
    : identity
      ? 'Reselect all clips for this drive'
      : 'Choose clips or drop them here'
  for (const [key, values] of Object.entries(choices)) {
    for (const [value, label] of Object.entries(values)) option($(key), value, label)
    if (seed?.[key]) $(key).value = seed[key]
  }
  option($('existing'), '', 'Choose a place')
  for (const p of places.values()) {
    option($('existing'), p.id, p.title + ' · ' + choices.feature[p.feature] + ' · ' + position(p))
  }
  $('day').value = seed?.day || ''
  $('day').max = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  $('source').value = place
    ? 'revisit'
    : seed?.source || (fromRoute?.gps ? 'gps' : neighbor ? 'neighbor' : 'unplaced')
  $('existing').value = place?.id || seed?.place?.id || ''
  $('title').value = seed?.place?.title || ''
  $('lat').value = seed?.place?.lat ?? ''
  $('lon').value = seed?.place?.lon ?? ''
  const bars = Array.from({ length: 32 }, () => part('bars').appendChild(document.createElement('i')))

  function neighborBlock() {
    if (trackFile || fileLoading || trackError || track)
      return 'A GPS track is attached. Check its timing and fixes before sharing.'
    if (embedded) return 'Possible location or telemetry tags. Export a timed GPS track to place this drive.'
    if (identity?.hasPlacement || drive?.hasPlacement)
      return 'This drive already has GPS history. Simulated routes are unavailable.'
    if (prior?.hasPlacement || prior?.place || seed?.place)
      return 'This observation has a location history. Simulated routes are unavailable.'
    if (neighboringDrives.has(identity?.id))
      return 'This drive already has a simulated neighbor in review or on display. Edit that observation in My drives.'
    return ''
  }

  function location() {
    const source = $('source').value
    if (source === 'unplaced') return null
    if (source === 'neighbor') {
      const blocked = neighborBlock()
      assert(!blocked, blocked)
      return null
    }
    if (source === 'revisit') {
      const existing = places.get($('existing').value)
      assert(existing, 'Select an existing place to revisit.')
      const { id, title, lat, lon } = existing
      return { id, title, ...coarse(lat, lon) }
    }
    let coords
    if (source === 'gps') {
      assert(!fileLoading, 'Reading your track…')
      assert(!trackError, trackError)
      if (track) {
        const fix = track.at(moment)
        assert(fix, 'No supported GPS fix here. Check timing, gaps or a different moment.')
        coords = coarse(fix.lat, fix.lon)
      } else {
        assert(
          !trackFile &&
            seed?.source === 'gps' &&
            seed.place &&
            seed.moment === moment &&
            seed.day === $('day').value &&
            !$('start').value &&
            $('offset').valueAsNumber === 0,
          'Attach a track for this moment or save without a location.',
        )
        coords = coarse(seed.place.lat, seed.place.lon)
      }
    } else {
      const lat = $('lat').valueAsNumber,
        lon = $('lon').valueAsNumber
      assert(Math.abs(lat) <= 90 && Math.abs(lon) <= 180, 'Enter latitude and longitude in decimal degrees.')
      coords = coarse(lat, lon)
    }
    const title = $('title').value.trim()
    assert(
      /^\p{L}[\p{L} '\u2019-]{1,47}$/u.test(title),
      'Use a 2–48 character place name with letters, spaces, apostrophes or hyphens.',
    )
    const old = seed?.place
    const unchanged =
      old &&
      old.title === title &&
      old.lat === coords.lat &&
      old.lon === coords.lon &&
      seed.feature === $('feature').value
    return { id: unchanged ? old.id : null, title, ...coords }
  }

  function sync() {
    const blocked = neighborBlock()
    $('source').querySelector('option[value="neighbor"]').disabled = !!blocked
    // A clip fingerprint may resolve to a known drive after the editor opens.
    if (blocked && $('source').value === 'neighbor') {
      $('source').value = 'unplaced'
      $('consent').checked = false
    }
    const source = $('source').value
    const simulated = source === 'neighbor'
    const unplaced = source === 'unplaced'
    const existing = source === 'revisit' && places.get($('existing').value)
    $('feature').disabled = !!existing
    if (existing) $('feature').value = existing.feature
    part('existingbox').hidden = source !== 'revisit'
    part('manual').hidden = source !== 'manual'
    part('gps').hidden = source !== 'gps'
    part('titlebox').hidden = source !== 'manual' && source !== 'gps'
    part('precision').textContent = simulated ? 'Simulation only' : unplaced ? 'No pin' : '0.01° precision'
    part('neighbor').hidden = !!blocked || !(unplaced || simulated)
    $('neighbor').disabled = !!blocked
    $('neighbor').setAttribute('aria-pressed', String(simulated))
    part('removal').textContent =
      (!simulated && publishedNeighbors.has(visit?.id)) ||
      (source === 'gps' && neighboringDrives.has(identity?.id))
        ? 'Saving now removes this drive’s simulated neighbor and any attached 3D, even if you save privately.'
        : ''
    let p,
      message,
      problem = false
    try {
      p = location()
      if (simulated) message = 'Submit for separate review or keep a private draft. No coordinates are sent.'
      else if (!p) message = blocked || 'Private until you choose a location source and submit for review.'
      else
        message =
          (p.id ? 'Existing place · ' : 'New place · ') +
          position(p) +
          (source === 'gps'
            ? track
              ? ' · Recorded fix at ' + clock(track.at(moment).t) + ' · Check against the video.'
              : ' · Saved GPS placement'
            : '')
    } catch (e) {
      problem = true
      message = e.message
      // Let the user inspect a newly loaded fix before naming the crossing.
      const fix = source === 'gps' && track?.at(moment)
      if (fix) message = position(coarse(fix.lat, fix.lon)) + ' · ' + message
    }
    status('placement', message, problem)
    const ready = !busy && !pending && !playing && !seeking && !!identity && !!profile
    $('private').disabled = !ready || problem
    $('submit').disabled = !ready || problem || (!p && !simulated) || !$('consent').checked
    $('cancel').disabled = busy
    part('scrub').hidden = !videos.length || pending
    part('pointer').hidden = !videos.length || pending || !!seed
    $('bookmark').disabled = busy || playing || pending
    part('beat').hidden = !identity
    part('length').textContent = identity
      ? identity.cameras + ' view' + (identity.cameras === 1 ? '' : 's') + ' · ' + clock(identity.duration)
      : ''
    part('clock').textContent = clock(moment)
    bars.forEach((b, i) => (b.style.height = (profile ? 8 + profile[i] * 6 : 8) + '%'))
    part('bars').hidden = !profile
    const labels = ['feature', 'condition', 'approach', 'weather', 'light'].map((k) => choices[k][$(k).value])
    part('summary').textContent = [
      p?.title || (problem ? 'Check location' : simulated ? choices.source.neighbor : 'Unplaced'),
      $('day').value || 'Choose a day',
      ...labels.filter((x) => x !== 'Unknown'),
    ].join(' · ')
    part('outgoing').textContent = identity
      ? 'Saved with drive ' +
        identity.fingerprint.slice(0, 8) +
        '… · ' +
        clock(moment) +
        ' · 32 brightness values, camera count, duration and location source.'
      : 'The record includes a sampled clip fingerprint and a 32-bar brightness profile.'
  }

  function revise() {
    $('consent').checked = false
    status('error', '')
    sync()
  }

  function align() {
    track = null
    trackError = ''
    if (trackText) {
      try {
        const points = parseTrack(trackText, {
          videoStartUtc: $('start').value.trim() || null,
          offsetS: $('offset').value,
        })
        assert(identity, 'Choose clips to check GPS alignment.')
        track = gpsLayout([{ points, duration: seconds }])[0]
      } catch (e) {
        trackError = e.message
      }
    } else if (trackFile && !fileLoading) trackError = 'Could not read this track. Choose another file.'
    revise()
  }

  $('track').onchange = () => attachTrack($('track').files[0])
  async function attachTrack(file) {
    const token = ++trackToken
    trackFile = file
    fileLoading = !!trackFile
    trackText = ''
    align()
    if (!trackFile) return
    try {
      assert(trackFile.size <= 8 * 1024 * 1024, 'Choose a GPS track under 8 MiB.')
      const text = await trackFile.text()
      if (closed || token !== trackToken) return
      trackText = text
      fileLoading = false
      align()
    } catch {
      if (closed || token !== trackToken) return
      fileLoading = false
      trackError = 'Choose a readable GPS file up to 8 MiB.'
      revise()
    }
  }
  for (const id of ['start', 'offset']) $(id).oninput = align
  for (const id of [
    'day',
    'source',
    'feature',
    'condition',
    'weather',
    'light',
    'approach',
    'title',
    'lat',
    'lon',
    'existing',
  ])
    $(id).oninput = revise
  $('consent').onchange = sync
  $('neighbor').onclick = () => {
    $('source').value = $('source').value === 'neighbor' ? 'unplaced' : 'neighbor'
    revise()
  }

  function pause() {
    playing = false
    $('play').textContent = 'Play'
    for (const v of videos) v.pause()
  }
  function release() {
    clearTimeout(seekTimer)
    pause()
    seek.abort()
    media.abort()
    for (const v of videos) {
      const url = v.src
      v.removeAttribute('src')
      v.load()
      URL.revokeObjectURL(url)
    }
    videos = []
    part('videos').replaceChildren()
    part('videos').hidden = true
    seeking = false
  }
  function showTime(t) {
    moment = Math.min(seconds, Math.max(0, Math.round(t * 10) / 10))
    $('moment').value = $('seconds').value = String(moment)
    part('clock').textContent = clock(moment)
  }
  function scrub(t) {
    if (pending || !videos.length || closed || busy) return
    pause()
    seek.abort()
    seek = new AbortController()
    const { signal } = seek
    clearTimeout(seekTimer)
    showTime(t)
    profile = null
    seeking = true
    revise()
    seekTimer = setTimeout(async () => {
      try {
        await Promise.all(
          videos.map(async (v) => {
            const target = Math.min(moment, Math.max(0, v.duration - 0.001))
            if (!v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - target) < 0.001) return
            const ready = waitVideo(v, 'seeked', signal)
            v.currentTime = target
            await ready
          }),
        )
        if (signal.aborted) return
        profile = abstractFrame(videos)
        status(
          'media',
          videos.length === 1
            ? 'Scrub to choose a moment.'
            : 'All views are aligned by elapsed time. Scrub to choose a moment.',
        )
      } catch {
        if (!signal.aborted)
          status(
            'media',
            'Could not read this frame. Choose another moment or try a different encoding.',
            true,
          )
      } finally {
        if (!signal.aborted) {
          seeking = false
          sync()
        }
      }
    }, 55)
  }

  const requested = identity
  let opened = false
  async function load(files, initialMoment = 0) {
    if (closed || busy || !files.length) return
    release()
    if (opened && !requested && trackFile) {
      trackToken++
      trackFile = track = null
      fileLoading = false
      trackText = trackError = ''
      $('track').value = ''
      $('start').value = ''
      $('offset').value = '0'
    }
    opened = true
    media = new AbortController()
    const { signal } = media
    profile = null
    identity = null
    track = null
    pending = true
    revise()
    status('bookmark-status', '')
    status('media', 'Checking clips on this device…')
    try {
      assert(files.length <= 4, 'Choose no more than four co-starting views.')
      assert(
        files.every((f) => /^video\//.test(f.type) || /\.(?:mov|mp4|m4v|webm)$/i.test(f.name)),
        'Use local MP4, MOV or WebM clips.',
      )
      const [fingerprint, hints] = await Promise.all([
        driveFingerprint(files),
        Promise.all(files.map(gpsHint)),
      ])
      if (signal.aborted) return
      assert(
        !requested || requested.fingerprint === fingerprint,
        'These clips differ from the saved drive. Choose its original views.',
      )
      embedded = hints.some(Boolean)
      const known = state.drives.find((d) => d.fingerprint === fingerprint)
      await Promise.all(
        files.map(async (file, i) => {
          const video = document.createElement('video')
          videos.push(video)
          video.muted = true
          video.playsInline = true
          video.preload = 'auto'
          video.setAttribute('aria-label', 'View ' + (i + 1))
          const ready = waitVideo(video, 'loadeddata', signal)
          video.src = URL.createObjectURL(file)
          part('videos').append(video)
          await ready
          assert(
            video.videoWidth &&
              Number.isFinite(video.duration) &&
              video.duration > 0 &&
              video.duration <= 86400,
            'Each clip needs a readable video stream lasting up to one day.',
          )
        }),
      )
      if (signal.aborted) return
      seconds = Math.min(...videos.map((v) => v.duration))
      identity = known || requested || { fingerprint, cameras: videos.length, duration: Math.ceil(seconds) }
      seconds = Math.floor(Math.min(identity.duration, seconds) * 10) / 10
      $('moment').max = $('seconds').max = String(seconds)
      part('videos').hidden = false
      if (videos.length === 1) offerPanorama(videos[0], part('panorama'), signal)
      videos[0].ontimeupdate = () => {
        if (signal.aborted || !playing) return
        const time = videos[0].currentTime
        if (time >= seconds) return scrub(seconds)
        showTime(time)
        for (const follower of videos.slice(1))
          if (Math.abs(follower.currentTime - time) > 0.16) follower.currentTime = time
      }
      for (const v of videos)
        v.onended = () => {
          if (!signal.aborted && playing) scrub(seconds)
        }
      pending = false
      if (trackText) align()
      scrub(seed?.moment ?? initialMoment)
    } catch (e) {
      if (signal.aborted) return
      release()
      identity = requested
      seconds = identity?.duration || 0
      profile = seed?.profile ?? null
      moment = seed?.moment ?? 0
      pending = false
      status('media', e instanceof DOMException ? 'Cannot decode the selected clips.' : e.message, true)
      if (trackText) align()
      else sync()
    }
  }
  let reading = 0
  $('bookmark').onchange = async () => {
    const file = $('bookmark').files[0]
    $('bookmark').value = ''
    if (!file || !identity || !videos.length || seed || busy || pending || closed) return
    const { signal } = media
    const order = ++reading
    try {
      assert(file.size <= 1024, 'Choose a bookmark under 1 KiB.')
      const text = await file.text()
      if (signal.aborted || order !== reading || closed || busy || pending) return
      const mark = readBookmark(text, identity.fingerprint, seconds)
      const target = places.get($('existing').value)
      if ($('source').value === 'revisit' && target?.feature && mark.feature !== target.feature)
        throw new Error('This feature differs from the selected place. Check your bookmark.')
      $('feature').value = mark.feature
      $('condition').value = 'uncertain'
      scrub(mark.moment)
      status(
        'bookmark-status',
        'Loaded ' + clock(mark.moment) + '. Verify the feature, visibility, capture day and location.',
      )
    } catch (e) {
      if (!signal.aborted && order === reading && !closed) status('bookmark-status', e.message, true)
    }
  }
  $('clips').onchange = () => {
    const files = Array.from($('clips').files)
    $('clips').value = ''
    load(files)
  }
  const drop = $('clips').parentNode
  drop.ondragover = (e) => {
    e.preventDefault()
    drop.classList.add('ra-over')
  }
  drop.ondragleave = () => drop.classList.remove('ra-over')
  drop.ondrop = (e) => {
    e.preventDefault()
    drop.classList.remove('ra-over')
    load(Array.from(e.dataTransfer.files))
  }
  $('moment').oninput = () => scrub($('moment').valueAsNumber)
  $('seconds').onchange = () => scrub($('seconds').valueAsNumber || 0)
  $('play').onclick = async () => {
    if (busy || !videos.length || pending) return
    if (playing) return scrub(videos[0].currentTime)
    clearTimeout(seekTimer)
    seek.abort()
    seeking = false
    const { signal } = media
    if (moment >= seconds) showTime(0)
    profile = null
    playing = true
    $('play').textContent = 'Pause'
    revise()
    try {
      await Promise.all(
        videos.map((v) => {
          v.currentTime = moment
          return v.play()
        }),
      )
    } catch {
      if (!signal.aborted && playing) scrub(moment)
    }
  }

  async function save(submit) {
    if (busy || closed || !identity || !profile || pending || seeking || playing) return
    if (!$('day').reportValidity()) return
    try {
      // Construct the wire record explicitly. Never serialize a file, track,
      // absolute timestamp, GPS clock correction or element collection.
      const fields = {
        day: $('day').value,
        moment,
        profile: [...profile],
        source: $('source').value,
        feature: $('feature').value,
        condition: $('condition').value,
        approach: $('approach').value,
        light: $('light').value,
        weather: $('weather').value,
        place: location(),
      }
      const consent = submit && $('consent').checked
      assert(
        !submit || (consent && (fields.place || fields.source === 'neighbor')),
        'Choose a location source and confirm sharing rights before submitting.',
      )
      busy = true
      root.inert = true
      sync()
      status('error', submit ? 'Submitting for review…' : 'Saving privately…')
      if (!identity.id) {
        const { fingerprint, cameras, duration } = identity
        const response = await api('drive', { fingerprint, cameras, duration })
        if (closed) return
        identity = response.drive
      }
      const result = await api('save', {
        id: visit?.id ?? null,
        driveId: identity.id,
        base: visit?.revision ?? 0,
        submit,
        consent,
        fields,
      })
      if (!closed) done(result.visit)
    } catch (e) {
      if (closed) return
      busy = false
      root.inert = false
      sync()
      status('error', e.message, true)
      part('error').focus()
    }
  }
  $('cancel').onclick = cancel
  $('private').onclick = () => save(false)
  $('submit').onclick = () => save(true)
  sync()
  if (fromRoute) {
    $('start').value = fromRoute.start || ''
    $('offset').value = fromRoute.offset || '0'
    if (fromRoute.track) attachTrack(fromRoute.track)
    load([fromRoute.file], fromRoute.seconds)
  }

  return () => {
    closed = true
    trackToken++
    track = null
    trackText = ''
    trackFile = null
    release()
    root.remove()
  }
}
