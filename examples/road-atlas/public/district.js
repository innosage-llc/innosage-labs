// An illustrated, invented neighborhood. Coordinates are local metres, never
// surveyed positions. A place picks a palette and a repeatable arrangement.
const { sin, cos, PI, hypot, max, min, abs, floor } = Math
const sides = [-1, 1]
const tau = 2 * PI
const midnight = 0x293049,
  metal = 0x464863,
  cream = 0xffecd0,
  gold = 0xffbe58
const ivory = 0xfff6db,
  aqua = 0x69f5e1,
  ember = 0xff4931

// Sparse pen strokes in a 6 by 6 square, top left origin.
const letters = {
  空: '30 31/02 01 61 62/21 12 03/41 42 53 63/14 54/34 36/06 66',
  東: '01 61/12 52 54 14 12/13 53/30 36/34 16 06/34 56 66',
  京: '30 31/01 61/12 52 53 13 12/33 36 26/24 05/44 65',
  茶: '01 61/20 22/40 42/04 22 32 42 64/14 54/33 36/25 16/45 56',
  山: '30 35/02 05 65 62/05 06/65 66',
  川: '10 14 06/31 35/50 56',
  日: '10 50 56 16 10/13 53',
  月: '06 15 10 50 56 46/12 52/14 54',
  本: '02 62/30 36/32 14 05/32 54 65/25 45',
  光: '30 33/11 22/51 42/03 63/23 25 06/43 45 56 66 65',
  A: '06 20 40 66/14 54',
  B: '06 00 50 61 62 53 03/53 64 65 56 06',
  C: '61 50 10 01 05 16 56 65',
  E: '60 00 06 66/03 53',
  F: '60 00 06/03 53',
  H: '00 06/60 66/03 63',
  I: '10 50/30 36/16 56',
  K: '00 06/60 13 66/03 13',
  L: '00 06 66',
  M: '06 00 33 60 66',
  N: '06 00 66 60',
  O: '10 50 61 65 56 16 05 01 10',
  P: '06 00 50 61 62 53 03',
  R: '06 00 50 61 62 53 03/33 66',
  S: '60 10 01 02 13 53 64 65 56 06',
  T: '00 60/30 36',
  U: '00 05 16 56 65 60',
  V: '00 26 46 60',
  Y: '00 33 60/33 36',
}

export function buildDistrict(place = {}) {
  let seed = 2166136261
  for (const ch of String(place.id || place.title || 'place-0'))
    seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619)
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  const roll = (a, b) => a + (b - a) * random()
  const pick = (arr) => arr[floor(random() * arr.length)]
  const city = place.title || 'Sora Crossing'
  const tokyo = city === 'Sora Crossing',
    taipei = city === 'Paper Bridge'
  const palms = ['Amber Quay', 'Saltwind Pier'].includes(city)
  const oldTown = city === 'Lantern Square'
  const palette = tokyo
    ? [0xbb766b, 0xd5a77d, 0xe2c9b8, 0x8a91a2, 0x9f969f, 0xe0b09b]
    : oldTown
      ? [0xf6d69d, 0xffedde, 0xfab08d, 0x74aeb9]
      : palms
        ? [0x65a3ab, 0xffddb4, 0xd87968, 0x9bb9b6]
        : [0xacb7c8, 0xb78576, 0x8798ac, 0xd8c6bb, 0xb3c1c9]
  const foliage = tokyo
    ? [0xffdfd5, 0xff9bad, 0xffbdc5, 0xe57a93]
    : city === 'Jacaranda Way'
      ? [0xbe83d8, 0xa56dbf, 0x7457b5, 0xd492ed]
      : [0x5b9f89, 0x4e7f68, 0x84ae79, 0x498476]
  const boards = tokyo
    ? ['空', '東京', '茶', '山川', '月', '光', '日本', '京', '川', '空']
    : taipei
      ? ['茶', '日月', '山', '光', '川']
      : ['CAFE', 'ART', 'BAR', 'OPEN', 'INN', 'SUN', 'HOTEL']
  const accents = [
    [0xcf353e, 0xff6a55, cream],
    [0xee8260, 0xff8c46, ivory],
    [0x325e8c, 0x26c1d2, ivory],
    [0x684272, 0xd96193, 0xffe0c4],
    [0x197777, 0x4de6c0, 0x183347],
    [0xd79250, 0xffd36b, 0x873248],
  ]
  // Each triangle is self-contained. Positions, sRGB, emission and road mask.
  let data = new Float32Array(100000 * 24),
    used = 0
  const halos = []
  function light(x, y, z, c, r) {
    if (halos.length < 7 * 990)
      halos.push(x, y, z, (c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255, r)
  }
  function face(a, b, c, d, color, e = 0, l = 1, road = 0) {
    if (used + 48 > data.length) {
      const more = new Float32Array(data.length * 1.25)
      more.set(data)
      data = more
    }
    const r = (color >> 16) / 255,
      g = ((color >> 8) & 255) / 255,
      blue = (color & 255) / 255
    const shade = (l - 1) * (1 - e)
    const R = r * max(0.22, 1 + shade * 1.16),
      G = g * (1 + shade),
      B = blue * (1 + 0.72 * shade)
    for (let i = 0, n = d ? 6 : 3; i < n; i++) {
      const v = i === 0 || i === 3 ? a : i === 1 ? b : i === 5 ? d : c
      // A cool contact shadow near the ground, amber highlights above roof level.
      const ao = 1 + (1 - e) * (1 - road) * max(-0.18, min(0.11, (v[2] - 2) * 0.045))
      data[used++] = v[0]
      data[used++] = v[1]
      data[used++] = v[2]
      data[used++] = min(1, R * ao)
      data[used++] = min(1, G * ao)
      data[used++] = min(1, B * (0.5 + 0.5 * ao))
      data[used++] = e
      data[used++] = road
    }
  }
  function plane(x, y, z, w, d, c, e = 0, l = 1, road = 0) {
    const a = w / 2,
      b = d / 2
    face([x - a, y - b, z], [x + a, y - b, z], [x + a, y + b, z], [x - a, y + b, z], c, e, l, road)
  }
  function wall(x, y, z, w, h, c, e = 0, side = false, l = 1) {
    const a = side ? 0 : w / 2,
      b = side ? w / 2 : 0
    face([x - a, y - b, z], [x + a, y + b, z], [x + a, y + b, z + h], [x - a, y - b, z + h], c, e, l)
  }
  function box(x, y, z, w, d, h, c, e = 0) {
    wall(x - w / 2, y, z, d, h, c, e, true, 0.7)
    wall(x + w / 2, y, z, d, h, c, e, true, 0.99)
    wall(x, y - d / 2, z, w, h, c, e, false, 0.8)
    wall(x, y + d / 2, z, w, h, c, e, false, 1.06)
    plane(x, y, z + h, w, d, c, e, 1.15)
    if (z > 0.2) plane(x, y, z, w, d, c, e, 0.57)
  }
  function rod(a, b, r, color, e = 0, n = 4, end = r) {
    let dx = b[0] - a[0],
      dy = b[1] - a[1],
      dz = b[2] - a[2]
    const length = hypot(dx, dy, dz)
    if (!length) return
    dx /= length
    dy /= length
    dz /= length
    const h = hypot(dx, dy),
      u = h ? [-dy / h, dx / h, 0] : [1, 0, 0]
    const v = [-u[1] * dz, u[0] * dz, h]
    const at = (p, r, c, s) => [
      p[0] + r * (u[0] * c + v[0] * s),
      p[1] + r * (u[1] * c + v[1] * s),
      p[2] + r * v[2] * s,
    ]
    let p = at(a, r, 1, 0),
      q = at(b, end, 1, 0)
    for (let i = 1; i <= n; i++) {
      const c = cos((tau * i) / n),
        s = sin((tau * i) / n),
        m = at(a, r, c, s),
        t = at(b, end, c, s)
      face(p, m, t, q, color, e, 0.84 + 0.18 * (u[1] * c + v[1] * s) + 0.16 * v[2] * s)
      p = m
      q = t
    }
  }
  function crown(x, y, z, w, d, h, c, e = 0, n = 6) {
    const p = [x, y, z + h],
      b = [x, y, z - h]
    const at = (i) => [
      x + w * cos((tau * i) / n),
      y + d * sin((tau * i) / n),
      z + h * 0.19 * sin((2 * tau * i) / n),
    ]
    for (let i = 0; i < n; i++) {
      const u = at(i),
        v = at(i + 1),
        l = sin((tau * (i + 0.5)) / n)
      face(u, v, p, null, c, e, 1.02 + 0.15 * l)
      face(v, u, b, null, c, e, 0.69 + 0.11 * l)
    }
  }
  function disc(x, y, z, r, c, e, side = false, n = 10) {
    const at = (i) => [
      x + (side ? 0 : r * cos((tau * i) / n)),
      y + (side ? r * cos((tau * i) / n) : 0),
      z + r * sin((tau * i) / n),
    ]
    for (let i = 0; i < n; i++) face([x, y, z], at(i), at(i + 1), null, c, e)
  }
  function lettering(x, y, z, text, size, color, e, side = false, vertical = false) {
    for (let i = 0; i < text.length; i++) {
      const offset = (i - (text.length - 1) / 2) * size * 1.41
      const at = (t) => [
        (size * (+t[0] - 3)) / 6 + (vertical ? 0 : offset),
        z + (size * (3 - t[1])) / 6 - (vertical ? offset : 0),
      ]
      const on = (u, v) => (side ? [x, y + u, v] : [x + u, y, v])
      for (const stroke of letters[text[i]].split('/')) {
        const points = stroke.split(' ').map(at)
        for (let j = 1; j < points.length; j++) {
          const [a, b] = points[j - 1],
            [c, d] = points[j]
          const k = (size * 0.062) / hypot(c - a, d - b),
            m = (d - b) * k,
            n = (a - c) * k
          face(on(a - m, b - n), on(c - m, d - n), on(c + m, d + n), on(a + m, b + n), color, e)
        }
      }
    }
  }

  // Street, cross street and wraparound sidewalks.
  for (let x = -175; x < 180; x += 10)
    for (let y = -195; y < 200; y += 10) plane(x, y, 0, 10, 10, 0x464e63, 0, 1, 1)
  const stripe = 0xfff8ec,
    curb = 0xb4a9ab
  for (const s of sides)
    for (const t of sides) {
      box(s * 78.75, t * 91.25, 0, 142.5, 169, 0.17, 0x99949e)
      box(s * 7.61, t * 75.75, 0, 0.22, 138, 0.21, curb)
      box(s * 63.75, t * 6.86, 0, 112.5, 0.22, 0.21, curb)
      plane(s * 8.74, t * 63, 0.181, 0.27, 112, 0xe7b365)
      plane(s * 51, t * 7.8, 0.182, 84, 0.27, 0xe7b365)
      plane(s * 8.5, t * 8.25, 0.185, 1.3, 1.34, 0xe5ac54)
      for (let y = 7.7; y < 91; y += 1.4) {
        plane(s * 9.3, t * y, 0.19, 3.58, 0.025, 0x625d74)
        plane(s * 7.59, t * y, 0.218, 0.24, 0.033, 0x716d7e)
      }
      for (let y = 12; y < 110; y += 10) {
        plane(7.24 * s, t * y, 0.019, 0.34, 0.72, midnight)
        for (let i = -2; i <= 2; i++) plane(7.24 * s, t * (y + i * 0.13), 0.024, 0.31, 0.038, metal)
      }
      for (let y = 15; y < 132; y += 6) plane(s * 3.4, t * y, 0.021, 0.13, 2.95, stripe, 0.08, 1.13)
      for (let x = 16; x < 110; x += 7) plane(s * x, t * 3.2, 0.021, 3, 0.115, stripe, 0.08, 1.13)
      plane(s * 6.84, t * 73, 0.02, 0.14, 125, stripe, 0.08, 1.13)
      plane(s * 65, t * 6.3, 0.02, 107, 0.115, stripe, 0.08, 1.13)
      plane(s * 1.88, t * 11.45, 0.027, 3.45, 0.44, stripe, 0.08, 1.13)
      plane(s * 11.55, t * 1.8, 0.027, 0.44, 3.3, stripe, 0.08, 1.13)
    }
  for (const s of sides) {
    plane(0, 74 * s, 0.023, 0.18, 127, 0xffb75d)
    plane(76 * s, 0, 0.023, 127, 0.18, 0xffb75d)
    for (let j = -7; j <= 7; j++) plane(j * 0.98, 8.22 * s, 0.032, 0.55, 3.18, stripe, 0.08, 1.13)
    for (let j = -6; j <= 6; j++) plane(9 * s, j, 0.03, 2.95, 0.56, stripe, 0.08, 1.13)
    for (const k of [17.6, 40.5, 78]) {
      const x = -1.74 * s,
        y = -k * s
      plane(x, y - s, 0.025, 0.21, 2.45, stripe, 0.08, 1.13)
      face(
        [x - 0.52, y, 0.025],
        [x, y + 1.52 * s, 0.025],
        [x + 0.52, y, 0.025],
        [x, y + 0.4 * s, 0.025],
        stripe,
        0.08,
        1.13,
      )
    }
  }

  function lantern(x, y, z, size, c) {
    const p = (v) => [x, y, z + size * v]
    rod(p(-1.32), p(1.32), size * 0.53, midnight, 0, 6)
    rod(p(-1.1), p(-0.56), size * 0.57, c, 0.88, 8, size * 0.94)
    rod(p(-0.56), p(0.56), size * 0.94, c, 0.97, 8, size * 0.94)
    rod(p(0.56), p(1.1), size * 0.94, c, 0.88, 8, size * 0.57)
    for (const h of [-0.53, 0.53]) rod(p(h - 0.055), p(h + 0.055), size * 0.95, 0xf3ad72, 0.48, 8)
    light(x, y, z, c, size * 3.9)
  }
  function blade(s, x, y, z, palette, word) {
    const [caseColor, panel, text] = palette
    const w = word.length > 2 ? 1.09 : 1.38,
      h = (word.length + 0.35) * w * 1.04
    const a = s * (x - w / 2 - 0.36)
    for (const edge of [-1, 1]) {
      box(s * (x - 0.48), y, z + h * 0.31 * edge, 0.99, 0.11, 0.115, metal)
      box(a, y, z + h * 0.5 * edge, w + 0.12, 0.39, 0.09, midnight)
    }
    box(a, y, z - h * 0.5, w, 0.31, h, caseColor)
    for (const d of sides) {
      wall(a, y + d * 0.161, z - h * 0.5 + 0.075, w - 0.15, h - 0.15, panel, 0.55)
      lettering(
        a,
        y + d * 0.18,
        z,
        word,
        w * 0.68,
        text,
        text === ivory || text === cream ? 1 : 0.19,
        false,
        true,
      )
      wall(a + d * (w * 0.5 - 0.018), y - 0.175, z - h * 0.5, 0.04, h, cream, 0.94)
    }
    light(a, y - 0.27, z, panel, w * 1.78)
  }
  function shop(s, x, y, w, palette, index) {
    const [paint, glow, letters] = palette
    const awning = index % 3 !== 1
    const near = abs(y) < 33
    const panel = (inset, offset, z, width, h, c, e = 0) =>
      wall(s * (x - inset), y + offset, z, width, h, c, e, true)
    panel(0.03, 0, 0.18, w, 3.87, midnight)
    const bays = max(3, floor(w / 1.15)),
      span = (w - 0.44) / bays
    for (let i = 0; i < bays; i++) {
      const t = (i + 0.5 - bays / 2) * span,
        door = i === floor(bays * 0.44)
      const glass = pick([0xffba6b, 0xffd598, 0xffe3b2, 0xffc397])
      panel(0.048, t, 0.42, span - 0.082, 2.3, glass, roll(0.47, 0.84))
      panel(0.056, t, 1.93, span - 0.074, 0.066, metal)
      panel(0.057, t, 0.4, span - 0.05, door ? 0.14 : 0.38, paint)
      panel(
        0.064,
        t + 0.23 * span,
        1.11,
        door ? 0.045 : 0.27,
        door ? 0.47 : 0.35,
        door ? metal : cream,
        0.18,
      )
      if (near && !door) {
        panel(0.066, t, 1.35, span - 0.09, 0.09, metal)
        for (let k = 0; k < 3; k++)
          panel(
            0.071,
            t + span * (k - 1) * 0.21,
            0.78,
            0.13,
            roll(0.14, 0.4),
            pick([paint, metal, 0x556f75]),
          )
        panel(0.061, t - 0.21 * span, 2.27, span * 0.31, 0.42, paint, 0.22)
      }
    }
    const sign =
      tokyo || taipei
        ? pick(['東京', '茶', '空', '日月', '山川', '光', '本', 'CAFE'])
        : pick(['BAR', 'CAFE', 'OPEN', 'INN'])
    box(s * (x - 0.14), y, 3.03, 0.33, w - 0.14, 0.9, paint)
    panel(0.32, 0, 3.12, w - 0.28, 0.72, glow, 0.43)
    lettering(s * (x - 0.34), y, 3.47, sign, 0.43, letters, 0.88, true)
    box(s * (x - 0.21), y, 3.95, 0.46, w, 0.075, cream, 0.78)
    if (awning) {
      const strips = near ? max(6, floor(w / 0.48)) : 3
      for (let i = 0; i < strips; i++) {
        const a = y - w / 2 + 0.03 + (i * (w - 0.06)) / strips,
          b = a + (w - 0.06) / strips
        const col = i % 2 && index % 4 === 0 ? cream : paint
        face(
          [s * x, a, 3.03],
          [s * x, b, 3.03],
          [s * (x - 1.17), b, 2.68],
          [s * (x - 1.17), a, 2.68],
          col,
          0,
          1.08,
        )
        wall(s * (x - 1.17), (a + b) / 2, 2.49, b - a, 0.19, col, 0, true, 0.8)
      }
    } else box(s * (x - 0.53), y, 2.86, 1.1, w, 0.13, metal)
    if (near && (tokyo || taipei || oldTown)) {
      const n = index % 2 === 0 ? 5 : 2
      for (let i = 0; i < n; i++) {
        const b = y + ((i - (n - 1) / 2) * (w - 0.88)) / (n - 1)
        const z = 2.19 + (awning ? 0 : 0.17)
        rod([s * (x - 0.94), b, z], [s * (x - 0.94), b, 2.99], 0.012, metal, 0, 3)
        lantern(s * (x - 0.94), b, z, 0.185, i % 3 ? 0xff6441 : 0xffd180)
      }
    }
    if (near) {
      const a = s * (x - 0.48),
        b = y + 0.5 * w - 0.57
      box(a, b, 0.18, 0.61, 0.78, 0.67, paint)
      box(a, b, 0.85, 0.69, 0.84, 0.05, cream)
      for (let i = 0; i < 5; i++)
        crown(
          a + roll(-0.26, 0.26),
          b + roll(-0.31, 0.31),
          1.12,
          0.21,
          0.18,
          roll(0.22, 0.55),
          pick([0x488267, 0x84b45e, 0x366c58]),
        )
    }
    light(s * (x - 0.6), y, 1.82, 0xffbb6b, min(2.6, w * 0.36))
    light(s * (x - 0.5), y, 3.45, glow, 0.99)
  }

  const glass = [0x345071, 0x3a4460, 0x475b83, 0x666588, 0x42516a]
  const lit = [0xffd692, 0xffdfac, 0xf8b177, 0xa9f1ed, 0xffcd85]
  function windows(x, y, z, width, height, n, side, detailed, shade) {
    const gap = width / n
    for (let i = 0; i < n; i++) {
      const q = (i - (n - 1) / 2) * gap
      const px = x + (side ? 0 : q),
        py = y + (side ? q : 0)
      const on = random() < 0.35
      const col = on ? pick(lit) : pick(glass)
      const emission = on ? roll(0.43, 0.86) : 0.045
      wall(px, py, z, gap * 0.8, height, col, emission, side, shade)
      if (detailed) {
        const a = Math.sign(x) * 0.024,
          b = Math.sign(y) * 0.024
        wall(px - (side ? a : 0), py - (side ? 0 : b), z + height * 0.72, gap * 0.82, 0.08, metal, 0, side)
        if (i % 3 === 0) wall(px - (side ? a : 0), py - (side ? 0 : b), z, 0.055, height, metal, 0, side)
      }
    }
  }
  function building(s, y, w, floors, corner) {
    const x = corner ? 10.63 : roll(10.55, 11.51),
      depth = roll(8.2, 14)
    const a = s * (x + depth / 2),
      t = Math.sign(y)
    const base = 4.13,
      height = base + floors * 3.03,
      color = pick(palette)
    const near = abs(y) < 41,
      faceColor = pick(palette),
      style = floor(random() * 4)
    const balcony = style === 0,
      ribbons = style === 2
    box(a, y, 0.17, depth, w, height - 0.17, color)
    box(a, y, height, depth + 0.26, w + 0.26, 0.33, faceColor)
    box(a, y, base - 0.06, depth + 0.35, w + 0.26, 0.21, metal)
    if (oldTown) {
      for (const side of sides) {
        const b = a + (side * depth) / 2
        face(
          [b, y - w / 2, height + 0.3],
          [b, y + w / 2, height + 0.3],
          [a, y + w / 2, height + 2.6],
          [a, y - w / 2, height + 2.6],
          0xd96945,
          0,
          0.9 + side * 0.14,
        )
        face(
          [a - depth / 2, y + (side * w) / 2, height + 0.3],
          [a + depth / 2, y + (side * w) / 2, height + 0.3],
          [a, y + (side * w) / 2, height + 2.6],
          null,
          color,
        )
      }
    } else {
      box(a, y - 0.12 * w, height + 0.29, depth * 0.34, w * 0.43, 2.07, faceColor)
      if (near || corner) {
        const k = roll(1.4, 4.7)
        rod([a, y, height + 2], [a, y, height + 2 + k], 0.052, metal)
        box(a, y, height + 2 + k, 0.11, 0.11, 0.11, ember, 1)
        light(a, y, height + 2 + k, ember, 0.53)
        for (let j = 0; j < 3; j++) box(a + 1.1 * j, y + 2, height + 0.31, 0.94, 1.2, 0.65, 0xa7a0ab)
      }
    }
    const facade = s * (x - 0.035),
      cross = y - t * (w / 2 + 0.032)
    const bays = max(3, floor(w / (ribbons ? 1.52 : 2.1)))
    for (let f = 0; f < floors; f++) {
      const z = base + 3.03 * f
      if (ribbons) wall(facade, y, z + 0.31, w - 0.28, 2.32, metal, 0, true, 0.85)
      windows(
        facade - s * 0.02,
        y,
        z + 0.54,
        w - 0.86,
        ribbons ? 1.98 : 1.68,
        bays,
        true,
        near && f < 4,
        s > 0 ? 0.76 : 1.02,
      )
      if (near || corner) {
        wall(facade - s * 0.025, y, z + 2.53, w - 0.04, 0.13, faceColor, 0, true, 0.77)
        if (balcony) {
          box(s * (x - 0.38), y, z + 0.17, 0.89, w - 0.49, 0.18, faceColor)
          wall(s * (x - 0.83), y, z + 0.32, w - 0.49, 0.75, 0x758598, 0, true, 0.82)
          wall(s * (x - 0.84), y, z + 1.04, w - 0.49, 0.08, metal, 0, true)
        }
      }
      if (corner || near || f > 3) {
        windows(
          a,
          cross,
          z + 0.59,
          depth - 0.78,
          1.72,
          max(3, floor(depth / 2.1)),
          false,
          corner && f < 5,
          t > 0 ? 0.78 : 1.04,
        )
        if (corner) wall(a, cross - t * 0.03, z + 0.22, depth, 0.19, faceColor)
      }
    }
    if (style === 1 || ribbons)
      for (const edge of sides)
        box(s * (x - 0.1), y + edge * (w * 0.5 - 0.19), base, 0.23, 0.31, height - base, faceColor)
    if (near) {
      const count = abs(y) < 21 ? 2 : 1
      for (let j = 0; j < count; j++)
        shop(s, x, y + ((j - (count - 1) / 2) * w) / count, w / count, pick(accents), floor(random() * 12))
    } else {
      wall(facade, y, 0.47, w - 0.5, 2.31, 0xffc182, 0.53, true)
      wall(facade, y, 3.15, w - 0.27, 0.68, pick(accents)[1], 0.56, true)
      for (let j = -1; j <= 1; j++)
        wall(facade - s * 0.05, y + j * w * 0.27, 0.24, 0.23, 2.88, metal, 0, true)
    }
    if (corner) {
      windows(a, cross, 0.49, depth - 0.38, 2.28, 7, false, true, 1)
      const [paint, glow, text] = pick(accents)
      box(a, cross, 2.89, depth, 0.31, 1.07, paint)
      wall(a, cross - t * 0.175, 3.01, depth - 0.28, 0.81, glow, 0.54)
      lettering(
        a,
        cross - t * 0.195,
        3.43,
        tokyo ? (s < 0 ? 'CAFE' : 'SORA') : pick(['CAFE', 'MARKET', 'SUN']),
        0.54,
        text,
        0.95,
      )
      light(a, cross - t * 0.38, 3.43, glow, 2.1)
      if (near) {
        // Deep timber arcade on each corner. The near face is readable even
        // when a side view brings the camera round behind the billboards.
        const front = cross - t * 0.27
        const timber = s < 0 ? 0x623e40 : 0x3e4c5c
        box(a, front, 2.76, depth + 0.13, 1.18, 0.18, timber)
        box(a, cross - t * 0.88, 2.72, depth + 0.21, 0.09, 0.15, paint)
        wall(a, cross - t * 0.25, 0.31, depth - 0.15, 2.41, s < 0 ? 0xffb767 : 0xffd596, 0.51)
        wall(a, front, 0.38, depth, 0.47, timber)
        for (const z of [1.48, 2.05, 2.37]) wall(a, front, z, depth, 0.049, timber)
        for (let i = -14; i <= 14; i++) {
          const x = a + (i * depth) / 29
          wall(x, cross - t * 0.31, 0.28, i % 4 === 0 ? 0.125 : 0.038, 2.45, timber)
          if (i % 4 === 0) box(x, cross - t * 0.38, 0.18, 0.12, 0.27, 2.61, timber)
        }
        if (tokyo || taipei || oldTown) {
          for (let i = -3; i <= 3; i++) {
            const px = a + (i * depth) / 7.6
            const py = cross - t * 0.73
            rod([px, py, 2.23], [px, py, 2.79], 0.019, midnight)
            lantern(px, py, 2.18, 0.224, i % 3 === 0 ? 0xffd389 : 0xff603e)
          }
        }
      }
      if (t > 0) {
        // A corner screen with a stylized rising sun and a flight of birds.
        const mx = a - s * depth * 0.13,
          my = cross - 0.23,
          mz = height - 3.26
        box(mx, my, mz - 2.75, depth * 0.59, 0.43, 5.56, midnight)
        wall(mx, my - 0.24, mz - 2.54, depth * 0.59 - 0.37, 5.15, paint, 0.42)
        disc(mx, my - 0.265, mz + 0.41, 1.7, glow, 0.95, false, 20)
        for (let j = 0; j < 4; j++)
          wall(mx, my - 0.28, mz - 0.28 - j * 0.24, depth * 0.53, 0.095, paint, 0.48)
        lettering(
          mx,
          my - 0.31,
          mz + 0.63,
          tokyo ? (s < 0 ? '茶' : '空') : taipei ? '茶' : 'A',
          1.67,
          text,
          0.94,
        )
        lettering(mx, my - 0.31, mz - 1.78, tokyo ? (s < 0 ? 'CAFE' : 'SORA') : 'OPEN', 0.45, text, 0.94)
        light(mx, my - 0.54, mz + 0.41, glow, 2.92)
      }
    }
    if (abs(y) < 65) {
      blade(s, x, y - t * (w * 0.5 - 0.52), min(height - 2.54, 6.58), pick(accents), pick(boards))
      if (near && floors >= 3)
        blade(s, x, y + t * (w * 0.5 - 1.1), roll(6.3, 9), pick(accents), pick(boards))
    }
  }
  for (const s of sides)
    for (const t of sides) {
      for (let a = 9.47, i = 0; a < (t > 0 ? 137 : 106); i++) {
        let w = i === 0 ? 9.05 : roll(8.4, 13.7)
        const landmark = t > 0 && s < 0
        if (landmark && a < 40 && a + w > 37) w = 40 - a
        if (landmark && a >= 40 && a < 55) {
          a = 55
          continue
        }
        const levels =
          i === 0
            ? s > 0
              ? 4
              : 3
            : landmark && a < 40
              ? 3
              : i === 1
                ? s < 0
                  ? 4
                  : 6
                : floor(roll(2, oldTown ? 5 : 8))
        building(s, t * (a + w / 2), w - 0.19, levels, i === 0)
        a += w
      }
    }

  function landmark() {
    const x = -12.65,
      y = 47
    if (tokyo) {
      const vermilion = 0xf05231
      const tiers = [
        [0.22, 4.4],
        [5, 2.88],
        [10, 1.82],
        [15, 1.23],
        [19, 0.91],
        [23, 0.73],
        [27, 0.56],
        [30, 0.4],
      ]
      for (let j = 0; j < tiers.length - 1; j++) {
        const [z, w] = tiers[j],
          [top, r] = tiers[j + 1]
        const paint = j === 3 || j === 5 ? ivory : vermilion
        for (const s of sides)
          for (const t of sides) {
            const a = [x + w * s, y + w * t, z],
              b = [x + r * s, y + r * t, top]
            rod(a, b, 0.046 + w * 0.039, paint, 0.35, 6, 0.045 + r * 0.039)
            rod(a, [x - r * s, y + r * t, top], 0.037 + w * 0.013, paint, 0.43)
            rod(a, [x + r * s, y - r * t, top], 0.037 + w * 0.013, paint, 0.43)
            for (let i = 1; i <= 3; i++) {
              const d = w + ((r - w) * i) / 3,
                h = z + ((top - z) * i) / 3
              if (s === 1) rod([x - d, y + d * t, h], [x + d, y + d * t, h], 0.049, paint, 0.38)
              if (t === 1) rod([x + d * s, y - d, h], [x + d * s, y + d, h], 0.049, paint, 0.38)
            }
          }
      }
      for (const [z, w] of [
        [14, 5.5],
        [24, 2.88],
      ]) {
        box(x, y, z, w, w, 0.46, vermilion, 0.47)
        box(x, y, z + 0.46, w * 0.92, w * 0.92, 0.87, midnight)
        box(x, y, z + 1.32, w + 0.3, w + 0.3, 0.27, ivory, 0.81)
        for (const s of sides) {
          for (let k = -3; k <= 3; k++) {
            wall(x + k * w * 0.123, y + 0.466 * w * s, z + 0.61, 0.088 * w, 0.51, gold, 0.91)
            wall(x + 0.466 * w * s, y + k * w * 0.123, z + 0.61, 0.088 * w, 0.51, gold, 0.91, true)
          }
          light(x + (s * w) / 2, y - w / 2, z + 0.98, 0xff9b5c, 1.85)
        }
      }
      for (let k = 0; k < 8; k++) {
        const z = 30 + k * 1.1
        rod([x, y, z], [x, y, z + 1.1], 0.28 - 0.026 * k, k % 2 ? ivory : ember, 0.68, 7, 0.255 - 0.026 * k)
      }
      crown(x, y, 38.8, 0.2, 0.2, 0.25, ember, 1)
      light(x, y, 38.8, ember, 2.45)
    } else if (taipei) {
      box(x, y, 0, 9, 9, 7, 0x447980)
      for (let i = 0; i < 7; i++) {
        const z = 7 + 4 * i,
          w = 4.1 - i * 0.16
        for (const s of sides) {
          for (let k = 0; k < 4; k++) {
            const d = w * (0.82 + 0.044 * k)
            wall(x, y + s * d, z + 0.96 * k, d * 2, 0.96, 0x407787, 0.09)
            wall(x + s * d, y, z + 0.96 * k, d * 2, 0.96, 0x5a9d95, 0.08, true)
          }
          light(x + s * w, y - w, z + 3.87, aqua, 1.5)
        }
        box(x, y, z + 3.8, 2 * w, 2 * w, 0.2, 0x68ead3, 0.87)
      }
      rod([x, y, 35], [x, y, 42], 0.46, ivory, 0.46, 6, 0.055)
      light(x, y, 42, gold, 1.1)
    } else {
      const stone = pick(palette)
      box(x, y, 0.17, 8.4, 9.7, 16, stone)
      box(x, y, 16, 9, 10.2, 0.44, cream)
      box(x, y, 16.4, 6.5, 7.4, 6.7, stone)
      for (const s of sides) {
        disc(x, y + s * 3.72, 19.7, 2.08, midnight, 0, false, 24)
        disc(x, y + s * 3.75, 19.7, 1.81, cream, 0.65, false, 24)
        rod([x, y + s * 3.8, 19.7], [x - 1.17, y + s * 3.8, 20.43], 0.099, metal)
        rod([x, y + s * 3.8, 19.7], [x + 0.49, y + s * 3.8, 21.22], 0.076, metal)
        for (let k = 0; k < 12; k++) {
          const dx = sin((tau * k) / 12) * 1.53,
            dz = cos((tau * k) / 12) * 1.53
          wall(x + dx, y + s * 3.83, 19.59 + dz, 0.1, 0.22, metal)
        }
        light(x, y + s * 4, 20, cream, 2)
      }
      box(x, y, 23, 7.4, 8.1, 0.36, cream)
      const roof = oldTown ? 0x934230 : 0x436477
      for (const s of sides) {
        face([x - 3.8, y + s * 4, 23.36], [x + 3.8, y + s * 4, 23.36], [x, y, 30], null, roof)
        face([x + s * 3.8, y - 4, 23.36], [x + s * 3.8, y + 4, 23.36], [x, y, 30], null, roof, 0, 0.86)
      }
      rod([x, y, 29], [x, y, 32], 0.055, metal)
      light(x, y, 32, ember, 0.78)
    }
  }
  landmark()

  function pole(x, y, h) {
    rod([x, y, 0.19], [x, y, h], 0.092, metal, 0, 7, 0.069)
    rod([x, y, 0.19], [x, y, 0.7], 0.152, midnight, 0, 7, 0.12)
    rod([x, y, 0.71], [x, y, 0.79], 0.116, gold, 0, 7)
  }
  function lamp(x, y) {
    const s = Math.sign(x)
    pole(x, y, 6.8)
    rod([x, y, 6.69], [x - s * 0.79, y, 7.32], 0.074, metal)
    rod([x - s * 0.79, y, 7.32], [x - s * 2.09, y, 7.32], 0.074, metal)
    box(x - s * 1.92, y, 7.13, 0.97, 0.38, 0.15, midnight)
    box(x - s * 1.92, y, 7.07, 0.83, 0.31, 0.075, 0xffe0a1, 1)
    light(x - s * 1.92, y, 7.014, 0xffc77c, 1.78)
    if (abs(y) < 35) {
      const dx = x + s * 0.49
      box(dx, y, 4.5, 1, 0.07, 0.058, metal)
      box(dx, y, 2.52, 0.84, 0.046, 1.91, s < 0 ? 0x317a8f : 0xd86272)
      for (const t of sides) {
        disc(dx, y + t * 0.026, 3.94, 0.26, cream, 0.3)
        lettering(dx, y + t * 0.036, 3.07, tokyo ? '空' : taipei ? '光' : 'A', 0.58, cream, 0.4)
      }
    }
  }
  function signals(s, t) {
    const x = 7.85 * s,
      y = 7.18 * t
    pole(x, y, 5.81)
    // Each corner carries one overhead light and a pair of pedestrian heads.
    const axis = t === s,
      a = axis ? 3.12 * s : x,
      b = axis ? y : 2.79 * t
    rod([x, y, 5.17], [a, b, 5.17], 0.088, metal, 0, 6)
    rod([x, y, 5.67], [(x + a) / 2, (y + b) / 2, 5.17], 0.047, metal)
    box(a, b, 4.79, axis ? 1.7 : 0.35, axis ? 0.35 : 1.7, 0.71, midnight)
    for (let i = 0; i < 3; i++) {
      const px = a + (axis ? (1 - i) * 0.499 * t : 0),
        py = b + (axis ? 0 : (1 - i) * 0.499 * s)
      const active = i === (axis ? 2 : 0),
        col = [0x26fccc, 0xffca4c, 0xff4330][i]
      for (const d of sides) {
        const cx = px + (axis ? 0 : d * 0.189),
          cy = py + (axis ? d * 0.189 : 0)
        disc(cx, cy, 5.13, 0.182, active ? col : 0x4f4a52, active ? 1 : 0, !axis, 14)
        box(cx, cy, 5.344, 0.48, 0.48, 0.047, metal)
        if (active) light(cx, cy, 5.13, col, 0.9)
      }
    }
    for (const d of sides) {
      const px = x - d * s * 0.31,
        py = y + d * t * 0.31
      box(px, py, 2.57, 0.37, 0.37, 0.75, midnight)
      const cx = px - s * 0.2,
        cy = py - t * 0.2
      box(px, py, 3.32, 0.49, 0.49, 0.051, metal)
      for (const i of sides) {
        const lit = i === d,
          z = 2.93 + i * 0.164
        const col = lit ? (i === 1 ? ember : aqua) : 0x394457
        disc(px, cy, z, 0.11, col, lit ? 1 : 0)
        disc(cx, py, z, 0.11, col, lit ? 1 : 0, true)
        if (lit) light(cx, cy, z, col, 0.47)
      }
    }
    if (axis) {
      const q = (x + a) * 0.5
      box(q, y, 4.31, 1.49, 0.12, 0.79, 0x275285)
      for (const t of sides) {
        const d = y + t * 0.074
        wall(q, d, 4.37, 1.36, 0.035, ivory, 0.2)
        wall(q, d, 4.99, 1.36, 0.035, ivory, 0.2)
        for (const k of [-0.31, 0.31]) {
          wall(q + k, d, 4.49, 0.081, 0.33, ivory, 0.2)
          face([q + k - 0.14, d, 4.79], [q + k + 0.14, d, 4.79], [q + k, d, 4.935], null, ivory, 0.2)
        }
      }
    }
  }
  function cable(a, b, sag, width, n) {
    let p = a
    for (let k = 1; k <= n; k++) {
      const m = k / n
      const q = [
        a[0] + (b[0] - a[0]) * m,
        a[1] + (b[1] - a[1]) * m,
        a[2] + (b[2] - a[2]) * m - 4 * sag * m * (1 - m),
      ]
      // Thin crossed ribbons keep the wire visible from the street and above.
      const add = (v) => [v[0], v[1], v[2] + width]
      const side = (v) => [v[0] + width * 0.72, v[1] - width * 0.72, v[2]]
      face(p, q, add(q), add(p), midnight)
      face(p, q, side(q), side(p), midnight)
      p = q
    }
  }
  function utility(s) {
    const x = 8.17 * s
    const ys = [-81, -57, -34, -14.9, 13.9, 36, 58, 81, 103]
    for (let j = 0; j < ys.length; j++) {
      const y = ys[j]
      rod([x, y, 0.23], [x, y, 9.66], 0.154, 0x746775, 0, 7, 0.097)
      box(x - 0.02 * s, y, 0.73, 0.3, 0.29, 0.8, midnight)
      for (let i = 0; i < 3; i++) box(x - 0.02 * s, y, 0.75 + i * 0.284, 0.327, 0.31, 0.122, 0xffc751)
      box(x + s * 0.19, y, 7.11, 0.75, 0.59, 1.1, 0x68748a)
      for (const z of [8.34, 9.15]) {
        box(x, y, z, 2.13, 0.129, 0.1, metal)
        for (const h of [-0.93, -0.33, 0.33, 0.93]) {
          box(x + h, y, z + 0.1, 0.077, 0.1, 0.17, 0xb9b7c5)
          box(x + h, y, z + 0.21, 0.162, 0.153, 0.075, metal)
        }
      }
      if (j)
        for (const d of [-0.93, -0.33, 0.33, 0.93]) {
          const z = d < 0 ? 8.61 : 9.42
          cable([x + d, ys[j - 1], z], [x + d, y, z], 0.69 + 0.38 * abs(d), 0.033, 10)
        }
      if (s < 0 && (j === 3 || j === 5)) {
        for (let i = 0; i < 3; i++)
          cable(
            [x, y, 9.15 - i * 0.36],
            [-x, y + i * 0.24, 8.68 + i * 0.29],
            1 + i * 0.28,
            0.028 + i * 0.007,
            14,
          )
      }
    }
  }
  for (const s of sides) {
    for (const t of sides) signals(s, t)
    for (const y of [-82, -60, -41, -20.2, 18.8, 40, 62, 84, 106, 127]) lamp(s * 7.86, y)
    for (const t of sides) for (const a of [14, 27, 42, 57]) lamp(s * a, t * 7.19)
    if (tokyo || taipei || oldTown) utility(s)
  }

  function tree(x, y, detail) {
    const z = palms ? roll(5.9, 8) : roll(3.38, 4.45)
    const tx = x + roll(-0.29, 0.29),
      ty = y + roll(-0.34, 0.34)
    const bark = 0x553d47
    box(x, y, 0.185, 1.28, 1.34, 0.13, metal)
    plane(x, y, 0.319, 1.09, 1.14, 0x56424a)
    rod([x, y, 0.31], [tx, ty, z], 0.16, bark, 0, 6, 0.077)
    if (palms) {
      for (let j = 0; j < 15; j++) {
        const a = (j * tau) / 15,
          r = roll(1.7, 2.76),
          rise = roll(-1.55, 0.56)
        const pt = (m, d) => [
          tx + r * m * cos(a) - sin(a) * d,
          ty + r * m * sin(a) + cos(a) * d,
          z + rise * m + 0.73 * sin(m * PI),
        ]
        for (let k = 0; k < 5; k++) {
          const q = k / 5,
            t = (k + 1) / 5
          const w = 0.31 * sin(PI * q),
            v = 0.31 * sin(PI * t)
          for (const side of sides)
            face(
              pt(q, 0),
              pt(t, 0),
              pt(t, side * v),
              pt(q, side * w),
              pick(foliage),
              0,
              side > 0 ? 0.82 : 1,
            )
        }
      }
      return
    }
    for (let j = 0; j < 6; j++) {
      const a = j * 2.4,
        r = j === 0 ? 0.14 : roll(0.69, 1.32)
      const px = tx + r * cos(a),
        py = ty + r * sin(a),
        top = z + (j === 0 ? 1.49 : roll(0.18, 1.1))
      rod([tx, ty, z - 0.71], [px, py, top], 0.089, bark, 0, 4, 0.04)
      crown(px, py, top, 1.19, 1.15, 0.94, pick(foliage))
      if (detail)
        for (let k = 0; k < 6; k++) {
          const a = (k * tau) / 6
          crown(
            px + 0.82 * cos(a),
            py + 0.85 * sin(a),
            top + roll(-0.36, 0.46),
            0.64,
            0.73,
            0.62,
            pick(foliage),
            0,
            5,
          )
        }
    }
    if (detail) {
      if (tokyo || city === 'Jacaranda Way') {
        // Small flowers on the outside of the canopy have their own seed, so
        // changing their density will not rearrange the rest of the street.
        const save = seed
        for (let k = 0; k < 82; k++) {
          const a = k * 2.4,
            h = roll(-0.77, 0.91),
            r = roll(1.92, 2.33) * Math.sqrt(1 - h * h)
          const px = tx + r * cos(a),
            py = ty + r * sin(a),
            pz = z + 0.85 + 1.42 * h
          const m = roll(0.064, 0.205),
            c = pick(foliage)
          const p = [px, py, pz + m],
            b = [px, py, pz - m]
          for (let j = 0; j < 4; j++) {
            const leaf = (n) => [px + m * cos((n * PI) / 2), py + m * sin((n * PI) / 2), pz]
            const u = leaf(j),
              v = leaf(j + 1)
            face(p, u, v, null, c, 0.21, 1.25)
            face(u, v, b, null, c, 0.12, 0.87)
          }
        }
        seed = save
      }
      for (let k = 0; k < 7; k++)
        crown(
          x + roll(-0.45, 0.45),
          y + roll(-0.45, 0.45),
          0.46,
          0.26,
          0.28,
          0.23,
          pick([0x5e855c, 0x6f956d]),
        )
      for (let k = 0; k < 40; k++) {
        const px = x + roll(-2, 2),
          py = y + roll(-2, 2)
        const z = abs(px) < 7.5 ? 0.041 : 0.203
        const w = roll(0.029, 0.092)
        face([px, py, z], [px + w, py + w * 0.71, z], [px - w * 0.17, py + w, z], null, pick(foliage))
      }
    }
  }
  for (const s of sides) {
    for (const y of [-83, -62, -45, -28.8, s < 0 ? -11.8 : -16.6, 11.8, 23.9, 37.8, 54, 68, 82, 98, 119])
      tree(8.32 * s, y, abs(y) < 39)
    for (const t of sides) for (const x of [18, 36, 53, 75]) tree(x * s, 7.92 * t, x === 18)
  }

  function parked(s, y, paint) {
    const x = s * 5.96,
      ink = 0x232639,
      chrome = 0xa6b0b9
    const glass = 0x3e536e
    const wagon = random() > 0.56,
      h = wagon ? 1.68 : 1.46
    plane(x, y, 0.038, 1.94, 4.24, 0x2c3040)
    box(x, y, 0.35, 1.81, 4.1, 0.59, paint)
    box(x, y, 0.29, 1.84, 4.24, 0.17, metal)
    for (const d of sides) {
      const a = wagon ? 1.15 : 1.02,
        b = 1.61
      face(
        [x - 0.87, y + d * b, 0.94],
        [x + 0.87, y + d * b, 0.94],
        [x + 0.75, y + d * a, h],
        [x - 0.75, y + d * a, h],
        glass,
      )
      face(
        [x + d * 0.88, y - b, 0.94],
        [x + d * 0.88, y + b, 0.94],
        [x + d * 0.75, y + a, h],
        [x + d * 0.75, y - a, h],
        glass,
        0,
        d > 0 ? 1.12 : 0.77,
      )
      rod([x + 0.88 * d, y, 0.94], [x + 0.75 * d, y, h], 0.045, ink)
      wall(x + 0.916 * d, y, 0.53, 0.035, 0.39, metal, 0, true)
      wall(x + 0.919 * d, y - 0.44, 0.77, 0.22, 0.038, chrome, 0, true)
      box(x + 0.99 * d, y - 0.81 * s, 0.97, 0.18, 0.22, 0.12, paint)
      for (const k of sides) {
        rod([x + 0.87 * d, y + 1.31 * k, 0.94], [x + 0.75 * d, y + 0.97 * k, h], 0.042, paint)
        rod([x + 0.87 * d, y + b * k, 0.94], [x + 0.75 * d, y + a * k, h], 0.042, paint)
        const tx = x + 0.936 * d,
          ty = y + 1.36 * k
        rod([x + 0.71 * d, ty, 0.34], [tx, ty, 0.34], 0.34, ink, 0, 12)
        disc(tx, ty, 0.34, 0.34, ink, 0, true, 12)
        disc(tx + 0.012 * d, ty, 0.34, 0.216, chrome, 0, true, 10)
        disc(tx + 0.02 * d, ty, 0.34, 0.139, metal, 0, true, 8)
        const col = d === -s ? cream : ember
        wall(x + 0.57 * k, y + 2.071 * d, 0.64, 0.49, 0.18, col, 0.59)
        light(x + 0.57 * k, y + 2.09 * d, 0.72, col, 0.49)
      }
      wall(x, y + 2.069 * d, 0.48, 0.42, 0.16, cream)
      if (abs(y) < 43) {
        const a = x + 0.93 * d
        const q = y + 2.087 * d
        wall(x, q, 0.71, 0.53, 0.13, ink)
        wall(x, q + 0.008 * d, 0.77, 0.46, 0.024, chrome)
        wall(x, q, 0.38, 1.76, 0.051, chrome)
        wall(a, y, 0.36, 3.69, 0.056, chrome, 0, true)
        wall(a, y + 0.58, 0.77, 0.22, 0.038, chrome, 0, true)
        wall(x, q, 0.57, 0.24, 0.02, metal)
        for (const k of sides) {
          const cx = x + 0.57 * k
          wall(cx, q, 0.72, 0.037, 0.12, ink)
          wall(cx + 0.18 * k, q, 0.63, 0.07, 0.19, 0xffaa4d, 0.59)
          disc(cx - 0.095 * k, q + 0.01 * d, 0.73, 0.065, d === -s ? ivory : ember, 0.82)
          for (let i = 0; i < 6; i++) {
            const u = cos((tau * i) / 6),
              v = sin((tau * i) / 6)
            face(
              [a + 0.034 * d, y + 1.36 * k, 0.34],
              [a + 0.034 * d, y + 1.36 * k + u * 0.18 - v * 0.027, 0.34 + v * 0.18 + u * 0.027],
              [a + 0.034 * d, y + 1.36 * k + u * 0.18 + v * 0.027, 0.34 + v * 0.18 - u * 0.027],
              null,
              chrome,
            )
          }
        }
        // A sky reflection across each sloped windshield.
        const glassPoint = (t, u) => [
          x + u,
          y + d * (1.623 - (wagon ? 0.46 : 0.59) * t),
          0.94 + (h - 0.94) * t,
        ]
        face(
          glassPoint(0.04, -0.72),
          glassPoint(0.87, -0.36),
          glassPoint(0.87, -0.14),
          glassPoint(0.04, -0.5),
          0x677996,
        )
        face(
          glassPoint(0.04, -0.43),
          glassPoint(0.87, -0.07),
          glassPoint(0.87, 0.018),
          glassPoint(0.04, -0.34),
          0x677996,
        )
      }
    }
    box(x, y, h - 0.02, 1.54, wagon ? 2.34 : 2.09, 0.079, paint)
  }
  for (const s of sides) {
    const positions = s < 0 ? [-64, -38, -18.1, 25.5, 46.8, 81] : [-78, -42, -31.2, 19, 35, 63]
    for (const y of positions) {
      const paint = pick([0xa84439, 0x62779b, 0xe0dac4, 0xd9a748, 0x357a83])
      parked(s, y, tokyo && y === -18.1 ? 0xe8a33f : paint)
    }
  }

  // Cross-street shops and receding towers. The two openings at the end of the
  // avenue are low enough to leave a strip of sky above the vanishing point.
  function tower(x, y, w, d, h, close) {
    const color = pick(palette),
      cool = pick([0x51637e, 0x615975, 0x56788a, 0x486080])
    const wallColor = random() < 0.52 ? color : cool
    const a = x - Math.sign(x) * (w / 2 + 0.06),
      b = y - Math.sign(y) * (d / 2 + 0.06)
    box(x, y, 0.17, w, d, h, wallColor)
    box(x, y, h + 0.17, w + 0.2, d + 0.2, 0.76, color)
    if (random() < 0.7) {
      box(x, y, h + 0.91, w * 0.7, d * 0.57, 2.45, wallColor)
      rod([x, y, h + 3.3], [x, y, h + 6.3], 0.053, metal)
      light(x, y, h + 6.3, ember, 0.67)
    }
    if (close) {
      wall(x, b, 0.45, w - 0.55, 2.57, gold, 0.49)
      wall(x, b, 3.12, w - 0.31, 0.93, pick(accents)[1], 0.69)
      for (let i = 0; i < 7; i++)
        wall(x + ((i - 3) * w) / 7, b - Math.sign(y) * 0.036, 0.38, 0.17, 2.78, metal)
      light(x, b, 3.48, gold, 1.38)
    }
    const freq = h > 34 ? 3.54 : 3.07
    for (let z = close ? 4.62 : 1.67; z < h - 1.9; z += freq) {
      if (close && abs(x) < 55) {
        windows(x, b, z, w - 0.8, 1.87, 6, false, false, 1)
        windows(a, y, z, d - 0.8, 1.87, 5, true, false, 0.85)
      } else {
        const lit = random() < 0.26
        wall(x, b, z, w - 0.68, 1.92, lit ? 0xd8987b : cool, lit ? 0.44 : 0.05, false, 0.78)
        wall(a, y, z, d - 0.74, 1.92, lit ? 0xe6bc98 : cool, lit ? 0.37 : 0.05, true, 0.89)
        if (random() > 0.44) {
          wall(x + roll(-0.35, 0.35) * w, b - Math.sign(y) * 0.026, z, roll(0.83, 2.98), 1.91, cream, 0.68)
          wall(
            a - Math.sign(x) * 0.026,
            y + roll(-0.35, 0.35) * d,
            z,
            roll(0.83, 2.98),
            1.91,
            gold,
            0.57,
            true,
          )
        }
      }
    }
    for (let k = -1; k <= 1; k++) {
      wall(x + k * w * 0.24, b - Math.sign(y) * 0.075, 4.18, 0.26, h - 4.1, color)
      wall(a - Math.sign(x) * 0.075, y + k * d * 0.24, 4.18, 0.27, h - 4.1, color, 0, true)
    }
  }
  for (const s of sides)
    for (const t of sides) {
      for (let j = 0; j < 8; j++) tower(s * (31.5 + 13 * j), 16 * t, 12.77, 13.7, roll(10, 27), true)
      for (let k = 0; k < 2; k++)
        for (let j = 0; j < 8; j++) {
          const x = s * (34 + 22 * k + roll(-0.83, 0.83)),
            y = t * (33 + 15 * j)
          const h = roll(13, oldTown ? 30 : 48)
          tower(x, y, roll(14, 18), roll(11, 14), h, false)
        }
      for (let j = 0; j < 14; j++) {
        const x = s * (79 + 24 * (j % 3)),
          y = t * (34 + j * 9)
        box(x, y, 0, 19, 17, roll(17, oldTown ? 32 : 54), pick(palette))
      }
      for (let j = 0; j < 7; j++) {
        const x = s * (8 + j * 16),
          y = t * (157 + random() * 8)
        const h = j === 0 ? (s === 1 ? 5.1 : 9.5) : roll(12, 39)
        tower(x, y, 14, 13, h, false)
      }
    }

  function bicycle(x, y, angle, color) {
    const on = (u, z, v = 0) => [
      x + u * cos(angle) - v * sin(angle),
      y + u * sin(angle) + v * cos(angle),
      0.2 + z,
    ]
    for (const s of sides) {
      const hub = on(0.54 * s, 0.32)
      const at = (i) => on(0.54 * s + 0.32 * cos((i * tau) / 16), 0.32 + 0.32 * sin((i * tau) / 16))
      for (let j = 0; j < 16; j++) {
        rod(at(j), at(j + 1), 0.025, midnight, 0, 4)
        if (j % 2 === 0) rod(hub, at(j), 0.007, 0x8898ac, 0, 3)
      }
    }
    for (const [x1, y1, x2, y2] of [
      [-0.54, 0.32, -0.19, 0.78],
      [-0.54, 0.32, 0, 0.26],
      [-0.19, 0.78, 0, 0.26],
      [-0.19, 0.78, 0.38, 0.74],
      [0, 0.26, 0.38, 0.74],
      [0.54, 0.32, 0.33, 0.93],
    ])
      rod(on(x1, y1), on(x2, y2), 0.028, color)
    rod(on(-0.19, 0.78), on(-0.27, 0.98), 0.029, metal)
    rod(on(-0.41, 0.99), on(-0.14, 0.99), 0.061, midnight)
    rod(on(0.33, 0.93), on(0.29, 1.12), 0.028, metal)
    rod(on(0.29, 1.12, -0.21), on(0.29, 1.12, 0.21), 0.03, midnight)
    rod(on(-0.04, 0.13, -0.07), on(0.04, 0.39, -0.07), 0.021, metal)
  }
  function vending(s, t) {
    const x = s * 11.38,
      y = t * 8.61
    box(x, y, 0.17, 1.15, 0.69, 1.91, t > 0 ? 0xc93639 : 0x376888)
    const py = y - t * 0.36
    wall(x, py, 0.91, 1.01, 1, cream, 0.77)
    wall(x, py, 0.37, 0.81, 0.26, midnight)
    for (let k = 0; k < 3; k++) {
      const z = 0.95 + 0.31 * k
      wall(x, py - t * 0.015, z, 0.99, 0.063, metal)
      for (let j = -3; j <= 3; j++) {
        const a = x + j * 0.139
        wall(
          a,
          py - t * 0.019,
          z + 0.078,
          0.098,
          0.201,
          pick([0x36a49d, 0x745f9f, ember, cream, gold]),
          0.43,
        )
        wall(a, py - t * 0.027, z + 0.012, 0.055, 0.026, aqua, 1)
      }
    }
    light(x, py - t * 0.13, 1.51, cream, 0.86)
  }
  for (const s of sides)
    for (const t of sides) {
      for (const span of [11.7, 25.2, 31.6]) {
        const y = t * span
        for (const h of [0, 1, 2]) box(s * 7.63, y + (h - 1) * 1.52, 0.21, 0.09, 0.09, 1.01, midnight)
        for (const h of [0.53, 1.11]) box(s * 7.63, y, h, 0.073, 3.14, 0.069, 0x68818a)
        for (const step of [-1, 1]) box(s * 7.63, y + step * 1.52, 1.225, 0.13, 0.13, 0.055, cream, 0.62)
      }
      if (tokyo || taipei) vending(s, t)
      bicycle(s * 8.22, t * (s === 1 ? 25.12 : 31.58), s * 1.03, 0xd9513f)
      bicycle(s * 8.19, t * (s === 1 ? 26.93 : 33.44), s * 1.13, 0x25897d)
      for (let i = 0; i < 7; i++) {
        const x = (9.4 + i * 1.01) * s,
          y = t * 7.04
        rod([x, y, 0.21], [x, y, 0.94], 0.066, midnight, 0, 6)
        rod([x, y, 0.77], [x, y, 0.86], 0.072, 0xffc472, 0.52, 6)
        crown(x, y, 0.94, 0.082, 0.082, 0.055, metal)
      }
      if (tokyo || oldTown || taipei) {
        const x = s * 21.5
        cable([x, 0, 5.6], [x, t * 9.7, 7.52], 0.27, 0.052, 12)
        for (let j = 0; j < 7; j++) {
          const y = (0.67 + j * 1.34) * t,
            k = abs(y) / 9.7
          const z = 5.6 + 1.92 * k - 1.08 * k * (1 - k)
          rod([x, y, z - 0.29], [x, y, z], 0.022, metal)
          lantern(x, y, z - 0.51, 0.236, j % 2 ? 0xff754b : 0xffcd83)
        }
      }
    }

  const vertices = data.subarray(0, used)
  const lights = new Float32Array(halos)
  return { vertices, lights }
}
