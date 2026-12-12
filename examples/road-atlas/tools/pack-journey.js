// CLI for precomputed, local, metric reconstructions. No access to a pilot or network.
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { decodeJourney } from '../public/journey-data.js'

export function packJourney(metadata, points = Buffer.alloc(0)) {
  const header = Buffer.from(typeof metadata === 'string' ? metadata : JSON.stringify(metadata), 'utf8')
  const size = Math.ceil(header.length / 4) * 4
  if (size > 8 * 1024 * 1024 || points.length > 64000000) throw new Error('Route exceeds replay limits.')
  const output = Buffer.alloc(8 + size + points.length, 32)
  output.write('RAT1')
  output.writeUInt32LE(size, 4)
  header.copy(output, 8)
  output.set(points, 8 + size)
  decodeJourney(output.buffer)
  return output
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, target, vertices] = process.argv.slice(2)
  if (!file || !target?.endsWith('.roadatlas') || process.argv.length > 5)
    throw new Error('Usage: node tools/pack-journey.js route.json output.roadatlas [points.bin]')
  if (statSync(file).size > 8 * 1024 * 1024 || (vertices && statSync(vertices).size > 64000000))
    throw new Error('Input too large.')
  // Keep the original JSON for validation, including duplicate keys.
  const header = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file)).trim()
  if (header[0] !== '{') throw new Error('Expected a JSON object.')
  const points = vertices ? readFileSync(vertices) : undefined
  const packed = packJourney(header, points)
  writeFileSync(target, packed, { flag: 'wx' })
}
