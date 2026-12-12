// node test/immersion.js — two guest sessions, synthetic videos and a disposable loopback server.
import { makeView } from '../tools/private-view.js'
import { exampleScene } from '../src/scene-view.js'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { start } from '../src/local.js'

const directory = mkdtempSync(join(tmpdir(), 'road-atlas-immersion-'))
const faults = []
let server

function clip(source, seconds = 3) {
  const path = join(directory, source + '.mp4')
  execFileSync(process.env.FFMPEG || 'ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    source + '=size=320x180:rate=12:duration=' + seconds,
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

async function replay(page, files) {
  await page.click('#replay')
  await page.setInputFiles('#rp-clips', files)
  await page.locator('#rp-play').waitFor()
  const videos = page.locator('.rp-tile video')
  assert.equal(await videos.count(), 4)
  assert.equal(await page.isVisible('#rp-around'), false)
  const urls = await videos.evaluateAll((items) => items.map((v) => v.src))
  assert.ok(urls.every((url) => url.startsWith('blob:')))
  await page.fill('#rp-seek', '1.5')
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.rp-tile video')].every(
      (v) => !v.seeking && Math.abs(v.currentTime - 1.5) < 0.05,
    ),
  )
  await page.click('[data-angle="2"]')
  assert.equal(await page.getAttribute('[data-angle="2"]', 'aria-pressed'), 'true')
  await page.click('#rp-grid')
  assert.equal(await page.locator('.rp-grid .rp-tile:visible').count(), 4)
  await page.keyboard.press('4')
  await page.locator('[data-angle="3"][aria-pressed="true"]').waitFor()
  await page.click('#rp-play')
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.rp-tile video')].every((v) => !v.paused && v.currentTime > 1.7),
  )
  await page.click('#rp-close')
  await page.locator('#modal').waitFor({ state: 'hidden' })
  assert.equal(await videos.count(), 0)
  assert.ok(await page.evaluate((list) => list.every((url) => window.revoked.has(url)), urls))
}

// Independent RAT1 fixture. A straight, three-second trip between two rows of points.
function sidecars(relative = false) {
  const route = [0, 1, 2, relative ? 10 : 3].map((t) => {
    const distance = (12 * t + 4 * t * t) / 3.6
    return { t, x: 0, y: distance, z: 1.4, speed: relative ? 0 : 12 + 8 * t, distance, heading: 0 }
  })
  for (const p of route.slice(1, 3)) Object.assign(p, { rx: -1, ry: 0, rz: 0, fx: 0, fy: -1, fz: 0 })
  const json = Buffer.from(
    JSON.stringify({
      route,
      segments: [{ start: 1, end: 2, f: 0.5, cx: 0.5, cy: 0.5, k1: 0, k2: 0, aspect: 16 / 9 }],
    }),
  )
  const size = Math.ceil(json.length / 4) * 4
  const bytes = Buffer.alloc(8 + size + 128 * 16, 32)
  bytes.write('RAT1')
  bytes.writeUInt32LE(size, 4)
  json.copy(bytes, 8)
  for (let i = 0; i < 128; i++) {
    const base = 8 + size + i * 16
    bytes.writeFloatLE(i % 2 ? -2 : 2, base)
    bytes.writeFloatLE(4 + Math.floor(i / 2) / 6, base + 4)
    bytes.writeFloatLE(0, base + 8)
    bytes.set([255, 196, 107, 255], base + 12)
  }
  if (relative) {
    const video = clip('rgbtestsrc', 10)
    const digest = createHash('sha256').update(readFileSync(video)).digest()
    const model = join(directory, 'Scene.roadatlas')
    writeFileSync(model, Buffer.concat([Buffer.from('RAT2'), digest, bytes]))
    return { video, model }
  }
  const valid = join(directory, 'synthetic.roadatlas')
  const invalid = join(directory, 'truncated.roadatlas')
  writeFileSync(valid, bytes)
  writeFileSync(invalid, bytes.subarray(0, -1))
  return { valid, invalid }
}

async function journeyReplay(page, files, { valid, invalid }, mobile) {
  await page.click('#replay')
  await page.setInputFiles('#rp-clips', [...files, valid])
  const active = page.locator('#rp-journey[aria-pressed="true"]')
  const view = page.locator('#journeyView canvas[data-renderer]')
  await active.waitFor()
  await view.waitFor()
  assert.equal(await view.getAttribute('data-renderer'), mobile ? 'map' : 'webgl')
  assert.equal(await page.locator('.rp-tile video').count(), 4)
  if (!mobile) {
    const overview = page.locator('#j-overview')
    const before = await overview.getAttribute('aria-pressed')
    assert.ok(['false', 'true'].includes(before))
    await overview.click()
    assert.equal(await overview.getAttribute('aria-pressed'), String(before === 'false'))
    await overview.click()
    assert.equal(await overview.getAttribute('aria-pressed'), before)
  }
  // Add a track later, with a genuine gap. No implied geographic alignment.
  if (!mobile) await page.click('#j-overview')
  await page.click('#j-gps')
  const track = {
    name: 'signal.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      ['t,lat,lon,segment', '0,0,0,a', '1,0,0.00002,a', '2,0,0.00004,b', '3,0,0.00006,b'].join('\n'),
    ),
  }
  await page.setInputFiles('#j-track', track)
  await page.click('#j-use')
  await page.locator('.j-gps').waitFor({ state: 'hidden' })
  assert.equal(await page.innerText('.j-label'), 'GPS · NORTH UP')
  await page.fill('#rp-seek', '1.5')
  assert.equal(await page.innerText('#j-section'), 'No GPS at this time')
  await page.fill('#rp-seek', '2.25')
  assert.match(await page.innerText('#j-section'), /°/)
  await page.click('#j-local')
  assert.equal(await page.innerText('.j-label'), 'LOCAL ROUTE')
  await page.click('#j-gps')
  await page.click('#j-remove')
  assert.equal(await page.innerText('#j-gps'), 'Add GPS')
  await page.fill('#rp-seek', '0')
  if (!mobile) await page.click('#j-overview')
  await page.click('#j-next')
  await page.waitForFunction(() => {
    const videos = [...document.querySelectorAll('.rp-tile video')]
    return (
      Number(document.querySelector('#rp-seek').value) === 1 &&
      videos.length === 4 &&
      videos.every((video) => !video.seeking && Math.abs(video.currentTime - 1) < 0.05)
    )
  })
  if (!mobile) {
    const compare = page.locator('#j-compare')
    await compare.click()
    await page.locator('.rp.j-comparing').waitFor()
    await page.fill('#j-wipe', '72')
    await page.keyboard.press('ArrowRight')
    assert.equal(await page.inputValue('#rp-seek'), '1')
    assert.equal(await page.getAttribute('[data-angle="2"]', 'aria-pressed'), 'true')
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(
      (await page.locator('.rp-stage').boundingBox()).width,
      (await page.locator('.j-overlay').boundingBox()).width,
    )
    await page.click('#j-compare')
    await page.locator('.j-flying').waitFor({ state: 'hidden' })
    assert.equal(await compare.innerText(), 'Fly back')
    assert.equal(await page.inputValue('#rp-seek'), '1')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.keyboard.press('c')
    assert.equal(await compare.getAttribute('aria-pressed'), 'true')
    assert.equal(await page.isVisible('.j-flying'), false)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.setViewportSize({ width: 1380, height: 940 })
    await page.fill('#rp-seek', '2.2')
    assert.equal(await page.isVisible('#j-split'), false)
    assert.equal(await compare.isVisible(), false)
    assert.equal(await view.evaluate((canvas) => canvas.getContext('webgl').getError()), 0)
  } else assert.equal(await page.isVisible('#j-compare'), false)
  await active.click()
  await page.locator('#rp-journey[aria-pressed="false"]').waitFor()
  await view.waitFor({ state: 'hidden' })
  await page.click('#rp-journey')
  await active.waitFor()
  await view.waitFor()
  await page.fill('#rp-seek', '1.5')
  await page.waitForFunction(() => /\b24\b/.test(document.querySelector('#j-speed')?.textContent))
  await page.click('#rp-around')
  await page.locator('.rp-surround').waitFor()
  assert.equal(await page.locator('.rp-tile:visible').count(), 4)
  assert.equal(await view.isVisible(), false)
  await page.keyboard.press('1')
  const stage = await page.locator('.rp-stage').boundingBox()
  const x = stage.x + stage.width * 0.79,
    y = stage.y + stage.height * 0.4
  await page.waitForTimeout(350)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - stage.width * 0.54, y, { steps: 8 })
  await page.mouse.up()
  await page.locator('[data-angle="1"][aria-pressed="true"]').waitFor()
  assert.equal(await page.inputValue('#rp-seek'), '1.5')
  await page.keyboard.press('g')
  assert.equal(await page.isVisible('.rp-surround'), false)
  await page.keyboard.press('r')
  await active.waitFor()
  await page.click('#rp-close')
  await page.locator('#modal').waitFor({ state: 'hidden' })
  assert.equal(await view.count(), 0)
  assert.equal(await page.locator('.rp-tile video').count(), 0)

  await page.click('#replay')
  await page.setInputFiles('#rp-clips', [...files, invalid])
  await page.waitForFunction(() => {
    const message = document.querySelector('.rp-message')?.textContent.trim()
    return message && !/^Opening/i.test(message)
  })
  assert.ok(await page.isVisible('.rp-message'))
  assert.ok(await page.isVisible('#rp-choose'))
  assert.equal(await page.isVisible('#rp-play'), false)
  assert.equal(await view.count(), 0)
  await page.click('#rp-close')
  await page.locator('#modal').waitFor({ state: 'hidden' })
}

async function street(page, mobile) {
  await page.click('#enter')
  const canvas = page.locator('#streetCanvas[data-renderer]')
  await canvas.waitFor()
  assert.equal(await canvas.getAttribute('data-renderer'), mobile ? 'illustration' : 'webgl')
  if (mobile) {
    assert.equal(await page.isVisible('#travel'), false)
    assert.equal(await page.isVisible('#above'), false)
  } else {
    await page.fill('#travel', '11.7')
    assert.equal(await page.innerText('#motion'), 'Play')
  }
  await page.click('#wipeMode')
  const wipe = page.locator('#wipe')
  await wipe.waitFor()
  const edge = await wipe.evaluate((el) => {
    const max = el.max || '100'
    return el.valueAsNumber === Number(max) ? el.min || '0' : max
  })
  await wipe.fill(edge)
  assert.equal(Number(await wipe.inputValue()), Number(edge))
  if (!mobile) {
    await page.click('#above')
    assert.equal(await page.getAttribute('#above', 'aria-pressed'), 'true')
  }
  if (await page.isVisible('#sound:enabled')) await page.click('#sound')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  await page.click('#leave')
  await canvas.waitFor({ state: 'hidden' })
  await page.locator('#replay').waitFor()
  await page.click('#enter')
  await page.locator('#streetCanvas[data-renderer]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('#modal').waitFor({ state: 'hidden' })
  await page.click('#next')
  await page.click('#next')
  assert.equal(await page.innerText('#placeTitle'), 'Amber Quay')
  await page.click('#enter')
  await page.locator('#streetCanvas[data-renderer]').waitFor()
  assert.equal(await page.isVisible('#wipeMode'), false)
  await page.click('#leave')
}

async function neighbors(page, files, mobile) {
  await page.click('#routes')
  await page.locator('.rd[data-mode=simulated]').waitFor()
  const fits = () => page.locator('.rd').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  assert.ok(await fits())
  if (!mobile) await page.click('#rd-play[aria-label=Pause]')
  await page.click('#rd-next')
  await page.locator('#rd-b[aria-pressed=true]').waitFor()
  const progress = await page.inputValue('#rd-seek')
  await page.click('#rd-switch')
  assert.equal(await page.inputValue('#rd-seek'), progress)
  // Tapping empty city blocks must not jump to a distant time. Aim at
  // the actual left endpoint of the mint path for a deliberate seek.
  const diagram = page.locator('#rd-map')
  const { width, height } = await diagram.boundingBox()
  await diagram.click({ position: { x: 4, y: 5 } })
  assert.equal(await page.inputValue('#rd-seek'), progress)
  await diagram.click({ position: { x: width * 0.095, y: 32 + (height - 40) * 0.528 } })
  assert.ok(+(await page.inputValue('#rd-seek')) < 200)
  assert.equal(await page.getAttribute('#rd-a', 'aria-pressed'), 'true')
  // A clip with a location hint alone is ineligible for a made-up path.
  await page.setInputFiles('#rd-files', {
    name: 'tagged.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.concat([readFileSync(files[0]), Buffer.from([0, 0, 0, 8, 169, 120, 121, 122])]),
  })
  await page.locator('#rd-message').filter({ hasText: 'telemetry tags' }).waitFor()
  assert.ok(await page.isHidden('#rd-next'))
  await page.setInputFiles('#rd-files', files.slice(0, 2))
  await page.locator('#rd-b small').filter({ hasText: 'Private' }).waitFor()
  await page.locator('#rd-gps:enabled').waitFor()
  const urls = await page.locator('#rd-media video').evaluateAll((nodes) => nodes.map((el) => el.src))
  assert.equal(urls.length, 2)
  const track = (text) =>
    page.setInputFiles('#rd-track', { name: 'test.csv', mimeType: 'text/csv', buffer: Buffer.from(text) })
  await page.click('#rd-gps')
  await track('t,lat,lon,simulated\n0,1,2,true\n2,1,2,true')
  await page
    .locator('#rd-message')
    .filter({ hasText: /simulated/i })
    .waitFor()
  assert.ok(await page.isVisible('#rd-empty'))
  assert.ok(await page.isHidden('#rd-next'))
  await track('t,lat,lon,segment\n0,1,2,1\n1,1.0001,2,1\n2,1.0002,2,2')
  await page.locator('#rd-guide').filter({ hasText: '1.000000°' }).waitFor()
  await page.fill('#rd-seek', '2000')
  assert.match(await page.innerText('#rd-guide'), /1\.000000°.*fix at 0\.00s/)
  await page.fill('#rd-seek', '5000')
  assert.match(await page.innerText('#rd-guide'), /No recorded fix/)
  await page.click('#rd-switch')
  assert.match(await page.innerText('#rd-guide'), /off map/)
  await page.click('#rd-gps')
  await track('t,lat,lon\n0,-40,120\n3,-40,120.0001')
  await page.locator('#rd-guide').filter({ hasText: '-40.000000°' }).waitFor()
  assert.ok(await page.isHidden('#rd-next'))
  assert.match(await page.innerText('#rd-a'), /GPS samples/)
  assert.ok(await fits())
  await page.click('#rd-close')
  assert.ok(await page.evaluate((list) => list.every((url) => window.revoked.has(url)), urls))
}

async function guest(origin, files, journeys, mobile) {
  const browser = await chromium.launch({
    ...(process.env.BROWSER_EXECUTABLE
      ? { executablePath: process.env.BROWSER_EXECUTABLE }
      : { channel: process.env.BROWSER_CHANNEL || 'chrome' }),
    args: [mobile ? '--disable-webgl' : '--enable-unsafe-swiftshader'],
  })
  try {
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1380, height: 940 },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: mobile ? 'reduce' : 'no-preference',
    })
    page.setDefaultTimeout(45000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.route('**/*', (route) => {
      const req = route.request()
      if (new URL(req.url()).origin === origin && req.method() === 'GET') return route.continue()
      faults.push('Unexpected write or external request')
      return route.abort()
    })
    await page.addInitScript(() => {
      window.revoked = new Set()
      const revoke = URL.revokeObjectURL
      URL.revokeObjectURL = (url) => {
        window.revoked.add(url)
        revoke.call(URL, url)
      }
    })
    await page.goto(origin)
    await neighbors(page, files, mobile)
    await replay(page, files)
    await street(page, mobile)
    await journeyReplay(page, journeys.files, journeys, mobile)
    await page.goto(origin + '/#shape')
    await page.reload()
    await page.locator('#shapeStage canvas').waitFor()
    await page.click('.close:visible')
    const { video, model } = journeys.relative
    await page.click('#replay')
    await page.setInputFiles('#rp-clips', [files[0], model])
    await page.locator('.rp-message').filter({ hasText: 'exact Scene.mp4' }).waitFor()
    await page.setInputFiles('#rp-clips', [video, model])
    await page.locator('.j-caption').filter({ hasText: 'Relative scale' }).waitFor()
    assert.equal(await page.locator('.j-values').count(), 0)
    if (!mobile) {
      await page.locator('.rp.j-comparing').waitFor()
      await page.click('#j-compare')
      await page.locator('.j-flying').waitFor({ state: 'hidden' })
      await page.click('#j-compare')
      await page.locator('.rp.j-comparing:not(.j-flying)').waitFor()
      assert.equal(await page.inputValue('#rp-seek'), '1.5')
    }
    await page.click('#rp-close')
    const offline = await browser.newPage()
    offline.on('pageerror', (e) => faults.push(e.message))
    offline.on('request', (request) => {
      if (!/^(?:file|data|blob):/.test(request.url())) faults.push('Unexpected offline request')
    })
    await offline.goto(pathToFileURL(journeys.offline).href)
    await offline.locator('.j-caption').filter({ hasText: 'Relative scale' }).waitFor()
    await offline.click('#rp-close')
    await offline.locator('#grid canvas').waitFor()
    await offline.click('#return')
    await offline.locator('.j-caption').filter({ hasText: 'Relative scale' }).waitFor()
    await offline.close()
    assert.deepEqual(faults, [])
    console.log(
      'Guest replay, street and private journey passed on ' +
        (mobile ? 'mobile (reduced motion, fallback).' : 'desktop (WebGL).'),
    )
  } finally {
    await browser.close()
  }
}

try {
  const files = ['testsrc2', 'testsrc', 'smptebars', 'smptehdbars'].map((source) => clip(source))
  const journeys = sidecars()
  journeys.relative = sidecars(true)
  copyFileSync(journeys.relative.video, join(directory, 'Scene.mp4'))
  writeFileSync(join(directory, 'Scene.atlas-shape.json'), JSON.stringify({ bits: exampleScene() }))
  journeys.offline = await makeView(directory)
  journeys.files = files.map((file, i) => {
    const path = join(directory, ['FRONT', 'RIGHT', 'BACK', 'LEFT'][i] + '.mp4')
    copyFileSync(file, path)
    return path
  })
  server = start({ directory, port: 0 })
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  await guest(origin, files, journeys, false)
  await guest(origin, files, journeys, true)
} finally {
  if (server?.listening) await new Promise((resolve) => server.close(resolve))
  rmSync(directory, { recursive: true, force: true })
}
