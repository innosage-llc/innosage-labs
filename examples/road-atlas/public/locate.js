/** Offline WGS84 fixes. No network, storage, DOM, Node imports or clock assumptions. */
export const MAX_GAP_S = 10
const MAX_MPS = 80,
  MAX_POINTS = 50000,
  EARTH_M = 6371008.8
const deg = Math.PI / 180
function check(ok, message) {
  if (!ok) throw new Error(message)
}
function number(x, name) {
  const ok =
    typeof x === 'number' ||
    (typeof x === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(x.trim()))
  check(ok && Number.isFinite(Number(x)), 'Expected a finite number for ' + name)
  return Number(x)
}
function utc(s, name) {
  const m =
    typeof s === 'string' &&
    /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?(Z|([+-])(\d\d):(\d\d))$/.exec(s.trim())
  const error = 'Use a valid ISO timestamp with Z or a numeric UTC offset for ' + name
  check(m, error)
  const [, y, mo, d, h, min, sec, frac, zone, sign, zh, zm] = m
  const epoch = Date.UTC(+y, +mo - 1, +d, +h, +min, +sec)
  const date = new Date(epoch)
  check(
    +y >= 1000 &&
      date.getUTCFullYear() === +y &&
      date.getUTCMonth() === +mo - 1 &&
      date.getUTCDate() === +d &&
      +h < 24 &&
      +min < 60 &&
      +sec < 60,
    error,
  )
  const offset = zone === 'Z' ? 0 : (+zh * 60 + +zm) * (sign === '-' ? -1 : 1)
  check(zone === 'Z' || (+zm < 60 && Math.abs(offset) <= 840 && zone !== '-00:00'), error)
  return epoch / 1000 + Number('0.' + (frac || '0')) - 60 * offset
}
function csv(text) {
  // Quoted fields can contain commas, doubled quotes and embedded newlines.
  const rows = []
  let row = [],
    field = '',
    quoted = false,
    closed = false,
    headers
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n'
    if (quoted) {
      if (c !== '"') field += c
      else if (text[i + 1] === '"') {
        field += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
    } else if (c === ',' || c === '\n' || c === '\r') {
      row.push(field.trim())
      field = ''
      closed = false
      check(row.length <= 64, 'Too many CSV columns')
      if (c === ',') continue
      if (row.length !== 1 || row[0] !== '') {
        if (!headers) {
          headers = row.map((column) => column.toLowerCase())
          check(
            headers.every(Boolean) && new Set(headers).size === headers.length,
            'Missing or repeated CSV headers',
          )
        } else {
          check(row.length === headers.length, 'Inconsistent columns in CSV record ' + (rows.length + 2))
          rows.push(Object.fromEntries(headers.map((h, j) => [h, row[j]])))
          check(rows.length <= MAX_POINTS, 'Too many GPS samples')
        }
      }
      row = []
    } else if (c === '"' && !field && !closed) quoted = true
    else {
      check(!closed && c !== '"', 'Invalid CSV quoting')
      field += c
    }
  }
  check(!quoted, 'Unclosed CSV quote')
  return rows
}
function gpx(text) {
  // Strict track subset. Tokenize locally, never resolve DTDs, entities or URLs.
  check(!/<!\s*(?:DOCTYPE|ENTITY)/i.test(text), 'GPX document types and entities are disabled')
  const input = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^<\?xml\s[^?]*\?>/, '')
    .trim()
  const tokens = /<[^<>]*>|[^<]+/gy,
    stack = [],
    rows = []
  let root = false,
    segment = 0,
    point,
    cursor = 0,
    token
  while ((token = tokens.exec(input))) {
    const s = token[0]
    cursor = tokens.lastIndex
    const parent = stack.at(-1)
    if (s[0] !== '<') {
      if (parent) parent.value += s
      else check(!s.trim(), 'Unexpected text outside GPX')
      continue
    }
    const close = /^<\/([\w:.-]+)\s*>$/.exec(s)
    if (close) {
      check(parent && parent.tag === close[1], 'Mismatched GPX tags')
      stack.pop()
      if (
        ['name', 'desc', 'src', 'source', 'simulated', 'synthetic', 'fictional', 'mock', 'type'].includes(
          parent.name.toLowerCase(),
        )
      ) {
        check(!simulated(parent.value), 'Simulated tracks cannot place an observation.')
      }
      if (parent.trackpoint) {
        check(point?.time, 'Each GPX fix needs a time')
        rows.push(point)
        point = null
        check(rows.length <= MAX_POINTS, 'Too many GPS samples')
      } else if (stack.at(-1)?.trackpoint && (parent.name === 'time' || parent.name === 'ele')) {
        const key = parent.name === 'time' ? 'time' : 'altitudeM'
        check(!Object.hasOwn(point, key), 'Repeated GPX field ' + parent.name)
        point[key] = parent.value.trim()
      }
      continue
    }
    const open = /^<([A-Za-z_][\w:.-]*)([\s\S]*)>$/.exec(s)
    check(open && stack.length < 64, 'Invalid GPX markup')
    const tag = open[1],
      name = tag.split(':').pop()
    const empty = open[2].endsWith('/')
    const rest = (empty ? open[2].slice(0, -1) : open[2]).trimEnd()
    const attrs = Object.create(null)
    const attr = /\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy
    for (let i = 0; i < rest.length;) {
      attr.lastIndex = i
      const a = attr.exec(rest)
      check(a && !Object.hasOwn(attrs, a[1]), 'Invalid or repeated GPX attribute')
      attrs[a[1]] = a[2] ?? a[3]
      i = attr.lastIndex
    }
    check(!tagged(attrs), 'Simulated tracks cannot place an observation.')
    if (!parent) {
      check(!root && name === 'gpx' && !empty, 'Expected one GPX root element')
      root = true
    }
    const path = stack.map((v) => v.name).join('/')
    if (name === 'trkseg' && path === 'gpx/trk') segment++
    const trackpoint = name === 'trkpt' && path === 'gpx/trk/trkseg'
    if (trackpoint) {
      check(!empty && !point, 'Empty GPX track point')
      point = { lat: attrs.lat, lon: attrs.lon, segment }
    }
    if (!empty) stack.push({ tag, name, trackpoint, value: '' })
  }
  check(root && cursor === input.length && !stack.length && !point, 'Incomplete GPX XML')
  return rows
}
function simulated(value) {
  return (
    value === true ||
    value === 1 ||
    (typeof value === 'string' &&
      /^(?:true|1|yes)$|(?:^|[^a-z])(?:simulated|simulation|simulator|synthetic|fictional|mock|demo|fake|test)(?:[^a-z]|$)/i.test(
        value.trim(),
      ))
  )
}
function tagged(row) {
  return [
    'simulated',
    'fictional',
    'synthetic',
    'mock',
    'source',
    'type',
    'mode',
    'provider',
    'creator',
  ].some((k) => simulated(row?.[k]))
}
function validate(point, previous) {
  check(Number.isFinite(point?.t) && Math.abs(point.t) < 1e12, 'Invalid video time')
  check(Number.isFinite(point.lat) && Math.abs(point.lat) <= 90, 'Latitude must be between −90 and 90')
  check(Number.isFinite(point.lon) && Math.abs(point.lon) <= 180, 'Longitude must be between −180 and 180')
  check(!previous || point.t > previous.t, 'GPS times must increase strictly without duplicates')
}
/** t is video-relative seconds. Positive offsetS moves every fix later on the video timeline. */
export function parseTrack(text, { offsetS = 0, videoStartUtc = null } = {}) {
  check(typeof text === 'string' && text.length <= 8 * 1024 * 1024, 'Expected track text up to 8 MiB')
  const input = text.trim()
  check(input, 'Track file is empty')
  const offset = number(offsetS, 'offsetS')
  const start = videoStartUtc == null ? null : utc(videoStartUtc, 'videoStartUtc')
  let rows,
    demo = false
  if (/^[{\[]/.test(input)) {
    let payload
    try {
      payload = JSON.parse(input)
    } catch {
      throw new Error('Malformed GPS JSON')
    }
    rows = Array.isArray(payload) ? payload : payload.points
    demo = tagged(payload) || tagged(payload.metadata)
  } else if (input[0] === '<') rows = gpx(input)
  else rows = csv(input)
  check(Array.isArray(rows) && rows.length >= 2 && rows.length <= MAX_POINTS, 'Expected 2 to 50000 GPS fixes')
  const result = []
  for (const row of rows) {
    check(row && typeof row === 'object' && !Array.isArray(row), 'Expected a GPS point object')
    const relative = row.t ?? row.elapsed_s ?? row.time_s
    const timestamp = row.time ?? row.utc ?? row.timestamp
    let t
    if (relative != null) {
      check(timestamp == null, 'Use either relative time or an ISO timestamp for each fix')
      t = number(relative, 't')
    } else {
      check(timestamp != null, 'Missing time column. Use t, lat and lon')
      check(start != null, 'Provide videoStartUtc to align absolute GPS timestamps')
      t = utc(timestamp, 'GPS fix time') - start
    }
    const p = {
      t: t + offset,
      lat: number(row.lat ?? row.latitude, 'latitude'),
      lon: number(row.lon ?? row.longitude, 'longitude'),
    }
    check(!demo && !tagged(row), 'Simulated tracks cannot place an observation.')
    if (row.segment != null) {
      check(typeof row.segment === 'string' || Number.isFinite(row.segment), 'Invalid segment identifier')
      p.segment = String(row.segment)
    }
    for (const key of ['altitudeM', 'accuracyM', 'speedKmh', 'headingDeg']) {
      const value = row[key] ?? row[key.toLowerCase()]
      if (value == null || value === '') continue
      p[key] = number(value, key)
      check(key === 'altitudeM' || (p[key] >= 0 && (key !== 'headingDeg' || p[key] < 360)), 'Invalid ' + key)
    }
    const previous = result.at(-1)
    validate(p, previous)
    if (previous)
      check(
        distance(previous, p) <= MAX_MPS * (p.t - previous.t),
        'Implausible GPS jump. Check sample times and units.',
      )
    result.push(p)
  }
  return result
}
const delta = (a, b) => ((b - a + 540) % 360) - 180
function distance(a, b) {
  const y = Math.sin(((b.lat - a.lat) * deg) / 2),
    x = Math.sin((delta(a.lon, b.lon) * deg) / 2)
  return (
    2 *
    EARTH_M *
    Math.asin(Math.sqrt(Math.min(1, y * y + Math.cos(a.lat * deg) * Math.cos(b.lat * deg) * x * x)))
  )
}
function interpolate(a, b, t) {
  const u = (t - a.t) / (b.t - a.t),
    lon = a.lon + delta(a.lon, b.lon) * u
  return { lat: a.lat + (b.lat - a.lat) * u, lon: lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon }
}
/** No extrapolation, interpolation between different segments, or bridging gaps over ten seconds. */
export function locate(points, seconds) {
  if (!Number.isFinite(seconds) || !points?.length || seconds < points[0].t || seconds > points.at(-1).t)
    return null
  let lo = 0,
    hi = points.length - 1
  while (lo < hi) {
    const i = (lo + hi) >>> 1
    if (points[i].t < seconds) lo = i + 1
    else hi = i
  }
  const b = points[lo],
    a = points[lo - 1]
  if (b.t === seconds) return { lat: b.lat, lon: b.lon }
  if (!a || a.segment !== b.segment || b.t - a.t > MAX_GAP_S || distance(a, b) > MAX_MPS * (b.t - a.t))
    return null
  return interpolate(a, b, seconds)
}
