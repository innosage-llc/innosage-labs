// Offline integration check in a throwaway project with generated fixtures only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, readFileSync, readdirSync, mkdtempSync, rmSync, openAsBlob } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { driveFingerprint } from '../public/identity.js'
import { readBookmark } from '../public/bookmark.js'
const root = resolve(import.meta.dirname, '..')
const tmp = mkdtempSync(join(tmpdir(), 'atlas-first-'))
try {
  for (const name of ['tools', 'public', 'package.json'])
    cpSync(join(root, name), join(tmp, name), { recursive: true })
  const input = join(tmp, 'PRIVATE_PATH_SENTINEL.mp4')
  execFileSync('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x320:duration=4:rate=20',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=250:duration=4.05',
    // Audio starts first. Verify that the preview timeline still starts at zero.
    '-filter:v',
    'setpts=PTS+0.05/TB',
    '-fps_mode',
    'passthrough',
    '-metadata',
    'title=PRIVATE_TAG_SENTINEL',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    input,
  ])
  const first = execFileSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=start_time', '-of', 'csv=p=0', input],
    { encoding: 'utf8' },
  )
  assert.equal(Number(first), 0.05)
  const identity = await driveFingerprint([await openAsBlob(input)])
  for (const args of [['--demo'], ['--panorama', '--at', '1.5', input], [input]]) {
    const log = execFileSync(process.execPath, ['tools/first-drive.js', ...args], {
      cwd: tmp,
      encoding: 'utf8',
    })
    const dir = join(tmp, /Open (\.local\/field-[\w-]+)\/index.html/.exec(log)[1])
    const files = readdirSync(dir),
      load = (name) => readFileSync(join(dir, name), 'utf8')
    const d = JSON.parse(/^window.FIELD=(.*);$/m.exec(load('recording.js'))[1])
    assert.equal(d.views.length, args[0] === input ? 1 : 4)
    assert.equal(d.at, args[0] === '--demo' ? 3.3 : args[0] === input ? 2 : 1.5)
    assert.equal(files.length, 5 + d.views.length * 10)
    assert.match(load('index.html'), /connect-src 'none'/)
    assert.doesNotMatch(log + load('recording.js'), /SENTINEL|file:\/\/|\/Users\//)
    if (!d.demo) assert.equal(d.fingerprint, identity)
    const m = JSON.stringify({
      schema: 'road-atlas/bookmark/1',
      moment: d.at,
      feature: 'crosswalk',
      fingerprint: d.fingerprint,
    })
    assert.equal(readBookmark(m, d.fingerprint, d.length).moment, d.at)
    for (const v of d.views) {
      const video = join(dir, v.src)
      const meta = execFileSync(
        'ffprobe',
        ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', video],
        { encoding: 'utf8' },
      )
      assert.doesNotMatch(meta, /SENTINEL/)
      const streams = JSON.parse(meta).streams
      assert.equal(streams.length, 1)
      assert.equal(streams[0].codec_name, 'h264')
      assert.equal(Number(streams[0].start_time), 0)
      assert.equal(Number(streams[0].nb_frames), d.length * 20)
      execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-i', video, '-f', 'null', '-'])
    }
    console.log('Passed ' + d.layout + ' · ' + d.views.length + ' view(s) · ' + files.length + ' files')
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
