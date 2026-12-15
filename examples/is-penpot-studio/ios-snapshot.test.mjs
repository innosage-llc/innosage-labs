import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { executeSnapshot, prepareSnapshot } from './skill/is-penpot-studio/scripts/ios-snapshot.mjs'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPtUAAAAASUVORK5CYII=', 'base64')
const fileId = 'a03dfc26-54aa-410d-ae2c-8e8eecb56c02'
const pageId = '1f11c5c3-0a20-4da5-9b0c-c0aeebec4e07'
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

function sample(t, image = png) {
  const directory = mkdtempSync(join(tmpdir(), 'studio-capture-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const capture = { id: 'library.empty', label: 'Library · Empty', png: 'empty.png' }
  const spec = {
    version: 1,
    target: { fileId, pageName: 'Field Notes · iOS' },
    app: { id: 'co.example.notes', name: 'Field Notes', revision: 'fixture-v1',
      device: 'iPhone 17 Pro', runtime: 'iOS 27.2' },
    capturedAt: '2026-12-15',
    states: [capture],
  }
  writeFileSync(join(directory, capture.png), image)
  const specPath = join(directory, 'snapshot.json')
  const output = join(directory, 'requests')
  const prepare = () => {
    writeFileSync(specPath, JSON.stringify(spec))
    return prepareSnapshot(specPath, output)
  }
  const request = file => new AsyncFunction('penpot', 'penpotUtils', 'storage', readFileSync(join(output, file), 'ascii'))
  return { spec, prepare, output, request }
}

test('prepares an ordered request bundle and retains Unicode labels', async t => {
  const { prepare, request } = sample(t)
  const manifest = prepare()
  assert.deepEqual(manifest.requests, [
    '00-preflight.js', '10-upload-library.empty.js', '20-open-page.js',
    '30-board-library.empty.js', '40-finish.js', '50-verify.js',
  ])
  assert.equal(manifest.states[0].label, 'Library · Empty')
  assert.deepEqual([manifest.states[0].width, manifest.states[0].height], [1, 1])
  assert.match(manifest.states[0].sha256, /^[a-f0-9]{64}$/)
  const storage = {}
  const result = await request(manifest.requests[0])({ currentFile: { id: fileId } },
    { getPages: () => [] }, storage)
  assert.deepEqual(result.states, ['library.empty'])
  assert.equal(result.pageId, null)
})

test('invalid capture or duplicate state leaves the request directory absent', t => {
  const invalid = sample(t, Buffer.from('invalid image'))
  assert.throws(invalid.prepare, /Expected a simulator PNG/)
  assert.equal(existsSync(invalid.output), false)

  const duplicate = sample(t)
  duplicate.spec.states.push({ ...duplicate.spec.states[0], label: 'Another label' })
  assert.throws(duplicate.prepare, /State IDs must be unique/)
  assert.equal(existsSync(duplicate.output), false)
})

test('stages and retries a split screenshot with one media upload', async t => {
  // Exercise the transport of opaque PNG bytes beyond the inline threshold.
  const bytes = Buffer.concat([png, Buffer.alloc(384_000, 7)])
  const { prepare, request } = sample(t, bytes)
  const { requests } = prepare()
  const parts = requests.filter(file => file.startsWith('10-part-'))
  assert.ok(parts.length >= 2)
  const upload = request('10-upload-library.empty.js')
  const storage = {}
  let uploads = 0
  const penpot = {
    currentFile: { id: fileId },
    async uploadMediaData(name, content, type) {
      uploads++
      assert.equal(name, 'library.empty.png')
      assert.equal(type, 'image/png')
      assert.deepEqual(Buffer.from(content), bytes)
      return { id: 'media', width: 1, height: 1 }
    },
  }
  await assert.rejects(upload(penpot, {}, storage), /Send every part/)
  for (const part of parts) await request(part)(penpot, {}, storage)
  await request(parts[0])(penpot, {}, storage)
  assert.equal((await upload(penpot, {}, storage)).mediaId, 'media')
  assert.equal((await upload(penpot, {}, storage)).mediaId, 'media')
  assert.equal(uploads, 1)
})

test('preflight protects the destination, required states and existing board identities', async t => {
  const { spec, prepare } = sample(t)
  spec.target.pageId = pageId
  const plan = prepare()
  let data
  const page = {
    id: pageId, name: spec.target.pageName, root: { children: [] },
    getSharedPluginData: () => JSON.stringify(data),
  }
  const penpotUtils = { getPageById: id => id === pageId ? page : null }
  const preflight = penpot => executeSnapshot('preflight', plan, {}, penpot, penpotUtils, {})
  await assert.rejects(preflight({ currentFile: { id: 'other-file' } }), /file changed/)
  const penpot = { currentFile: { id: fileId } }
  await assert.rejects(preflight(penpot), /existing Studio snapshot/)
  data = { appId: plan.app.id, states: [{ id: 'library.populated' }] }
  await assert.rejects(preflight(penpot), /Recapture the existing states: library.populated/)
  data = { appId: plan.app.id, pending: 'another-run' }
  await assert.rejects(preflight(penpot), /Resume the pending refresh/)
  data = { appId: plan.app.id, states: [{ id: 'library.empty', boardId: 'original-board' }] }
  await assert.rejects(preflight(penpot), /Restore the original board/)
  data = { appId: plan.app.id, pending: plan.runId }
  assert.equal((await preflight(penpot)).pageId, pageId)
})
