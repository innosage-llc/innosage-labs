import { exampleScene } from '../src/scene-view.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Miniflare } from 'miniflare'
import { modules } from '../src/bundle.js'
import { start } from '../src/local.js'

const random = () => randomBytes(32).toString('hex')
const anonymous = { me: null, drives: [], mine: [], queue: [], live: [] }

function worker(directory, setup) {
  const bundle = Object.entries(modules()).map(([name, contents]) => [name, { type: 'esm', contents }])
  const config = {
    name: 'atlas',
    compatibilityDate: '2026-01-01',
    compatibilityFlags: ['nodejs_compat'],
    manifest: { mainModule: 'worker.js', modules: Object.fromEntries(bundle) },
    env: {
      PILOT: { type: 'durable-object', worker: 'atlas', exportName: 'Pilot' },
      FIRST_REVIEWER_HASH: { type: 'text', value: createHash('sha256').update(setup).digest('hex') },
    },
    exports: { Pilot: { type: 'durable-object', storage: 'sqlite' } },
  }
  return new Miniflare({
    workers: [{ config }],
    resourcePersistencePath: directory,
    host: '127.0.0.1',
    cf: false,
    telemetry: { enabled: false },
    enableDevRegistry: false,
    logRequests: false,
  })
}

// Use the actual HTTP boundary in both runtimes. The Worker URL is synthetic
// and only reaches the local workerd process via dispatchFetch.
function client(origin, dispatch) {
  const secure = origin.startsWith('https:')
  const json = { 'Content-Type': 'application/json' }
  const request = (path, init) => dispatch(origin + path, init)
  async function api(action, body, cookie, status = 200, expectedActor) {
    const init =
      body === undefined
        ? { headers: {} }
        : { method: 'POST', headers: { ...json, origin }, body: JSON.stringify(body) }
    if (cookie) init.headers.cookie = cookie
    if (expectedActor) init.headers['X-Atlas-Actor'] = expectedActor
    const response = await request('/api/' + action, init)
    assert.equal(response.status, status, action)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const data = await response.json()
    const value = response.headers.get('set-cookie')
    if (status !== 200) {
      assert.deepEqual(Object.keys(data), ['error'])
      assert.equal(value, null)
    } else if (['join', 'login', 'logout', 'logoutAll', 'rotateKey'].includes(action)) {
      const ending = action.startsWith('logout')
      const name = secure ? '__Host-atlas' : 'local-atlas'
      assert.ok(value?.startsWith(name + '='))
      assert.match(value, /; HttpOnly\b/)
      assert.match(value, /; SameSite=Strict\b/)
      assert.match(value, /; Path=\/(?:;|$)/)
      assert.doesNotMatch(value, /; Domain=/i)
      assert.equal(value.includes('; Secure'), secure)
      assert.ok(value.includes(ending ? 'Max-Age=0' : 'Max-Age=604800'))
      assert.equal(value.startsWith(name + '=;'), ending)
    } else assert.equal(value, null)
    return { data, cookie: value?.split(';')[0] }
  }
  const state = async (cookie) => (await api('state', undefined, cookie)).data
  async function checkBoundary() {
    const expectStatus = async (path, status, init) => {
      const r = await request(path, init)
      await r.arrayBuffer()
      assert.equal(r.status, status, path)
    }
    const wrong = 'https://other.invalid'
    const post = { method: 'POST', headers: { ...json, origin }, body: '{}' }
    await expectStatus('/api/state', 403, { headers: { origin: wrong } })
    await expectStatus('/api/state', 403, { headers: { 'Sec-Fetch-Site': 'cross-site' } })
    await expectStatus('/api/state', 405, post)
    await expectStatus('/api/state?test=1', 404)
    await expectStatus('/api/login', 405)
    await expectStatus('/api/login', 403, { ...post, headers: json })
    await expectStatus('/api/login', 403, { ...post, headers: { ...json, origin: wrong } })
    await expectStatus('/api/login', 415, { ...post, headers: { origin } })
    await expectStatus('/api/login', 400, { ...post, body: '{' })
    // Whitespace is valid in JSON. Without the byte cap logout would succeed.
    await expectStatus('/api/logout', 200, { ...post, body: ' '.repeat(8190) + '{}' })
    await expectStatus('/api/logout', 400, { ...post, body: ' '.repeat(8191) + '{}' })
    const chunks = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(' '.repeat(8191)))
        controller.enqueue(new TextEncoder().encode('{}'))
        controller.close()
      },
    })
    await expectStatus('/api/logout', 400, { ...post, body: chunks, duplex: 'half' })
    await expectStatus('/.local/first-reviewer.txt', 404)
    await expectStatus('/src/atlas.js', 404)
    const asset = await request('/globe.js', { method: 'HEAD' })
    assert.equal(asset.status, 200)
    assert.equal(await asset.text(), '')
    assert.match(asset.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    assert.deepEqual(await state(), anonymous)
    await api('invite', { role: 'reviewer' }, null, 401)
    await api('login', { key: random() }, null, 401)
  }
  return { api, state, checkBoundary }
}

test('loopback HTTP enforces origin and body limits, revokes sessions and reopens SQLite', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'atlas-local-'))
  let server
  const open = async () => {
    server = start({ directory, port: 0 })
    await once(server, 'listening')
    assert.equal(server.address().address, '127.0.0.1')
    return client('http://127.0.0.1:' + server.address().port, fetch)
  }
  t.after(async () => {
    await server?.[Symbol.asyncDispose]()
    rmSync(directory, { recursive: true, force: true })
  })
  const local = await open()
  await local.checkBoundary()
  const invite = readFileSync(join(directory, 'first-reviewer.txt'), 'utf8').trim()
  const {
    data: { key },
    cookie,
  } = await local.api('join', { invite, alias: 'Moderator' })
  assert.equal((await local.state(cookie)).me.role, 'reviewer')
  await local.api('invite', { role: 'contributor' }, cookie, 409, 'another-account')
  assert.deepEqual((await local.api('members', {}, cookie)).data.invites, [])
  const second = await local.api('login', { key })
  assert.notEqual(cookie, second.cookie)
  await local.api('logout', {}, cookie)
  assert.deepEqual(await local.state(cookie), anonymous)
  await server[Symbol.asyncDispose]()
  const restarted = await open()
  assert.equal((await restarted.state(second.cookie)).me.alias, 'Moderator')
  await restarted.api('join', { invite, alias: 'Visitor' }, null, 403)
  await restarted.api('logoutAll', {}, second.cookie)
  assert.deepEqual(await restarted.state(second.cookie), anonymous)
})

test('Worker limits access management to reviewers and invalidates suspended accounts across restarts', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'atlas-members-'))
  const setup = random()
  let mf = worker(directory, setup)
  t.after(async () => {
    await mf.dispose()
    rmSync(directory, { recursive: true, force: true })
  })
  const { api, state } = client('https://atlas.invalid', (...args) => mf.dispatchFetch(...args))
  const founder = (await api('join', { invite: setup, alias: 'Founder' })).cookie
  const {
    data: { invite },
  } = await api('invite', { role: 'contributor' }, founder)
  const {
    cookie,
    data: { key },
  } = await api('join', { invite, alias: 'Contributor' })
  await api('members', {}, cookie, 403)
  const issued = (await api('invite', { role: 'reviewer' }, founder)).data.invite
  const { members, invites } = (await api('members', {}, founder)).data
  assert.deepEqual(
    members.map((m) => m.alias),
    ['Founder', 'Contributor'],
  )
  assert.equal(invites.length, 1)
  await api('revoke', { kind: 'invite', id: invites[0].id }, founder)
  await api('join', { invite: issued, alias: 'Visitor' }, null, 403)
  const id = members[1].id
  await api('drive', { cameras: 1, duration: 8, fingerprint: random() }, cookie, 409, members[0].id)
  assert.deepEqual((await state(cookie)).drives, [])
  await api('revoke', { kind: 'member', id }, founder, 200, members[0].id)
  await mf.dispose()
  mf = worker(directory, setup)
  assert.equal((await api('members', {}, founder)).data.members[1].disabled, true)
  assert.deepEqual(await state(cookie), anonymous)
  await api('login', { key }, null, 401)
  await api('reinstate', { id }, founder)
  assert.deepEqual(await state(cookie), anonymous)
  const fresh = await api('login', { key })
  assert.equal((await state(fresh.cookie)).me.id, id)
})

test('Worker SQLite keeps reviewed snapshots over restarts and purges withdrawn visits', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'atlas-worker-'))
  const setup = random()
  let mf = worker(directory, setup)
  t.after(async () => {
    await mf.dispose()
    rmSync(directory, { recursive: true, force: true })
  })
  const { api, state, checkBoundary } = client('https://atlas.invalid', (...args) =>
    mf.dispatchFetch(...args),
  )
  const insecure = await mf.dispatchFetch('http://atlas.invalid/api/state')
  assert.equal(insecure.status, 403)
  await insecure.text()
  await checkBoundary()
  const reviewer = (await api('join', { invite: setup, alias: 'Reviewer' })).cookie
  const {
    data: { invite },
  } = await api('invite', { role: 'contributor' }, reviewer)
  const author = (await api('join', { invite, alias: 'Contributor' })).cookie
  await api('invite', { role: 'reviewer' }, author, 403)
  const {
    data: { drive },
  } = await api('drive', { fingerprint: random(), cameras: 2, duration: 90 }, author)
  const fields = {
    day: '2025-01-01',
    moment: 5.75,
    profile: Array.from({ length: 32 }, (_, i) => i % 16),
    feature: 'crosswalk',
    condition: 'visible',
    weather: 'dry',
    light: 'day',
    approach: 'E',
    source: 'manual',
    place: { id: null, title: 'Fictional road', lat: 12.34, lon: 45.67 },
  }
  const draft = { id: null, driveId: drive.id, base: 0, submit: true, consent: true, fields }
  const {
    data: { visit },
  } = await api('save', draft, author)
  const id = visit.id
  const [pending] = (await state(reviewer)).queue
  assert.equal(pending.id, id)
  assert.ok(!('moment' in pending) && !('driveId' in pending))
  assert.deepEqual((await state(author)).live, [])
  const approval = { id, base: 1, decision: 'approve', reason: '' }
  await api('review', approval, author, 403)
  await api('review', approval, reviewer)
  await api('review', approval, reviewer, 409)
  const scene = { id, base: 1, bits: exampleScene(), consent: true, license: 'pilot-view-v1' }
  await api('offerScene', scene, author)
  const ref = { id, base: 1, offer: (await state(reviewer)).live[0].scene.offer }
  await api('readScene', ref, null, 401)
  assert.equal((await api('readScene', ref, reviewer)).data.bits, scene.bits)
  await api('reviewScene', { ...ref, decision: 'approve' }, reviewer)
  const edit = { ...draft, id, base: 1, fields: { ...fields, place: visit.place, condition: 'obscured' } }
  await api('save', edit, author)
  await mf.dispose()
  mf = worker(directory, setup)
  await api('join', { invite: setup, alias: 'Stranger' }, null, 403)
  await api('save', edit, author, 409)
  assert.deepEqual(await state(), anonymous)
  const { queue, live, drives } = await state(reviewer)
  assert.deepEqual(drives, [])
  assert.equal(queue[0].revision, 2)
  assert.equal(queue[0].condition, 'obscured')
  assert.equal(live.length, 1)
  assert.deepEqual(live[0], { ...pending, scene: { offer: ref.offer, revision: 1, status: 'approved' } })
  assert.equal((await api('readScene', ref, reviewer)).data.bits, scene.bits)
  assert.equal(live[0].condition, 'visible')
  assert.equal(live[0].revision, 1)
  assert.ok(!('driveId' in live[0]) && !('moment' in live[0]))
  await api('review', { ...approval, base: 2 }, reviewer)
  await api('readScene', ref, reviewer, 404)
  assert.deepEqual(
    (await state(author)).live.map((v) => v.revision),
    [2],
  )
  await api('withdraw', { id, base: 2 }, reviewer, 404)
  await api('withdraw', { id, base: 2 }, author)
  await api('deleteDrive', { driveId: drive.id }, author)
  await mf.dispose()
  mf = worker(directory, setup)
  await api('history', { id }, author, 404)
  assert.deepEqual((await state(reviewer)).live, [])
  assert.deepEqual((await state(author)).mine, [])
  assert.deepEqual((await state(author)).drives, [])
  await api('logout', {}, author)
  assert.deepEqual(await state(author), anonymous)
})
