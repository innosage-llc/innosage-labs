import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'

function inputs(t) {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-routes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Byte fixtures for the packager. No camera footage or codecs required.
  const files = ['secret one.mp4', 'secret two.MP4'].map((name, i) => {
    const path = join(dir, name)
    writeFileSync(path, Buffer.from('\0\0\0\x18ftypisom\0\0\0\0isomavc' + i))
    return path
  })
  const output = join(dir, 'secret output.html')
  function run(...options) {
    const tool = join(import.meta.dirname, '../tools/route-view.js')
    const args = ['--a', files[0], '--b', files[1], '--output', output, ...options]
    const result = spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' })
    assert.doesNotMatch(result.stdout + result.stderr, /secret|atlas-routes-/)
    return result.status
  }
  return { run, files, output }
}

for (const same of [false, true]) {
  test(
    'offline routes contain exactly the chosen bytes and a pinned local script, same-drive=' + same,
    (t) => {
      const { run, files, output } = inputs(t)
      assert.equal(run(...(same ? ['--same-drive'] : [])), 0)
      const html = readFileSync(output, 'utf8')
      if (process.platform !== 'win32') assert.equal(statSync(output).mode & 0o077, 0)
      assert.doesNotMatch(html, /secret one|secret two|secret output|atlas-routes-/)
      assert.match(html, /default-src 'none'/)
      assert.match(html, /connect-src 'none'/)
      assert.match(html, /media-src blob:/)
      const encoded = [...html.matchAll(/type="application\/octet-stream" id="clip-\d">([^<]+)</g)]
      assert.deepEqual(
        encoded.map((m) => Buffer.from(m[1], 'base64')),
        files.map((f) => readFileSync(f)),
      )
      const [, script] = html.match(/<script>([\s\S]+)<\/script>/)
      const hash = createHash('sha256').update(script).digest('base64')
      assert.ok(html.includes("script-src 'sha256-" + hash + "'"))
      assert.ok(script.includes('sameDrive:' + same))
      assert.doesNotThrow(() => new Script(script))
      assert.equal(run(), 1)
      assert.equal(readFileSync(output, 'utf8'), html)
    },
  )
}

test('invalid input and unrequested options never create a partial preview', (t) => {
  const { run, files, output } = inputs(t)
  assert.equal(run('--a', files[1]), 1)
  assert.equal(run('--include-directory'), 1)
  writeFileSync(files[1], readFileSync(files[0]))
  assert.equal(run(), 1)
  writeFileSync(files[1], 'not an MP4')
  assert.equal(run(), 1)
  assert.throws(() => statSync(output), { code: 'ENOENT' })
})
