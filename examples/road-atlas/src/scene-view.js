import { cells } from './scene.js'

// A fictional, texture-free street for first-time visitors. Never persisted.
export function exampleScene() {
  const bytes = new Uint8Array(4096)
  function voxel(x, y, z) {
    const bit = x + 32 * y + 1024 * z
    bytes[bit >> 3] |= 1 << (bit & 7)
  }
  for (let y = 1; y < 31; y++) {
    for (const x of [8, 23]) voxel(x, y, 2)
    if (y % 4 < 2) voxel(16, y, 2)
    for (let x = 10; x < 23; x += 2) for (let d = 12; d < 16; d++) voxel(x, d, 2)
    if (y >= 11 && y <= 17) continue
    for (const side of [-1, 1]) {
      const x = side === 1 ? 26 : 5
      const top = 8 + ((Math.floor(y / 6) + side + 2) % 4) * 3
      if (y % 6 === 0) continue
      for (let z = 2; z <= top; z++) {
        if ((z + 1) % 3 === 0 || y % 3 === 1 || z === top) voxel(x, y, z)
        if (z === top || y % 6 === 1) for (let d = 1; d < 5; d++) voxel(x + side * d, y, z)
      }
    }
  }
  return btoa(String.fromCharCode(...bytes))
}

export function mountShape(host, bits) {
  const points = cells(bits)
  host.innerHTML =
    '<canvas tabindex="0" aria-label="Orbit the 3D grid with arrow keys or drag. Use plus or minus to zoom."></canvas>' +
    '<div class="row spread"><small>' +
    points.length.toLocaleString('en-US') +
    ' occupied cells · Relative scale</small>' +
    '<div class="row"><button type="button" data-reset>Recenter</button><button type="button" data-spin>Orbit</button></div></div>'
  const canvas = host.querySelector('canvas'),
    ctx = canvas.getContext('2d')
  const spin = host.querySelector('[data-spin]')
  const heights = points.map((p) => p[2]).sort((a, b) => a - b)
  const floor = heights[Math.floor(heights.length * 0.03)] - 0.45
  const center = (floor + heights[Math.floor(heights.length * 0.95)]) / 2
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
  let yaw = -0.48,
    tilt = 0.52,
    zoom = 1,
    frame = 0,
    then = 0,
    grip
  function render() {
    const w = canvas.width,
      h = canvas.height
    const c = Math.cos(yaw),
      s = Math.sin(yaw),
      a = Math.cos(tilt),
      b = Math.sin(tilt)
    const scale = Math.min(w * 0.87, h * 1.4) * zoom
    const project = ([u, v, z]) => {
      const x = u - 15.5,
        y = v - 15.5,
        t = x * s + y * c
      const depth = 60 + t * a - (z - center) * b
      const ratio = (scale * 1.33) / depth
      return [
        w * 0.5 + (x * c - y * s) * ratio,
        h * 0.48 - ((z - center) * a + t * b) * ratio,
        ratio,
        z,
        depth,
      ]
    }
    const gradient = ctx.createRadialGradient(w * 0.48, h * 0.48, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.68)
    gradient.addColorStop(0, '#133b45')
    gradient.addColorStop(0.6, '#091b2d')
    gradient.addColorStop(1, '#050b14')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, w, h)
    ctx.strokeStyle = '#79e9fc26'
    ctx.lineWidth = Math.max(1, w / 1100)
    ctx.beginPath()
    for (let i = -0.5; i <= 31.5; i += 4) {
      for (const axis of [0, 1]) {
        const p = (q) => project(axis ? [i, q, floor] : [q, i, floor])
        ctx.moveTo(...p(-0.5).slice(0, 2))
        ctx.lineTo(...p(31.5).slice(0, 2))
      }
    }
    ctx.stroke()
    const samples = points.map(project).sort((a, b) => b[4] - a[4])
    for (const [x, y, r, z, d] of samples) {
      const size = clamp(r * 0.32, 1.5, 18)
      ctx.globalAlpha = clamp(1.05 - (d - 43) / 55, 0.34, 0.98)
      ctx.fillStyle = z - floor < 2 ? '#73a6dc' : z - floor < 7 ? '#7eedd4' : '#ffd293'
      ctx.beginPath()
      ctx.arc(x, y, size, 0, Math.PI * 2)
      ctx.fill()
      ctx.globalAlpha *= 0.11
      ctx.beginPath()
      ctx.arc(x, y, size * 2.35, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }
  function stop() {
    cancelAnimationFrame(frame)
    frame = then = 0
    spin.textContent = 'Orbit'
  }
  function animate(now) {
    if (then) yaw += Math.min(50, now - then) * 0.0003
    then = now
    render()
    frame = requestAnimationFrame(animate)
  }
  spin.onclick = () => {
    if (frame) return stop()
    spin.textContent = 'Pause'
    frame = requestAnimationFrame(animate)
  }
  host.querySelector('[data-reset]').onclick = () => {
    stop()
    yaw = -0.48
    tilt = 0.52
    zoom = 1
    render()
  }
  function move(dx, dy, dz = 1) {
    stop()
    yaw += dx
    tilt = clamp(tilt + dy, 0.07, 1.53)
    zoom = clamp(zoom * dz, 0.38, 3)
    render()
  }
  canvas.onpointerdown = (e) => {
    grip = { x: e.clientX, y: e.clientY, id: e.pointerId }
    canvas.setPointerCapture(e.pointerId)
    stop()
  }
  canvas.onpointermove = (e) => {
    if (e.pointerId !== grip?.id) return
    move((e.clientX - grip.x) * 0.01, (e.clientY - grip.y) * 0.008)
    grip.x = e.clientX
    grip.y = e.clientY
  }
  canvas.onlostpointercapture = () => (grip = null)
  canvas.onwheel = (e) => {
    e.preventDefault()
    move(0, 0, Math.exp(-e.deltaY * 0.001))
  }
  canvas.onkeydown = (e) => {
    const step = {
      ArrowRight: [0.14, 0],
      ArrowLeft: [-0.14, 0],
      ArrowUp: [0, 0.1],
      ArrowDown: [0, -0.1],
      '+': [0, 0, 1.1],
      '=': [0, 0, 1.1],
      '-': [0, 0, 0.9],
    }[e.key]
    if (Array.isArray(step)) {
      e.preventDefault()
      move(...step)
    }
  }
  const resize = new ResizeObserver(() => {
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio))
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * ratio))
    render()
  })
  resize.observe(canvas)
  return () => {
    stop()
    resize.disconnect()
    host.replaceChildren()
  }
}
