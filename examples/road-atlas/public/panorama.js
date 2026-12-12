// A view into the same local video element used by the scrubber. Orientation
// never modifies the media, the observation, or the brightness profile.
const vertex = `
  attribute vec2 point;
  varying vec2 screen;
  void main() {
    screen = point;
    gl_Position = vec4(point, 0., 1.);
  }`
const fragment = `
  precision highp float;
  uniform sampler2D frame;
  uniform vec2 lens;
  uniform vec2 angles;
  varying vec2 screen;
  const float pi = 3.14159265359;
  void main() {
    vec3 d = normalize(vec3(screen * lens, 1.));
    float c = cos(angles.y), s = sin(angles.y);
    float y = c*d.y + s*d.z, z = c*d.z - s*d.y;
    float lon = atan(d.x, z) + angles.x;
    float lat = asin(clamp(y, -1., 1.));
    gl_FragColor = texture2D(frame, vec2(fract(.5 + lon/(2.*pi)), .5 - lat/pi));
  }`

function renderer(video, canvas, signal, failed) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false })
  if (!gl) throw new Error('WebGL unavailable')
  const program = gl.createProgram()
  const mesh = gl.createBuffer(),
    texture = gl.createTexture()
  let scheduled = 0,
    videoFrame,
    dirty = true,
    uploaded = false
  let yaw = 0,
    pitch = 0,
    pointer = null
  const observer = new ResizeObserver(() => requestDraw())
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect()
      cancelAnimationFrame(scheduled)
      if (videoFrame != null) video.cancelVideoFrameCallback(videoFrame)
      gl.deleteTexture(texture)
      gl.deleteBuffer(mesh)
      gl.deleteProgram(program)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
    { once: true },
  )
  canvas.addEventListener('webglcontextlost', failed, { signal })
  if (video.videoWidth > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw new Error('Texture too large')
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Shader unavailable')
  gl.useProgram(program)
  const lens = gl.getUniformLocation(program, 'lens'),
    angles = gl.getUniformLocation(program, 'angles')
  const point = gl.getAttribLocation(program, 'point')
  gl.bindBuffer(gl.ARRAY_BUFFER, mesh)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(point)
  gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
    gl.texParameteri(gl.TEXTURE_2D, wrap, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)

  function requestDraw() {
    if (!signal.aborted && !scheduled) scheduled = requestAnimationFrame(draw)
  }
  function newFrame() {
    dirty = true
    requestDraw()
    if (!signal.aborted && video.requestVideoFrameCallback && videoFrame == null && !video.paused) {
      videoFrame = video.requestVideoFrameCallback(() => {
        videoFrame = null
        newFrame()
      })
    }
  }
  function draw() {
    scheduled = 0
    if (signal.aborted) return
    try {
      if (dirty && video.readyState >= 2) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video)
        if (!uploaded && gl.getError() !== gl.NO_ERROR) throw new Error('Cannot sample video')
        dirty = false
        uploaded = true
      }
      const w = canvas.clientWidth,
        h = canvas.clientHeight
      if (uploaded && w && h) {
        const scale = Math.min(window.devicePixelRatio || 1, 2, 1920 / w)
        const width = Math.round(w * scale),
          height = Math.round(h * scale)
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width
          canvas.height = height
        }
        gl.viewport(0, 0, width, height)
        gl.uniform2f(lens, (0.6 * w) / h, 0.6)
        gl.uniform2f(angles, yaw, pitch)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      if (!video.paused && !video.requestVideoFrameCallback) newFrame()
    } catch {
      failed()
    }
  }
  function turn(horizontal, vertical) {
    yaw = (yaw + horizontal) % (Math.PI * 2)
    pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch + vertical))
    requestDraw()
  }
  const center = () => {
    yaw = pitch = 0
    requestDraw()
  }
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0 || pointer) return
      canvas.setPointerCapture(e.pointerId)
      pointer = e
    },
    { signal },
  )
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerId !== pointer?.pointerId) return
      const perPixel = 1.2 / Math.max(1, canvas.clientHeight)
      turn((pointer.clientX - e.clientX) * perPixel, (e.clientY - pointer.clientY) * perPixel)
      pointer = e
    },
    { signal },
  )
  canvas.addEventListener(
    'lostpointercapture',
    (e) => {
      if (pointer?.pointerId === e.pointerId) pointer = null
    },
    { signal },
  )
  canvas.addEventListener(
    'keydown',
    (e) => {
      const step = Math.PI / 12
      if (e.key === 'ArrowLeft') turn(-step, 0)
      else if (e.key === 'ArrowRight') turn(step, 0)
      else if (e.key === 'ArrowUp') turn(0, step)
      else if (e.key === 'ArrowDown') turn(0, -step)
      else if (e.key === 'Home') center()
      else return
      e.preventDefault()
    },
    { signal },
  )
  // A paused seek can complete without a playback frame callback.
  for (const name of ['playing', 'pause', 'seeked', 'loadeddata', 'ended'])
    video.addEventListener(name, newFrame, { signal })
  observer.observe(canvas)
  newFrame()
  return center
}

export function offerPanorama(video, controls, signal) {
  // Aspect ratio is just a hint. Never assume an ordinary wide clip is spherical.
  if (Math.abs(video.videoWidth / video.videoHeight - 2) > 0.06) return
  const toggle = controls.querySelector('#ra-panorama')
  const reset = controls.querySelector('#ra-recenter')
  const hint = controls.querySelector('small')
  const host = video.parentElement
  let session, canvas
  function flat() {
    session?.abort()
    session = null
    canvas?.remove()
    host.classList.remove('ra-immersive')
    toggle.setAttribute('aria-pressed', 'false')
    toggle.hidden = false
    reset.hidden = true
    reset.onclick = null
    hint.textContent = 'For stitched 2:1 panoramas.'
  }
  function failed() {
    flat()
    toggle.hidden = true
    hint.textContent = '360° view unavailable here. You can still use the flat preview.'
  }
  flat()
  controls.hidden = false
  toggle.onclick = () => {
    if (session) return flat()
    session = new AbortController()
    canvas = document.createElement('canvas')
    canvas.tabIndex = 0
    canvas.setAttribute('aria-label', '360° view. Drag or use arrow keys to look around. Home to recenter.')
    host.append(canvas)
    host.classList.add('ra-immersive')
    try {
      reset.onclick = renderer(video, canvas, session.signal, failed)
      toggle.setAttribute('aria-pressed', 'true')
      reset.hidden = false
      hint.textContent = 'Drag or use arrow keys to look around.'
    } catch {
      failed()
    }
  }
  signal.addEventListener(
    'abort',
    () => {
      flat()
      toggle.onclick = null
      controls.hidden = true
    },
    { once: true },
  )
}
