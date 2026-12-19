import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  executeSnapshot, prepareSnapshot, recheckSnapshotSource,
} from './skill/is-penpot-studio/scripts/ios-snapshot.mjs'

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
  return { directory, spec, specPath, prepare, output, request }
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

test('launches each snapshot command through a linked script directory', t => {
  const { directory, spec, specPath } = sample(t)
  const scripts = join(import.meta.dirname, 'skill/is-penpot-studio/scripts')
  const linked = join(directory, 'scripts')
  symlinkSync(scripts, linked, process.platform === 'win32' ? 'junction' : 'dir')

  for (const [entry, platform] of [['ios-snapshot.mjs', 'ios'], ['app-snapshot.mjs', 'android']]) {
    writeFileSync(specPath, JSON.stringify({ ...spec, platform }))
    const output = join(directory, platform)
    const stdout = execFileSync(process.execPath, [join(linked, entry), specPath, output], { encoding: 'utf8' })
    const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'))
    assert.equal(JSON.parse(stdout).runId, manifest.runId)
    assert.equal(manifest.platform ?? 'ios', platform)
  }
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
    getSharedPluginData: (_, key) => key === 'ios-snapshot' ? JSON.stringify(data) : null,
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

test('latest-main captures use a clean checkout at the live main commit and can be rechecked', t => {
  const bundle = sample(t)
  const { directory, spec, specPath, output, prepare } = bundle
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const commit = () => git('-C', 'build', '-c', 'user.name=Studio', '-c', 'user.email=studio@example.test',
    'commit', '--allow-empty', '-m', 'Build fixture')
  git('init', '--bare', 'origin.git')
  git('init', '-b', 'main', 'build')
  git('-C', 'build', 'remote', 'add', 'origin', '../origin.git')
  commit()
  git('-C', 'build', 'push', 'origin', 'main')

  spec.target.pageName = 'iOS · Latest main'
  assert.throws(prepare, /Supply source.checkout/)
  spec.source = { checkout: 'build' }
  assert.throws(prepare, /full Git commit/)
  spec.app.revision = git('-C', 'build', 'rev-parse', 'HEAD')
  writeFileSync(join(directory, 'build', 'untracked.swift'), 'unverified source')
  assert.throws(prepare, /clean source checkout/)
  rmSync(join(directory, 'build', 'untracked.swift'))
  const manifest = prepare()
  const manifestPath = join(output, 'manifest.json')
  assert.deepEqual(manifest.source, { branch: 'main', commit: spec.app.revision })
  assert.deepEqual(recheckSnapshotSource(specPath, manifestPath), manifest.source)
  assert.ok(!readFileSync(manifestPath, 'utf8').includes('"checkout"'))

  commit()
  git('-C', 'build', 'push', 'origin', 'main')
  git('-C', 'build', 'checkout', '--detach', spec.app.revision)
  assert.throws(() => recheckSnapshotSource(specPath, manifestPath), /current origin\/main commit/)
})

test('Android uses emulator density and keeps Android and iOS destinations separate', async t => {
  const { spec, prepare, request } = sample(t)
  spec.platform = 'android'
  spec.scale = 2.625
  spec.target.pageName = 'Android · Latest main'
  assert.throws(prepare, /Supply source.checkout/)
  spec.target.pageName = 'iOS · Latest main'
  assert.throws(prepare, /platform must match/)
  spec.target.pageName = 'Field Notes runtime'
  spec.target.pageId = pageId
  assert.throws(() => {
    spec.scale = 0
    prepare()
  }, /positive Android display scale/)
  spec.scale = 2.625
  const manifest = prepare()
  assert.equal(manifest.platform, 'android')
  assert.equal(manifest.states[0].scale, 2.625)
  const page = { id: pageId, name: spec.target.pageName, root: { children: [] } }
  const penpot = { currentFile: { id: fileId } }
  const storage = {}
  const preflight = () => request('00-preflight.js')(penpot, { getPageById: () => page }, storage)
  const data = JSON.stringify({ appId: spec.app.id })
  page.getSharedPluginData = (_, key) => key === 'ios-snapshot' ? data : null
  await assert.rejects(preflight(), /platform must match the existing snapshot page/)
  page.getSharedPluginData = (_, key) => key === 'android-snapshot' ? data : null
  assert.equal((await preflight()).pageId, pageId)
  assert.ok(storage.androidSnapshots[manifest.runId])
  assert.equal(storage.iosSnapshots, undefined)
})

test('adopts a legacy runtime page in place and accepts refreshes from verified main only', async t => {
  const { prepare } = sample(t)
  const base = prepare()
  const withMetadata = shape => {
    const data = new Map()
    return {
      ...shape,
      getSharedPluginData: (_, key) => data.get(key),
      setSharedPluginData: (_, key, value) => data.set(key, value),
    }
  }
  const photo = withMetadata({
    id: 'original-photo', type: 'rectangle',
    fills: [{ fillImage: { id: 'old-media', width: 1, height: 1 } }],
    resize(width, height) { Object.assign(this, { width, height }) },
  })
  const board = withMetadata({ id: 'original-board', type: 'board', width: 1, height: 1, x: 20, y: 20,
    name: 'Library · Empty', children: [photo] })
  const caption = withMetadata({ id: 'original-caption', type: 'text', name: 'Capture source', characters: 'previous runtime' })
  const page = withMetadata({ id: pageId, name: 'iOS · Latest main', root: { children: [caption, board] } })
  const penpot = {
    currentFile: { id: fileId },
    currentPage: page,
    location: { href: 'https://example.test/page' },
    uploadMediaData: async () => ({ id: 'new-media', width: 1, height: 1 }),
    history: { undoBlockBegin() {}, undoBlockFinish() {} },
  }
  const utils = {
    getPageById: () => page,
    setParentXY: (shape, parentX, parentY) => Object.assign(shape, { parentX, parentY }),
  }
  const storage = {}
  const commit = 'e'.repeat(40)
  const plan = {
    ...base, app: { ...base.app, revision: commit }, source: { branch: 'main', commit },
    target: { fileId, pageName: page.name, pageId,
      adopt: { captionId: caption.id, boards: [{ stateId: 'library.empty', boardId: board.id }] } },
  }
  const run = (action, input = {}, config = plan) => executeSnapshot(action, config, input, penpot, utils, storage)
  await assert.rejects(run('preflight', {}, { ...plan, source: undefined }), /verified latest-main captures/)
  board.children.push({ type: 'text' })
  await assert.rejects(run('preflight'), /original screenshot board and image/)
  board.children.pop()
  page.root.children.push(withMetadata({ id: 'unmapped-board', type: 'board' }))
  await assert.rejects(run('preflight'), /Map every existing screenshot board/)
  page.root.children.pop()
  assert.equal((await run('preflight')).pageId, pageId)
  await run('upload', { id: 'library.empty', base64: png.toString('base64') })
  await run('open')
  const newer = 'f'.repeat(40)
  const replacement = { ...plan, runId: 'replacement', app: { ...plan.app, revision: newer },
    source: { branch: 'main', commit: newer } }
  assert.equal((await run('preflight', {}, replacement)).pageId, pageId)
  await assert.rejects(run('open', {}, replacement), /Upload all verified captures/)
  await run('upload', { id: 'library.empty', base64: png.toString('base64') }, replacement)
  await run('open', {}, replacement)
  await assert.rejects(run('board', { id: 'library.empty' }), /Resume the pending refresh/)
  assert.equal((await run('board', { id: 'library.empty' }, replacement)).boardId, board.id)
  await run('finish', {}, replacement)
  const verified = await run('verify', {}, replacement)
  assert.equal(verified.pageId, pageId)
  assert.equal(verified.states[0].boardId, board.id)
  assert.deepEqual(page.root.children, [caption, board])
  assert.deepEqual(board.children, [photo])
  assert.equal(photo.fills[0].fillImage.id, 'new-media')
  assert.ok(caption.characters.includes(newer.slice(0, 12)))
  assert.equal(JSON.parse(page.getSharedPluginData('penpot-studio', 'ios-snapshot')).app.revision, newer)
})

test('design writes reject a snapshot, a stale tab and a different file', () => {
  const source = readFileSync(new URL('./skill/is-penpot-studio/scripts/assert-design-page.js', import.meta.url), 'utf8')
  const guard = new Function('penpot', source + '\nreturn assertDesignPage') // The MCP prepends the same source.
  const page = { id: pageId, name: 'Library', getSharedPluginData: () => null }
  const index = { name: '00 · Start here', getSharedPluginData: () => null }
  const penpot = { currentFile: { id: fileId, pages: [page, index] }, currentPage: page }
  const check = guard(penpot)
  assert.equal(check(fileId, pageId, 'runtime-page'), page)
  assert.throws(() => check(fileId, pageId, pageId), /feature design page/)
  for (const [platform, label] of [['ios', 'iOS'], ['android', 'Android'], ['web', 'Web']]) {
    page.name = label + ' · Latest main'
    assert.throws(() => check(fileId, pageId), /feature design page/)
    page.name = 'Retitled snapshot page'
    page.getSharedPluginData = (_, key) => key === platform + '-snapshot' ? '{"appId":"co.example.notes"}' : null
    assert.throws(() => check(fileId, pageId), /feature design page/)
    page.getSharedPluginData = () => null
    index.getSharedPluginData = (_, key) => key === platform + '-runtime-page' ? pageId : null
    assert.throws(() => check(fileId, pageId), /feature design page/)
    index.getSharedPluginData = () => null
  }
  assert.throws(() => check(fileId, 'different-page'), /destination changed/)
  assert.throws(() => check('different-file', pageId), /destination changed/)
})

test('web bundles require fixture evidence and cannot overwrite native runtime pages', async t => {
  const { spec, prepare, request } = sample(t)
  spec.platform = 'web'
  for (const name of ['iOS · Latest main', 'Android · Latest main']) {
    spec.target.pageName = name
    assert.throws(prepare, /platform must match/)
  }
  spec.target = {fileId, pageId, pageName:'Browser fixture'}
  assert.throws(prepare, /fixture ID/)
  spec.states[0].fixture = 'synthetic.notes'
  assert.throws(prepare, /visible landmark/)
  spec.states[0].landmark = 'No notes yet'
  spec.scale = 0
  assert.throws(prepare, /positive/)
  spec.scale = 1.25
  const bundle = prepare()
  assert.equal(bundle.platform, 'web')
  assert.equal(bundle.states[0].fixture, 'synthetic.notes')
  assert.equal(bundle.states[0].landmark, 'No notes yet')
  const preflight = request('00-preflight.js')
  for (const platform of ['ios', 'android']) {
    const p = {id: pageId, name: spec.target.pageName,
      getSharedPluginData: (_, key) => key === platform + '-snapshot' ? '{}' : ''}
    await assert.rejects(preflight({currentFile:{id:fileId}}, {getPageById:()=>p}, {}), /platform must match/)
  }
})

function motionSample(t) {
  const f = sample(t)
  const { directory, spec } = f
  spec.platform = 'web'
  spec.target = {fileId, pageId, pageName: 'Browser evidence'}
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64')
  writeFileSync(join(directory, 'next.png'), image)
  const base = { label: 'Panel', fixture: 'synthetic.notes', landmark: 'Panel expanded',
    evidence: { kind: 'observed' }, png: 'empty.png' }
  spec.states = [
    {...base, id:'panel.step-one'},
    {...base, id:'panel.step-two', png:'next.png'},
    {...base, id:'panel.reduced'},
    {...base, id:'panel.offline', evidence:{ kind:'replayed', reason:'Loopback request aborted' }},
  ]
  spec.coverage = {
    uncovered:[{ id:'panel.server-stopped', label:'Server unavailable', reason:'No local crash fixture' }],
    motion:[{ id:'panel.expand', trigger:'Click Expand',
      frames:[{ stateId:'panel.step-one', ms:0 }, { stateId:'panel.step-two', ms:250 }],
      reducedMotion:{ stateId:'panel.reduced' } }],
  }
  return f
}

test('web coverage publishes readable motion labels and verifies evidence after finish', async t => {
  const { spec, prepare } = motionSample(t)
  const plan = prepare()
  assert.deepEqual(plan.coverage, spec.coverage)
  assert.deepEqual(plan.states.map(s => s.label), ['Panel · +0 ms', 'Panel · +250 ms',
    'Panel · Reduced motion', 'Replay · Panel'])
  assert.equal(plan.requests.filter(name => name.startsWith('30-')).length, 4)
  assert.ok(!plan.requests.some(name => name.includes('server-stopped')))

  const tag = (metadata = {}) => ({
    getSharedPluginData: (_, k) => metadata[k],
    setSharedPluginData: (_, k, v) => { metadata[k] = v },
  })
  const caption = { characters:'Not yet published', ...tag({'web-source':spec.app.id}) }
  const boards = plan.states.map((s, i) => ({
    id:'board-'+i, type:'board', name:s.label, width:1, height:1, ...tag({'web-state':s.id}),
    children:[{ parentX:0, parentY:0, width:1, height:1, fills:[{fillImage:{id:'media-'+i,width:1,height:1}}],
      ...tag({'web-screenshot':s.id}) }],
  }))
  const page = { id:pageId, name:spec.target.pageName, root:{ children:[caption,...boards] },
    ...tag({'web-snapshot':JSON.stringify({appId:spec.app.id,pending:plan.runId})}) }
  const penpot = { currentFile:{id:fileId}, currentPage:page, location:{href:'https://example.test/runtime'} }
  const utils = { getPageById:() => page }
  const storage = { webSnapshots:{ [plan.runId]:{ media:Object.fromEntries(plan.states.map((s,i) => [s.id,{id:'media-'+i}])) } } }
  await executeSnapshot('finish',plan,{},penpot,utils,storage)
  assert.match(caption.characters, /3 observed · 1 replayed · 1 uncovered/)
  const receipt = await executeSnapshot('verify',plan,{},penpot,utils,storage)
  assert.deepEqual(receipt.coverage,spec.coverage)
  assert.deepEqual(receipt.states[3].evidence,spec.states[3].evidence)

  const saved = JSON.parse(page.getSharedPluginData('penpot-studio','web-snapshot'))
  const replace = data => page.setSharedPluginData('penpot-studio','web-snapshot',JSON.stringify(data))
  replace({...saved, coverage:{...saved.coverage, uncovered:[]}})
  await assert.rejects(executeSnapshot('verify',plan,{},penpot,utils,storage), /coverage did not pass/)
  replace({...saved, states:saved.states.map(s => s.id==='panel.offline' ? {...s,evidence:{kind:'observed'}} : s)})
  await assert.rejects(executeSnapshot('verify',plan,{},penpot,utils,storage), /did not match panel.offline/)
  replace(saved)
  await assert.rejects(executeSnapshot('preflight',{...plan,coverage:undefined},{},penpot,utils,storage), /Keep structured evidence/)
})

test('web coverage rejects missing provenance and unusable motion sequences', t => {
  const { spec, prepare, output } = motionSample(t)
  const states = spec.states, original = structuredClone(spec.coverage)
  const bad = (edit, pattern) => {
    spec.states = structuredClone(states)
    spec.coverage = structuredClone(original)
    edit(spec, spec.coverage.motion[0])
    assert.throws(prepare, pattern)
    assert.ok(!existsSync(output))
  }
  bad(s => delete s.coverage, /Use coverage/)
  bad(s => {s.coverage.gaps = []}, /Unknown coverage field/)
  bad(s => delete s.states[0].evidence, /Classify captured state/)
  bad(s => delete s.states[3].evidence.reason, /replay reason/)
  bad(s => {s.coverage.uncovered[0].id = 'panel.step-one'}, /duplicate uncovered state/)
  bad((s,m) => {m.frames[1].ms = 0}, /increasing nonnegative/)
  bad((s,m) => {m.frames[1].ms = 0.5}, /increasing nonnegative/)
  bad((s,m) => {m.frames[0].ms = -1}, /increasing nonnegative/)
  bad((s,m) => {m.frames[1].stateId = 'panel.step-one'}, /distinct matching/)
  bad((s,m) => {m.frames[1].stateId = 'missing.frame'}, /distinct matching/)
  bad(s => {s.states.reverse()}, /in playback order/)
  bad(s => {s.states[1].png = 'empty.png'}, /distinct frame images/)
  bad(s => {s.states[1].fixture = 'other.fixture'}, /distinct matching/)
  bad((s,m) => delete m.reducedMotion, /reduced-motion capture/)
  bad((s,m) => {m.reducedMotion = {stateId:'panel.step-one'}}, /distinct matching/)
  bad((s,m) => {m.reducedMotion = {uncoveredId:'missing.reduced'}}, /existing uncovered state/)
  bad(s => {s.platform = 'android'}, /for browser snapshots/)

  spec.platform = 'web'
  spec.states = structuredClone(states)
  spec.coverage = structuredClone(original)
  spec.coverage.motion[0].reducedMotion = { uncoveredId:'panel.server-stopped' }
  assert.deepEqual(prepare().coverage.motion[0].reducedMotion, { uncoveredId:'panel.server-stopped' })
})
