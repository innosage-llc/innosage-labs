import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

// Only after an explicit new-chat choice. Launch a fresh terminal process,
// never send keystrokes to a terminal or pass user content as shell commands.
export async function dedicated() {
  const dir = mkdtempSync('/tmp/agent-workbench-new-')
  const args = [process.execPath, fileURLToPath(new URL('./start.mjs', import.meta.url)), dir]
  try {
    const { HOME, CODEX_HOME, PATH } = process.env
    writeFileSync(dir + '/request', JSON.stringify({ cwd: process.cwd(), HOME, CODEX_HOME, PATH }))
    let terminal
    if (process.platform === 'darwin') {
      // LaunchServices expects an executable file. Quote even the installation paths.
      const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
      const path = dir + '/Agent Workbench.command'
      writeFileSync(path, '#!/bin/sh\nexec ' + args.map(quote).join(' ') + '\n', { mode: 0o700 })
      terminal = spawn('open', ['-a', 'Terminal', path], { detached: true, stdio: 'ignore' })
    } else {
      terminal = spawn('x-terminal-emulator', ['-e', ...args], { detached: true, stdio: 'ignore' })
    }
    await once(terminal, 'spawn')
    terminal.unref()
    for (let n = 0; n < 450; n++) {
      if (existsSync(dir + '/result')) {
        if (readFileSync(dir + '/result', 'utf8') === 'connected') return
        break
      }
      if (terminal.exitCode) break
      await wait(100)
    }
    throw new Error('Terminal unavailable')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
