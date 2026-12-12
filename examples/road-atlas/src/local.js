import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Readable } from 'node:stream'
import { Atlas } from './atlas.js'
import { dispatch, serveApi, fail, headers, throttle } from './http.js'
import { assets } from './files.js'

export function start({ directory = resolve('.local'), port = 8788 } = {}) {
  mkdirSync(directory, { mode: 0o700, recursive: true })
  const setup = resolve(directory, 'first-reviewer.txt')
  if (!existsSync(setup))
    writeFileSync(setup, randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' })
  const db = new DatabaseSync(resolve(directory, 'atlas.sqlite'))
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000')
  const atlas = new Atlas((q, ...args) => db.prepare(q).all(...args), readFileSync(setup, 'utf8').trim())
  const run = (...args) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = dispatch(atlas, ...args)
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const allow = throttle()
  const server = createServer(async (req, res) => {
    let response
    try {
      const host = req.headers.host
      const suffix = ':' + server.address().port
      if (!['127.0.0.1' + suffix, 'localhost' + suffix].includes(host) || !req.url.startsWith('/')) {
        response = fail(403, 'Use the loopback address.')
      } else if (req.url.startsWith('/api/')) {
        const init = { headers: req.headers, method: req.method }
        if (req.method === 'POST') Object.assign(init, { body: Readable.toWeb(req), duplex: 'half' })
        response = await serveApi(new Request('http://' + host + req.url, init), run, allow, 'loopback')
      } else {
        const path = req.url.split('?')[0]
        const file = assets.get(path)
        if (!file || !['GET', 'HEAD'].includes(req.method)) response = fail(404, 'Page unavailable.')
        else
          response = new Response(readFileSync(file.url), {
            headers: { ...headers, 'Content-Type': file.type },
          })
      }
    } catch {
      response = fail(500, 'Local request failed.')
    }
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(Buffer.from(await response.arrayBuffer()))
  })
  server.on('close', () => db.close())
  server.listen(port, '127.0.0.1')
  return server
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = start({ port: Number(process.env.PORT || 8788) })
  server.once('listening', () => {
    console.log('Road Atlas at http://127.0.0.1:' + server.address().port)
    console.log('First reviewer invitation is in .local/first-reviewer.txt. Keep it private.')
  })
}
