// An entirely fictional lamp-lit boulevard. Render all four video views and
// the matching point set from one scene, without a network or private inputs.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { packJourney } from './pack-journey.js'
const out = join(import.meta.dirname, '..', '.local')
mkdirSync(out, { recursive: true })
const dir = mkdtempSync(join(out, 'boulevard-'))
const W = 640,
  H = 360,
  F = 344,
  FPS = 20,
  duration = 12
let seed = 99
const rnd = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296
const points = []
function add(x, y, z, rgb, gain = 1) {
  points.push(x, y, z, ...rgb.map((v) => Math.min(255, Math.round(v * gain))))
}
const amber = [255, 191, 104],
  mint = [103, 237, 210],
  ivory = [250, 239, 203]
const length = 167
for (let i = 0; i < 92000; i++) {
  const x = rnd() * 19 - 9.5,
    y = rnd() * length - 40
  const walk = Math.abs(x) > 6
  const crossing = (y + 44) % 36 < 3.5 && Math.floor((x + 10) * 1.4) % 2 === 0
  const stripe = Math.abs(x) < 0.12 && y % 6 < 3
  const edge = Math.abs(Math.abs(x) - 5.7) < 0.13
  const paint = walk ? [100, 112, 155] : stripe ? amber : crossing || edge ? ivory : [40, 47, 77]
  add(x, y, walk ? 0.14 : 0, paint, 0.66 + rnd() * 0.55)
}
for (const side of [-1, 1]) {
  for (let j = -4; j < 13; j++) {
    const y0 = j * 11,
      height = 7 + Math.floor(rnd() * 6) * 3.2,
      front = 10 + rnd() * 3
    const paint = [
      [67, 105, 143],
      [88, 79, 125],
      [145, 97, 102],
      [65, 122, 128],
    ][Math.floor(4 * rnd())]
    for (let i = 0; i < 3400; i++) {
      const edge = rnd() < 0.2
      add(
        side * (front + (edge ? rnd() * 5 : 0)),
        y0 + (edge ? 0 : rnd() * 10),
        rnd() * height,
        paint,
        0.62 + 0.37 * rnd(),
      )
    }
    for (let z = 1; z < height - 2; z += 3.2)
      for (let y = 1; y < 10; y += 2.45) {
        const color = rnd() < 0.4 ? [41, 53, 96] : rnd() < 0.3 ? mint : amber
        for (let i = 0; i < 47; i++)
          add(side * (front - 0.05), y0 + y + rnd() * 1.35, z + rnd() * 1.65, color, 0.72 + 0.28 * rnd())
      }
    const x = side * 7.4,
      y = y0 + 4
    for (let i = 0; i < 270; i++) {
      add(x + rnd() * 0.23, y + rnd() * 0.23, rnd() * 3.7, [117, 80, 66])
      add(x - side * 1.1, y + 3.4, rnd() * 5.8, [159, 186, 200])
      add(x - side * (rnd() * 1.75 + 1.1), y + 3.4, 5.8, [163, 194, 213])
      add(x - side * 2.84 + rnd() * 0.34, y + 3.4 + rnd() * 0.34, 5.64 + rnd() * 0.25, ivory)
    }
    for (let i = 0; i < 1420; i++) {
      const a = 2 * Math.PI * rnd(),
        z = 2 * rnd() - 1,
        r = Math.sqrt(1 - z * z) * (1 + rnd())
      add(
        x + r * Math.cos(a),
        y + r * Math.sin(a),
        4.68 + 2.1 * z,
        side === 1 ? [53, 155, 132] : [213, 102, 102],
        0.53 + 0.58 * rnd(),
      )
    }
  }
}
const xyz = new Float32Array(points.length / 2)
const rgb = new Uint8Array(xyz.length)
const vertices = Buffer.alloc((xyz.length / 3) * 16)
for (let i = 0; i < points.length / 6; i++) {
  for (let a = 0; a < 3; a++) {
    xyz[i * 3 + a] = points[i * 6 + a]
    rgb[i * 3 + a] = points[i * 6 + 3 + a]
    vertices.writeFloatLE(xyz[i * 3 + a], 16 * i + 4 * a)
    vertices[16 * i + 12 + a] = rgb[i * 3 + a]
  }
  vertices[16 * i + 15] = 255
}
const route = Array.from({ length: duration * 4 + 1 }, (_, i) => {
  const t = i / 4,
    y = t * 7
  return {
    t,
    x: 0,
    y,
    z: 1.6,
    speed: 25.2,
    distance: y,
    heading: 0,
    rx: -1,
    ry: 0,
    rz: 0,
    fx: 0,
    fy: -1,
    fz: 0,
  }
})
const segments = [0, 4, 8].map((start) => ({
  start,
  end: start + 4,
  f: F / W,
  aspect: W / H,
  cx: 0.5,
  cy: 0.5,
  k1: 0,
  k2: 0,
}))
writeFileSync(join(dir, 'Boulevard.roadatlas'), packJourney({ route, segments }, vertices))
const sky = Buffer.alloc(W * H * 3),
  frame = Buffer.alloc(sky.length),
  depth = new Float32Array(W * H)
for (let y = 0; y < H; y++) {
  const u = Math.max(0, 1 - y / (H * 0.52))
  const rgb = y < H * 0.5 ? [211 - 170 * u, 143 - 92 * u, 158 - 50 * u] : [28, 34, 50]
  for (let x = 0; x < W; x++) sky.set(rgb, (y * W + x) * 3)
}
function render(t, fx, fy) {
  sky.copy(frame)
  depth.fill(Infinity)
  for (let i = 0; i < xyz.length; i += 3) {
    const x = xyz[i],
      y = xyz[i + 1] - 7 * t,
      z = xyz[i + 2] - 1.6
    const d = x * fx + y * fy
    if (d < 0.4 || d > 103) continue
    const u = Math.round(W / 2 + ((x * fy - y * fx) * F) / d),
      v = Math.round(H / 2 - (z * F) / d)
    const radius = Math.min(10, Math.ceil(25 / d))
    if (u < -radius || v < -radius || u >= W + radius || v >= H + radius) continue
    const sx = Math.max(0, u - radius),
      ex = Math.min(W - 1, u + radius)
    const fog = Math.min(0.74, d * 0.009)
    const r = rgb[i] * (1 - fog) + fog * 198,
      g = rgb[i + 1] * (1 - fog) + fog * 138,
      b = rgb[i + 2] * (1 - fog) + fog * 164
    for (let row = Math.max(0, v - radius); row <= Math.min(H - 1, v + radius); row++)
      for (let j = row * W + sx; j <= row * W + ex; j++) {
        if (d >= depth[j]) continue
        depth[j] = d
        frame[3 * j] = r
        frame[3 * j + 1] = g
        frame[3 * j + 2] = b
      }
  }
  return frame
}
for (const [name, fx, fy] of [
  ['BACK', 0, -1],
  ['FRONT', 0, 1],
  ['RIGHT', 1, 0],
  ['LEFT', -1, 0],
]) {
  const encoder = spawn(
    process.env.FFMPEG || 'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgb24',
      '-video_size',
      W + 'x' + H,
      '-framerate',
      String(FPS),
      '-i',
      '-',
      '-an',
      '-c:v',
      'libx264',
      '-threads',
      '3',
      '-crf',
      '19',
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      join(dir, 'Synthetic-' + name + '.mp4'),
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] },
  )
  const done = once(encoder, 'close')
  for (let i = 0; i < duration * FPS; i++) {
    if (!encoder.stdin.write(Buffer.from(render(i / FPS, fx, fy)))) await once(encoder.stdin, 'drain')
  }
  encoder.stdin.end()
  const [status] = await done
  if (status !== 0) throw new Error('Check FFmpeg and its H.264 encoder.')
  console.log('Created synthetic ' + name + ' video.')
}
console.log('Choose all five files together in Open footage.\n' + dir)
