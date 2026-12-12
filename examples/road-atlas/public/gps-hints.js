// Local MP4 / MOV preflight, not a GPS decoder. A location key may describe
// just one point and a GPMF track may contain only motion sensors.
const text = new TextDecoder('latin1')
const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'udta'])
const metadata = new Set(['meta', 'ilst', 'keys', 'hdlr', 'stsd', 'uuid', 'udat', 'XMP_', 'free'])
const nmea = /\$(?:G[PNLAB]|BD)(?:RMC|GGA|GLL|GNS),/i
const tag = /^(?:©xyz|loci|gpmd|gpmf|gps[ 059\0]|nmea|gdat)$/i

function marked(bytes) {
  const s = text.decode(bytes)
  // QuickTime keys, ISO 6709 decimal coordinates, XMP and NMEA sentences.
  if (
    /©xyz|location\.ISO6709|GPSLatitude|GPSLongitude|[+-]\d{2}\.\d+[+-]\d{3}\.\d+(?:[+-]\d+(?:\.\d+)?)?\//i.test(
      s,
    )
  )
    return true
  if (nmea.test(s) || /(?:^|[^\w ])(?:GPMF|gpmd|GPS[59])(?:$|[^\w ])/i.test(s)) return true
  // Recognize nested box types, not casual mentions of GPS in a title.
  const view = new DataView(bytes)
  for (const match of s.matchAll(/gps[ 059\0]|loci|nmea|gdat|gpmd|gpmf/gi)) {
    if (match.index < 4) continue
    const size = view.getUint32(match.index - 4)
    if (size === 0 || size === 1 || (size >= 8 && size <= s.length - match.index + 4)) return true
  }
  return false
}

/** A hint only. Unsupported, unreadable or unrecognized files return false. */
export async function gpsHint(file) {
  if (!Number.isSafeInteger(file?.size) || file.size < 8) return false
  let boxes = 128,
    budget = 512 * 1024
  async function read(start, length) {
    if (length > budget) throw new Error()
    budget -= length
    const bytes = await file.slice(start, start + length).arrayBuffer()
    if (bytes.byteLength !== length) throw new Error()
    return bytes
  }
  async function scan(start, end, depth) {
    for (let pos = start; pos <= end - 8 && boxes > 0;) {
      boxes--
      const header = await read(pos, 8)
      const type = text.decode(header.slice(4))
      let size = new DataView(header).getUint32(0)
      let data = pos + 8
      if (size === 1) {
        if (data > end - 8) return false
        size = Number(new DataView(await read(data, 8)).getBigUint64(0))
        data += 8
      } else if (size === 0) size = end - pos
      if (size < data - pos || size > end - pos) {
        // Some recorders append plain NMEA after the last top-level box.
        if (depth || pos === 0) return false
        const tail = await read(Math.max(pos, end - 4096), Math.min(4096, end - pos))
        return nmea.test(text.decode(tail))
      }
      pos += size
      if (tag.test(type)) return true
      // Skip mdat entirely, including multi-gigabyte video before moov.
      if (!containers.has(type) && !metadata.has(type)) continue
      const length = pos - data
      // Follow large movie containers so sample tables cannot hide a later track.
      if (containers.has(type) && length > 128 * 1024 && depth < 6) {
        if (await scan(data, pos, depth + 1)) return true
      } else {
        const window = type === 'free' ? 4096 : 64 * 1024
        if (length <= 2 * window) {
          if (marked(await read(data, length))) return true
        } else if (marked(await read(data, window)) || marked(await read(pos - window, window))) return true
      }
    }
    return false
  }
  try {
    return await scan(0, file.size, 0)
  } catch {
    return false
  }
}
