const actions = new Set([
  'state',
  'join',
  'login',
  'logout',
  'logoutAll',
  'rotateKey',
  'invite',
  'drive',
  'members',
  'revoke',
  'reinstate',
  'save',
  'history',
  'review',
  'withdraw',
  'deleteDrive',
  'offerScene',
  'readScene',
  'reviewScene',
  'removeScene',
])
const limit = 8192
export const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src blob:; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
}

export function fail(status, error) {
  return Response.json({ error }, { status, headers })
}

// Tight upper bound even if the peer does not provide a Content-Length.
async function payload(request) {
  if (!request.body || Number(request.headers.get('Content-Length')) > limit) return null
  const stream = request.body.getReader()
  const bytes = new Uint8Array(limit)
  let length = 0
  while (true) {
    const { value, done } = await stream.read()
    if (done) break
    if (length + value.length > limit) {
      void stream.cancel()
      return null
    }
    bytes.set(value, length)
    length += value.length
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)))
}

// Best-effort fixed windows in one service instance. Keep no persistent IP logs.
export function throttle() {
  const counters = new Map()
  let period
  return (action, address) => {
    const now = Math.floor(Date.now() / 60000)
    if (now !== period) {
      counters.clear()
      period = now
    }
    const type = ['login', 'join', 'rotateKey'].includes(action)
      ? 'auth'
      : action === 'state'
        ? 'read'
        : action === 'invite'
          ? 'invite'
          : 'write'
    const key = type + ':' + address
    if (counters.size >= 5000 && !counters.has(key)) return false
    const count = (counters.get(key) || 0) + 1
    counters.set(key, count)
    return count <= { auth: 20, read: 240, invite: 15, write: 80 }[type]
  }
}

export async function serveApi(request, run, allow, address) {
  const url = new URL(request.url)
  const action = url.pathname.slice(5)
  if (!actions.has(action) || url.search) return fail(404, 'Unknown action.')
  if (request.method !== (action === 'state' ? 'GET' : 'POST')) return fail(405, 'Wrong method.')
  if (!allow(action, address)) return fail(429, 'Too many requests. Try again in a minute.')
  const origin = request.headers.get('Origin')
  if (
    (origin && origin !== url.origin) ||
    (request.method === 'POST' && !origin) ||
    request.headers.get('Sec-Fetch-Site') === 'cross-site'
  )
    return fail(403, 'Use this atlas in its original tab.')
  let body = {}
  if (request.method === 'POST') {
    if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')
      return fail(415, 'Send JSON.')
    try {
      body = await payload(request)
    } catch {
      return fail(400, 'Malformed JSON.')
    }
    if (body === null || Array.isArray(body) || typeof body !== 'object')
      return fail(400, 'Expected a small JSON object.')
  }
  const secure = url.protocol === 'https:'
  const name = secure ? '__Host-atlas' : 'local-atlas'
  const token = (request.headers.get('Cookie') || '')
    .split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(name + '='))
    ?.slice(name.length + 1)
  try {
    const { data, session } = run(action, body, token, request.headers.get('X-Atlas-Actor'))
    const response = Response.json(data, { headers })
    if (session !== undefined) {
      const value =
        name +
        '=' +
        (session || '') +
        '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
        (session ? 604800 : 0) +
        (secure ? '; Secure' : '')
      response.headers.set('Set-Cookie', value)
    }
    return response
  } catch (error) {
    if (error.status >= 400 && error.status < 500) return fail(error.status, error.message)
    return fail(500, 'The atlas could not complete this operation.')
  }
}

// Changing accounts in another tab also changes this tab's cookie. Compare
// the displayed account with the current session inside the SQLite transaction.
export function dispatch(atlas, action, body, token, expectedActor) {
  if (expectedActor !== null && expectedActor !== atlas.member(token)?.id) {
    throw Object.assign(new Error('Your session changed. Refresh to verify your account.'), { status: 409 })
  }
  return atlas.handle(action, body, token)
}
