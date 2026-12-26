// Offline equivalent of the installer's single-directory copy. The standalone
// process has only node and the synthetic system executables on its PATH.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { f } from './fixture.mjs'

const artifact = '.agents/skills/agent-workbench'
const url = 'https://github.com/innosage-llc/innosage-labs/tree/main/examples/agent-workbench/' + artifact
const read = path => readFileSync(path, 'utf8')
function install({ dir, peer, browser }) {
  const home = dir + '/Codex home'
  const root = home + '/skills/agent-workbench'
  const cwd = dir + "/new user's workspace"
  mkdirSync(cwd)
  writeFileSync(cwd + '/open.mjs', 'throw Error("wrong entry")')
  const copy = () => cpSync(artifact, root, { recursive: true, force: false, errorOnExist: true })
  copy()
  assert.throws(copy)
  symlinkSync(process.execPath, dir + '/node')
  for (const name of ['codex', 'open', 'xdg-open', 'x-terminal-emulator']) {
    symlinkSync(new URL('./standin.mjs', import.meta.url), dir + '/' + name)
  }
  chmodSync(dir + '/app.sock', 0o600)
  const env = { PATH: dir, HOME: dir, CODEX_HOME: home, CODEX_THREAD_ID: f.thread, CODEX_SESSION_ID: f.thread }
  peer.thread.cwd = realpathSync(cwd)
  peer.thread.status.type = 'active'
  const invoke = (args = [], overrides = {}) => promisify(execFile)(process.execPath,
    [root + '/scripts/open.mjs', ...args], { cwd, env: { ...env, ...overrides }, timeout: 22000 })
  const redirect = dir + '/open.html'
  async function pair(args) {
    rmSync(redirect, { force: true })
    const receipt = invoke(args, args?.includes('--new') ? { CODEX_THREAD_ID: f.other, CODEX_SESSION_ID: f.other } : {})
    const early = receipt.then(() => { throw Error('launch returned before browser confirmation') })
    for (let i = 0; i < 200 && !existsSync(redirect); i++) await Promise.race([wait(25), early])
    assert.ok(existsSync(redirect), 'browser was not opened')
    const tab = await browser.newPage()
    tab.setDefaultTimeout(5000)
    await tab.route('**/*', route => {
      const url = new URL(route.request().url())
      return url.protocol === 'file:' || url.hostname === '127.0.0.1' ? route.continue() : route.abort()
    })
    await tab.goto(pathToFileURL(redirect).href)
    const { stdout } = await receipt
    assert.match(stdout, /connected/i)
    assert.ok(!stdout.includes('#') && !stdout.includes(f.thread))
    assert.ok((await tab.locator('header').innerText()).includes(f.thread.slice(-8)))
    return tab
  }
  return { root, cwd, invoke, pair, redirect }
}

export const installedCases = {
  async 'AW-06'(ctx) {
    const { root, invoke, redirect } = install(ctx)
    for (const file of ['README.md', '../README.md']) {
      const doc = read(file)
      assert.ok(doc.includes(url) && doc.includes('$skill-installer') && doc.includes('$agent-workbench'))
    }
    const skill = read(root + '/SKILL.md')
    assert.match(skill, /name: agent-workbench\n/)
    assert.ok(skill.includes('scripts/open.mjs') && !skill.includes('npm start'))
    assert.ok(read(root + '/agents/openai.yaml').includes('$agent-workbench'))
    const before = read(root + '/SKILL.md')
    await invoke(['--check'])
    for (const file of ['scripts/codex.mjs', 'scripts/start.mjs', 'scripts/workbench.mjs', 'web/index.html', 'web/app.js', 'web/style.css']) {
      renameSync(root + '/' + file, root + '/missing')
      await assert.rejects(invoke(), /incomplete/i)
      renameSync(root + '/missing', root + '/' + file)
    }
    await assert.rejects(invoke([], { CODEX_THREAD_ID: '' }), /thread/i)
    await assert.rejects(invoke([], { CODEX_SESSION_ID: f.other }), /thread/i)
    rmSync(ctx.dir + '/codex')
    await assert.rejects(invoke(), /Codex/)
    assert.equal(read(root + '/SKILL.md'), before)
    assert.ok(!existsSync(redirect))
    assert.equal(ctx.peer.reads.length, 0)
  },

  async 'AW-07'(ctx) {
    const { invoke, pair, redirect } = install(ctx)
    const { peer } = ctx
    peer.append(f.terminal, f.saved)
    try {
      for (const change of [{ id: f.other }, { sessionId: f.other }, { parentThreadId: f.other },
        { forkedFromId: f.other }, { ephemeral: true },
        { originator: 'codex_exec' }, { cwd: '/' }, { status: { type: 'idle' } }, { status: { type: 'notLoaded' } }]) {
        const original = { ...peer.thread }
        Object.assign(peer.thread, change)
        await assert.rejects(invoke(), /thread/i)
        Object.assign(peer.thread, original)
        assert.ok(!existsSync(redirect), JSON.stringify(change))
      }
      await assert.rejects(invoke([], { FAIL_OPEN: '1' }), /browser/i)
      const tab = await pair()
      const visible = text => tab.getByText(text, { exact: true }).waitFor()
      await visible(f.saved)
      peer.notify('thread/started', { thread: { ...peer.thread, id: f.other } })
      peer.notify('item/commandExecution/requestApproval', { threadId: f.thread, command: f.hidden }, 351)
      peer.thread.status.type = 'idle'
      await visible('Connected')
      await tab.getByRole('textbox').fill(f.browser)
      await tab.getByRole('button', { name: 'Send' }).click()
      await visible(f.recall)
      assert.equal(peer.starts.length, 1)
      assert.equal(peer.starts[0].threadId, f.thread)
      await tab.reload()
      await visible(f.recall)
      peer.thread.status.type = 'active'
      const again = await pair()
      assert.equal(again.url(), tab.url())
      await visible('Disconnected')
      assert.deepEqual(await again.locator('#messages p').allTextContents(), peer.terminal)
      assert.ok(peer.reads.every(r => r.threadId === f.thread))
      await invoke(['--stop'])
      await again.getByText('Disconnected', { exact: true }).waitFor()
      const last = await pair()
      peer.notify('thread/closed', { threadId: f.other })
      peer.thread.status.type = 'idle'
      await last.getByText('Connected', { exact: true }).waitFor()
      peer.notify('thread/closed', { threadId: f.thread })
      await last.getByText('Disconnected', { exact: true }).waitFor()
    } finally { await invoke(['--stop']).catch(() => {}) }
  },

  async 'AW-08'(ctx) {
    const { pair, invoke, redirect, cwd } = install(ctx)
    const { dir } = ctx
    await assert.rejects(invoke([], { NO_DAEMON: '1' }), /daemon/i)
    chmodSync(dir + '/app.sock', 0o666)
    await assert.rejects(invoke(), /private Codex daemon/)
    await assert.rejects(invoke(['--unknown']))
    assert.ok(!existsSync(redirect) && !existsSync(dir + '/terminal'))
    await assert.rejects(invoke(['--new'], { FAIL_OPEN: '1' }), /terminal/i)
    assert.ok(!existsSync(redirect) && !existsSync(dir + '/new-tui'))
    let tab
    try {
      tab = await pair(['--new'])
      assert.equal(read(dir + '/new-tui'), realpathSync(cwd))
      assert.deepEqual(await tab.locator('#messages p').allTextContents(), [])
      await tab.getByRole('textbox').fill(f.browser)
      await tab.getByRole('button', { name: 'Send' }).click()
      await tab.getByText('Unknown', { exact: true }).waitFor()
      assert.equal(ctx.peer.reads.length, 0)
    } finally { writeFileSync(dir + '/quit', 'done') }
    await tab.getByText('Disconnected', { exact: true }).waitFor()
  }
}
