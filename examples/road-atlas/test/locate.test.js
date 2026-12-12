import test from 'node:test'
import assert from 'node:assert/strict'
import { parseTrack, locate, MAX_GAP_S } from '../public/locate.js'
import { driveFingerprint } from '../public/editor.js'

// Synthetic inputs only. No file reads or camera traces.
const epoch = '2024-01-01T00:00:00Z'
const rows = [
  { t: 0, lat: 1, lon: 2 },
  { t: 1, lat: 1, lon: 2.0001 },
]
function gpx(t, sep = '') {
  return `<?xml version="1.0"?>
    <g:gpx xmlns:g="urn:example"><g:trk><g:trkseg>
    <g:trkpt lon="2" lat="1"><g:time>${t}</g:time></g:trkpt>
    ${sep}
    <g:trkpt lat='1' lon='2.0001'><g:time>2024-01-01T00:00:02Z</g:time></g:trkpt>
    </g:trkseg></g:trk></g:gpx>`
}

test('relative CSV and JSON align to the same timeline', () => {
  const p = parseTrack('\ufefft,latitude,longitude,note\r\n0,1,"2","more,\ntext"\r\n1,1,2.0001,"a ""quote"""')
  assert.deepEqual(p, parseTrack(JSON.stringify({ points: rows })))
  const moved = parseTrack(JSON.stringify(rows), { offsetS: 0.5 })
  assert.deepEqual(locate(moved, 0.5), { lat: 1, lon: 2 })
  assert.ok(Math.abs(locate(moved, 1).lon - 2.00005) < 1e-8)
  assert.equal(locate(moved, 0), null)
  assert.equal(locate(moved, 2), null)
})

test('absolute GPX needs a zoned start and respects clock correction', () => {
  const xml = gpx('2024-01-01T08:00:00.500+08:00')
  assert.throws(() => parseTrack(xml), /videoStartUtc/)
  const p = parseTrack(xml, { videoStartUtc: epoch, offsetS: -0.5 })
  assert.deepEqual(
    p.map((f) => f.t),
    [0, 1.5],
  )
  const separated = parseTrack(gpx(epoch, '</g:trkseg><g:trkseg>'), { videoStartUtc: epoch })
  assert.equal(locate(separated, 1), null)
})

test('no implicit timezone, clock rollover, or nonexistent date', () => {
  for (const timestamp of [
    '2024-01-01T00:00:00',
    '2024-02-31T01:02:03Z',
    '2024-01-01T24:00:00Z',
    '2024-01-01T00:00:00+14:01',
  ]) {
    assert.throws(() => parseTrack(gpx(timestamp), { videoStartUtc: epoch }), /ISO/)
    assert.throws(() => parseTrack(gpx(epoch), { videoStartUtc: timestamp }), /ISO/)
  }
})

test('malformed timestamps and impossible movement block placement', () => {
  for (const second of [
    '1,,1',
    '1,91,20',
    '1,0,-181',
    '1,0,Infinity',
    '0,1,2',
    '-1,1,2',
    '1,0,1,2',
    '1,0',
    '1,1,"2',
    '1,10,2',
  ]) {
    assert.throws(() => parseTrack('t,lat,lon\n0,1,2\n' + second))
  }
  assert.throws(() => parseTrack('<!DOCTYPE gpx>' + gpx(epoch), { videoStartUtc: epoch }))
  assert.throws(() => parseTrack(gpx(epoch).slice(0, -4), { videoStartUtc: epoch }))
  assert.throws(() => parseTrack('t,lat,lat\n0,1,1\n1,1,1'))
})

test('explicit simulation labels cannot be used as evidence', () => {
  for (const input of [
    't,lat,lon,source\n0,1,2,SIMULATED\n1,1,2,SIMULATED',
    JSON.stringify({ simulated: true, points: rows }),
    JSON.stringify({ points: [rows[0], { ...rows[1], mock: true }] }),
    gpx(epoch).replace('<g:trk>', '<g:trk><g:name>Fictional route</g:name>'),
  ])
    assert.throws(() => parseTrack(input, { videoStartUtc: epoch }), /Simulated/)
})

test('no interpolation across gaps or along the long arc at the date line', () => {
  const p = parseTrack('t,lat,lon\n0,0,179.9999\n2,0,-179.9999\n' + (MAX_GAP_S + 3) + ',0,-179.9998')
  assert.equal(locate(p, 3), null)
  assert.ok(Math.abs(Math.abs(locate(p, 1).lon) - 180) < 1e-9)
})

test('sampled drive identity ignores names, timestamps and selection order', async () => {
  const a = new File(['first'], 'a.mp4', { lastModified: 1 })
  const renamed = new File(['first'], 'changed.mp4', { lastModified: 2 })
  const b = new File(['second'], 'b.mp4')
  const id = await driveFingerprint([a, b])
  assert.match(id, /^[a-f0-9]{64}$/)
  assert.equal(id, await driveFingerprint([b, renamed]))
  assert.notEqual(id, await driveFingerprint([a]))
  await assert.rejects(driveFingerprint([a, renamed]), /twice/)
  await assert.rejects(driveFingerprint([]))
  await assert.rejects(driveFingerprint([a, b, a, b, a]))
  const bytes = new Uint8Array(700000)
  const before = new Blob([bytes])
  bytes[350000] = 255
  assert.notEqual(await driveFingerprint([before]), await driveFingerprint([new Blob([bytes])]))
})
