import { DurableObject } from 'cloudflare:workers'
import { Atlas } from './atlas.js'
import { dispatch, serveApi, fail, headers, throttle } from './http.js'
import files from './assets.js'

export class Pilot extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.allow = throttle()
    const exec = (query, ...args) => [...ctx.storage.sql.exec(query, ...args)]
    this.atlas = new Atlas(exec, { hash: env.FIRST_REVIEWER_HASH })
  }

  fetch(request) {
    const run = (...args) => this.ctx.storage.transactionSync(() => dispatch(this.atlas, ...args))
    return serveApi(request, run, this.allow, request.headers.get('CF-Connecting-IP') || 'unknown')
  }
}

export default {
  fetch(request, env) {
    const url = new URL(request.url)
    if (url.protocol !== 'https:') return fail(403, 'Use HTTPS.')
    if (url.pathname.startsWith('/api/')) return env.PILOT.getByName('shared-v1').fetch(request)
    if (!Object.hasOwn(files, url.pathname) || !['GET', 'HEAD'].includes(request.method))
      return fail(404, 'Page unavailable.')
    const [type, content] = files[url.pathname]
    return new Response(request.method === 'HEAD' ? null : content, {
      headers: { ...headers, 'Content-Type': type },
    })
  },
}
