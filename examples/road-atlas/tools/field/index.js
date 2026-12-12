;(() => {
  'use strict'
  const $ = (id) => document.getElementById(id)
  const initial = window.FIELD
  const template = document.querySelector('main').cloneNode(true)
  const picker = $('choose')
  let session = new AbortController(),
    urls = [],
    busy = false
  const status = (msg) => ($('loadStatus').textContent = msg)
  const release = () => {
    session.abort()
    for (const video of document.querySelectorAll('main video')) {
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
    urls.forEach((s) => URL.revokeObjectURL(s))
    urls = []
  }
  function replace(data) {
    release()
    document.querySelector('main').replaceWith(template.cloneNode(true))
    session = new AbortController()
    $('restore').hidden = !data.direct
    $('restore').textContent = initial.demo ? 'Back to sample' : 'Back to preview'
    if (data.direct) urls = data.views.map((v) => v.src)
    mount(data, session.signal)
  }
  const inspect = (src) =>
    new Promise((resolve, reject) => {
      const v = document.createElement('video')
      const timer = setTimeout(() => end(false), 18000)
      function end(ok) {
        const metadata = { duration: v.duration, width: v.videoWidth, height: v.videoHeight }
        clearTimeout(timer)
        v.onloadeddata = v.onerror = null
        v.removeAttribute('src')
        v.load()
        if (
          ok &&
          metadata.width &&
          metadata.height &&
          Number.isFinite(metadata.duration) &&
          metadata.duration >= 1 &&
          metadata.duration <= 86400
        )
          resolve(metadata)
        else reject(Error('Cannot decode one of these clips. Try an H.264 MP4 or use the local FFmpeg tool.'))
      }
      v.muted = true
      v.playsInline = true
      v.preload = 'auto'
      v.onloadeddata = () => end(true)
      v.onerror = () => end(false)
      v.src = src
    })
  $('bring').onclick = () => {
    if (!busy) picker.click()
  }
  $('restore').onclick = () => {
    if (!busy) {
      replace(initial)
      status('')
    }
  }
  picker.onchange = async () => {
    const files = Array.from(picker.files)
    picker.value = ''
    if (!files.length || busy) return
    busy = true
    $('bring').disabled = $('restore').disabled = true
    const candidates = []
    const check = (value, reason) => {
      if (!value) throw Error(reason)
    }
    try {
      check(
        files.length <= 4 && files.every((f) => f.size && /\.(mp4|mov|m4v|webm)$/i.test(f.name)),
        'Select one to four co-starting MP4, MOV, M4V or WebM clips. Export raw 360 projects first.',
      )
      status('Checking clips locally. Nothing is uploaded.')
      const views = files.map((f, i) => {
        const face = f.name.match(/(?:^|[^a-z])(front|right|back|rear|left)(?=[^a-z]|$)/i)?.[1]?.toLowerCase()
        const label =
          face === 'back' ? 'Rear' : face ? face[0].toUpperCase() + face.slice(1) : 'View ' + (i + 1)
        const src = URL.createObjectURL(f)
        candidates.push(src)
        return { src, label }
      })
      check(
        new Set(views.map((v) => v.label)).size === files.length,
        'Repeated direction. Choose one camera set from one take.',
      )
      const stamps = files
        .map((f) =>
          f.name
            .match(/(?:^|\D)(20\d\d[-_]?\d\d[-_]?\d\d[T _-]?\d\d[-_]?\d\d[-_]?\d\d)(?!\d)/)?.[1]
            ?.replace(/\D/g, ''),
        )
        .filter(Boolean)
      check(new Set(stamps).size <= 1, 'Different recording times. Choose co-starting clips from one take.')
      const metadata = await Promise.all(views.map((v) => inspect(v.src)))
      const durations = metadata.map((v) => v.duration)
      check(
        Math.max(...durations) - Math.min(...durations) <= 2,
        'Durations differ by over two seconds. Check that the clips belong together.',
      )
      const length = Math.floor(Math.min(...durations) * 10) / 10
      const fingerprint = globalThis.crypto?.subtle ? await window.RoadMedia.driveFingerprint(files) : null
      const layout = files.length === 1 ? 'single' : 'multiple'
      replace({
        views,
        direct: true,
        demo: false,
        inputs: files.length,
        codecs: ['unknown'],
        layout,
        start: 0,
        length,
        at: 0,
        fingerprint,
      })
      candidates.length = 0
      status(
        'Your local files · Full common duration · No upload. Check camera order and timing.' +
          (fingerprint ? '' : ' This browser cannot make private bookmarks here. Use the FFmpeg tool.'),
      )
    } catch (e) {
      status(e.message)
      candidates.forEach((s) => URL.revokeObjectURL(s))
    } finally {
      busy = false
      $('bring').disabled = $('restore').disabled = false
    }
  }
  window.addEventListener('pagehide', (e) => {
    if (!e.persisted) release()
  })
  mount(initial, session.signal)
  function mount(data, signal) {
    const { views, length, start } = data,
      film = $('film'),
      bar = $('seek')
    const end = (Math.round(length * 10) - 1) / 10,
      pad = (n) => String(n).padStart(2, '0')
    const clock = (t) => {
      const k = Math.round(t * 10)
      return pad(Math.floor(k / 600)) + ':' + pad(Math.floor(k / 10) % 60) + '.' + (k % 10)
    }
    const absolute = (t) => Math.round((t + start) * 10) / 10
    const clamp = (t) => Math.min(end, Math.max(0, Math.round(t * 10) / 10))
    const times = views.map(() => clamp(data.at - start))
    const pano = data.layout === 'panorama'
    let current = 0,
      independent = false
    const message = (s) => ($('note').textContent = s)
    const set = (el, t) => {
      if (el.readyState && Math.abs(el.currentTime - t) > 0.035) el.currentTime = t
    }
    bar.max = end
    $('tag').textContent = data.demo ? 'Fictional · Local only' : 'Private · Local only'
    $('lens').textContent =
      (pano
        ? 'Four projections from one panorama'
        : views.length === 1
          ? 'One camera'
          : views.length + ' separate cameras') +
      '   /   ' +
      clock(start) +
      ' – ' +
      clock(start + length)
    $('how').textContent = data.demo
      ? 'This is a fictional example. Keep sample bookmarks for a private test. For a real contribution, run the same tool on your recording and choose a useful moment.'
      : 'In an invited pilot, use Add drive or Revisit this place. Select the original video files, load your bookmark and verify the frame. Save privately or confirm a place, rights and review. GPS can come later.'
    if (views.length === 1) {
      $('angles').hidden = true
      $('sync').parentElement.hidden = true
    }
    const others = views.map((view, i) => {
      const b = document.createElement('button'),
        vid = document.createElement('video'),
        name = document.createElement('b')
      b.className = 'angle'
      vid.muted = true
      vid.playsInline = true
      vid.preload = 'auto'
      vid.src = view.src
      vid.onloadeddata = () => set(vid, times[i])
      b.append(vid, name)
      b.onclick = () => choose(i)
      $('angles').append(b)
      return { b, vid, name }
    })
    if (data.direct) {
      $('strip').classList.add('direct')
      $('guide').textContent =
        views.length === 1
          ? 'Choose a time below or scrub to any moment. For a stitched 2:1 image, try the 360° control.'
          : 'Pick a time or scrub the recording. Follow a detail holds a different time for each view.'
      if (views.length === 1)
        film.addEventListener('loadeddata', () => window.RoadMedia.offerPanorama(film, $('sphere'), signal), {
          once: true,
          signal,
        })
    }
    const stamps = Array.from({ length: 9 }, (_, i) => {
      const t = clamp((length * (i + 0.5)) / 9)
      const b = document.createElement('button'),
        im = document.createElement('img')
      im.alt = 'Jump to ' + clock(absolute(t))
      b.title = im.alt
      if (data.direct) b.textContent = clock(t)
      else b.append(im)
      b.onclick = () => seek(t)
      $('strip').append(b)
      return { b, im, t }
    })
    function update(t, playing = false) {
      const seconds = clamp(t)
      if (playing && seconds === times[current]) return
      if (independent) times[current] = seconds
      else times.fill(seconds)
      bar.value = seconds
      $('location').textContent = views[current].label + '   ' + clock(absolute(seconds))
      $('now').textContent = clock(absolute(seconds))
      $('selection').textContent =
        views[current].label + '  ·  ' + absolute(seconds).toFixed(1) + ' s into the original'
      $('hint').textContent = independent
        ? 'Only the active view goes into this bookmark.'
        : 'Check the corresponding feature in the original before sharing.'
      for (const [i, item] of others.entries()) {
        item.b.hidden = i === current
        if (!item.b.hidden && (!playing || Math.abs(times[i] - item.vid.currentTime) > 0.15))
          set(item.vid, times[i])
        item.name.textContent = views[i].label + '  ' + clock(absolute(times[i]))
      }
      const nearest = stamps.reduce((a, b) => (Math.abs(a.t - seconds) <= Math.abs(b.t - seconds) ? a : b))
      stamps.forEach((s) => s.b.setAttribute('aria-current', String(s === nearest)))
    }
    function seek(t) {
      film.pause()
      update(t)
      set(film, times[current])
    }
    function choose(i) {
      film.pause()
      current = i
      if (film.getAttribute('src') !== views[i].src) {
        film.onloadeddata = () => set(film, times[current])
        film.src = views[i].src
      } else set(film, times[i])
      if (!data.direct)
        stamps.forEach((s, n) => (s.im.src = views[i].src.replace('.mp4', '-' + pad(n + 1) + '.jpg')))
      update(times[i])
    }
    function mode(follow) {
      independent = follow
      if (data.demo) {
        $('reveal').setAttribute('aria-pressed', 'false')
        $('reveal').textContent = 'Reveal the crossing →'
      }
      $('sync').setAttribute('aria-pressed', String(!follow))
      $('match').setAttribute('aria-pressed', String(follow))
      $('guide').textContent = follow
        ? 'Each view holds its own time. Select a view and scrub until the same detail appears. Same time resets all views to the active one.'
        : 'Pick a moment and compare views. Look for a stripe, a sign or a change in the road surface.'
      seek(times[current])
    }
    $('play').onclick = async () => {
      if (!film.paused) {
        film.pause()
        update(film.currentTime)
        return
      }
      if (times[current] >= end) seek(0)
      try {
        await film.play()
      } catch {
        message('Playback unavailable. Check the preview file and H.264 support.')
      }
    }
    let frame
    signal.addEventListener(
      'abort',
      () => {
        if (frame != null) film.cancelVideoFrameCallback(frame)
        film.onerror =
          film.onplay =
          film.onpause =
          film.onended =
          film.onloadeddata =
          film.ontimeupdate =
            null
      },
      { once: true },
    )
    function syncFrame() {
      if (film.paused) return
      if (!film.seeking) update(film.currentTime, true)
      frame = film.requestVideoFrameCallback(syncFrame)
    }
    film.onplay = () => {
      $('play').textContent = 'Ⅱ Pause'
      if (film.requestVideoFrameCallback) frame = film.requestVideoFrameCallback(syncFrame)
    }
    film.onpause = () => {
      if (frame != null) film.cancelVideoFrameCallback(frame)
      $('play').textContent = '▶ Play'
    }
    film.ontimeupdate = () => {
      if (!film.paused && !film.seeking && !film.requestVideoFrameCallback) update(film.currentTime, true)
    }
    film.onended = () => seek(end)
    film.onerror = () => message('Unable to play this preview. Keep every output file together.')
    $('minus').onclick = () => seek(times[current] - 0.1)
    $('plus').onclick = () => seek(times[current] + 0.1)
    bar.oninput = () => seek(Number(bar.value))
    $('sync').onclick = () => mode(false)
    $('match').onclick = () => mode(true)
    function save(name, text) {
      const a = document.createElement('a'),
        src = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
      a.href = src
      a.download = name
      document.body.append(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(src), 30000)
    }
    $('feature').onchange = () => {
      $('keep').disabled = !data.fingerprint || !$('feature').value
    }
    $('keep').onclick = () => {
      if (!data.fingerprint || !$('feature').value) return
      if (!film.paused) {
        film.pause()
        update(film.currentTime)
      }
      const moment = absolute(times[current])
      save(
        'road-atlas-' + moment.toFixed(1) + 's.bookmark.json',
        JSON.stringify(
          {
            schema: 'road-atlas/bookmark/1',
            fingerprint: data.fingerprint,
            moment,
            feature: $('feature').value,
          },
          null,
          2,
        ),
      )
      message(
        'Requested a private bookmark at ' +
          clock(moment) +
          '. Keep it with the originals. Nothing was submitted.',
      )
    }
    $('result').onchange = () => {
      const result = $('result').value
      $('feedback').textContent = result
        ? JSON.stringify(
            {
              schema: 'road-atlas/compatibility/1',
              example: data.demo,
              layout: data.layout,
              inputs: data.inputs,
              codecs: data.codecs,
              result,
            },
            null,
            2,
          )
        : ''
      $('report').disabled = !result
    }
    $('report').onclick = () => {
      if ($('feedback').textContent) save('compatibility.json', $('feedback').textContent)
    }
    if (data.demo) {
      $('reveal').hidden = false
      $('reveal').onclick = () => {
        const show = $('reveal').getAttribute('aria-pressed') !== 'true'
        film.pause()
        independent = show
        const aligned = { Front: 3.3, Right: 4.1, Rear: 4.7, Left: 4.2 }
        views.forEach((v, i) => (times[i] = clamp((show ? aligned[v.label] : 3.3) - start)))
        choose(0)
        mode(show)
        $('guide').textContent = show
          ? 'Front 3.3 s • right 4.1 s • rear 4.7 s. One crossing and one pass. Each lens sees it at a different time.'
          : 'Look at the front and rear frames at 3.3 s. Where did the stripes go?'
        $('reveal').setAttribute('aria-pressed', String(show))
        $('reveal').textContent = show ? 'Reset crossing' : 'Reveal the crossing →'
      }
      $('guide').textContent =
        'Compare the front and rear frames at 3.3 seconds. Can you find the same crosswalk behind the car?'
    }
    choose(0)
    message(
      data.demo
        ? 'Fictional exercise only. Keep the sample out of shared maps.'
        : pano
          ? 'Angles refer to the video seam and center. Confirm orientation before labeling.'
          : 'Verify the clips start together. Direction names are inferred from file names.',
    )
  }
})()
