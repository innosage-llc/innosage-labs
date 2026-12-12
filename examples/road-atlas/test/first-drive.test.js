import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseOptions, range, collect } from '../tools/first-drive.js'
import { readBookmark } from '../public/bookmark.js'
import { driveFingerprint } from '../public/editor.js'
import { assets } from '../src/files.js'

test('a single approved input, a flat folder and explicit options keep their scope', () => {
  assert.deepEqual(parseOptions(['--demo']), { files: [], demo: true, pano: false, at: null })
  assert.deepEqual(parseOptions(['--at', '1.25', '--panorama', '--', '-one.mp4']), {
    files: ['-one.mp4'],
    at: 1.25,
    pano: true,
    demo: false,
  })
  for (const bad of [
    [],
    ['--demo', 'file'],
    ['--at', '-10', 'file'],
    ['--at', 'NaN', 'file'],
    ['--all', '--demo'],
    Array(5).fill('file'),
  ])
    assert.throws(() => parseOptions(bad))
})
test('mixed segments and ambiguous duplicates stop before decoding', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-input-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = (name) => {
    const path = join(dir, name)
    writeFileSync(path, 'fixture')
    return path
  }
  const right = file('RIGHT 2025-03-03 12_10_11.MOV')
  file('LEFT 2025-03-03 12_10_11.webm')
  file('BACK 2025-03-03 12_10_11.MP4')
  file('FRONT 2025-03-03 12_10_11.mp4')
  file('.ignore.mp4')
  file('route.gpx')
  assert.deepEqual(
    collect([dir]).map((c) => c.label),
    ['Front', 'Right', 'Rear', 'Left'],
  )
  assert.throws(() => collect([right, file('Right.mp4')]), /Repeated/)
  assert.throws(() => collect([right, file('Rear 2025-03-03 12_11_00.mov')]), /Different/)
  assert.throws(() => collect([dir]), /single capture/)
  assert.throws(() => collect([file('camera.insv')]), /regular video/)
})
test('trimmed previews keep original times and stitched input is opt-in', () => {
  const short = { duration: 7.85, ratio: 2 }
  assert.deepEqual(range([short], true, null), { start: 0, length: 7.8, at: 3.9 })
  assert.deepEqual(range([{ duration: 100 }], false, 97), { start: 70, length: 30, at: 97 })
  assert.deepEqual(range([{ duration: 100 }], false, 2), { start: 0, length: 30, at: 2 })
  assert.deepEqual(range([{ duration: 100 }], false, null), { start: 35, length: 30, at: 50 })
  assert.deepEqual(range([{ duration: 91.1 }], false, 91.09), { start: 61.1, length: 30, at: 91 })
  assert.throws(() => range([short], false, 8))
  assert.throws(() => range([short, short], true, null))
  assert.throws(() => range([short, { duration: 12 }], false, null))
  assert.throws(() => range([{ duration: 5, ratio: 1.6 }], true, null))
})
test('only a matching private moment and feature can pass into an editor', async () => {
  const files = ['one', 'two'].map((x) => new Blob([x]))
  const fingerprint = await driveFingerprint(files)
  const mark = { schema: 'road-atlas/bookmark/1', fingerprint, moment: 3.3, feature: 'crosswalk' }
  const text = JSON.stringify(mark)
  assert.deepEqual(readBookmark(text, await driveFingerprint(files.reverse()), 10), {
    moment: 3.3,
    feature: 'crosswalk',
  })
  for (const patch of [
    { moment: 10.1 },
    { moment: -1 },
    { moment: 3.35 },
    { moment: '3.3' },
    { feature: 'bad' },
    { schema: 'old' },
    { profile: [] },
    { place: {} },
    { consent: true },
    { gps: [] },
    { note: 'untrusted' },
  ]) {
    assert.throws(() => readBookmark(JSON.stringify({ ...mark, ...patch }), fingerprint, 10))
  }
  const single = await driveFingerprint(files.slice(1))
  assert.throws(() => readBookmark(text, single, 10))
  for (const s of ['null', '{', text.padEnd(1025)]) assert.throws(() => readBookmark(s, fingerprint, 10))
})
test('the served application excludes the local preview and generator', () => {
  assert.ok(assets.has('/bookmark.js'))
  for (const name of assets.keys())
    assert.doesNotMatch(name, /field|tools|\.local|recording\.js|sample\/|\.(?:jpg|mp4|zip)$/)
})
