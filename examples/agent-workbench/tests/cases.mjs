import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { f, fakeCodex } from './fixture.mjs'
import { connectCodex } from '../.agents/skills/agent-workbench/scripts/codex.mjs'
import { serve } from '../.agents/skills/agent-workbench/scripts/workbench.mjs'
import { installedCases } from './installed.mjs'

const cases = {
  async 'AW-01'() {
    const skill = readFileSync('.agents/skills/agent-workbench/SKILL.md', 'utf8')
    assert.match(skill, /name: agent-workbench\n/)
    assert.ok(skill.includes('scripts/open.mjs'))
    await assert.rejects(invoke(f.other))
    assert.equal(opened.length, 0)
    await launch()
    assert.equal(opened.length, 1)
    assert.equal(page.url(), origin + '/')
    assert.match(await page.locator('header').innerText(), new RegExp(f.thread.slice(-8)))
    assert.equal(await post('/pair', { code: new URL(opened[0]).hash.slice(1) }), 403)
    assert.equal(await post('/state', {}, { authorization: '' }), 403)
    assert.equal(await post('/send', message(), { origin: 'https://elsewhere.invalid' }), 403)
    assert.equal(await post('/state', {}, { host: 'elsewhere.invalid' }), 403)
    assert.equal(await post('/send', { ...message(), threadId: f.other }), 400)
    assert.equal(peer.starts.length, 0)
    // An already-open tab must not confirm the next invocation. Hold back
    // the new navigation while the old tab successfully reads its state.
    const oldKey = key
    const next = Promise.withResolvers()
    const navigate = Promise.withResolvers()
    openPage = async url => { next.resolve(); await navigate.promise; await page.goto(url) }
    const second = invoke(f.thread)
    await next.promise
    assert.equal(await post('/state', {}), 200)
    assert.equal(await Promise.race([second.then(() => true), delay(80, false)]), false)
    navigate.resolve()
    await second
    assert.equal(await post('/state', {}, { authorization: 'Bearer ' + oldKey }), 403)
    assert.equal(opened.length, 2)
    await startup()
  },

  async 'AW-02'() {
    await launch()
    peer.append(f.terminal, f.saved)
    await visible(f.terminal)
    await visible(f.saved)
    peer.offline = true
    await visible('Disconnected')
    assert.ok(await button('Send').isDisabled())
    peer.offline = false
    await ready()
    await page.reload()
    await ready()
    await visible(f.saved)
    assert.deepEqual(await transcript(), [f.terminal, f.saved])
    const rendered = await page.content()
    for (const secret of [f.unrelated, f.hidden]) assert.ok(!rendered.includes(secret))
  },

  async 'AW-03'() {
    await launch()
    peer.thread.status.type = 'active'
    assert.equal(await post('/send', message()), 409)
    peer.thread.status.type = 'idle'
    const first = message()
    const results = await Promise.all([first, first, message()].map(request => post('/send', request)))
    assert.deepEqual(results.sort(), [202, 409, 409])
    await visible(f.browser)
    assert.deepEqual(peer.terminal, [f.browser, 'Unknown'])
    assert.equal(peer.starts.length, 1)
    assert.equal(await post('/send', first), 409)
    peer.onlyReceipt = true
    await send('Receipt alone')
    await visible('Waiting for Codex')
    assert.ok(!(await transcript()).includes('Receipt alone'))
    assert.equal(await post('/send', message()), 409)
    assert.equal(peer.starts.length, 2)
  },

  async 'AW-04'() {
    peer.append(f.terminal, f.saved)
    await launch() // the real launcher process has already exited when this resolves
    await send(f.browser)
    await visible(f.recall)
    assert.equal(peer.starts.length, 1)
    assert.deepEqual(peer.starts[0].input, [{ type: 'text', text: f.browser }])
    assert.equal(peer.starts[0].threadId, f.thread)
    assert.equal(peer.terminal[2], f.browser)
    peer.append(f.followup, peer.terminal.includes(f.browser) ? f.answer : 'Unknown')
    await visible(f.answer)
    assert.deepEqual(await transcript(), peer.terminal)
    peer.wrong = true
    assert.equal(await post('/state', {}), 503)
    peer.wrong = false
    peer.thread.status.type = 'notLoaded'
    assert.equal(await post('/send', message()), 503)
    peer.thread.status.type = 'idle'
    peer.loseReceipt = true
    await send('Connection loss')
    await visible('Disconnected')
    assert.equal(peer.starts.length, 2)
    assert.ok(peer.reads.every(read => read.threadId === f.thread))
  },

  async 'AW-05'() {
    peer.append(f.terminal, f.saved)
    await launch()
    const action = button('Make checklist')
    assert.ok(await action.isDisabled())
    assert.equal(await post('/send', { id: crypto.randomUUID(), selection: 'invented', item: 'turn-0/aturn-0' }), 400)
    await page.getByText(f.saved, { exact: true }).evaluate((el, text) => {
      const range = new Range()
      const start = el.textContent.indexOf(text)
      range.setStart(el.firstChild, start)
      range.setEnd(el.firstChild, start + text.length)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
    }, f.selection)
    await page.waitForFunction(() => !document.querySelector('#action').disabled)
    await action.evaluate(button => { button.click(); button.click() })
    await visible(f.checklist)
    assert.equal(peer.starts.length, 1)
    const text = peer.starts[0].input[0].text
    assert.ok(text.includes(f.selection) && !text.includes('tent') && /checklist/i.test(text))
    assert.deepEqual(await transcript(), peer.terminal)
    assert.equal(peer.terminal.at(-1), f.checklist)
  }
}

const id = process.argv[2]
const dir = mkdtempSync('/tmp/awb-test-')
const control = dir + '/launch.sock'
const peer = await fakeCodex(dir + '/app.sock')
let browser, page, origin, key, stop, session
let openPage = url => page.goto(url)
const opened = []
const button = name => page.getByRole('button', { name, exact: true })
const visible = text => page.getByText(text, { exact: true }).waitFor()
const ready = () => visible('Connected')
const transcript = () => page.locator('#messages p').allTextContents()
const message = () => ({ id: crypto.randomUUID(), text: f.browser })

// Exercise the documented entry point and the real HTML redirect. No global
// config, installed codex binary or desktop opener is reachable on this PATH.
async function startup() {
  symlinkSync(process.execPath, dir + '/node')
  for (const name of ['codex', 'open', 'xdg-open']) {
    symlinkSync(new URL('./standin.mjs', import.meta.url), dir + '/' + name)
  }
  const pkg = JSON.parse(readFileSync('package.json'))
  assert.equal(pkg.scripts.start, 'node start.mjs')
  const launch = promisify(execFile)(process.execPath, ['start.mjs'], {
    env: { PATH: dir, HOME: dir }, timeout: 12000
  })
  const redirect = dir + '/open.html'
  while (!existsSync(redirect)) {
    const done = await Promise.race([delay(30, false), launch.then(() => true)])
    assert.equal(done, false, 'Launcher exited before pairing')
  }
  const tab = await browser.newPage()
  await tab.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.protocol === 'file:' || url.hostname === '127.0.0.1' ? route.continue() : route.abort()
  })
  await tab.goto('file://' + redirect)
  await tab.getByText('Connected', { exact: true }).waitFor({ timeout: 5000 })
  assert.ok((await tab.locator('header').innerText()).includes(f.thread.slice(-8)))
  await launch
  await tab.close()
}

async function invoke(thread) {
  return promisify(execFile)(process.execPath, ['open.mjs'], {
    env: { AGENT_WORKBENCH_SOCKET: control, CODEX_THREAD_ID: thread }, timeout: 12000
  })
}
async function launch() {
  const result = await invoke(f.thread)
  assert.match(result.stdout, /connected/i)
  assert.ok(!result.stdout.includes('#'))
  await ready()
  origin = new URL(page.url()).origin
  key = await page.evaluate(() => sessionStorage.getItem('access'))
}
async function post(path, body, headers = {}) {
  const response = await page.request.post(origin + path, {
    headers: { origin, authorization: 'Bearer ' + key, ...headers }, data: body
  })
  return response.status()
}
async function send(text) {
  await page.getByRole('textbox').fill(text)
  await button('Send').click()
}
try {
  browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] })
  if (installedCases[id]) {
    await installedCases[id]({ dir, peer, browser })
  } else {
    page = await browser.newPage()
    page.setDefaultTimeout(5000)
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      return url.hostname === '127.0.0.1' ? route.continue() : route.abort()
    })
    session = await connectCodex(dir + '/app.sock')
    stop = await serve({ session, control, open(url) { opened.push(url); return openPage(url) } })
    peer.start()
    await cases[id]()
  }
  console.log(id + ' passed')
} finally {
  await browser?.close()
  await stop?.()
  session?.close()
  peer.close()
  rmSync(dir, { recursive: true, force: true })
}
