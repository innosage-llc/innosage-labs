// RAT1 is a private, local coordinate system. It carries no CRS, clock time or media.
// [magic:4][padded JSON length:u32le][UTF-8 JSON + spaces][xyz:f32le, rgba:u8]…
const HEADER = 8 * 1024 * 1024
const SAMPLES = 65536
const WINDOWS = 2048
const POINTS = 4000000
const STRIDE = 16
const METRES = 1000000
export const MAX_JOURNEY_BYTES = 36 + 8 + HEADER + POINTS * STRIDE

const routeFields = ['t', 'x', 'y', 'z', 'speed', 'distance', 'heading']
const segmentFields = ['start', 'end']
const poseFields = [...routeFields, 'rx', 'ry', 'rz', 'fx', 'fy', 'fz']
const lensFields = [...segmentFields, 'f', 'cx', 'cy', 'aspect', 'k1', 'k2']
function orientation(p) {
  return (
    fields(p, poseFields) &&
    poseFields.slice(7).every((k) => bounded(p[k], -1, 1)) &&
    Math.abs(Math.hypot(p.rx, p.ry, p.rz) - 1) < 0.001 &&
    Math.abs(Math.hypot(p.fx, p.fy, p.fz) - 1) < 0.001 &&
    Math.abs(p.rx * p.fx + p.ry * p.fy + p.rz * p.fz) < 0.001
  )
}
function optics(s) {
  return (
    fields(s, lensFields) &&
    bounded(s.f, 0.05, 10) &&
    bounded(s.cx, 0, 1) &&
    bounded(s.cy, 0, 1) &&
    bounded(s.aspect, 0.25, 5) &&
    bounded(s.k1, -2, 2) &&
    bounded(s.k2, -2, 2)
  )
}
const bounded = (x, min, max) => Number.isFinite(x) && x >= min && x <= max
const local = (x) => bounded(x, -METRES, METRES)
function check(ok, message) {
  if (!ok) throw new Error(message)
}
function fields(value, keys) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  )
}

function header(bytes) {
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error('The journey header must be UTF-8.')
  }
  check(/^ {0,3}$/.test(text.slice(text.lastIndexOf('}') + 1)), 'Invalid journey padding.')
  // Only two arrays of flat records with numeric values are legal. Bound
  // allocation before parsing. Valid keys contain no structural punctuation.
  let depth = 0,
    arrays = 0,
    objects = 0,
    headerKeys = 0,
    recordKeys = 0,
    keys = 0,
    commas = 0
  const maxKeys = 2 + SAMPLES * poseFields.length + WINDOWS * lensFields.length
  for (let i = 0; i < text.length; i++) {
    switch (text[i]) {
      case '[':
        check(depth === 1, 'Invalid journey array nesting.')
        depth++
        arrays++
        break
      case '{':
        check(depth === 0 || depth === 2, 'Invalid journey record nesting.')
        depth++
        recordKeys = 0
        objects++
        break
      case '}':
      case ']':
        depth--
        break
      case ':':
        if (depth === 1) check(++headerKeys <= 2, 'Too many journey header fields.')
        if (depth === 3) check(++recordKeys <= poseFields.length, 'Too many record fields.')
        keys++
        break
      case ',':
        commas++
        break
    }
  }
  check(
    arrays === 2 && objects <= SAMPLES + WINDOWS + 1 && keys <= maxKeys && commas <= maxKeys,
    'Invalid journey header structure.',
  )
  let data
  try {
    data = JSON.parse(text)
  } catch {
    // Parser exceptions can include excerpts from the selected file.
    throw new Error('Invalid journey JSON.')
  }
  check(fields(data, ['route', 'segments']), 'Expected only a route and measured windows.')
  const { route, segments } = data
  check(
    Array.isArray(route) && route.length >= 2 && route.length <= SAMPLES,
    'Expected 2–65,536 trajectory samples.',
  )
  check(Array.isArray(segments) && segments.length <= WINDOWS, 'Invalid measured windows.')
  let expectedKeys = 2
  let time = -1,
    distance = 0
  for (const p of route) {
    const projected = Object.hasOwn(p ?? {}, 'rx')
    expectedKeys += projected ? poseFields.length : routeFields.length
    check(
      (projected ? orientation(p) : fields(p, routeFields)) &&
        bounded(p.t, 0, 86400) &&
        p.t > time &&
        local(p.x) &&
        local(p.y) &&
        local(p.z) &&
        bounded(p.speed, 0, 500) &&
        bounded(p.distance, distance, METRES) &&
        bounded(p.heading, -360000, 360000),
      'Invalid trajectory sample. Check local coordinates, units and time order.',
    )
    time = p.t
    distance = p.distance
  }
  let previous = route[0].t,
    index = 0
  for (const segment of segments) {
    const calibrated = Object.hasOwn(segment ?? {}, 'f')
    expectedKeys += calibrated ? lensFields.length : segmentFields.length
    check(
      (calibrated ? optics(segment) : fields(segment, segmentFields)) &&
        bounded(segment.start, previous, time) &&
        bounded(segment.end, segment.start, time) &&
        segment.start < segment.end,
      'Measured windows must be ordered, non-overlapping and inside the route.',
    )
    if (calibrated) {
      while (index < route.length && route[index].t < segment.start) index++
      check(route[index]?.t === segment.start, 'Missing first camera pose.')
      while (index < route.length && route[index].t < segment.end) {
        const a = route[index++],
          b = route[index]
        check(
          a.rx != null &&
            b?.rx != null &&
            a.rx * b.rx + a.ry * b.ry + a.rz * b.rz > 0.8 &&
            a.fx * b.fx + a.fy * b.fy + a.fz * b.fz > 0.8,
          'Missing or discontinuous camera pose.',
        )
      }
      check(route[index]?.t === segment.end, 'Missing final camera pose.')
    }
    previous = segment.end
  }
  // JSON.parse accepts repeated field names, so count the keys in the original bytes too.
  check(keys === expectedKeys, 'Missing or repeated journey fields.')
  return data
}

/**
 * Decode a .roadatlas ArrayBuffer without copying the vertex array. Keep the
 * input immutable while in use. RAT2 wraps RAT1 with relative units, zero speed
 * and a local clip digest. For RAT1, times are seconds and XYZ and distance are metres
 * (Z up), speed is km/h and heading is degrees from +Y toward −X.
 */
export function decodeJourney(buffer) {
  check(
    buffer instanceof ArrayBuffer && buffer.byteLength >= 8 && buffer.byteLength <= MAX_JOURNEY_BYTES,
    'Invalid journey file size.',
  )
  const view = new DataView(buffer)
  if (view.getUint32(0) === 0x52415432) {
    check(
      buffer.byteLength >= 44 && view.getUint32(36) === 0x52415431,
      'Missing RAT1 payload in relative model.',
    )
    const model = decodeJourney(buffer.slice(36))
    check(
      model.points.length > 0 &&
        model.segments.length === 1 &&
        model.segments[0].f &&
        model.route.every((p) => p.speed === 0) &&
        model.route[0].t === 0 &&
        model.route.at(-1).t === 10,
      'Invalid relative camera model.',
    )
    return { ...model, relative: true, clipDigest: new Uint8Array(buffer, 4, 32) }
  }
  check(view.getUint32(0) === 0x52415431, 'Choose a RAT1 .roadatlas file.')
  const size = view.getUint32(4, true)
  const offset = 8 + size,
    bytes = view.byteLength - offset
  check(size > 0 && size <= HEADER && size % 4 === 0 && bytes >= 0, 'Invalid journey header size.')
  check(bytes % STRIDE === 0 && bytes / STRIDE <= POINTS, 'Invalid point array size.')
  const { route, segments } = header(new Uint8Array(buffer, 8, size))
  // Read only the three positions. All bit patterns in the fourth word are valid RGBA.
  for (let i = offset; i < view.byteLength; i += STRIDE) {
    check(
      local(view.getFloat32(i, true)) &&
        local(view.getFloat32(i + 4, true)) &&
        local(view.getFloat32(i + 8, true)),
      'Invalid local point coordinates.',
    )
  }
  return { route, points: new Uint8Array(buffer, offset, bytes), segments }
}

export async function matchesModel(model, files) {
  if (!model.relative) return true
  if (files.length !== 1 || files[0].size > 64 * 1024 * 1024 || !globalThis.crypto?.subtle) return false
  const bytes = await files[0].arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return digest.every((b, i) => model.clipDigest[i] === b)
}
