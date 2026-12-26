import { spawn, execFile } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { connectCodex } from './codex.mjs'
import { serve } from './workbench.mjs'

process.umask(0o077)
const dir = mkdtempSync('/tmp/agent-workbench-')
const app = dir + '/app.sock'
const control = dir + '/launch.sock'
const endpoint = 'unix://' + app
const env = { ...process.env, AGENT_WORKBENCH_SOCKET: control }
delete env.CODEX_THREAD_ID
delete env.CODEX_SESSION_ID

// Keep the single-use pairing code out of process arguments, HTTP logs and CLI output.
async function open(url) {
  const path = dir + '/open.html'
  writeFileSync(path, '<meta http-equiv="refresh" content="0;url=' + url + '">')
  await promisify(execFile)(process.platform === 'darwin' ? 'open' : 'xdg-open', [path])
}

let stop, session, tui, server, exiting = false
function shutdown() {
  if (exiting) return
  exiting = true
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
    stop = await serve({ session, control, open })
    tui = spawn('codex', ['--remote', endpoint], { env, stdio: 'inherit' })
    const [code] = await once(tui, 'exit')
    process.exitCode = code ?? 1
  }
} catch {
  console.error('Cannot start the workbench. Check Codex, login and local Unix socket support.')
  process.exitCode = 1
} finally { shutdown() }
