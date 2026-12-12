// Exercise the complete CPU solver from an independent synthetic input without source calibration files.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, existsSync, rmSync, openAsBlob } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { readShape, cells } from '../src/scene.js'
import { decodeJourney, matchesModel } from '../public/journey-data.js'
import { driveFingerprint } from '../public/identity.js'

const home = resolve(import.meta.dirname, '..')
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', cwd: home })
const node = (file, ...args) => run(process.execPath, ['tools/' + file + '.js', ...args])
const dir = node('sample-drive').trim().split('\n').at(-1)
assert.ok(dir.startsWith(join(home, '.local', 'boulevard-')))
const input = join(dir, 'Synthetic-BACK.mp4')
let output
try {
  const result = node('model', input, '--at', '6', '--fov', '85.85')
  output = join(home, result.match(/^Saved privately at (\.local\/model-[a-z0-9_-]+)\/$/m)[1])
  const report = JSON.parse(readFileSync(join(output, 'quality.json')))
  assert.equal(report.units, 'relative')
  assert.ok(report.withheldFrames >= 6 && report.registered >= 48 && report.points >= 350)
  const model = decodeJourney(await (await openAsBlob(join(output, 'Scene.roadatlas'))).arrayBuffer())
  assert.equal(model.points.length / 16, report.points)
  const file = join(output, 'Scene.mp4')
  const info = JSON.parse(
    run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', file]),
  )
  assert.deepEqual(
    info.streams.map((s) => s.codec_type),
    ['video'],
  )
  assert.ok(await matchesModel(model, [await openAsBlob(file)]))
  assert.ok(!(await matchesModel(model, [await openAsBlob(input)])))
  const fingerprint = await driveFingerprint([await openAsBlob(input)])
  const grid = readShape(
    readFileSync(join(output, 'Scene.atlas-shape.json'), 'utf8'),
    { duration: 12, fingerprint },
    { moment: 6 },
  )
  assert.ok(cells(grid).length >= 100)
  assert.ok(existsSync(join(output, 'Private model.html')))
  const still = join(dir, 'stationary.mp4')
  run('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=size=640x480:rate=24:duration=10',
    '-c:v',
    'libx264',
    still,
  ])
  const check = spawnSync(process.execPath, ['tools/model.js', still], { cwd: home, encoding: 'utf8' })
  assert.notEqual(check.status, 0)
  assert.match(check.stderr, /Too little motion or texture/)
  console.log(
    'Checked synthetic solve, held-out frames, private view, clip match, shape binding and stationary rejection.',
  )
} finally {
  if (output) rmSync(output, { recursive: true, force: true })
  rmSync(dir, { recursive: true, force: true })
}
