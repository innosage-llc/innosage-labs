import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeJourney, MAX_JOURNEY_BYTES } from '../public/journey-data.js'

// Synthetic local coordinates. No recordings, files, absolute times or locations.
const sample = { t: 0, x: 0, y: 0, z: 1, speed: 0, distance: 0, heading: 0 }
const route = [
  sample,
  { ...sample, t: 1 },
  { ...sample, t: 3, x: -1.5, z: 1.125, speed: 5.4, distance: 1.5, heading: 90 },
]
const segments = [
  { start: 1, end: 2 },
  { start: 2, end: 3 },
]
const header = { route, segments }
function pack(value = header, points = 0) {
  const json = new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value))
  const size = Math.ceil(json.length / 4) * 4
  const buffer = new ArrayBuffer(8 + size + 16 * points)
  const bytes = new Uint8Array(buffer)
  bytes.set([82, 65, 84, 49])
  new DataView(buffer).setUint32(4, size, true)
  bytes.fill(32, 8, 8 + size)
  bytes.set(json, 8)
  return buffer
}

test('RAT1 returns aligned, zero-copy points including packed white and transparent RGBA', () => {
  const buffer = pack(header, 2)
  const view = new DataView(buffer)
  const offset = buffer.byteLength - 32
  for (const [i, n] of [-2.5, 1.25, 12, 0, 10, 0, -3.5].entries()) view.setFloat32(offset + i * 4, n, true)
  view.setUint32(offset + 12, 0xffffffff, true)
  view.setUint32(offset + 28, 0x00010203, true)
  const data = decodeJourney(buffer)
  assert.deepEqual(data.route, route)
  assert.deepEqual(data.segments, segments)
  assert.ok(data.points instanceof Uint8Array)
  assert.equal(data.points.buffer, buffer)
  assert.equal(data.points.byteOffset, offset)
  assert.equal(data.points.byteLength, 32)
  assert.deepEqual([...data.points.subarray(12, 16)], [255, 255, 255, 255])
  assert.deepEqual([...data.points.subarray(28)], [3, 2, 1, 0])
  assert.equal(new DataView(data.points.buffer, offset).getFloat32(0, true), -2.5)
})

test('route alone, stationary intervals, nonzero start and unwrapped headings are valid', () => {
  const r = [
    { ...sample, t: 3, heading: -90 },
    { ...sample, t: 6, heading: 370 },
  ]
  const data = decodeJourney(pack({ route: r, segments: [] }))
  assert.deepEqual(data, { route: r, segments: [], points: new Uint8Array(0) })
})

test('reject non-buffer inputs, truncated frames, wrong magic, size and alignment', () => {
  const file = pack(header, 1)
  for (const bad of [
    null,
    {},
    'RAT1',
    new Uint8Array(file),
    file.slice(0, 7),
    file.slice(0, 15),
    file.slice(0, -1),
  ])
    assert.throws(() => decodeJourney(bad))
  const wrong = pack()
  new DataView(wrong).setUint8(3, 50)
  assert.throws(() => decodeJourney(wrong), /RAT1/)
  for (const size of [0, 11, 8 * 1024 * 1024 + 4, 0xffffffff]) {
    const buf = pack()
    new DataView(buf).setUint32(4, size, true)
    assert.throws(() => decodeJourney(buf), /header size/)
  }
  assert.throws(() => decodeJourney(new ArrayBuffer(MAX_JOURNEY_BYTES + 1)), /file size/)
  const first = pack()
  const excess = new ArrayBuffer(first.byteLength + 4000001 * 16)
  new Uint8Array(excess).set(new Uint8Array(first))
  assert.throws(() => decodeJourney(excess), /point array/)
})

test('malformed text, excessive nesting, duplicates and extra metadata fail without echoing input', () => {
  const broken = pack()
  new DataView(broken).setUint8(10, 0xff)
  assert.throws(() => decodeJourney(broken), /UTF-8/)
  const json = JSON.stringify(header)
  for (const text of [
    json + '    ',
    json + '\0',
    json.replace('"route"', '"private_filename"'),
    json.replace('"t":0', '"t":1,"t":0'),
    json.replace('"t":0', '"t":1e999'),
    json.replace('"t":0', '"t":private_filename'),
    '{"route":[],"segments":[],"__proto__":{"danger":true}}',
    '['.repeat(50000) + ']'.repeat(50000),
  ])
    assert.throws(
      () => decodeJourney(pack(text)),
      (e) => e instanceof Error && !e.message.includes('private_filename'),
    )
})

test('route samples have exact keys, increasing seconds, bounded numbers and monotone distance', () => {
  for (const invalid of [[], [sample], {}, null, [null, sample], Array(65537).fill(sample)])
    assert.throws(() => decodeJourney(pack({ route: invalid, segments: [] })))
  for (const patch of [
    { t: 1 },
    { t: 86401 },
    { t: '3' },
    { x: 1000001 },
    { y: NaN },
    { z: null },
    { speed: -1 },
    { speed: 501 },
    { distance: -1 },
    { distance: 1000001 },
    { heading: true },
    { heading: 360001 },
    { lat: 2 },
    { filename: 'test' },
  ]) {
    const rows = [route[0], route[1], { ...route[2], ...patch }]
    assert.throws(() => decodeJourney(pack({ route: rows, segments: [] })))
  }
  assert.throws(() => decodeJourney(pack({ route: [{ ...sample, distance: 1 }, route[1]], segments: [] })))
  assert.throws(() => decodeJourney(pack({ route: [{ ...sample, t: -1 }, route[1]], segments: [] })))
})

test('measured windows cannot be empty, out of order, overlapping or outside the trajectory', () => {
  for (const bad of [
    null,
    {},
    [null],
    [{ start: 1, end: 1 }],
    [{ start: 2, end: 1 }],
    [{ start: -1, end: 1 }],
    [{ start: 2, end: 4 }],
    [{ start: '1', end: 2 }],
    [{ start: 0, end: 2, extra: 1 }],
    [segments[1], segments[0]],
    [{ start: 0, end: 1.1 }, segments[0]],
    Array(2049).fill(segments[0]),
  ])
    assert.throws(() => decodeJourney(pack({ route, segments: bad })))
  assert.throws(() => decodeJourney(pack({ route: route.slice(1), segments: [{ start: 0, end: 1 }] })))
})

test('nonfinite and out-of-bounds coordinates in any point are rejected', () => {
  for (const bad of [NaN, Infinity, -Infinity, 1000001, -1000001]) {
    for (const axis of [0, 4, 8]) {
      const file = pack(header, 3)
      new DataView(file).setFloat32(file.byteLength - 16 + axis, bad, true)
      assert.throws(() => decodeJourney(file), /point coordinates/)
    }
  }
})

const axes = { rx: -1, ry: 0, rz: 0, fx: 0, fy: -1, fz: 0 }
const optics = { start: 0, end: 3, f: 0.47, cx: 0.5, cy: 0.5, aspect: 1.5, k1: -0.1, k2: 0.04 }
const calibrated = route.map((p) => ({ ...p, ...axes }))

test('a calibrated section has complete lens data and an exact, continuous pose interval', () => {
  const value = { route: calibrated, segments: [optics] }
  assert.deepEqual(decodeJourney(pack(value)).segments, [optics])
  for (const patch of [
    { start: 0.01 },
    { end: 2.8 },
    { f: 0 },
    { aspect: 0 },
    { k2: 3 },
    { cx: -0.01 },
    { cy: null },
    { k1: undefined },
  ]) {
    assert.throws(() => decodeJourney(pack({ ...value, segments: [{ ...optics, ...patch }] })))
  }
  for (const patch of [
    { rx: 0 },
    { rx: 1 },
    { rx: undefined },
    { fy: 0 },
    { fx: 1, fy: 0 },
    { rx: -0.6, ry: 0.8 },
  ]) {
    const changed = [calibrated[0], { ...calibrated[1], ...patch }, calibrated[2]]
    assert.throws(() => decodeJourney(pack({ ...value, route: changed })))
  }
  assert.throws(() => decodeJourney(pack({ ...value, route: [calibrated[0], route[1], calibrated[2]] })))
})
