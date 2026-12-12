import { mkdtempSync, readFileSync, writeFileSync, readdirSync, openAsBlob } from 'node:fs'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { driveFingerprint } from '../public/identity.js'
import { build } from './first-drive.js'

// Maintainer-only release helper. Never accept source or output paths here.
if (process.argv.length !== 2) throw Error('This command only takes generated fixtures.')
const root = resolve(import.meta.dirname, '..')
const input = await build({ demo: true, files: [], at: null, pano: false })
const dir = mkdtempSync(join(root, '.local', 'sample-'))
for (const item of ['index.html', 'index.css', 'index.js', 'local-media.js'])
  writeFileSync(join(dir, item), readFileSync(join(input, item)))
for (let i = 1; i <= 4; i++) {
  const view = 'view-' + i
  const encode = (args, name) =>
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-nostdin',
      '-i',
      join(input, view + '.mp4'),
      ...args,
      '-an',
      '-map_metadata',
      '-1',
      join(dir, name),
    ])
  encode(
    [
      '-vf',
      'scale=480:270,fps=10',
      '-c:v',
      'libx264',
      '-crf',
      '32',
      '-preset',
      'slow',
      '-g',
      '10',
      '-movflags',
      '+faststart',
    ],
    view + '.mp4',
  )
  encode(['-vf', 'fps=9/12,scale=192:108', '-frames:v', '9', '-q:v', '6'], view + '-%02d.jpg')
}
// A portable exercise has its own four inputs. Bind bookmarks to the files
// in this ZIP, so someone with only the download can practise the handoff.
const info = JSON.parse(/^window.FIELD=(.*);$/m.exec(readFileSync(join(input, 'recording.js'), 'utf8'))[1])
if (!info.demo || info.views.length !== 4 || info.start !== 0) throw Error('Expected the fictional sample.')
info.fingerprint = await driveFingerprint(
  await Promise.all(info.views.map((v) => openAsBlob(join(dir, v.src)))),
)
writeFileSync(join(dir, 'recording.js'), 'window.FIELD=' + JSON.stringify(info) + ';\n')
writeFileSync(
  join(dir, 'READ-ME.txt'),
  'Extract all files and open index.html locally. Choose Reveal the crossing. The four MP4 files here are the inputs for this fictional exercise. A private bookmark matches these four files in any order. Use the editor only on a disposable local test atlas. Never submit the example to a real atlas. See https://github.com/innosage-llc/innosage-labs/pull/272 for the project.\n',
)
const files = readdirSync(dir).sort()
if (files.length !== 46) throw Error('Check generated file count.')
execFileSync('zip', ['-X', '-q', '../' + dir.split(/[\\/]/).at(-1) + '.zip', ...files], { cwd: dir })
console.log('Generated a fictional exercise at ' + dir + '.zip')
