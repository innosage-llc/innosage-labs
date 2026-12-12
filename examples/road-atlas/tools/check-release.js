// Run from a clean checkout after npm ci. Fail before building a release if
// local-only file types, markers or broken guide links have entered the tree.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import assert from 'node:assert/strict'
import { modules } from '../src/bundle.js'
import { assets } from '../src/files.js'

const root = resolve(import.meta.dirname, '..')
const forbidden =
  /\/Users\/|\/home\/[^/]+\/|DVR_(?:FRONT|BACK|LEFT|RIGHT)_|PRIVATE_(?:PATH|TAG)_SENTINEL|-----BEGIN [^-]*PRIVATE KEY-----|\.local\/model-[a-z0-9_-]{7,}/i
function scan(value, file) {
  if (forbidden.test(value)) throw new Error('Private marker in ' + file)
}
assert.throws(() => scan('DVR_' + 'FRONT_' + 'test', 'fixture'), /Private marker/)
assert.throws(() => scan('PRIVATE_' + 'TAG_SENTINEL', 'fixture'), /Private marker/)
function visit(dir = '') {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (['.local', '.git', 'node_modules', '.ruff_cache', '.DS_Store', '__pycache__'].includes(entry.name))
      continue
    assert.ok(!entry.isSymbolicLink(), 'Unexpected symlink in example')
    if (entry.isDirectory()) {
      visit(file)
      continue
    }
    const src = readFileSync(join(root, file))
    if (file === 'sample/first-drive.zip') {
      scan(
        execFileSync('unzip', ['-p', join(root, file)], { maxBuffer: 8 * 1024 * 1024 }).toString('latin1'),
        file,
      )
      continue
    }
    assert.ok(
      file === 'sample/crossing.jpg' ||
        file === '.gitignore' ||
        /\.(?:md|js|css|svg|html|py|txt|json)$/.test(file),
      'Unexpected artifact in example',
    )
    assert.ok(
      !/(?:\.bookmark|\.atlas-shape|quality|compatibility)\.json$|Private model\.html$|(?:recording|local)\.js$|(?:first-reviewer|Reviewer access)\.txt$/i.test(
        file,
      ) || file === 'src/local.js',
      'Unexpected private artifact',
    )
    const content = src.toString()
    if (
      !file.startsWith('test/') &&
      file !== 'tools/check-release.js' &&
      file !== 'tools/check-first-drive.js'
    )
      scan(content, file)
    if (file.endsWith('.md')) {
      for (const [, url] of content.matchAll(/\]\(([^)]+)\)/g)) {
        if (/^https?:|^#/.test(url)) continue
        const path = resolve(root, dirname(file), decodeURIComponent(url.split('#')[0]))
        assert.ok(existsSync(path), 'Missing relative link in ' + file + ' to ' + url)
      }
    }
  }
}
visit()
const built = modules()
assert.deepEqual(Object.keys(built).sort(), ['assets.js', 'atlas.js', 'http.js', 'scene.js', 'worker.js'])
scan(JSON.stringify(built), 'worker')
for (const [path, { url }] of assets) {
  assert.match(path, /^\/(?:[a-z-]+\.(?:css|js|json|svg))?$/)
  const src = readFileSync(url, 'utf8')
  assert.ok(!/window\.FIELD|first-drive\.zip|\.local\/field-|data:video\//.test(src))
  if (path.endsWith('.js')) {
    for (const [, name] of src.matchAll(/from '\.\/([^']+)'/g))
      assert.ok(assets.has('/' + name), 'Missing browser import ' + name)
  }
}
console.log('Checked local guide links, release markers, browser imports and Worker allowlist.')
for (const task of ['test', 'check:sample', 'check:first-drive', 'check:browser', 'check:immersion']) {
  execFileSync('npm', ['run', task], { cwd: root, stdio: 'inherit' })
}
execFileSync(process.execPath, ['src/bundle.js'], { cwd: root, stdio: 'inherit' })
console.log('Release checks passed. Run check:model separately with the optional solver installed.')
