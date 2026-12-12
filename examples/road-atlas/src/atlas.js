import { cells } from './scene.js'
import { createHash, randomBytes, randomUUID } from 'node:crypto'

const WEEK = 7 * 24 * 60 * 60 * 1000
const CC_BY = 'CC-BY-4.0'
const token = () => randomBytes(32).toString('hex')
const digest = (value) => createHash('sha256').update(value, 'utf8').digest('hex')
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status })
}
const check = (ok, message) => {
  if (!ok) fail(400, message)
}
const conflict = (message) => fail(409, message)
const missing = () => fail(404, 'Record not found.')
const stale = () => conflict('This revision is no longer current. Refresh and compare your changes.')
const uuid = (value) =>
  typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
const secret = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const bootstrapKey = (value) => typeof value === 'string' && /^\S{32,256}$/.test(value)

function shape(value, keys) {
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === keys.length &&
      keys.every((k) => Object.hasOwn(value, k)),
    'Send only the expected structured fields.',
  )
}

function version(base) {
  check(Number.isSafeInteger(base) && base > 0, 'Expected a positive revision number.')
}

function identity(member) {
  return { id: member.id, alias: member.alias, role: member.role }
}

function validDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day)) return false
  const date = new Date(day + 'T00:00:00Z')
  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === day &&
    day >= '1900-01-01' &&
    date.getTime() <= Date.now() + 86400000
  )
}

const choices = {
  feature: ['crosswalk', 'lane', 'surface', 'sign'],
  condition: ['visible', 'obscured', 'uncertain'],
  weather: ['unknown', 'dry', 'rain', 'snow', 'fog'],
  light: ['unknown', 'day', 'dusk', 'night'],
  approach: ['unknown', 'N', 'E', 'S', 'W'],
  source: ['manual', 'gps', 'revisit', 'unplaced', 'neighbor'],
}

function fieldsForDrive(input, duration) {
  shape(input, ['day', 'moment', 'profile', 'place', ...Object.keys(choices)])
  const { day, moment, profile, place } = input
  check(validDay(day), 'Use a valid calendar day in YYYY-MM-DD format.')
  check(Number.isFinite(moment) && moment >= 0 && moment <= duration, 'Choose a moment within this drive.')
  check(
    Array.isArray(profile) &&
      profile.length === 32 &&
      [...profile].every((n) => Number.isInteger(n) && n >= 0 && n <= 15),
    'Invalid visual signature.',
  )
  const fields = { day, moment, profile: [...profile], place: null }
  for (const [field, allowed] of Object.entries(choices)) {
    check(allowed.includes(input[field]), 'Invalid ' + field + '.')
    fields[field] = input[field]
  }
  check(
    (place === null) === ['unplaced', 'neighbor'].includes(fields.source),
    'The place must match the location source.',
  )
  if (place === null) return fields
  shape(place, ['id', 'title', 'lat', 'lon'])
  const { id, title, lat, lon } = place
  check(id === null || uuid(id), 'Invalid place identifier.')
  check(fields.source !== 'revisit' || id !== null, 'A revisit needs an existing place.')
  check(
    typeof title === 'string' && /^[\p{L}][\p{L} '\u2019-]{1,47}$/u.test(title) && title === title.trim(),
    'Place labels must use 2–48 letters, spaces, apostrophes or hyphens.',
  )
  const coarse = (n, bound) => Number.isFinite(n) && Math.abs(n) <= bound && Number(n.toFixed(2)) === n
  check(coarse(lat, 90) && coarse(lon, 180), 'Round coordinates to two decimal places before sending.')
  fields.place = { id, title: title.normalize('NFC'), lat, lon }
  return fields
}

function samePlace(a, b) {
  return (
    a.place &&
    b.place &&
    a.feature === b.feature &&
    a.place.lat === b.place.lat &&
    a.place.lon === b.place.lon &&
    a.place.title === b.place.title
  )
}

const tables = [
  `CREATE TABLE IF NOT EXISTS atlas_members (
    id TEXT PRIMARY KEY, alias TEXT NOT NULL COLLATE NOCASE UNIQUE,
    role TEXT NOT NULL CHECK(role IN ('contributor','reviewer')), key_hash TEXT NOT NULL UNIQUE
  )`,
  `CREATE TABLE IF NOT EXISTS atlas_suspensions (
    member_id TEXT PRIMARY KEY REFERENCES atlas_members(id)
  )`,
  `CREATE TABLE IF NOT EXISTS atlas_invites (
    hash TEXT PRIMARY KEY, role TEXT NOT NULL, expires INTEGER NOT NULL, issuer TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS atlas_sessions (
    hash TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES atlas_members(id), expires INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS atlas_drives (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES atlas_members(id),
    fingerprint TEXT UNIQUE NOT NULL, cameras INTEGER NOT NULL, duration INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS atlas_visits (
    id TEXT PRIMARY KEY, drive_id TEXT NOT NULL REFERENCES atlas_drives(id),
    revision INTEGER NOT NULL, published INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS atlas_versions (
    visit_id TEXT NOT NULL REFERENCES atlas_visits(id), revision INTEGER NOT NULL,
    place_id TEXT, snapshot TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('private','pending','approved','returned','removed')),
    reason TEXT, license TEXT, reviewer TEXT REFERENCES atlas_members(id),
    PRIMARY KEY(visit_id,revision)
  )`,
  `CREATE TABLE IF NOT EXISTS atlas_scenes (
    visit_id TEXT PRIMARY KEY REFERENCES atlas_visits(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, offer TEXT UNIQUE NOT NULL, bits TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','approved')),
    license TEXT NOT NULL CHECK(license='pilot-view-v1'), reviewer TEXT REFERENCES atlas_members(id)
  )`,
  'CREATE INDEX IF NOT EXISTS atlas_by_owner ON atlas_drives(owner)',
  'CREATE INDEX IF NOT EXISTS atlas_by_drive ON atlas_visits(drive_id)',
  'CREATE INDEX IF NOT EXISTS atlas_by_place ON atlas_versions(place_id)',
  'CREATE INDEX IF NOT EXISTS atlas_by_member ON atlas_sessions(member_id,expires)',
]

const visitQuery = `SELECT v.id, v.drive_id, v.published, d.owner, a.alias,
       r.revision, r.status, r.reason, r.snapshot, r.license
  FROM atlas_visits v
  JOIN atlas_drives d ON d.id=v.drive_id
  JOIN atlas_members a ON a.id=d.owner
  JOIN atlas_versions r ON r.visit_id=v.id`
const current = 'r.revision=v.revision'
const neighbor = "r.place_id IS NULL AND json_extract(r.snapshot,'$.source')='neighbor'"
const activeNeighbors = `SELECT v.id, r.revision FROM atlas_visits v
  JOIN atlas_versions r ON r.visit_id=v.id
  WHERE v.drive_id=? AND ${neighbor}
  AND (r.revision=v.published OR (r.revision=v.revision AND r.status='pending'))`
const published = `r.revision=v.published AND r.status='approved' AND r.license='CC-BY-4.0'
  AND (r.place_id IS NOT NULL OR (${neighbor}))`

function visit(row) {
  return {
    id: row.id,
    driveId: row.drive_id,
    alias: row.alias,
    revision: row.revision,
    status: row.status,
    reason: row.reason,
    publishedRevision: row.published,
    ...JSON.parse(row.snapshot),
  }
}

function publicVisit(row) {
  const { day, profile, feature, condition, light, weather, approach, source, place } = JSON.parse(
    row.snapshot,
  )
  return {
    id: row.id,
    alias: row.alias,
    revision: row.revision,
    day,
    profile,
    feature,
    condition,
    light,
    weather,
    approach,
    source,
    place,
  }
}

/**
 * Synchronous SQLite domain operations. The caller wraps every handle() in
 * one write transaction, including validation and reads. exec returns rows.
 * Session and key material appears only in successful authentication responses.
 */
export class Atlas {
  constructor(exec, bootstrapInvite) {
    this.sql = exec
    for (const statement of tables) exec(statement)
    if (!this.one('SELECT 1 FROM atlas_members LIMIT 1')) {
      // The setup capability exists only before the first enrollment. The
      // Worker can provision just its digest, keeping the code off the server.
      const hash = bootstrapKey(bootstrapInvite) ? digest(bootstrapInvite) : bootstrapInvite?.hash
      if (!secret(hash)) {
        exec('DELETE FROM atlas_invites WHERE issuer IS NULL')
      } else {
        exec('DELETE FROM atlas_invites WHERE issuer IS NULL AND hash<>?', hash)
        exec(
          "INSERT OR IGNORE INTO atlas_invites(hash,role,expires,issuer) VALUES (?,'reviewer',?,NULL)",
          hash,
          Number.MAX_SAFE_INTEGER,
        )
      }
    }
  }

  one(statement, ...args) {
    return this.sql(statement, ...args)[0]
  }

  member(session) {
    if (!secret(session)) return null
    return (
      this.one(
        `SELECT m.id,m.alias,m.role FROM atlas_members m
      JOIN atlas_sessions s ON s.member_id=m.id WHERE s.hash=? AND s.expires>?
      AND NOT EXISTS (SELECT 1 FROM atlas_suspensions WHERE member_id=m.id)`,
        digest(session),
        Date.now(),
      ) || null
    )
  }

  issueSession(memberId, previous) {
    const session = token()
    this.sql('DELETE FROM atlas_sessions WHERE expires<=?', Date.now())
    if (secret(previous)) this.sql('DELETE FROM atlas_sessions WHERE hash=?', digest(previous))
    this.sql(
      'INSERT INTO atlas_sessions(hash,member_id,expires) VALUES (?,?,?)',
      digest(session),
      memberId,
      Date.now() + WEEK,
    )
    return session
  }

  join(body, previous) {
    shape(body, ['invite', 'alias'])
    const { invite, alias } = body
    check(
      typeof alias === 'string' && /^[A-Za-z0-9_-]{3,24}$/.test(alias),
      'Use a public alias of 3–24 letters, numbers, underscores or hyphens.',
    )
    const saved =
      bootstrapKey(invite) &&
      this.one('SELECT role FROM atlas_invites WHERE hash=? AND expires>?', digest(invite), Date.now())
    if (!saved) fail(403, 'Invitation unavailable or expired.')
    if (this.one('SELECT 1 FROM atlas_members WHERE alias=?', alias)) conflict('Choose a different alias.')
    const id = randomUUID()
    const key = token()
    this.sql(
      'INSERT INTO atlas_members(id,alias,role,key_hash) VALUES (?,?,?,?)',
      id,
      alias,
      saved.role,
      digest(key),
    )
    this.sql('DELETE FROM atlas_invites WHERE hash=?', digest(invite))
    return { data: { key }, session: this.issueSession(id, previous) }
  }

  login(body, previous) {
    shape(body, ['key'])
    const member =
      secret(body.key) &&
      this.one(
        `SELECT id FROM atlas_members m WHERE key_hash=?
      AND NOT EXISTS (SELECT 1 FROM atlas_suspensions WHERE member_id=m.id)`,
        digest(body.key),
      )
    if (!member) fail(401, 'Invalid access key.')
    return { data: {}, session: this.issueSession(member.id, previous) }
  }

  invite(body, actor) {
    shape(body, ['role'])
    if (actor.role !== 'reviewer') fail(403, 'Reviewers issue invitations.')
    check(['contributor', 'reviewer'].includes(body.role), 'Choose a contributor or reviewer role.')
    const invite = token()
    this.sql('DELETE FROM atlas_invites WHERE expires<=?', Date.now())
    this.sql(
      'INSERT INTO atlas_invites(hash,role,expires,issuer) VALUES (?,?,?,?)',
      digest(invite),
      body.role,
      Date.now() + WEEK,
      actor.id,
    )
    return { invite, id: digest(digest(invite)) }
  }

  openInvites() {
    return this.sql(
      `SELECT hash,role,expires FROM atlas_invites
      WHERE issuer IS NOT NULL AND expires>? ORDER BY rowid`,
      Date.now(),
    )
  }

  access(action, body, actor) {
    if (actor.role !== 'reviewer') fail(403, 'Reviewer access required.')
    if (action === 'members') {
      shape(body, [])
      // Accounts are never deleted. The first enrollment is the setup reviewer.
      const members = this.sql(
        `SELECT m.id,m.alias,m.role,s.member_id IS NOT NULL AS disabled
        FROM atlas_members m LEFT JOIN atlas_suspensions s ON m.id=s.member_id
        ORDER BY m.rowid`,
      ).map((m) => ({ ...identity(m), disabled: Boolean(m.disabled) }))
      const invites = this.openInvites().map(({ hash, role, expires }) => ({
        id: digest(hash),
        role,
        expires,
      }))
      return { members, invites }
    }
    const suspend = action === 'revoke'
    shape(body, suspend ? ['kind', 'id'] : ['id'])
    const { id } = body
    if (suspend && body.kind === 'invite') {
      check(secret(id), 'Invalid invitation id.')
      const invite = this.openInvites().find((row) => digest(row.hash) === id)
      if (!invite) missing()
      this.sql('DELETE FROM atlas_invites WHERE hash=?', invite.hash)
      return {}
    }
    check(!suspend || body.kind === 'member', 'Choose a member or an invitation.')
    check(uuid(id), 'Invalid member id.')
    if (actor.id === id) fail(403, 'You cannot change your own access.')
    const target = this.one('SELECT role FROM atlas_members WHERE id=?', id)
    if (!target) missing()
    if (target.role === 'reviewer') {
      const founder = this.one('SELECT id FROM atlas_members ORDER BY rowid LIMIT 1')
      if (id === founder.id || actor.id !== founder.id)
        fail(403, 'Only the first reviewer can manage other reviewers.')
    }
    const disabled = this.one('SELECT 1 FROM atlas_suspensions WHERE member_id=?', id)
    if (Boolean(disabled) === suspend) conflict('Access has already changed. Refresh the member list.')
    if (suspend) {
      this.sql('INSERT INTO atlas_suspensions(member_id) VALUES (?)', id)
      this.sql('DELETE FROM atlas_sessions WHERE member_id=?', id)
      this.sql('DELETE FROM atlas_invites WHERE issuer=?', id)
    } else {
      this.sql('DELETE FROM atlas_suspensions WHERE member_id=?', id)
    }
    return {}
  }

  // A GPS track applies to the drive. A pin or revisit describes just that
  // observation. Keep the distinction even if the latest draft is unplaced.
  placementHistory(owner) {
    const drives = new Set()
    const visits = new Set()
    for (const row of this.sql(
      `SELECT v.id, v.drive_id, MAX(json_extract(r.snapshot,'$.source')='gps') AS gps
       FROM atlas_drives d JOIN atlas_visits v ON v.drive_id=d.id
       JOIN atlas_versions r ON r.visit_id=v.id
       WHERE d.owner=? AND r.place_id IS NOT NULL GROUP BY v.id, v.drive_id`,
      owner,
    )) {
      if (row.gps) drives.add(row.drive_id)
      visits.add(row.id)
    }
    return { drives, visits }
  }

  state(actor) {
    if (!actor) return { me: null, drives: [], mine: [], queue: [], live: [] }
    const drives = this.sql(
      'SELECT id,fingerprint,cameras,duration FROM atlas_drives WHERE owner=? ORDER BY rowid DESC',
      actor.id,
    )
    const mine = this.sql(
      visitQuery + ' WHERE ' + current + ' AND d.owner=? ORDER BY v.rowid DESC',
      actor.id,
    ).map(visit)
    const placed = this.placementHistory(actor.id)
    for (const drive of drives) if (placed.drives.has(drive.id)) drive.hasPlacement = true
    for (const item of mine) if (placed.visits.has(item.id)) item.hasPlacement = true
    const pending =
      actor.role === 'reviewer'
        ? this.sql(
            visitQuery + ' WHERE ' + current + " AND d.owner<>? AND r.status='pending' ORDER BY v.rowid",
            actor.id,
          ).map(publicVisit)
        : []
    const approved = this.sql(visitQuery + ' WHERE ' + published + ' ORDER BY v.rowid').map(publicVisit)
    const scenes = new Map(
      this.sql(
        `SELECT s.visit_id, s.revision,s.offer,s.status
      FROM atlas_scenes s JOIN atlas_visits v ON s.visit_id=v.id AND s.revision=v.published
      JOIN atlas_drives d ON d.id=v.drive_id
      WHERE s.status='approved' OR d.owner=? OR ?='reviewer'`,
        actor.id,
        actor.role,
      ).map((row) => [row.visit_id, row]),
    )
    for (const row of [...mine, ...approved]) {
      const item = scenes.get(row.id)
      if (item) row.scene = { offer: item.offer, revision: item.revision, status: item.status }
    }
    const queue = pending.filter((row) => row.place)
    const live = approved.filter((row) => row.place)
    const neighborQueue = pending.filter((row) => !row.place && row.source === 'neighbor')
    const neighbors = approved.filter((row) => !row.place && row.source === 'neighbor')
    const result = { me: identity(actor), drives, mine, queue, live }
    if (neighborQueue.length) result.neighborQueue = neighborQueue
    if (neighbors.length) result.neighbors = neighbors
    return result
  }

  drive(body, actor) {
    shape(body, ['fingerprint', 'cameras', 'duration'])
    const { fingerprint, cameras, duration } = body
    check(secret(fingerprint), 'Expected a lowercase SHA-256 fingerprint.')
    check(Number.isInteger(cameras) && cameras >= 1 && cameras <= 4, 'Choose one to four cameras.')
    check(Number.isInteger(duration) && duration >= 1 && duration <= 86400, 'Invalid drive duration.')
    const prior = this.one(
      'SELECT id,owner,cameras,duration FROM atlas_drives WHERE fingerprint=?',
      fingerprint,
    )
    if (prior) {
      if (prior.owner !== actor.id) conflict('This recording cannot be registered again.')
      return { drive: { id: prior.id, fingerprint, cameras: prior.cameras, duration: prior.duration } }
    }
    const id = randomUUID()
    this.sql(
      'INSERT INTO atlas_drives(id,owner,fingerprint,cameras,duration) VALUES (?,?,?,?,?)',
      id,
      actor.id,
      fingerprint,
      cameras,
      duration,
    )
    return { drive: { id, fingerprint, cameras, duration } }
  }

  ownedDrive(id, actor) {
    check(uuid(id), 'Invalid drive id.')
    return this.one('SELECT id,duration FROM atlas_drives WHERE id=? AND owner=?', id, actor.id) || missing()
  }

  ownedVisit(id, actor) {
    check(uuid(id), 'Invalid observation id.')
    return this.one(visitQuery + ' WHERE ' + current + ' AND v.id=? AND d.owner=?', id, actor.id) || missing()
  }

  resolvePlace(fields, actor) {
    if (!fields.place) return
    if (fields.place.id === null) {
      fields.place.id = randomUUID()
      return
    }
    // Never use the nearest coordinate. An identity can come only from
    // this member's own history or a currently published observation.
    const prior = this.one(
      visitQuery + ' WHERE r.place_id=? AND (d.owner=? OR (' + published + ')) LIMIT 1',
      fields.place.id,
      actor.id,
    )
    if (!prior || !samePlace(fields, JSON.parse(prior.snapshot))) {
      conflict('Choose an existing matching place or explicitly create a new one.')
    }
  }

  uniquePlace(fields, driveId, id) {
    if (!fields.place) return
    // An approved report still owns its slot while a correction is under review.
    const siblings = this.sql(
      `SELECT r.snapshot FROM atlas_visits v
      JOIN atlas_versions r ON r.visit_id=v.id AND r.revision IN (v.revision,v.published)
      WHERE v.drive_id=? AND v.id<>? AND r.place_id IS NOT NULL`,
      driveId,
      id,
    )
    for (const sibling of siblings) {
      const other = JSON.parse(sibling.snapshot)
      if (other.place.id === fields.place.id || samePlace(other, fields)) {
        conflict('This drive already has an observation here. Edit that visit instead.')
      }
    }
  }

  checkNeighbor(owner, driveId, id, sharing) {
    const placed = this.placementHistory(owner)
    if (placed.drives.has(driveId) || placed.visits.has(id))
      conflict('Keep the recorded location. This observation cannot use simulated adjacency.')
    // A neighbor represents a recording, not each of its moments. No drive
    // identifier needs to leave its owner's account to enforce this.
    if (sharing && this.one(activeNeighbors + ' AND v.id<>? LIMIT 1', driveId, id))
      conflict('This drive already has a shared or pending neighbor. Edit that visit instead.')
  }

  retireNeighbors(driveId, id, wholeDrive) {
    // Revoke the old scene and invalidate outstanding reviews in the same
    // transaction as the location edit, including private corrections.
    for (const row of this.sql(activeNeighbors, driveId)) {
      if (!wholeDrive && row.id !== id) continue
      this.sql('DELETE FROM atlas_scenes WHERE visit_id=? AND revision=?', row.id, row.revision)
      this.sql('UPDATE atlas_visits SET published=NULL WHERE id=? AND published=?', row.id, row.revision)
      this.sql(
        "UPDATE atlas_versions SET status='removed',reason='location',reviewer=NULL WHERE visit_id=? AND revision=?",
        row.id,
        row.revision,
      )
    }
  }

  save(body, actor) {
    shape(body, ['id', 'driveId', 'base', 'submit', 'consent', 'fields'])
    const { driveId, base, submit, consent } = body
    check(
      typeof submit === 'boolean' && typeof consent === 'boolean',
      'Explicit sharing choices are required.',
    )
    const drive = this.ownedDrive(driveId, actor)
    const creating = body.id === null
    const id = creating ? randomUUID() : body.id
    if (creating) {
      check(base === 0, 'New observations start at revision zero.')
    } else {
      version(base)
      const prior = this.ownedVisit(id, actor)
      if (prior.drive_id !== driveId) conflict('Cannot change the source drive.')
      if (prior.revision !== base) stale()
    }
    const fields = fieldsForDrive(body.fields, drive.duration)
    const simulated = fields.source === 'neighbor'
    if (submit)
      check(consent && (fields.place || simulated), 'Confirm a place or simulation and CC BY 4.0 sharing.')
    this.resolvePlace(fields, actor)
    this.uniquePlace(fields, driveId, id)
    if (simulated) this.checkNeighbor(actor.id, driveId, id, submit)
    else this.retireNeighbors(driveId, id, fields.source === 'gps')
    const next = base + 1
    if (creating) {
      this.sql('INSERT INTO atlas_visits(id,drive_id,revision) VALUES (?,?,?)', id, driveId, next)
    } else {
      this.sql('UPDATE atlas_visits SET revision=? WHERE id=? AND revision=?', next, id, base)
    }
    // Only the exact submitted version can be approved. Placed snapshots
    // stay visible while a correction awaits its own review.
    this.sql(
      `INSERT INTO atlas_versions(visit_id,revision,place_id,snapshot,status,license)
      VALUES (?,?,?,?,?,?)`,
      id,
      next,
      fields.place?.id ?? null,
      JSON.stringify(fields),
      submit ? 'pending' : 'private',
      submit ? CC_BY : null,
    )
    return { visit: visit(this.ownedVisit(id, actor)) }
  }

  history(body, actor) {
    shape(body, ['id'])
    this.ownedVisit(body.id, actor)
    return {
      history: this.sql(
        visitQuery + ' WHERE v.id=? AND d.owner=? ORDER BY r.revision DESC',
        body.id,
        actor.id,
      ).map(visit),
    }
  }

  scene(action, body, actor) {
    const adding = action === 'offerScene',
      deciding = action === 'reviewScene'
    shape(body, [
      'id',
      'base',
      ...(adding ? ['bits', 'license', 'consent'] : ['offer']),
      ...(deciding ? ['decision'] : []),
    ])
    const { id, base, offer } = body
    version(base)
    check(uuid(id), 'Invalid observation id.')
    const live = this.one(visitQuery + ' WHERE v.id=? AND ' + published, id)
    if (!live) missing()
    const owner = live.owner === actor.id,
      reviewer = actor.role === 'reviewer'
    if (adding) {
      if (!owner) missing()
      if (live.revision !== base || this.ownedVisit(id, actor).revision !== base) stale()
      check(body.consent === true && body.license === 'pilot-view-v1', 'Approve pilot viewing separately.')
      try {
        cells(body.bits)
      } catch {
        fail(400, 'Invalid coarse geometry.')
      }
      if (this.one('SELECT 1 FROM atlas_scenes WHERE visit_id=?', id))
        conflict('Remove the current scene before offering another.')
      this.sql(
        "INSERT INTO atlas_scenes(visit_id,revision,offer,bits,license,status) VALUES (?,?,?,?,?,'pending')",
        id,
        base,
        randomUUID(),
        body.bits,
        body.license,
      )
      return {}
    }
    check(uuid(offer), 'Invalid scene id.')
    const row = this.one(
      'SELECT * FROM atlas_scenes WHERE visit_id=? AND revision=? AND offer=?',
      id,
      base,
      offer,
    )
    if (!row || live.revision !== base || (!owner && !reviewer && row.status !== 'approved')) missing()
    if (action === 'readScene') return { bits: row.bits, license: row.license }
    if (deciding) {
      if (!reviewer || owner) fail(403, 'Another reviewer must check the scene.')
      if (row.status !== 'pending') stale()
      check(['approve', 'return'].includes(body.decision), 'Choose approve or return.')
      if (body.decision === 'approve') {
        this.sql("UPDATE atlas_scenes SET status='approved',reviewer=? WHERE offer=?", actor.id, offer)
        return {}
      }
    } else if (!owner && !reviewer) fail(403, 'Only the author or a reviewer can remove this scene.')
    this.sql('DELETE FROM atlas_scenes WHERE offer=?', offer)
    return {}
  }

  review(body, actor) {
    if (actor.role !== 'reviewer') fail(403, 'Reviewer access required.')
    shape(body, ['id', 'base', 'decision', 'reason'])
    const { id, base, decision, reason } = body
    check(uuid(id), 'Invalid observation id.')
    version(base)
    check(['approve', 'return', 'remove'].includes(decision), 'Unknown review decision.')
    check(
      ['', 'location', 'quality', 'privacy', 'duplicate', 'other'].includes(reason),
      'Unknown review reason.',
    )
    const row = this.one(visitQuery + ' WHERE v.id=? AND ' + current, id)
    if (!row) missing()
    if (decision === 'remove') {
      // A reviewer may act on the live revision even if the owner is now
      // preparing an unpublished correction. Cancel any newer pending approval.
      if (row.published !== base) stale()
      this.sql(
        `UPDATE atlas_versions SET status='removed',reason=?,reviewer=?
        WHERE visit_id=? AND (revision=? OR (revision=? AND status='pending'))`,
        reason || null,
        actor.id,
        id,
        base,
        row.revision,
      )
      this.sql('DELETE FROM atlas_scenes WHERE visit_id=?', id)
      this.sql('UPDATE atlas_visits SET published=NULL WHERE id=? AND published=?', id, base)
      return {}
    }
    if (row.owner === actor.id) fail(403, 'Another reviewer must review your work.')
    if (row.revision !== base || row.status !== 'pending' || row.license !== CC_BY) stale()
    if (decision === 'approve') {
      const fields = JSON.parse(row.snapshot)
      if (fields.source === 'neighbor') this.checkNeighbor(row.owner, row.drive_id, id, true)
      else this.uniquePlace(fields, row.drive_id, id)
      this.sql('DELETE FROM atlas_scenes WHERE visit_id=?', id)
      this.sql('UPDATE atlas_visits SET published=? WHERE id=? AND revision=?', base, id, base)
    }
    this.sql(
      'UPDATE atlas_versions SET status=?,reason=?,reviewer=? WHERE visit_id=? AND revision=?',
      decision === 'approve' ? 'approved' : 'returned',
      reason || null,
      actor.id,
      id,
      base,
    )
    return {}
  }

  withdraw(body, actor) {
    shape(body, ['id', 'base'])
    version(body.base)
    const prior = this.ownedVisit(body.id, actor)
    if (prior.revision !== body.base) stale()
    this.sql('DELETE FROM atlas_scenes WHERE visit_id=?', body.id)
    this.sql('DELETE FROM atlas_versions WHERE visit_id=?', body.id)
    this.sql('DELETE FROM atlas_visits WHERE id=?', body.id)
    return {}
  }

  deleteDrive(body, actor) {
    shape(body, ['driveId'])
    const drive = this.ownedDrive(body.driveId, actor)
    if (this.one('SELECT 1 FROM atlas_visits WHERE drive_id=? LIMIT 1', drive.id))
      conflict('Withdraw the visits on this drive first.')
    this.sql('DELETE FROM atlas_drives WHERE id=? AND owner=?', drive.id, actor.id)
    return {}
  }

  handle(action, body, sessionToken) {
    if (action === 'join') return this.join(body, sessionToken)
    if (action === 'login') return this.login(body, sessionToken)
    const actor = this.member(sessionToken)
    if (action === 'state') return { data: this.state(actor) }
    if (action === 'logout') {
      if (secret(sessionToken)) this.sql('DELETE FROM atlas_sessions WHERE hash=?', digest(sessionToken))
      return { data: {}, session: null }
    }
    if (!actor) fail(401, 'Sign in to continue.')
    if (action === 'logoutAll' || action === 'rotateKey') {
      shape(body, action === 'rotateKey' ? ['key'] : [])
      if (
        action === 'rotateKey' &&
        (!secret(body.key) ||
          !this.one('SELECT 1 FROM atlas_members WHERE id=? AND key_hash=?', actor.id, digest(body.key)))
      ) {
        fail(401, 'Confirm your current access key.')
      }
      this.sql('DELETE FROM atlas_sessions WHERE member_id=?', actor.id)
      if (action === 'logoutAll') return { data: {}, session: null }
      const key = token()
      this.sql('UPDATE atlas_members SET key_hash=? WHERE id=?', digest(key), actor.id)
      return { data: { key }, session: this.issueSession(actor.id) }
    }
    switch (action) {
      case 'invite':
        return { data: this.invite(body, actor) }
      case 'members':
      case 'revoke':
      case 'reinstate':
        return { data: this.access(action, body, actor) }
      case 'drive':
        return { data: this.drive(body, actor) }
      case 'save':
        return { data: this.save(body, actor) }
      case 'history':
        return { data: this.history(body, actor) }
      case 'review':
        return { data: this.review(body, actor) }
      case 'readScene':
      case 'offerScene':
      case 'reviewScene':
      case 'removeScene':
        return { data: this.scene(action, body, actor) }
      case 'withdraw':
        return { data: this.withdraw(body, actor) }
      case 'deleteDrive':
        return { data: this.deleteDrive(body, actor) }
      default:
        missing()
    }
  }
}
