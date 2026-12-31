// Always execute from the selected skill, leaving the user's working directory intact.
import { execFileSync, fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

process.umask(0o077)
function fail(message) {
  console.error(message)
  process.exit(1)
}
if (Number(process.versions.node.split('.')[0]) < 22) fail('Use Node.js 22 or later.')
if (!['darwin', 'linux'].includes(process.platform)) fail('Use a local Mac with a graphical browser.')
const files = ['../SKILL.md', '../agents/openai.yaml', '../web/index.html', '../web/app.js', '../web/style.css',
  'open.mjs', 'bridge.mjs', 'local.mjs', 'start.mjs', 'dedicated.mjs', 'codex.mjs', 'unix.mjs', 'workbench.mjs']
for (const file of files) {
  try {
    const info = lstatSync(new URL(file, import.meta.url))
    if (!info.isFile() || !info.size) throw new Error()
  } catch { fail('Incomplete Agent Workbench skill (' + file + '). Reinstall the full skill directory.') }
}
const [, , option] = process.argv
if (process.argv.length > 3 || (option && !['--new', '--stop', '--check'].includes(option))) {
  fail('Expected no argument, --check, --stop or --new.')
}
if (option === '--check') {
  console.log('Agent Workbench package complete.')
  process.exit(0)
}
if (option === '--new') {
  const { dedicated } = await import('./dedicated.mjs')
  try {
    await dedicated()
    console.log('Workbench connected to a NEW conversation in the dedicated terminal.')
    process.exit(0)
  } catch { fail('New chat not confirmed. Check the new terminal, Codex login, browser and desktop permissions.') }
}

const { CODEX_THREAD_ID: id, CODEX_SESSION_ID: session, AGENT_WORKBENCH_SOCKET: launcher } = process.env
const stop = option === '--stop'
if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) || (!launcher && id !== session)) {
  fail('No matching primary Codex thread. Run from the original native CLI.')
}
const { request } = await import('./local.mjs')

async function startBridge(dir) {
  // The daemon CLI reports the socket belonging to this CODEX_HOME, including
  // custom/symlinked paths. Never scan sockets or start/restart a daemon.
  let app
  try {
    const info = JSON.parse(execFileSync('codex', ['app-server', 'daemon', 'version'],
      { stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }))
    if (info.status !== 'running' || !isAbsolute(info.socketPath)) throw new Error()
    app = realpathSync(info.socketPath)
    const socket = statSync(app)
    if (!socket.isSocket() || socket.uid !== process.getuid() || (socket.mode & 0o077)) throw new Error()
  } catch { fail('No accessible private Codex daemon. Check CLI version, /daemon and local socket permission.') }
  // The child outlives this command only after the browser has read the thread.
  const child = fork(new URL('./bridge.mjs', import.meta.url), [], { detached: true, stdio: 'ignore' })
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject() }, 30000)
    child.once('error', reject)
    child.once('exit', reject)
    child.once('message', message => {
      clearTimeout(timeout)
      if (message === 'connected') resolve()
      else reject()
    })
    child.send({ app, id, dir })
  })
  child.disconnect()
  child.unref()
}

try {
  if (launcher) {
    if (stop) fail('Quit the dedicated terminal with /quit to stop this workbench.')
    await request(launcher, id)
  } else {
    const key = createHash('sha256').update(JSON.stringify([process.env.CODEX_HOME, id])).digest('hex')
    const dir = '/tmp/agent-workbench-' + key.slice(0, 32)
    const info = lstatSync(dir, { throwIfNoEntry: false })
    if (info) {
      if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o077) throw new Error()
      await request(dir + '/launch.sock', id, stop)
    } else if (!stop) await startBridge(dir)
  }
  console.log(stop ? 'Workbench stopped.' : 'Workbench connected. Thread ending in ' + id.slice(-8) + '.')
} catch {
  fail('Workbench unavailable. Check the original active CLI thread, local socket access and browser permission.')
}
