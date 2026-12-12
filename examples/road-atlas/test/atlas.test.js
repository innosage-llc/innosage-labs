import { exampleScene } from '../src/scene-view.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Atlas } from '../src/atlas.js'

// All identities, coordinates, signatures and credentials here are synthetic.
// A temporary file exercises restarts. Most tests use no filesystem storage.
const random = () => randomBytes(32).toString('hex')
const hash = (s) => createHash('sha256').update(s).digest('hex')
const week = 7 * 24 * 60 * 60 * 1000
function setup(t, disk = false) {
  const folder = disk && mkdtempSync(join(tmpdir(), 'atlas-test-'))
  const path = disk ? join(folder, 'test.sqlite') : ':memory:'
  let db = new DatabaseSync(path)
  const exec = (sql, ...args) => db.prepare(sql).all(...args)
  const bootstrap = random()
  let atlas = new Atlas(exec, { hash: hash(bootstrap) })
  function reopen(code) {
    if (disk) {
      db.close()
      db = new DatabaseSync(path)
    }
    atlas = new Atlas(exec, code)
  }
  t.after(() => {
    db.close()
    if (folder) rmSync(folder, { recursive: true, force: true })
  })
  function call(action, body = {}, session) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const reply = atlas.handle(action, body, session)
      db.exec('COMMIT')
      return reply
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
  const act = (who, action, body = {}) => call(action, body, who?.session).data
  const state = (who) => act(who, 'state')
  const enroll = (alias, issuer, role = 'contributor') => {
    const invite = issuer ? act(issuer, 'invite', { role }).invite : bootstrap
    const reply = call('join', { alias, invite })
    return { session: reply.session, key: reply.data.key }
  }
  const drive = (who, fingerprint = random()) =>
    act(who, 'drive', { fingerprint, cameras: 4, duration: 90 }).drive
  const save = (who, d, fields, prior = null, submit = true) =>
    act(who, 'save', {
      id: prior?.id ?? null,
      base: prior?.revision ?? 0,
      driveId: d.id,
      fields,
      submit,
      consent: submit,
    }).visit
  const review = (who, v, decision = 'approve', reason = '') =>
    act(who, 'review', { id: v.id, base: v.revision, decision, reason })
  return { call, act, exec, reopen, state, enroll, drive, save, review, bootstrap }
}

const feature = (patch = {}) => ({
  day: '2025-01-01',
  moment: 7.25,
  profile: Array.from({ length: 32 }, (_, i) => i % 16),
  feature: 'crosswalk',
  condition: 'visible',
  weather: 'unknown',
  light: 'day',
  approach: 'N',
  source: 'manual',
  place: { id: null, title: 'Fictional bend', lat: 10.12, lon: 20.19 },
  ...patch,
})
const privateFields = () => feature({ source: 'unplaced', place: null })
const neighborFields = (moment = 7.25) => feature({ source: 'neighbor', place: null, moment })
const denied = (code, fn) =>
  assert.throws(fn, (err) => err.status === code && typeof err.message === 'string')

test('a setup digest works once before enrollment, survives a restart and never becomes a recovery key', (t) => {
  const { call, reopen, state, enroll, exec, bootstrap } = setup(t, true)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  now += 2 * week
  reopen({ hash: hash(bootstrap) })
  assert.deepEqual(state(), { me: null, drives: [], mine: [], queue: [], live: [] })
  denied(403, () => call('join', { alias: 'wrong', invite: hash(bootstrap) }))
  denied(400, () => call('join', { alias: 'bad name', invite: bootstrap }))
  const admin = enroll('reviewer')
  assert.equal(state(admin).me.role, 'reviewer')
  assert.equal(exec('SELECT * FROM atlas_invites').length, 0)
  assert.equal(exec('SELECT key_hash AS h FROM atlas_members')[0].h, hash(admin.key))
  assert.equal(exec('SELECT hash AS h FROM atlas_sessions')[0].h, hash(admin.session))
  const other = random()
  reopen(other)
  assert.equal(state(admin).me.alias, 'reviewer')
  for (const invite of [other, bootstrap]) denied(403, () => call('join', { alias: 'another', invite }))
  denied(401, () => call('login', { key: bootstrap }))
  denied(401, () => call('login', { key: hash(admin.key) }))
})

test('removing or replacing setup credentials before first enrollment invalidates old setup codes', (t) => {
  const { call, reopen, bootstrap } = setup(t)
  reopen(null)
  denied(403, () => call('join', { alias: 'demo', invite: bootstrap }))
  const second = random(),
    third = random()
  reopen(second)
  reopen(third)
  denied(403, () => call('join', { alias: 'demo', invite: second }))
  assert.ok(call('join', { alias: 'demo', invite: third }).session)
})

test('only reviewers create invitations, with role, expiry, case-insensitive alias uniqueness and one use', (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { enroll, call, act, state, exec } = setup(t)
  const lead = enroll('First')
  const member = enroll('Second', lead)
  const secondReviewer = enroll('Third', lead, 'reviewer')
  assert.equal(state(secondReviewer).me.role, 'reviewer')
  assert.equal(state(member).me.role, 'contributor')
  denied(403, () => act(member, 'invite', { role: 'reviewer' }))
  denied(400, () => act(lead, 'invite', { role: 'superuser' }))
  const { invite } = act(lead, 'invite', { role: 'contributor' })
  assert.equal(exec('SELECT hash FROM atlas_invites')[0].hash, hash(invite))
  denied(409, () => call('join', { alias: 'first', invite }))
  denied(400, () => call('join', { alias: 'person', invite, role: 'reviewer' }))
  const registered = call('join', { alias: 'person', invite })
  assert.equal(state(registered).me.role, 'contributor')
  denied(403, () => call('join', { alias: 'a-fourth', invite }))
  const unused = act(lead, 'invite', { role: 'contributor' }).invite
  now += week
  denied(403, () => call('join', { alias: 'late', invite: unused }))
  assert.equal(state(registered).me, null)
  denied(401, () => act(lead, 'invite', { role: 'reviewer' }))
})

test('reviewers see only account labels and active invitation handles, then can cancel an unused code', (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { enroll, act, call, state } = setup(t)
  const lead = enroll('founder'),
    second = enroll('team', lead, 'reviewer'),
    author = enroll('owner', lead)
  const old = act(lead, 'invite', { role: 'reviewer' }).invite
  const current = act(lead, 'invite', { role: 'contributor' }).invite
  const list = act(second, 'members')
  assert.deepEqual(
    list.members,
    [lead, second, author].map((who) => ({ ...state(who).me, disabled: false })),
  )
  assert.deepEqual(
    list.invites.map((v) => v.role),
    ['reviewer', 'contributor'],
  )
  for (const [i, value] of [old, current].entries()) {
    const invite = list.invites[i]
    assert.deepEqual(Object.keys(invite).sort(), ['expires', 'id', 'role'])
    assert.equal(invite.expires, now + week)
    assert.ok(!JSON.stringify(list).includes(value) && !JSON.stringify(list).includes(hash(value)))
  }
  const cancel = { kind: 'invite', id: list.invites[1].id }
  for (const [action, body] of [
    ['members', {}],
    ['revoke', cancel],
    ['reinstate', { id: list.members[1].id }],
  ]) {
    denied(401, () => act(null, action, body))
    denied(403, () => act(author, action, body))
  }
  denied(400, () => act(lead, 'members', { keys: true }))
  denied(400, () => act(lead, 'revoke', { kind: 'unknown', id: randomUUID() }))
  denied(404, () => act(lead, 'revoke', { kind: 'invite', id: hash(current) }))
  act(second, 'revoke', cancel)
  denied(404, () => act(lead, 'revoke', cancel))
  denied(403, () => call('join', { invite: current, alias: 'visitor' }))
  assert.deepEqual(act(lead, 'members').invites, [list.invites[0]])
  now += week
  const renewed = call('login', { key: lead.key })
  assert.deepEqual(act(renewed, 'members').invites, [])
  denied(404, () => act(renewed, 'revoke', { kind: 'invite', id: list.invites[0].id }))
})

test('suspension revokes sessions and issued invitations across restart, preserving visits for reinstatement', (t) => {
  const { enroll, act, call, state, reopen, drive, save, review } = setup(t, true)
  const lead = enroll('founder'),
    second = enroll('team', lead, 'reviewer')
  const peer = enroll('peer', second, 'reviewer'),
    owner = enroll('owner', peer)
  const accounts = [lead, second, peer, owner].map((who) => state(who).me)
  const revoke = (who, i) => act(who, 'revoke', { kind: 'member', id: accounts[i].id })
  const restore = (who, i) => act(who, 'reinstate', { id: accounts[i].id })
  const otherSession = call('login', { key: second.key })
  const issued = act(second, 'invite', { role: 'reviewer' }).invite
  const safe = act(lead, 'invite', { role: 'contributor' }).invite
  for (const [who, i] of [
    [lead, 0],
    [second, 1],
    [peer, 0],
    [peer, 1],
    [second, 2],
  ]) {
    denied(403, () => revoke(who, i))
    denied(403, () => restore(who, i))
  }
  denied(404, () => act(lead, 'revoke', { kind: 'member', id: randomUUID() }))
  const report = save(second, drive(second), feature())
  review(lead, report)
  const before = state(second)
  revoke(lead, 1)
  reopen(null)
  assert.equal(state(second).me, null)
  assert.equal(state(otherSession).me, null)
  assert.deepEqual(state(lead).live, before.live)
  assert.deepEqual(
    act(lead, 'members').members.map((m) => m.disabled),
    [false, true, false, false],
  )
  denied(401, () => call('login', { key: second.key }))
  denied(401, () => act(second, 'members'))
  denied(409, () => revoke(lead, 1))
  denied(403, () => restore(peer, 1))
  restore(lead, 1)
  denied(409, () => restore(lead, 1))
  assert.equal(state(otherSession).me, null)
  assert.equal(state(second).me, null)
  assert.deepEqual(state(call('login', { key: second.key })), before)
  denied(403, () => call('join', { invite: issued, alias: 'latecomer' }))
  assert.equal(state(call('join', { invite: safe, alias: 'newcomer' })).me.role, 'contributor')
  revoke(peer, 3)
  denied(401, () => call('login', { key: owner.key }))
  restore(peer, 3)
  assert.deepEqual(state(call('login', { key: owner.key })).me, accounts[3])
})

test('session isolation, login on another device, rotation with proof, revocation and logout', (t) => {
  const { call, state, act, enroll } = setup(t)
  const first = enroll('reviewer')
  const owner = enroll('owner', first)
  const another = call('login', { key: owner.key })
  assert.notEqual(another.session, owner.session)
  assert.deepEqual(state(another).me, state(owner).me)
  denied(401, () => act(another, 'rotateKey', { key: first.key }))
  assert.ok(state(owner).me)
  const newSession = call('rotateKey', { key: owner.key }, another.session)
  denied(401, () => call('login', { key: owner.key }))
  assert.equal(state(owner).me, null)
  assert.equal(state(another).me, null)
  assert.equal(state(newSession).me.alias, 'owner')
  const again = call('login', { key: newSession.data.key })
  assert.equal(call('logout', {}, again.session).session, null)
  assert.equal(state(again).me, null)
  assert.ok(state(newSession).me)
  const other = call('login', { key: newSession.data.key })
  assert.equal(call('logoutAll', {}, newSession.session).session, null)
  assert.equal(state(newSession).me, null)
  assert.equal(state(other).me, null)
  assert.ok(state(first).me)
  denied(401, () => act(null, 'save'))
  denied(404, () => act(first, 'constructor'))
})

test('one fingerprint registers once, cross-owner duplication and unwanted drive metadata are rejected', (t) => {
  const { enroll, drive, state, act } = setup(t)
  const one = enroll('first'),
    two = enroll('second', one)
  const d = drive(one)
  assert.deepEqual(drive(one, d.fingerprint), d)
  assert.equal(state(one).drives.length, 1)
  assert.equal(state(two).drives.length, 0)
  denied(409, () => drive(two, d.fingerprint))
  for (const patch of [
    { fingerprint: 'bad' },
    { cameras: 0 },
    { cameras: 5 },
    { duration: 0 },
    { duration: 1.5 },
    { duration: 86401 },
    { rawPath: 'example' },
  ]) {
    denied(400, () => act(one, 'drive', { cameras: 2, duration: 60, fingerprint: random(), ...patch }))
  }
  denied(404, () => act(two, 'deleteDrive', { driveId: d.id }))
  act(one, 'deleteDrive', { driveId: d.id })
  assert.equal(state(one).drives.length, 0)
})

test('structured-field allowlist blocks raw metadata, malformed data and invalid placement before persistence', (t) => {
  const { enroll, drive, save, state, act } = setup(t)
  const lead = enroll('first')
  const d = drive(lead)
  const { place } = feature()
  const invalid = [
    { day: '3025-01-01' },
    { day: '1899-12-31' },
    { day: '2025-02-29' },
    { day: '2025-01-01T00:00:00Z' },
    { profile: Array(32).fill(16) },
    { profile: Array(32).fill(3.5) },
    { profile: [] },
    { moment: -1 },
    { moment: 91 },
    { moment: null },
    { weather: 'sunny' },
    { source: 'unplaced' },
    { source: 'revisit' },
    { source: 'simulated' },
    { place: null },
    { place: false },
    { place: [] },
    { media: 'file' },
    { track: [1, 2] },
    { filename: 'test' },
    { condition: 'absent' },
    { feature: 'other' },
    ...[
      { lat: 22.1234 },
      { lon: 200 },
      { title: '10 Main' },
      { title: '<title>' },
      { title: 'x' },
      { id: 'fake' },
      { accuracy: 1 },
      { lat: '5.10' },
    ].map((p) => ({ place: { ...place, ...p } })),
  ]
  for (const patch of invalid) denied(400, () => save(lead, d, feature(patch)))
  denied(409, () => save(lead, d, feature({ place: { ...place, id: randomUUID() } })))
  denied(400, () => save(lead, d, privateFields()))
  const payload = { id: null, driveId: d.id, base: 0, submit: true, consent: false, fields: feature() }
  denied(400, () => act(lead, 'save', payload))
  denied(400, () => act(lead, 'save', { ...payload, consent: 'yes' }))
  denied(400, () => act(lead, 'save', { ...payload, consent: true, driveUrl: 'file' }))
  assert.equal(state(lead).mine.length, 0)
})

test('private unplaced visit gets GPS later, then requires a different reviewer and excludes sensitive fields', (t) => {
  const { enroll, drive, save, act, review, state, reopen } = setup(t, true)
  const reviewer = enroll('first'),
    owner = enroll('owner', reviewer),
    other = enroll('other', reviewer)
  const d = drive(owner)
  const draft = save(owner, d, privateFields(), null, false)
  assert.equal(draft.status, 'private')
  assert.deepEqual(state(reviewer).queue, [])
  assert.deepEqual(state(other).live, [])
  denied(404, () => act(reviewer, 'history', { id: draft.id }))
  denied(404, () => save(other, d, feature()))
  denied(404, () => act(other, 'withdraw', { id: draft.id, base: 1 }))
  reopen(null)
  assert.deepEqual(state(owner).mine, [draft])
  const placed = save(owner, d, feature({ source: 'gps' }), draft)
  assert.equal(placed.driveId, draft.driveId)
  assert.equal(placed.id, draft.id)
  assert.equal(placed.revision, 2)
  assert.equal(placed.status, 'pending')
  const queue = state(reviewer).queue
  assert.equal(queue.length, 1)
  assert.equal(queue[0].id, placed.id)
  assert.deepEqual(state(other).queue, [])
  assert.deepEqual(state(owner).live, [])
  denied(403, () => review(owner, placed))
  denied(403, () => review(other, placed))
  review(reviewer, placed)
  assert.equal(state(reviewer).queue.length, 0)
  assert.equal(state(other).live.length, 1)
  const publicRow = state(other).live[0]
  assert.deepEqual(queue, [publicRow])
  for (const key of ['owner', 'driveId', 'moment', 'fingerprint', 'reason', 'publishedRevision', 'status']) {
    assert.ok(!Object.hasOwn(publicRow, key))
  }
  assert.equal(publicRow.alias, 'owner')
  assert.equal(publicRow.revision, 2)
  assert.equal(publicRow.source, 'gps')
  assert.equal(state(owner).mine[0].publishedRevision, 2)
  denied(409, () => review(reviewer, placed))
  const own = save(reviewer, drive(reviewer), feature())
  assert.equal(state(reviewer).queue.length, 0)
  denied(403, () => review(reviewer, own))
  denied(403, () => review(reviewer, own, 'return'))
  const secondReviewer = enroll('team', reviewer, 'reviewer')
  review(secondReviewer, own)
  review(reviewer, own, 'remove', 'privacy')
  assert.deepEqual(state(other).live, [publicRow])
})

test('simulated drives require opt-in, consent and independent review, isolated from the map', (t) => {
  const { enroll, drive, act, save, review, state, reopen } = setup(t, true)
  const author = enroll('Author')
  const checker = enroll('Checker', author, 'reviewer')
  const member = enroll('Member', author)
  const d = drive(author)
  denied(400, () => save(author, d, privateFields()))
  denied(400, () => save(author, d, feature({ source: 'neighbor' })))
  denied(400, () =>
    act(author, 'save', {
      id: null,
      driveId: d.id,
      base: 0,
      fields: neighborFields(),
      submit: true,
      consent: false,
    }),
  )
  const draft = save(author, d, neighborFields(), null, false)
  assert.equal(state(checker).neighborQueue, undefined)
  const pending = save(author, d, neighborFields(), draft)
  assert.equal(state(member).neighborQueue, undefined)
  assert.equal(state(author).neighborQueue, undefined)
  assert.equal(state(author).neighbors, undefined)
  assert.deepEqual(state(checker).queue, [])
  denied(403, () => review(author, pending))
  denied(403, () => review(member, pending))
  review(checker, pending, 'return', 'quality')
  denied(409, () => review(checker, pending))
  assert.equal(state(checker).neighborQueue, undefined)
  const revised = save(author, d, neighborFields(12), pending)
  const { moment, ...shared } = neighborFields(12)
  const expected = [{ ...shared, alias: 'Author', id: revised.id, revision: 3 }]
  assert.deepEqual(state(checker).neighborQueue, expected)
  review(checker, revised)
  reopen()
  assert.equal(state().neighbors, undefined)
  assert.equal(state(checker).neighborQueue, undefined)
  assert.deepEqual(state(member).live, [])
  assert.deepEqual(state(member).neighbors, expected)
  assert.ok(!JSON.stringify(state(member)).includes(d.id))
  assert.ok(!JSON.stringify(state(member)).includes(d.fingerprint))
  const next = save(author, d, neighborFields(20), revised)
  assert.deepEqual(state(member).neighbors, expected)
  review(checker, revised, 'remove', 'privacy')
  denied(409, () => review(checker, next))
  assert.equal(state(member).neighbors, undefined)
  assert.equal(state(checker).neighborQueue, undefined)
})

test('only independent drives can be neighbors and withdrawing or opting out releases the slot', (t) => {
  const { enroll, drive, act, save, review, state } = setup(t)
  const checker = enroll('Checker')
  const owner = enroll('Owner', checker)
  const d = drive(owner)
  const first = save(owner, d, neighborFields())
  const draft = save(owner, d, neighborFields(20), null, false)
  denied(409, () => save(owner, d, neighborFields(20), draft))
  review(checker, first)
  denied(409, () => save(owner, d, neighborFields(20), draft))
  const other = save(owner, drive(owner), neighborFields(20))
  review(checker, other)
  assert.deepEqual(
    state(checker).neighbors.map((row) => row.id),
    [first.id, other.id],
  )
  act(owner, 'withdraw', { id: other.id, base: other.revision })
  denied(404, () => review(checker, other))
  assert.deepEqual(
    state(checker).neighbors.map((row) => row.id),
    [first.id],
  )
  save(owner, d, privateFields(), first, false)
  assert.equal(state(checker).neighbors, undefined)
  review(checker, save(owner, d, neighborFields(20), draft))
  assert.equal(state(checker).neighbors[0].id, draft.id)
})

test('GPS immediately retires approved and pending simulations and revokes 3D on the whole drive', (t) => {
  const { enroll, drive, act, save, review, state, exec, reopen } = setup(t, true)
  const checker = enroll('Checker')
  const owner = enroll('Owner', checker)
  const member = enroll('Member', checker)
  for (const sibling of [false, true]) {
    const d = drive(owner)
    const report = save(owner, d, neighborFields())
    review(checker, report)
    const ref = { id: report.id, base: report.revision }
    const payload = { ...ref, bits: exampleScene(), consent: true, license: 'pilot-view-v1' }
    denied(400, () => act(owner, 'offerScene', { ...payload, consent: false }))
    act(owner, 'offerScene', payload)
    const grant = { ...ref, offer: state(checker).neighbors[0].scene.offer }
    assert.equal(state(member).neighbors[0].scene, undefined)
    denied(404, () => act(member, 'readScene', grant))
    act(checker, 'reviewScene', { ...grant, decision: 'approve' })
    const update = save(owner, d, neighborFields(13), report)
    const gps = feature({ source: 'gps' })
    denied(409, () => save(owner, d, gps, report))
    assert.equal(act(member, 'readScene', grant).bits, payload.bits)
    // Test both a pending correction in place and a GPS fix saved privately elsewhere.
    const correction = save(owner, d, gps, sibling ? null : update, !sibling)
    reopen()
    assert.equal(state(owner).drives.find((row) => row.id === d.id).hasPlacement, true)
    assert.equal(state(owner).mine.find((row) => row.id === report.id).publishedRevision, null)
    assert.equal(state(checker).neighborQueue, undefined)
    assert.equal(state(member).neighbors, undefined)
    assert.equal(exec('SELECT * FROM atlas_scenes').length, 0)
    denied(404, () => act(member, 'readScene', grant))
    denied(404, () => act(checker, 'reviewScene', { ...grant, decision: 'approve' }))
    denied(409, () => review(checker, update))
    denied(409, () => save(owner, d, neighborFields()))
    denied(409, () => save(owner, d, neighborFields(), correction))
    assert.equal(state(checker).queue.length, sibling ? 0 : 1)
    if (!sibling) {
      assert.deepEqual(state(member).live, [])
      review(checker, correction)
      assert.deepEqual(state(member).live[0].place, correction.place)
      assert.equal(state(member).live[0].source, 'gps')
      assert.equal(state(member).live[0].scene, undefined)
    }
  }
})

test('manual and revisit pins replace simulation only for the corrected observation', (t) => {
  const { enroll, drive, save, review, state } = setup(t)
  const checker = enroll('Checker')
  const owner = enroll('Owner', checker)
  const pin = save(checker, drive(checker), feature())
  const second = enroll('Second', checker, 'reviewer')
  review(second, pin)
  for (const fields of [feature(), feature({ source: 'revisit', place: pin.place })]) {
    const d = drive(owner)
    const report = save(owner, d, neighborFields())
    review(checker, report)
    const correction = save(owner, d, fields, report)
    assert.equal(state(checker).neighbors, undefined)
    review(checker, correction)
    denied(409, () => save(owner, d, neighborFields(), correction))
    const draft = save(owner, d, privateFields(), correction, false)
    denied(409, () => save(owner, d, neighborFields(), draft))
    assert.equal(state(owner).mine[0].hasPlacement, true)
    assert.equal(state(owner).drives[0].hasPlacement, undefined)
    const separate = save(owner, d, neighborFields(20))
    review(checker, separate)
    assert.equal(state(checker).neighbors[0].id, separate.id)
    assert.equal(state(checker).live.at(-1).id, correction.id)
    review(checker, separate, 'remove')
  }
})

test('return, restore and stale submissions never change the approved snapshot without reapproval', (t) => {
  const { enroll, drive, save, act, review, state } = setup(t)
  const lead = enroll('lead'),
    owner = enroll('owner', lead),
    other = enroll('other', lead, 'reviewer')
  const d = drive(owner)
  const initial = save(owner, d, feature())
  review(lead, initial)
  const live = state(lead).live
  const corrected = feature({ place: initial.place, weather: 'rain', light: 'dusk', day: '2025-02-01' })
  const v2 = save(owner, d, corrected, initial)
  assert.equal(v2.publishedRevision, 1)
  denied(409, () => save(owner, d, corrected, initial))
  denied(409, () => save(owner, drive(owner), corrected, v2))
  review(lead, v2, 'return', 'quality')
  assert.equal(state(owner).mine[0].reason, 'quality')
  denied(409, () => review(other, v2, 'approve'))
  const v3 = save(owner, d, corrected, v2)
  const v4 = save(owner, d, { ...corrected, approach: 'E' }, v3)
  denied(409, () => review(lead, v3))
  assert.deepEqual(state(lead).live, live)
  review(other, v4)
  assert.equal(state(lead).live[0].approach, 'E')
  assert.equal(state(lead).live[0].revision, 4)
  denied(409, () => review(lead, initial, 'remove', 'other'))
  const { history } = act(owner, 'history', { id: initial.id })
  assert.deepEqual(
    history.map((x) => x.revision),
    [4, 3, 2, 1],
  )
  assert.equal(history[2].status, 'returned')
  assert.equal(history[2].reason, 'quality')
  const original = Object.fromEntries(Object.keys(feature()).map((k) => [k, history[3][k]]))
  const restored = save(owner, d, original, v4)
  assert.equal(restored.revision, 5)
  assert.equal(state(lead).live[0].revision, 4)
  review(lead, restored)
  assert.deepEqual(state(lead).live, [{ ...live[0], revision: 5 }])
})

test('only deliberate matches can join a place, and one drive cannot double vote even across pending edits', (t) => {
  const { enroll, drive, save, review, state } = setup(t)
  const lead = enroll('lead'),
    one = enroll('one', lead),
    two = enroll('two', lead)
  const d = drive(one),
    d2 = drive(two)
  const first = save(one, d, feature())
  const revisit = feature({ source: 'revisit', place: first.place, condition: 'obscured' })
  denied(409, () => save(two, d2, revisit))
  review(lead, first)
  denied(409, () => save(one, d, revisit))
  denied(409, () => save(one, d, feature()))
  denied(409, () => save(two, d2, { ...revisit, feature: 'lane' }))
  denied(409, () => save(two, d2, { ...revisit, place: { ...first.place, lat: 20 } }))
  const second = save(two, d2, revisit)
  review(lead, second)
  assert.equal(state(lead).live[0].place.id, state(lead).live[1].place.id)
  const distinct = save(two, d2, feature({ place: { ...feature().place, title: 'Neighboring crossing' } }))
  assert.notEqual(distinct.place.id, first.place.id)
  const changed = save(one, d, privateFields(), first, false)
  denied(409, () => save(one, d, revisit))
  assert.equal(changed.publishedRevision, 1)
  assert.equal(state(lead).live.length, 2)
})

test('a takedown leaves later private or returned versions and their reasons intact', (t) => {
  const { enroll, act, drive, save, review, state } = setup(t)
  const lead = enroll('lead'),
    owner = enroll('owner', lead)
  for (const submit of [false, true]) {
    const d = drive(owner)
    const v1 = save(owner, d, feature())
    review(lead, v1)
    const newer = save(owner, d, feature({ place: v1.place, weather: 'rain' }), v1, submit)
    if (submit) review(lead, newer, 'return', 'quality')
    review(lead, v1, 'remove', 'privacy')
    const { history } = act(owner, 'history', { id: v1.id })
    assert.equal(history[0].status, submit ? 'returned' : 'private')
    assert.equal(history[0].reason, submit ? 'quality' : null)
    assert.equal(history[0].publishedRevision, null)
    assert.equal(history[1].status, 'removed')
    assert.equal(history[1].reason, 'privacy')
    assert.deepEqual(state(lead).live, [])
    assert.deepEqual(state(lead).queue, [])
  }
})

test('a takedown cancels a pending replacement and owner withdrawal erases versions and live records', (t) => {
  const { enroll, drive, save, act, review, state, exec, reopen } = setup(t, true)
  const lead = enroll('lead'),
    owner = enroll('owner', lead)
  const d = drive(owner)
  const v1 = save(owner, d, feature())
  review(lead, v1)
  const v2 = save(owner, d, feature({ place: v1.place, condition: 'uncertain' }), v1)
  denied(409, () => review(lead, v2, 'remove', 'privacy'))
  review(lead, v1, 'remove', 'privacy')
  assert.equal(state(lead).queue.length, 0)
  assert.equal(state(lead).live.length, 0)
  assert.equal(state(owner).mine[0].status, 'removed')
  assert.equal(state(owner).mine[0].publishedRevision, null)
  denied(409, () => review(lead, v2))
  denied(409, () => act(owner, 'withdraw', { id: v1.id, base: 1 }))
  denied(409, () => act(owner, 'deleteDrive', { driveId: d.id }))
  const v3 = save(owner, d, feature({ place: v1.place }), v2)
  review(lead, v3)
  act(owner, 'withdraw', { id: v1.id, base: 3 })
  reopen(null)
  assert.equal(state(lead).live.length, 0)
  assert.equal(state(owner).mine.length, 0)
  denied(404, () => act(owner, 'history', { id: v1.id }))
  assert.equal(exec('SELECT * FROM atlas_versions').length, 0)
  assert.equal(exec('SELECT * FROM atlas_visits').length, 0)
  act(owner, 'deleteDrive', { driveId: d.id })
  assert.equal(exec('SELECT * FROM atlas_drives').length, 0)
})

test('separate consent, independent review and scoped reads survive restart, correction and withdrawal', (t) => {
  const { enroll, drive, save, review, state, act, exec, reopen } = setup(t, true)
  const author = enroll('Author')
  const checker = enroll('Checker', author, 'reviewer')
  const guest = enroll('Member', author)
  const d = drive(author)
  const report = save(author, d, feature())
  const ref = { id: report.id, base: 1 }
  const bits = exampleScene()
  const payload = { ...ref, bits, consent: true, license: 'pilot-view-v1' }
  denied(404, () => act(author, 'offerScene', payload))
  review(checker, report)
  denied(404, () => act(checker, 'offerScene', payload))
  for (const patch of [
    { consent: false },
    { license: 'CC-BY-4.0' },
    { filename: 'private' },
    { bits: bits.slice(1) },
    { bits: 'A'.repeat(5464) },
    { bits: Buffer.alloc(4096).toString('base64') },
  ]) {
    denied(400, () => act(author, 'offerScene', { ...payload, ...patch }))
  }
  const marked = Buffer.from(bits, 'base64')
  marked.write('PRIVATE_MARKER_EXAMPLE')
  denied(400, () => act(author, 'offerScene', { ...payload, bits: marked.toString('base64') }))
  act(author, 'offerScene', payload)
  denied(409, () => act(author, 'offerScene', payload))
  const offer = state(author).mine[0].scene.offer
  const first = { ...ref, offer }
  assert.equal(state(checker).live[0].scene.status, 'pending')
  assert.equal(state(guest).live[0].scene, undefined)
  assert.equal(JSON.stringify(state(checker)).includes(bits), false)
  denied(401, () => act(null, 'readScene', first))
  denied(404, () => act(guest, 'readScene', first))
  denied(403, () => act(author, 'reviewScene', { ...first, decision: 'approve' }))
  act(checker, 'reviewScene', { ...first, decision: 'return' })
  denied(404, () => act(author, 'readScene', first))
  act(author, 'offerScene', payload)
  const replacement = { ...ref, offer: state(author).mine[0].scene.offer }
  assert.notEqual(replacement.offer, offer)
  denied(404, () => act(checker, 'reviewScene', { ...first, decision: 'approve' }))
  act(checker, 'reviewScene', { ...replacement, decision: 'approve' })
  reopen()
  assert.equal(state(guest).live[0].scene.status, 'approved')
  assert.deepEqual(act(guest, 'readScene', replacement), { bits, license: 'pilot-view-v1' })
  denied(403, () => act(guest, 'removeScene', replacement))
  denied(403, () => act(guest, 'reviewScene', { ...replacement, decision: 'return' }))
  const corrected = save(author, d, feature({ place: report.place, approach: 'E' }), report)
  assert.equal(act(guest, 'readScene', replacement).bits, bits)
  review(checker, corrected)
  assert.equal(state(guest).live[0].scene, undefined)
  denied(404, () => act(guest, 'readScene', replacement))
  denied(409, () => act(author, 'offerScene', payload))
  const attach = () => {
    act(author, 'offerScene', { ...payload, base: 2 })
    const info = { ...ref, base: 2, offer: state(author).mine[0].scene.offer }
    act(checker, 'reviewScene', { ...info, decision: 'approve' })
    return info
  }
  for (const who of [author, checker]) {
    const info = attach()
    act(who, 'removeScene', info)
    denied(404, () => act(guest, 'readScene', info))
  }
  const last = attach()
  act(author, 'withdraw', { ...ref, base: 2 })
  assert.deepEqual(exec('SELECT * FROM atlas_scenes'), [])
  denied(404, () => act(guest, 'readScene', last))
})
