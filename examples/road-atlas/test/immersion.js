// node test/immersion.js — two guest sessions, synthetic videos and a disposable loopback server.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { start } from '../src/local.js'

const directory = mkdtempSync(join(tmpdir(), 'road-atlas-immersion-'))
const faults = []
let server

function clip(source) {
  const path = join(directory, source + '.mp4')
  execFileSync(process.env.FFMPEG || 'ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    source + '=size=320x180:rate=12:duration=6',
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
  const urls = await videos.evaluateAll((items) => items.map((v) => v.src))
  assert.ok(urls.every((url) => url.startsWith('blob:')))
  await page.fill('#rp-seek', '2.5')
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.rp-tile video')].every(
      (v) => !v.seeking && Math.abs(v.currentTime - 2.5) < 0.05,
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
    [...document.querySelectorAll('.rp-tile video')].every((v) => !v.paused && v.currentTime > 2.7),
  )
  await page.click('#rp-close')
  await page.locator('#modal').waitFor({ state: 'hidden' })
  assert.equal(await videos.count(), 0)
  assert.ok(await page.evaluate((list) => list.every((url) => window.revoked.has(url)), urls))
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

async function guest(origin, files, mobile) {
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
    await replay(page, files)
    await street(page, mobile)
    assert.deepEqual(faults, [])
    console.log(
      'Guest replay and street passed on ' +
        (mobile ? 'mobile (reduced motion, fallback).' : 'desktop (WebGL).'),
    )
  } finally {
    await browser.close()
  }
}

try {
  const files = ['testsrc2', 'testsrc', 'smptebars', 'smptehdbars'].map(clip)
  server = start({ directory, port: 0 })
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  await guest(origin, files, false)
  await guest(origin, files, true)
} finally {
  if (server?.listening) await new Promise((resolve) => server.close(resolve))
  rmSync(directory, { recursive: true, force: true })
}
