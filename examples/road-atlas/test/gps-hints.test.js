import test from 'node:test'
import assert from 'node:assert/strict'
import { gpsHint } from '../public/gps-hints.js'

function box(type, ...parts) {
  const data = Buffer.concat(parts.map((v) => Buffer.from(v, 'latin1')))
  const header = Buffer.alloc(8)
  header.writeUInt32BE(8 + data.length)
  header.write(type, 4, 'latin1')
  return Buffer.concat([header, data])
}
const file = (...boxes) => new File([box('ftyp', 'isom'), ...boxes], 'GPS test.mp4')

test('QuickTime location keys, user data and coordinate tags only yield a boolean', async () => {
  for (const atom of [
    box('udta', box('©xyz', '\0\0\0\0')),
    box('meta', box('keys', 'mdtacom.apple.quicktime.location.ISO6709')),
    box('udta', box('loci', Buffer.alloc(32))),
    box('meta', '+01.2345-002.3456+010.00/'),
    box('XMP_', '<exif:GPSLatitude>1</exif:GPSLatitude>'),
  ])
    assert.equal(await gpsHint(file(box('moov', atom))), true)
})

test('timed telemetry entries, dashcam indexes and NMEA logs are hints even without decoded fixes', async () => {
  for (const atom of [
    box('GPS ', Buffer.alloc(16)),
    box('moov', box('gps ', Buffer.alloc(16))),
    box(
      'moov',
      box('trak', box('mdia', box('minf', box('stbl', box('stsd', Buffer.alloc(8), box('gpmd')))))),
    ),
    box('moov', box('udta', box('GPMF'))),
    box('udat', '$GNRMC,000000.00,V,'),
    Buffer.concat([box('mdat', Buffer.alloc(100)), Buffer.from('$GPRMC,000000.00,V,')]),
    box('free', '$GPGGA,000000,'),
    box('gdat', Buffer.alloc(16)),
  ])
    assert.equal(await gpsHint(file(atom)), true)
})

test('media bytes, names, ordinary titles, malformed files and read errors do not trigger a hint', async () => {
  const partial = box('GPS ', 'truncated').subarray(0, 9)
  for (const input of [
    file(box('mdat', box('GPS '), 'gpmd GPMF location.ISO6709 $GPRMC,')),
    file(box('moov', box('udta', box('©nam', 'A drive without GPS recorded')))),
    file(box('moov', box('udta', box('©nam', 'GPS and GPMF are disabled')))),
    file(box('moov', box('trak', box('stsd', 'avc1')))),
    file(partial),
    new Blob(['not a movie: location.ISO6709']),
    null,
    {
      size: 123,
      slice() {
        throw new Error('unreadable')
      },
    },
  ])
    assert.equal(await gpsHint(input), false)
})

test('bounded box walk skips 64-bit media and large sample tables to find a later track', async () => {
  const mdat = Buffer.alloc(16)
  mdat.writeUInt32BE(1)
  mdat.write('mdat', 4)
  const length = 2 ** 32 + 100
  mdat.writeBigUInt64BE(BigInt(length), 8)
  const movie = box(
    'moov',
    box('trak', box('mdia', box('minf', box('stbl', box('stco', Buffer.alloc(1024 * 1024)))))),
    box('trak', box('stsd', box('gpmd'))),
  )
  let bytes = 0,
    mediaReads = 0
  const large = {
    size: length + movie.length,
    slice(start, end) {
      bytes += end - start
      if (start < length && end > 16) mediaReads++
      return new Blob([
        start < length ? mdat.subarray(start, end) : movie.subarray(start - length, end - length),
      ])
    },
  }
  assert.equal(await gpsHint(large), true)
  assert.equal(mediaReads, 0)
  assert.ok(bytes < 1024)
})

test('metadata reads stay bounded on oversized or repetitive files', async () => {
  const tail = Buffer.alloc(1024 * 1024)
  tail.write('$GNGGA,', tail.length - 12)
  assert.equal(await gpsHint(file(box('free', tail))), true)
  const repeated = file(...Array.from({ length: 500 }, () => box('free', Buffer.alloc(8192))))
  let bytes = 0
  const bounded = {
    size: repeated.size,
    slice(start, end) {
      bytes += end - start
      return repeated.slice(start, end)
    },
  }
  assert.equal(await gpsHint(bounded), false)
  assert.ok(bytes <= 512 * 1024)
})
