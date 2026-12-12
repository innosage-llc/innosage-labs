import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sample } from '../public/journey.js'
import { camera, liftCamera, trackedCamera } from '../public/journey-renderer.js'
import { trackChart } from '../public/journey-track.js'
import { packJourney } from '../tools/pack-journey.js'
import { decodeJourney } from '../public/journey-data.js'

const origin = { t: 0, x: 0, y: 0, z: 0, heading: 0, speed: 0, distance: 0 }
const pose = { rx: -1, ry: 0, rz: 0, fx: 0, fy: -1, fz: 0 }
const route = [
  origin,
  { ...origin, ...pose, t: 1 },
  { ...origin, ...pose, t: 2, y: 6, distance: 6 },
  { ...origin, t: 3, y: 12, distance: 12 },
]
const lens = { cx: 0.5, cy: 0.5, k1: 0, k2: 0, aspect: 1.6, f: 0.5 }
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-6)
test('pose interpolation honors calibration boundaries, stops and end clamps', () => {
  assert.equal(sample(route, 0.999).rx, undefined)
  assert.equal(sample(route, 1).rx, -1)
  assert.equal(sample(route, 1.5).y, 3)
  assert.equal(sample(route, 2).rx, -1)
  assert.equal(sample(route, 2.001).rx, undefined)
  assert.equal(sample(route, 4).distance, 12)
})
test('a lift starts at the cropped optical center and ends at the orbit camera', () => {
  for (const [w, h] of [
    [1280, 720],
    [390, 700],
  ]) {
    const p = sample(route, 1)
    const lensView = trackedCamera(p, lens, w, h)
    const orbit = camera(route)(p, w, h, { yaw: -0.45, elevation: 0.6, radius: 38, overview: false })
    const point = { x: 0, y: -10, z: 0 }
    const start = liftCamera(lensView, orbit, 0, w, h).project(point)
    near(start[0], w / 2)
    near(start[1], h / 2 + 0.32 * (Math.max(w / lens.aspect, h) - h))
    const finish = liftCamera(lensView, orbit, 1, w, h).project(point)
    const output = orbit.project(point)
    near(finish[0], output[0])
    near(finish[1], output[1])
  }
})
test('a delivered film camera retains its eye, roll and off-center crop before orbit', () => {
  const theta = 0.72,
    el = 0.54
  const forward = [Math.sin(theta) * Math.cos(el), -Math.cos(theta) * Math.cos(el), -Math.sin(el)]
  const shot = {
    forward,
    eye: [3, 7, 44],
    radius: 51,
    f: 0.74,
    cy: 0.38,
    right: [0, 0, Math.sin(0.15) * Math.cos(el)],
    up: [0, 0, Math.cos(0.15) * Math.cos(el)],
  }
  const view = camera(route)(origin, 1600, 900, {
    yaw: theta,
    elevation: el,
    radius: shot.radius,
    overview: false,
    shot,
  })
  view.eye.forEach((n, i) => near(n, shot.eye[i]))
  near(view.right[2], shot.right[2])
  near(view.dy, 1 - 2 * shot.cy)
  near(view.f, 1600 * shot.f)
})

test('a north-up chart keeps gaps blank and discards intervals outside the replay', () => {
  const segment = [
    { lat: 0, lon: 179.9999, t: 0 },
    { lat: 0, lon: -179.9999, t: 2 },
    { lat: 0, lon: -179.9999, t: 14 },
  ]
  const chart = trackChart(segment, 14)
  near(Math.abs(chart.fix(1).lon), 180)
  assert.equal(chart.fix(8), null)
  assert.throws(() => trackChart(segment.slice(1), 14), /connected/)
  assert.throws(() => trackChart(segment.slice(1), 1), /overlaps/)
})
test('packing validates the metadata and point bytes before writing', () => {
  const metadata = { route, segments: [{ start: 1, end: 2, ...lens }] }
  const result = packJourney(metadata, Buffer.alloc(16))
  assert.equal(decodeJourney(result.buffer).points.length, 16)
  assert.throws(() => packJourney(metadata, Buffer.alloc(17)))
  assert.throws(() => packJourney('{"route":[],' + JSON.stringify(metadata).slice(1)))
})
