// npm run check:browser. Everything runs on loopback with generated media,
// short-lived credentials, separate cookie jars and a disposable database.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { exampleScene } from '../src/scene-view.js'
import { start } from '../src/local.js'

const directory = mkdtempSync(join(tmpdir(), 'road-atlas-browser-'))
const title = 'Fictional Bend'
const faults = []
const sent = []
let browser, server, origin

function clip(name, source) {
  const path = join(directory, name + '.mp4')
  execFileSync(process.env.FFMPEG || 'ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    source + '=size=320x180:rate=12:duration=10',
    '-an',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-threads',
    '1',
    path,
  ])
  return path
}

async function session(mobile = false) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1380, height: 940 },
    hasTouch: mobile,
    isMobile: mobile,
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(45000)
  page.on('pageerror', (error) => faults.push(error.name))
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.protocol === 'blob:' || url.protocol === 'data:') return
    if (url.origin !== origin) faults.push('unexpected outbound request')
    if (['/api/drive', '/api/save', '/api/offerScene'].includes(url.pathname)) sent.push(req.postDataJSON())
  })
  await page.goto(origin, { waitUntil: 'domcontentloaded' })
  return page
}

const click = (page, selector) => page.locator(selector).first().click()
const hidden = (page, selector) => page.locator(selector).first().waitFor({ state: 'hidden' })
const closed = (page) => hidden(page, '.close:visible')
const close = async (page) => {
  if (await page.locator('.close:visible').count()) await click(page, '.close:visible')
  await closed(page)
}
const state = async (page) => {
  // Read-only confirmation in this context's own session. All writes use the UI.
  const reply = await page.request.get(origin + '/api/state')
  assert.equal(reply.status(), 200)
  return reply.json()
}
async function action(page, selector, endpoint, expected = 200) {
  const [reply] = await Promise.all([
    page.waitForResponse((r) => r.url() === origin + '/api/' + endpoint),
    click(page, selector),
  ])
  assert.equal(reply.status(), expected, endpoint + ' response')
  return reply.json()
}
async function refresh(page) {
  await action(page, '#refresh', 'state')
}
async function joinPilot(page, alias, invitation) {
  await click(page, '#join')
  await page.fill('#alias', alias)
  await page.fill('#invite', invitation)
  await action(page, '#enroll', 'join')
  await page.locator('#key').waitFor()
  await page.keyboard.press('Escape')
  assert.ok(await page.isVisible('#key'))
  assert.ok((await page.inputValue('#key')).length >= 32)
  await click(page, '#saved')
  await closed(page)
  assert.equal((await state(page)).me.alias, alias)
}
async function invite(page) {
  await click(page, '#review')
  const result = await action(page, '#makeInvite', 'invite')
  await page.locator('#inviteCode').waitFor()
  assert.ok((await page.inputValue('#inviteCode')) === result.invite)
  await close(page)
  return result.invite
}
async function approve(page) {
  await refresh(page)
  await click(page, '#review')
  await action(page, '[data-approve]', 'review')
  await closed(page)
  assert.equal((await state(page)).queue.length, 0)
}
async function selectClips(page, files, day) {
  await page.setInputFiles('#ra-clips', files)
  await page.fill('#ra-day', day)
  await page.locator('#ra-moment').waitFor()
  await page.locator('#ra-moment').fill('2.5')
  await page.locator('#ra-private:enabled').waitFor()
}
async function save(page, submit = false) {
  if (submit) await page.check('#ra-consent')
  const { visit } = await action(page, submit ? '#ra-submit' : '#ra-private', 'save')
  await closed(page)
  return visit
}
async function fits(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
}
async function showPlace(page) {
  await refresh(page)
  await click(page, '#map')
  await page.locator('#placeTitle').filter({ hasText: title }).waitFor()
  await fits(page)
}

try {
  const a = clip('unique-a', 'testsrc2'),
    b = clip('unique-b', 'smptebars'),
    c = clip('unique-c', 'testsrc')
  server = start({ directory, port: 0 })
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  const launch = process.env.BROWSER_EXECUTABLE
    ? { executablePath: process.env.BROWSER_EXECUTABLE }
    : { channel: process.env.BROWSER_CHANNEL || 'chrome' }
  browser = await chromium.launch(launch)
  const reviewer = await session(),
    owner = await session(),
    second = await session(true)
  await joinPilot(reviewer, 'Reviewer', readFileSync(join(directory, 'first-reviewer.txt'), 'utf8').trim())
  await joinPilot(owner, 'Northwind', await invite(reviewer))
  await joinPilot(second, 'Southwind', await invite(reviewer))
  assert.equal((await state(reviewer)).me.role, 'reviewer')
  assert.equal((await state(owner)).me.role, 'contributor')
  console.log('Joined a reviewer and two contributors in separate sessions.')

  await click(owner, '#add')
  await selectClips(owner, [a, b], '2024-04-02')
  await owner.selectOption('#ra-condition', 'visible')
  await owner.selectOption('#ra-approach', 'N')
  await owner.selectOption('#ra-light', 'day')
  assert.ok(await owner.isDisabled('#ra-submit'))
  const first = await save(owner)
  assert.equal(first.status, 'private')
  assert.equal(first.place, null)
  assert.equal(first.moment, 2.5)
  assert.equal(first.profile.length, 32)
  assert.ok(new Set(first.profile).size > 1)
  assert.equal((await state(reviewer)).queue.length, 0)
  assert.equal((await state(second)).live.length, 0)

  // Add a track on a subsequent visit, without reopening the video.
  await owner.reload({ waitUntil: 'domcontentloaded' })
  await click(owner, '#drives')
  await click(owner, '[data-edit]')
  await owner.selectOption('#ra-source', 'manual')
  await owner.fill('#ra-title', title)
  assert.ok(await owner.isDisabled('#ra-private'), 'Blank coordinates must not become 0,0')
  await owner.selectOption('#ra-source', 'gps')
  const attach = (name, data) =>
    owner.setInputFiles('#ra-track', {
      name,
      mimeType: 'text/plain',
      buffer: Buffer.from(data),
    })
  await attach('trial.csv', 't,lat,lon,simulated\n0,0,0,true\n5,0,0,true')
  await owner
    .locator('[data-role="placement"]')
    .filter({ hasText: /simulated/i })
    .waitFor()
  assert.ok(await owner.isDisabled('#ra-private'))
  await owner.fill('#ra-start', '2024-04-02T08:00:00+08:00')
  await owner.fill('#ra-offset', '0.5')
  await attach(
    'private.gpx',
    '<gpx><trk><trkseg>' +
      '<trkpt lat="1.2312345" lon="2.3498765"><time>2024-04-02T00:00:00Z</time></trkpt>' +
      '<trkpt lat="1.2312456" lon="2.3498876"><time>2024-04-02T00:00:05Z</time></trkpt>' +
      '</trkseg></trk></gpx>',
  )
  await owner.locator('#ra-private:enabled').waitFor()
  assert.ok(await owner.isDisabled('#ra-submit'))
  const placed = await save(owner, true)
  assert.equal(placed.id, first.id)
  assert.equal(placed.revision, 2)
  assert.equal(placed.driveId, first.driveId)
  assert.deepEqual(placed.profile, first.profile)
  assert.equal(placed.place.lat, 1.23)
  assert.equal(placed.place.lon, 2.35)
  assert.equal(placed.status, 'pending')
  assert.equal((await state(second)).live.length, 0)
  await approve(reviewer)
  await showPlace(second)
  console.log('Added GPX after a private save, checked approval and opened the place on mobile.')

  // A separate, reviewable geometry grant. Bind the preview to the saved source and moment.
  await refresh(owner)
  await click(owner, '#drives')
  await click(owner, '[data-addshape]')
  const drive = (await state(owner)).drives[0]
  const grid = exampleScene()
  const chooseGrid = (fingerprint) =>
    owner.setInputFiles('#shapeFile', {
      name: 'Scene.atlas-shape.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({ schema: 'road-atlas/shape/1', fingerprint, start: 0, end: 9.83, bits: grid }),
      ),
    })
  await chooseGrid('wrong')
  await owner.locator('#error').filter({ hasText: 'same original' }).waitFor()
  await chooseGrid(drive.fingerprint)
  await owner.locator('#shapeStage canvas').waitFor()
  assert.ok(await owner.isDisabled('#sendShape'))
  await owner.check('#shapeConsent')
  await action(owner, '#sendShape', 'offerScene')
  await closed(owner)
  assert.equal((await state(second)).live[0].scene, undefined)
  await refresh(reviewer)
  await click(reviewer, '#review')
  await action(reviewer, '[data-checkshape]', 'readScene')
  await action(reviewer, '#allowShape', 'reviewScene')
  await closed(reviewer)
  await second.goto(origin + '/#place=' + placed.place.id)
  await action(second, '#openShape', 'readScene')
  await second.locator('#shapeStage canvas').waitFor()
  await second.locator('#shapeStage canvas').press('ArrowLeft')
  await click(second, '[data-spin]')
  await click(second, '[data-reset]')
  await fits(second)
  assert.equal(await second.locator('#removeShape').count(), 0)
  await close(second)
  const offer = sent.find((body) => body.bits)
  assert.deepEqual(Object.keys(offer).sort(), ['base', 'bits', 'consent', 'id', 'license'])
  assert.equal(offer.bits, grid)
  console.log('Reviewed a separate 3D grid and opened it as a second contributor on mobile.')

  // The same clips in reverse order cannot become a second contributor.
  await click(second, '#revisit')
  await selectClips(second, [b, a], '2024-04-04')
  await fits(second)
  await second.check('#ra-consent')
  await action(second, '#ra-submit', 'drive', 409)
  await second.locator('[data-role="error"].ra-warning').waitFor()
  assert.equal((await state(second)).drives.length, 0)
  await selectClips(second, [c], '2024-04-04')
  await second.selectOption('#ra-condition', 'obscured')
  await second.selectOption('#ra-approach', 'S')
  await second.selectOption('#ra-weather', 'rain')
  await second.selectOption('#ra-light', 'night')
  const other = await save(second, true)
  assert.equal(other.place.id, placed.place.id)
  assert.equal(other.source, 'revisit')
  assert.notEqual(other.driveId, placed.driveId)
  await approve(reviewer)
  await showPlace(owner)
  const shared = (await state(owner)).live
  assert.equal(shared.length, 2)
  assert.equal(new Set(shared.map((v) => v.alias)).size, 2)
  assert.equal(new Set(shared.map((v) => v.condition)).size, 2)
  assert.ok(shared.every((v) => v.place.id === placed.place.id && !('moment' in v) && !('driveId' in v)))
  await owner.goto(origin + '/#place=' + placed.place.id)
  await owner.locator('#placeTitle').filter({ hasText: title }).waitFor()
  await click(owner, '#compare')
  assert.match(await owner.innerText('#delta'), /Two contributors/)
  await action(owner, '.pair-shape button', 'readScene')
  await owner.locator('.pair-shape canvas').waitFor()
  await close(owner)
  async function downloadVisits() {
    const [download] = await Promise.all([owner.waitForEvent('download'), click(owner, '#export')])
    const content = JSON.parse(readFileSync(await download.path(), 'utf8'))
    assert.equal(content.schema, 'road-atlas/1')
    assert.equal(content.license, 'CC-BY-4.0')
    assert.ok(
      content.observations.every((row) => !('driveId' in row) && !('moment' in row) && !('scene' in row)),
    )
    return content.observations
  }
  assert.equal((await downloadVisits()).length, 2)
  console.log('Rejected duplicate views and approved an independent conflicting revisit.')

  // An owner can inspect and restore history without changing the live claim.
  await click(owner, '#drives')
  await click(owner, '[data-history]')
  await click(owner, '[data-restore]')
  await owner.locator('#ra-heading').waitFor()
  const restored = await save(owner)
  assert.equal(restored.id, first.id)
  assert.equal(restored.driveId, first.driveId)
  assert.equal(restored.revision, placed.revision + 1)
  assert.equal(restored.status, 'private')
  const live = (await state(second)).live.find((v) => v.id === first.id)
  assert.equal(live.revision, placed.revision)

  await click(owner, '[data-withdraw]')
  await action(owner, '#confirm', 'withdraw')
  await closed(owner)
  await refresh(second)
  const remaining = (await state(second)).live
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].id, other.id)
  assert.equal((await state(owner)).mine.length, 0)

  await showPlace(owner)
  assert.equal((await downloadVisits()).length, 1)

  // Two unrelated drives can meet in a simulation without creating map evidence.
  for (const [page, file] of [
    [owner, clip('unique-d', 'rgbtestsrc')],
    [second, clip('unique-e', 'smptehdbars')],
  ]) {
    await click(page, '#add')
    await selectClips(page, [file], '2024-04-08')
    assert.equal(await page.inputValue('#ra-source'), 'unplaced')
    await click(page, '#ra-neighbor')
    assert.ok(await page.isDisabled('#ra-submit'))
    const submitted = await save(page, true)
    assert.equal(submitted.source, 'neighbor')
    assert.equal(submitted.place, null)
    const pending = await state(reviewer)
    assert.equal(pending.queue.length, 0)
    assert.equal(pending.neighborQueue[0].id, submitted.id)
    assert.ok(!pending.neighbors?.some((v) => v.id === submitted.id))
    await approve(reviewer)
  }
  const paired = await state(reviewer)
  assert.deepEqual(paired.live, remaining)
  assert.deepEqual(paired.neighbors.map((v) => v.alias).sort(), ['Northwind', 'Southwind'])
  for (const v of paired.neighbors) {
    assert.equal(v.place, null)
    for (const key of ['driveId', 'fingerprint', 'moment', 'track']) assert.ok(!(key in v))
  }
  await showPlace(owner)
  assert.equal((await downloadVisits()).length, 1)
  await click(owner, '#routes')
  await owner.locator('#rd-b').waitFor()
  assert.match(await owner.innerText('#rd-mode'), /simulated/i)
  const aliases = await owner.locator('#rd-a strong, #rd-b strong').allTextContents()
  assert.deepEqual([...aliases].sort(), ['@Northwind', '@Southwind'])
  await click(owner, '#rd-b')
  assert.ok((await owner.textContent('#rd-credit')).endsWith(aliases[1]))
  // Import from a paused, local player. Never send the other slot, the
  // source clip or a full-resolution fix. Cancel before saving this draft.
  await owner.setInputFiles('#rd-files', [a, b])
  await owner.locator('#rd-gps:enabled').waitFor()
  await click(owner, '#rd-gps')
  await owner.setInputFiles('#rd-track', {
    name: 'trial.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('t,lat,lon\n0,1.2349555,2.3498765\n5,1.2356677,2.3498766'),
  })
  await owner.locator('#rd-guide').filter({ hasText: '2.349877°' }).waitFor()
  await owner.fill('#rd-seek', '2500')
  await click(owner, '#rd-add')
  await owner.locator('[data-role=placement]').filter({ hasText: '1.23°' }).waitFor()
  assert.equal(await owner.inputValue('#ra-source'), 'gps')
  assert.equal(await owner.inputValue('#ra-moment'), '2.5')
  assert.equal(await owner.locator('.ra-videos video').count(), 1)
  assert.ok(!(await owner.isChecked('#ra-consent')))
  await click(owner, '#ra-cancel')

  // Only the recorded 0s fix rounds to 1.23°. Interpolating to 2.5s would yield 1.24°.
  await click(owner, '#drives')
  await click(owner, '[data-edit]')
  assert.equal(await owner.inputValue('#ra-source'), 'neighbor')
  await owner.selectOption('#ra-source', 'gps')
  await owner.fill('#ra-title', 'Fictional Creek')
  await attach('late.csv', 't,lat,lon\n0,1.2349555,2.3498765\n5,1.2356677,2.3498766')
  await owner.locator('#ra-private:enabled').waitFor()
  assert.ok(await owner.isDisabled('#ra-source option[value="neighbor"]'))
  const enriched = await save(owner, true)
  assert.equal(enriched.id, paired.neighbors.find((v) => v.alias === 'Northwind').id)
  assert.equal(enriched.place.lat, 1.23)
  const beforeReview = await state(second)
  assert.deepEqual(beforeReview.live, remaining)
  assert.deepEqual(
    beforeReview.neighbors.map((v) => v.alias),
    ['Southwind'],
  )
  await approve(reviewer)
  const updated = await state(second)
  assert.deepEqual(
    updated.neighbors.map((v) => v.alias),
    ['Southwind'],
  )
  assert.deepEqual(updated.live.map((v) => v.source).sort(), ['gps', 'revisit'])
  console.log('Explored two reviewed neighbors and moved one to the map using a recorded GPS fix.')

  await click(reviewer, '#review')
  await action(reviewer, '#makeInvite', 'invite')
  await reviewer.locator('#inviteCode').waitFor()
  await close(reviewer)
  await click(reviewer, '#members')
  await click(reviewer, '[data-revoke]')
  await action(reviewer, '#confirm', 'revoke')
  await closed(reviewer)
  await click(reviewer, '#members')
  await click(reviewer, '[data-member]')
  await action(reviewer, '#confirm', 'revoke')
  await closed(reviewer)
  assert.equal((await state(owner)).me, null)
  await click(reviewer, '#members')
  await click(reviewer, '[data-member]')
  await action(reviewer, '#confirm', 'reinstate')
  await closed(reviewer)
  assert.equal((await state(owner)).me, null)
  console.log(
    'Compared two visits, checked exports before and after withdrawal, and verified access controls.',
  )

  // Check the actual browser wire format. Do not log credentials or the payloads.
  const bodies = JSON.stringify(sent)
  assert.ok(
    !/unique-[abcde]\.mp4|private\.gpx|trial\.csv|late\.csv|1\.23[145]|2\.3498|T08:00:00|T00:00:00/.test(
      bodies,
    ),
  )
  for (const row of sent) {
    if (row.fingerprint) assert.deepEqual(Object.keys(row).sort(), ['cameras', 'duration', 'fingerprint'])
    if (row.fields) assert.ok(!('track' in row.fields) && !('offsetS' in row.fields))
  }
  assert.equal(sent.filter((body) => body.fields).length, 7)
  assert.deepEqual(faults, [])
  console.log('Restored a private revision, verified withdrawal and checked the browser payloads.')
} finally {
  await browser?.close()
  if (server?.listening) await new Promise((resolve) => server.close(resolve))
  rmSync(directory, { recursive: true, force: true })
}
