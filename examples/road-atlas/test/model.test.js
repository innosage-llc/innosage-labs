import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exampleScene } from '../src/scene-view.js'
import { readShape, cells } from '../src/scene.js'
import { decodeJourney, matchesModel } from '../public/journey-data.js'
import { createHash } from 'node:crypto'
import { packJourney } from '../tools/pack-journey.js'

test('RAT2 requires one exact clip and a calibrated relative model', async () => {
  const bytes = Buffer.from('test')
  const head = Buffer.concat([Buffer.from('RAT2'), createHash('sha256').update(bytes).digest()])
  const route = [0, 10].map((t) => ({
    t,
    x: 0,
    y: t,
    z: 0,
    distance: t,
    heading: 0,
    speed: 0,
    rx: 1,
    ry: 0,
    rz: 0,
    fx: 0,
    fy: 1,
    fz: 0,
  }))
  const segments = [{ start: 0, end: 10, f: 0.5, cx: 0.5, cy: 0.5, k1: 0, k2: 0, aspect: 1.6 }]
  const model = (r = route, s = segments, n = 1) =>
    Uint8Array.from(Buffer.concat([head, packJourney({ route: r, segments: s }, Buffer.alloc(n * 16))]))
      .buffer
  const m = decodeJourney(model())
  const clip = new Blob([bytes])
  assert.ok(m.relative)
  assert.ok(await matchesModel(m, [clip]))
  assert.ok(!(await matchesModel(m, [clip, clip])))
  assert.ok(!(await matchesModel(m, [new Blob(['tEst'])])))
  assert.ok(!(await matchesModel(m, [{ size: 70 * 1024 ** 2 }])))
  assert.throws(() => decodeJourney(model(route, [])))
  assert.throws(() => decodeJourney(model(route, segments, 0)))
  assert.throws(() => decodeJourney(model(route.map((p) => ({ ...p, speed: 12 })))))
  assert.throws(() => decodeJourney(Uint8Array.from(Buffer.concat([head, new Uint8Array(model())])).buffer))
})

test('only a bounded grid from the chosen drive and moment can enter the preview', () => {
  const bits = exampleScene()
  const drive = { fingerprint: 'a'.repeat(64), duration: 52 }
  const original = {
    schema: 'road-atlas/shape/1',
    fingerprint: drive.fingerprint,
    start: 1,
    end: 10.83,
    bits,
  }
  const read = (patch) => readShape(JSON.stringify({ ...original, ...patch }), drive, { moment: 5 })
  assert.equal(read({}), bits)
  assert.ok(cells(bits).every((p) => p.length === 3 && p.every((n) => n >= 0 && n < 32)))
  for (const patch of [
    { schema: 1 },
    { end: 4 },
    { start: 6, end: 15 },
    { end: 12 },
    { fingerprint: 'b'.repeat(64) },
    { url: 'local' },
    { bits: bits.slice(0, -1) },
    { bits: Buffer.alloc(4096, 255).toString('base64') },
  ]) {
    assert.throws(() => read(patch))
  }
})
