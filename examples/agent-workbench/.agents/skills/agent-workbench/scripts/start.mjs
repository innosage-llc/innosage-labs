import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { openBrowser, request } from './local.mjs'
import { connectCodex } from './codex.mjs'
import { serve } from './workbench.mjs'

process.umask(0o077)
const job = process.argv[2]
if (job) {
  const { cwd, HOME, CODEX_HOME, PATH } = JSON.parse(readFileSync(job + '/request', 'utf8'))
  process.chdir(cwd)
  Object.assign(process.env, { HOME, PATH, CODEX_HOME: CODEX_HOME || HOME + '/.codex' })
}
const dir = mkdtempSync('/tmp/agent-workbench-')
const app = dir + '/app.sock'
const control = dir + '/launch.sock'
const endpoint = 'unix://' + app
const env = { ...process.env, AGENT_WORKBENCH_SOCKET: control }
delete env.CODEX_THREAD_ID
delete env.CODEX_SESSION_ID

delete env.CODEX_TOOL_CALL_ID
let confirmed = false
async function pairNewChat() {
  const id = await session.original
  if (exiting) return
  await request(control, id)
  writeFileSync(job + '/result', 'connected')
  confirmed = true
}

let stop, session, tui, server, exiting = false
function shutdown() {
  if (exiting) return
  exiting = true
  if (job && !confirmed && existsSync(job)) writeFileSync(job + '/result', 'failed')
  stop?.()
  session?.close()
  tui?.kill()
  server?.kill()
  rmSync(dir, { force: true, recursive: true })
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, shutdown)

try {
  server = spawn('codex', ['app-server', '--listen', endpoint], { env, stdio: 'ignore' })
  server.once('exit', shutdown)
  await once(server, 'spawn')
  for (let i = 0; !existsSync(app) && !exiting && i < 200; i++) await wait(50)
  if (!exiting) {
    session = await connectCodex(app)
    stop = await serve({ session, control, open: openBrowser(dir) })
    tui = spawn('codex', ['--remote', endpoint], { env, stdio: 'inherit' })
    if (job) {
      console.log('NEW Codex conversation. Only this terminal shares the workbench. Use /quit to stop.')
      pairNewChat().catch(shutdown)
      setTimeout(() => { if (!confirmed) shutdown() }, 42000).unref()
    }
    const [code] = await once(tui, 'exit')
    process.exitCode = code ?? 1
  }
} catch {
  console.error('Cannot start the workbench. Check Codex, login and local Unix socket support.')
  process.exitCode = 1
} finally { shutdown() }
