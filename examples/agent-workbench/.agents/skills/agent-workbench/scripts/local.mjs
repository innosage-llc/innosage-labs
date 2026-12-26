import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { promisify } from 'node:util'

// Only a private local redirect file carries the single-use code.
export function openBrowser(dir) {
  return async url => {
    const path = dir + '/open.html'
    writeFileSync(path, '<meta http-equiv="refresh" content="0;url=' + url + '">', { mode: 0o600 })
    await promisify(execFile)(process.platform === 'darwin' ? 'open' : 'xdg-open', [path], { timeout: 12000 })
  }
}

export function request(control, id, stop = false) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(control, () => socket.write((stop ? 'stop ' : '') + id + '\n'))
    socket.setTimeout(20000, () => socket.destroy())
    let result = ''
    socket.on('data', chunk => { result += chunk })
    socket.on('error', reject)
    socket.on('close', () => {
      if (result === (stop ? 'stopped' : 'connected')) resolve(result)
      else reject(new Error('Workbench unavailable'))
    })
  })
}
