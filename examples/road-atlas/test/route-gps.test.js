import test from 'node:test'
import assert from 'node:assert/strict'
import { parseTrack } from '../public/locate.js'
import { gpsLayout } from '../public/route-gps.js'

const track = (text, duration = 60, offsetS = 0) => ({
  points: parseTrack('t,lat,lon,segment\n' + text, { offsetS }),
  duration,
})
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9)

test('playback holds an actual observation within coverage and never bridges a gap or new segment', () => {
  const original = track('0,2,3,A\n10,2,3.001,A\n21,2,3.002,A\n22,2,3.0021,B\n24,2,3.0023,B')
  const [route] = gpsLayout([original])
  assert.deepEqual(
    route.segments.map((segment) => segment.map((p) => p.t)),
    [[0, 10], [21], [22, 24]],
  )
  assert.equal(route.at(9.999), route.at(0))
  assert.equal(route.at(9.999).lon, 3)
  assert.equal(route.at(10).t, 10)
  assert.equal(route.at(21).t, 21)
  assert.equal(route.at(23).t, 22)
  assert.equal(route.at(24).t, 24)
  for (const t of [-1, 10.01, 20, 21.5, 24.01, 60, NaN, Infinity, '22']) assert.equal(route.at(t), null)
})

test('clock correction and video cropping retain only recorded fixes and never invent endpoints', () => {
  const clip = track('0,10,20,A\n2,10,20.0001,A\n4,10,20.0002,A', 2, -1)
  const snapshot = structuredClone(clip)
  const [route] = gpsLayout([clip])
  assert.deepEqual(route.segments, [[{ x: 0.5, y: 0.5, lat: 10, lon: 20.0001, t: 1 }]])
  for (const t of [0, 0.999, 1.001, 2]) assert.equal(route.at(t), null)
  assert.deepEqual(clip, snapshot)
  const missing = track('-1,10,20,A\n3,10,20.0001,A', 2)
  assert.throws(() => gpsLayout([missing]), /No recorded GPS fixes/)
  assert.throws(() => gpsLayout([clip, missing]), /No recorded GPS fixes/)
  assert.throws(() => gpsLayout([]))
  for (const duration of [NaN, 0, -1, Infinity]) assert.throws(() => gpsLayout([{ ...clip, duration }]))
})

test('distant drives share one scale and remain separated regardless of input order', () => {
  const a = track('0,0,0,A\n1,0,0.0002,A')
  const b = track('0,0,105,A\n1,0,105.0002,A')
  const [first, second] = gpsLayout([a, b])
  near(first.at(0).x, 0.08)
  near(second.at(1).x, 0.92)
  near(first.at(0).y, 0.5)
  assert.ok(second.at(0).x - first.at(1).x > 0.83)
  assert.ok(first.at(1).x - first.at(0).x < 0.00001)
  near(second.at(1).x - second.at(0).x, first.at(1).x - first.at(0).x)
  const [other, same] = gpsLayout([b, a])
  assert.deepEqual(same.segments, first.segments)
  assert.deepEqual(other.segments, second.segments)
})

test('coincident routes stay coincident, with north up and longitude scaled at the shared latitude', () => {
  const east = track('0,60,1,A\n1,60,1.0002,A')
  const north = track('0,60,1,A\n1,60.0001,1,A')
  const [horizontal, vertical] = gpsLayout([east, north])
  assert.deepEqual(horizontal.at(0), vertical.at(0))
  assert.ok(vertical.at(0).y > vertical.at(1).y)
  near(horizontal.at(1).x - horizontal.at(0).x, 0.84 * 2 * Math.cos((60.00005 * Math.PI) / 180))
  near(vertical.at(0).y - vertical.at(1).y, 0.84)
})

test('the date line stays continuous and preserves the exact longitude of every fix', () => {
  const crossing = track('0,0,179.9999,A\n1,0,180,A\n2,0,-179.9999,A')
  const still = track('0,0,-180,A\n1,0,-180,A')
  const [a, b] = gpsLayout([crossing, still])
  assert.equal(a.segments.length, 1)
  near(a.at(0).x, 0.08)
  near(b.at(0).x, 0.5)
  near(a.at(2).x, 0.92)
  assert.equal(a.at(1).x, b.at(0).x)
  assert.equal(a.at(1).lon, 180)
  assert.equal(b.at(0).lon, -180)
  const [local, distant] = gpsLayout([crossing, track('0,0,0,A\n1,0,0,A')])
  assert.ok(Math.abs(local.at(0).x - local.at(2).x) < 0.00001)
  assert.ok(Math.abs(local.at(1).x - distant.at(0).x) > 0.83)
})
