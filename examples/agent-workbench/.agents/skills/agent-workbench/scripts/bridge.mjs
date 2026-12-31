// This child owns only the local browser bridge. It never manages the daemon.
import { mkdirSync, rmSync } from 'node:fs'
import { connectCodex } from './codex.mjs'
import { openBrowser, request } from './local.mjs'
import { serve } from './workbench.mjs'

process.umask(0o077)
let stop, session, owned, idle, ready = false
function shutdown() {
  clearTimeout(idle)
  stop?.()
  session?.close()
  if (owned) rmSync(owned, { force: true, recursive: true })
  process.exit(ready ? 0 : 1)
}
function onUse() {
  clearTimeout(idle)
  idle = setTimeout(shutdown, 5 * 60 * 1000)
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, shutdown)
process.on('disconnect', () => { if (!ready) shutdown() })
process.once('message', async ({ dir, app, id }) => {
  try {
    mkdirSync(dir, { mode: 0o700 })
    owned = dir
    session = await connectCodex(app, id)
    session.disconnected.then(shutdown)
    const control = dir + '/launch.sock'
    stop = await serve({ session, control, open: openBrowser(dir), onStop: shutdown, onUse })
    await request(control, id)
    ready = true
    process.send('connected')
  } catch { shutdown() }
})
