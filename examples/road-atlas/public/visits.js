const data = [
  [
    'Sora Crossing',
    'Tokyo, Japan',
    35.67,
    139.71,
    'crosswalk',
    [
      ['2025-04-18', 'fern', 'visible', 'dry', 'day', 'N'],
      ['2025-07-03', 'atlasfox', 'obscured', 'rain', 'night', 'S'],
      ['2025-10-22', 'koji', 'visible', 'dry', 'dusk', 'N'],
    ],
  ],
  [
    'Paper Bridge',
    'Taipei, Taiwan',
    25.04,
    121.51,
    'lane',
    [
      ['2025-02-09', 'fern', 'visible', 'dry', 'day', 'E'],
      ['2025-02-09', 'piko', 'obscured', 'fog', 'day', 'W'],
    ],
  ],
  [
    'Amber Quay',
    'Singapore',
    1.29,
    103.85,
    'sign',
    [['2025-06-10', 'raven', 'uncertain', 'rain', 'night', 'E']],
  ],
  [
    'Banksia Walk',
    'Sydney, Australia',
    -33.87,
    151.21,
    'surface',
    [
      ['2025-06-03', 'mare', 'visible', 'dry', 'day', 'S'],
      ['2025-07-01', 'swallow', 'visible', 'rain', 'dusk', 'E'],
    ],
  ],
  [
    'Jacaranda Way',
    'Nairobi, Kenya',
    -1.29,
    36.82,
    'crosswalk',
    [
      ['2025-02-13', 'raven', 'visible', 'dry', 'day', 'S'],
      ['2025-04-06', 'iris', 'uncertain', 'rain', 'night', 'S'],
    ],
  ],
  [
    'Lantern Square',
    'Lisbon, Portugal',
    38.72,
    -9.14,
    'lane',
    [
      ['2025-08-14', 'swallow', 'obscured', 'rain', 'night', 'W'],
      ['2025-09-02', 'viva', 'visible', 'dry', 'day', 'E'],
    ],
  ],
  [
    'Saltwind Pier',
    'Rio de Janeiro, Brazil',
    -22.91,
    -43.17,
    'sign',
    [['2025-01-02', 'mare', 'visible', 'dry', 'day', 'W']],
  ],
  [
    'Cedar Bend',
    'Vancouver, Canada',
    49.28,
    -123.12,
    'crosswalk',
    [
      ['2025-02-13', 'iris', 'obscured', 'snow', 'day', 'N'],
      ['2025-09-16', 'viva', 'visible', 'dry', 'dusk', 'N'],
    ],
  ],
]

export const demo = data.flatMap(([title, region, lat, lon, feature, rows], i) =>
  rows.map(([day, alias, condition, weather, light, approach], j) => ({
    id: 'sample-' + i + '-' + j,
    place: { id: 'place-' + i, title, region, lat, lon },
    feature,
    alias,
    day,
    condition,
    weather,
    light,
    approach,
    source: 'manual',
    revision: 1,
    profile: Array.from({ length: 32 }, (_, k) =>
      Math.round(7.5 + 7 * Math.sin(i + 10 * j + k * 0.9) * Math.cos(k * 0.32)),
    ),
  })),
)

export function places(rows) {
  const groups = new Map()
  for (const row of rows) {
    if (!row.place || row.source === 'neighbor') continue
    const id = row.place.id
    if (!groups.has(id)) groups.set(id, { ...row.place, feature: row.feature, visits: [] })
    groups.get(id).visits.push(row)
  }
  return [...groups.values()].map((p) => {
    const visits = p.visits.sort((a, b) => b.day.localeCompare(a.day) || a.id.localeCompare(b.id))
    const people = new Set(visits.map((v) => v.alias)).size
    const days = new Map()
    for (const v of visits) {
      if (!days.has(v.day)) days.set(v.day, new Set())
      if (v.condition !== 'uncertain') days.get(v.day).add(v.condition)
    }
    const conflict = [...days.values()].some((set) => set.size > 1)
    const distinct = new Set(visits.map((v) => v.condition).filter((x) => x !== 'uncertain')).size
    const gap = conflict
      ? 'Check the conflicting reports on another pass.'
      : people === 1
        ? 'A second contributor can check this view.'
        : !visits.some((v) => v.light === 'night')
          ? 'A night view is still missing.'
          : !visits.some((v) => v.weather === 'rain')
            ? 'A rainy visit would add a new perspective.'
            : 'Look again on a different day or approach.'
    return { ...p, count: visits.length, people, conflict, gap, distinct }
  })
}

export const label = {
  crosswalk: 'Crosswalk',
  lane: 'Lane markings',
  surface: 'Road surface',
  sign: 'Road sign',
  visible: 'Visible',
  obscured: 'Obscured',
  uncertain: 'Uncertain',
  unknown: 'Unknown',
  day: 'Daylight',
  night: 'Night',
  dusk: 'Dusk',
  dry: 'Dry',
  rain: 'Rain',
  fog: 'Fog',
  snow: 'Snow',
  N: 'Northbound',
  S: 'Southbound',
  E: 'Eastbound',
  W: 'Westbound',
  manual: 'Manual location',
  gps: 'GPS · rounded',
  revisit: 'Matched by driver',
  unplaced: 'Unplaced',
  neighbor: 'Simulated neighbor',
}

// Generative postcard, never a reconstruction. The profile modulates the skyline.
// Weather, light and road markings are symbolic representations of the selected fields.
export function paint(canvas, v) {
  const ctx = canvas.getContext('2d')
  const w = (canvas.width = 1000),
    h = (canvas.height = 430)
  const night = v.light === 'night',
    sunset = v.light === 'dusk'
  const fog = v.weather === 'fog',
    rain = v.weather === 'rain'
  const [sky, air, sun, far, near, asphalt, edge] = night
    ? ['#141737', '#926899', '#ffe8d3', '#3e4070', '#151937', '#101628', '#95bde0']
    : sunset
      ? ['#4a6792', '#ffab78', '#ffebbe', '#98637b', '#352c49', '#29263f', '#ffc283']
      : ['#248eab', '#f6ecd3', '#fcf7ec', '#729fa3', '#183e52', '#26465b', '#f6e4a1']
  let seed = 241
  const random = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296
  const rect = (x, y, a, b, c) => {
    ctx.fillStyle = c
    ctx.fillRect(x, y, a, b)
  }
  const poly = (c, ...xy) => {
    ctx.beginPath()
    for (let i = 0; i < xy.length; i += 2) ctx.lineTo(xy[i], xy[i + 1])
    ctx.closePath()
    ctx.fillStyle = c
    ctx.fill()
  }
  const grad = (a, b, top, bottom) => {
    const g = ctx.createLinearGradient(0, a, 0, b)
    g.addColorStop(0, top)
    g.addColorStop(1, bottom)
    return g
  }
  rect(0, 0, w, h, grad(0, 260, sky, air))
  for (let i = 0; i < 44; i++)
    rect(random() * w, random() * 200, 40 + random() * 190, 0.5 + random() * 4, '#ffffff10')
  ctx.shadowColor = sun
  ctx.shadowBlur = 65
  ctx.fillStyle = sun
  ctx.beginPath()
  ctx.arc(616, 145, night ? 30 : 61, 0, Math.PI * 2)
  ctx.fill()
  ctx.shadowBlur = 0
  for (let layer = 0; layer < 3; layer++) {
    const c = [far, near, asphalt][layer]
    for (let x = -10; x < 1000;) {
      const width = 15 + random() * 41,
        d = Math.abs(x - 500) / 500
      const height =
        30 +
        Math.pow(d, 1.5) * (45 + layer * 40 + random() * 80) +
        v.profile[Math.max(0, Math.floor(x * 0.032))] * 3
      const y = 300 - height + 12 * layer
      rect(x, y, width, 320 - y, c)
      rect(x + width * 0.25, y - random() * 12, width * 0.4, 14, c)
      rect(x + width * 0.4, y - random() * 45, 1, 46, c)
      rect(x, y, 3, 320 - y, '#ffffff1f')
      for (let j = x + 7; j < x + width - 4; j += 9)
        for (let k = y + 6; k < 295; k += 12)
          if (random() > 0.74) rect(j, k, 5, 4, random() > 0.4 ? edge : '#ffffff60')
      x += width + random() * 6
    }
  }
  for (const side of [-1, 1]) {
    ctx.strokeStyle = near
    let last
    for (let i = 0; i < 5; i++) {
      const d = 0.74 ** i,
        x = 500 + side * 390 * d,
        y = 275 + 60 * d
      rect(x, y - 228 * d, 8 * d, 228 * d, near)
      rect(x - 27 * d, y - 207 * d, 58 * d, 5 * d, near)
      if (last)
        for (const k of [0, 1, 2]) {
          ctx.lineWidth = 1.8 * d
          ctx.beginPath()
          ctx.moveTo(last[0], last[1] + k * 11)
          ctx.quadraticCurveTo((x + last[0]) / 2, last[1] + 92 * d + k * 10, x, y - (207 - k * 9) * d)
          ctx.stroke()
        }
      last = [x, y - 207 * d]
    }
  }
  rect(0, 286, w, 144, grad(286, h, near, asphalt))
  poly(grad(286, h, far, asphalt), 466, 286, 534, 286, 960, h, 40, h)
  for (const s of [-1, 1]) {
    const x = 500 + s * 35
    poly(edge, x, 286, x + s * 2, 286, 500 + s * 489, h, 500 + s * 467, h)
    for (let i = 1; i <= 4; i++) {
      const d = 1.93 ** i
      poly(
        '#fff3cdac',
        500 + s * d * 10,
        286 + d * 6,
        500 + s * d * 11,
        286 + d * 6,
        500 + s * d * 17,
        286 + d * 9,
        500 + s * d * 15,
        286 + d * 9,
      )
    }
  }
  if (v.feature === 'crosswalk')
    for (let i = -5; i < 5; i++)
      poly('#fff1d3c8', 500 + 44 * i, 350, 500 + 44 * i + 28, 350, 500 + 61 * i + 38, 387, 500 + 61 * i, 387)
  if (v.feature === 'sign') {
    rect(760, 128, 9, 200, near)
    rect(691, 105, 145, 80, edge)
    rect(696, 110, 135, 70, '#147873')
    rect(712, 135, 90, 5, sun)
  }
  rect(296, 218, 6, 108, near)
  rect(296, 218, 170, 5, near)
  rect(440, 213, 61, 23, asphalt)
  ctx.fillStyle = '#99ffcf'
  ctx.shadowColor = '#62ffbf'
  ctx.shadowBlur = 15
  ctx.beginPath()
  ctx.arc(451, 224, 6, 0, 7)
  ctx.fill()
  ctx.shadowBlur = 0
  if (fog || rain || v.weather === 'snow') rect(0, 0, w, h, fog ? '#e7eeec96' : '#3e6d8440')
  if (rain || v.weather === 'snow')
    for (let i = 0; i < 600; i++) {
      const x = random() * w,
        y = random() * h
      if (rain) poly('#fff5ef55', x, y, x + 1, y, x - 6, y + 18, x - 7, y + 18)
      else rect(x, y, 4, 4, '#fffa')
    }
  for (let i = 0; i < 20000; i++)
    rect(random() * w, random() * h, 1.5, 1.5, random() > 0.5 ? '#00000013' : '#ffffff15')
}

// Compare capture dates as reported. Upload dates and the number of frames
// are deliberately absent from the metric.
export function metrics(rows) {
  const sites = places(rows)
  const daysByAlias = new Map(),
    delays = []
  for (const v of rows) {
    if (!v.place || v.source === 'neighbor') continue
    if (!daysByAlias.has(v.alias)) daysByAlias.set(v.alias, new Set())
    daysByAlias.get(v.alias).add(v.day)
  }
  for (const p of sites) {
    if (p.feature !== 'crosswalk' || p.people < 2) continue
    const first = p.visits.at(-1)
    const other = p.visits.findLast((v) => v.alias !== first.alias)
    delays.push((Date.parse(other.day) - Date.parse(first.day)) / 86400000)
  }
  delays.sort((a, b) => a - b)
  const middle = Math.floor(delays.length / 2)
  return {
    revisited: delays.length,
    medianDays: delays.length ? (delays[middle] + delays[Math.ceil(delays.length / 2) - 1]) / 2 : null,
    conflicts: sites.filter((p) => p.conflict).length,
    returning: [...daysByAlias.values()].filter((days) => days.size > 1).length,
  }
}

// Read approved fields only. These are prompts to check existing recordings,
// never a claim of geographic coverage, a dispatch request or a safety score.
export function missingViews(place, alias) {
  const { visits, conflict, people } = place
  const requests = []
  if (conflict) requests.push('conflict')
  if (people === 1 && (!alias || visits[0].alias !== alias)) requests.push('second')
  if (!visits.some((v) => v.light === 'night')) requests.push('night')
  if (!visits.some((v) => v.weather === 'rain')) requests.push('rain')
  return requests
}
