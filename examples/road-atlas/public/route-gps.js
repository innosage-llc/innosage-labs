// Input points are video-relative fixes validated by parseTrack. The projection
// is shared by all tracks. Neither clipping nor playback adds any fixes.
import { locate, MAX_GAP_S } from './locate.js'

function inRange({ points, duration }) {
  if (!Array.isArray(points) || !Number.isFinite(duration) || duration <= 0)
    throw new Error('Choose a video and a valid GPS track.')
  const fixes = points.filter((p) => p.t >= 0 && p.t <= duration)
  if (!fixes.length) throw new Error('No recorded GPS fixes during this video. Check start time and offset.')
  return fixes
}

function projection(routes) {
  // Put the cut through the widest empty longitude interval. A trip crossing
  // ±180° then stays together, even when the other route is far away.
  const longitudes = []
  let south = 90,
    north = -90
  for (const fixes of routes) {
    for (const p of fixes) {
      longitudes.push(p.lon)
      south = Math.min(south, p.lat)
      north = Math.max(north, p.lat)
    }
  }
  longitudes.sort((a, b) => a - b)
  let west = longitudes[0],
    gap = west + 360 - longitudes.at(-1)
  for (let i = 1; i < longitudes.length; i++) {
    const delta = longitudes[i] - longitudes[i - 1]
    if (delta > gap) {
      gap = delta
      west = longitudes[i]
    }
  }
  const east = (lon) => (lon < west ? lon + 360 : lon) - west
  const latitude = (north + south) / 2
  const scale = Math.abs(latitude) === 90 ? 0 : Math.cos((latitude * Math.PI) / 180)
  let width = 0
  for (const lon of longitudes) width = Math.max(width, east(lon) * scale)
  const height = north - south
  const span = Math.max(width, height) || 1
  const axis = (value, size) => 0.5 + ((value - size / 2) / span) * 0.84
  return {
    east,
    project({ t, lat, lon }) {
      const x = axis(east(lon) * scale, width)
      const y = axis(north - lat, height)
      return { x, y, t, lat, lon }
    },
  }
}

function path(fixes, { project, east }) {
  const segments = []
  for (const [i, p] of fixes.entries()) {
    const prior = fixes[i - 1]
    // Only use locate as a continuity check. Keep the two recorded endpoints.
    if (
      !prior ||
      prior.segment !== p.segment ||
      p.t - prior.t > MAX_GAP_S ||
      Math.abs(east(p.lon) - east(prior.lon)) > 180 ||
      !locate([prior, p], (prior.t + p.t) / 2)
    )
      segments.push([])
    segments.at(-1).push(project(p))
  }
  // Return the last measured fix, including its original timestamp, only
  // within a segment. Singletons are visible at their precise time alone.
  function at(t) {
    if (!Number.isFinite(t)) return null
    const segment = preceding(segments, t, (s) => s[0].t)
    if (!segment || t > segment.at(-1).t) return null
    return preceding(segment, t, (p) => p.t)
  }
  return { segments, at }
}

function preceding(values, t, time) {
  let lo = 0,
    hi = values.length
  while (lo < hi) {
    const i = (lo + hi) >>> 1
    if (time(values[i]) <= t) lo = i + 1
    else hi = i
  }
  return values[lo - 1]
}

/** North-up square, normalized screen coordinates. Supply GPS-backed tracks only. */
export function gpsLayout(tracks) {
  if (!tracks?.length) throw new Error('Choose a GPS track.')
  const routes = tracks.map(inRange)
  const view = projection(routes)
  return routes.map((fixes) => path(fixes, view))
}
