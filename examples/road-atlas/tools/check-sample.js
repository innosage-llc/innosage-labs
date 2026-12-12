// Validate the downloadable exercise separately from the full-size generator.
// Extract exactly the allowlisted members to memory. No shell or archive paths.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { driveFingerprint } from '../public/identity.js'
import { localMedia } from './local-media.js'
import { readBookmark } from '../public/bookmark.js'

const root = resolve(import.meta.dirname, '..')
const zip = join(root, 'sample', 'first-drive.zip')
const names = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).trim().split(/\r?\n/)
const read = (name) => execFileSync('unzip', ['-p', zip, name], { maxBuffer: 2 * 1024 * 1024 })
const wanted = ['index.html', 'index.js', 'index.css', 'recording.js', 'local-media.js', 'READ-ME.txt']
const clips = []
for (let i = 1; i <= 4; i++) {
  const file = 'view-' + i + '.mp4'
  clips.push(file)
  wanted.push(file)
  for (let j = 1; j <= 9; j++) wanted.push('view-' + i + '-0' + j + '.jpg')
}
assert.deepEqual(names.sort(), wanted.sort())
for (const name of ['index.html', 'index.js', 'index.css'])
  assert.deepEqual(read(name), readFileSync(join(root, 'tools', 'field', name)))
assert.equal(read('local-media.js').toString(), localMedia())
const config = JSON.parse(/^window.FIELD=(.*);$/m.exec(read('recording.js').toString())[1])
assert.equal(config.demo, true)
assert.equal(config.at, 3.3)
assert.deepEqual(
  config.views.map((v) => v.src),
  clips,
)
const files = clips.map((name) => new Blob([read(name)]))
const fingerprint = await driveFingerprint(files.reverse())
const mark = JSON.stringify({
  schema: 'road-atlas/bookmark/1',
  moment: 4.7,
  feature: 'crosswalk',
  fingerprint: config.fingerprint,
})
assert.equal(readBookmark(mark, fingerprint, 12).moment, 4.7)
const partial = await driveFingerprint(files.slice(1))
assert.throws(() => readBookmark(mark, partial, 12))
console.log(
  'Passed the downloadable sample · 46 files, current templates, matching bookmark and wrong-input rejection',
)
