// Two original street miniatures. X is the direction of travel, Z is up.
export function buildTransit() {
  return [true, false].map(vehicle)
}

function vehicle(bus) {
  const mesh = [],
    lamps = []
  const cream = 0xffecd0,
    teal = 0x178482,
    scarlet = 0xed4732
  const ink = 0x212536,
    chrome = 0xcddcdb,
    gold = 0xffb94e
  const body = bus ? teal : scarlet,
    trim = 0xff7350
  const glass = bus ? 0x497285 : 0x33526b
  const width = bus ? 1.01 : 0.86,
    end = bus ? 3.37 : 1.91
  const rgb = (c) => [(c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255]
  function face(a, b, c, d, color, lit = 0, shade = 1) {
    const [r, g, blue] = rgb(color).map((k) => Math.min(1, k * shade))
    for (const p of d ? [a, b, c, a, c, d] : [a, b, c]) mesh.push(...p, r, g, blue, lit, 0)
  }
  // Loft a succession of rounded rectangles to roll the fenders, glass and roof.
  function ring(z, l, r, w, bevel) {
    const points = []
    for (const [x, y, k] of [
      [r - bevel, w - bevel, 0],
      [l + bevel, w - bevel, 1],
      [l + bevel, -w + bevel, 2],
      [r - bevel, -w + bevel, 3],
    ]) {
      for (let i = 0; i <= 2; i++) {
        const a = ((k + i / 2) * Math.PI) / 2
        points.push([x + bevel * Math.cos(a), y + bevel * Math.sin(a), z])
      }
    }
    return points
  }
  function cap(points, col) {
    for (let i = 2; i < points.length; i++) face(points[0], points[i - 1], points[i], null, col)
  }
  let previous
  function layer(z, l, r, w, bevel, col, lit = 0) {
    const next = ring(z, l, r, w, bevel)
    if (!previous) cap(next, ink)
    else
      previous.forEach((a, i) => {
        const j = (i + 1) % next.length,
          b = previous[j]
        const dx = b[0] - a[0],
          dy = b[1] - a[1]
        const slope = Math.hypot(a[0] - next[i][0], a[1] - next[i][1])
        const shade = 0.84 + (0.1 * dy - 0.09 * dx) / Math.hypot(dx, dy) + Math.min(0.23, slope * 1.3)
        face(a, b, next[j], next[i], col, lit, shade)
      })
    previous = next
  }
  const band = (z, col, w = width, l = end) => layer(z, -l, l, w, 0.2, col)
  cap(ring(0.039, -end + 0.08, end - 0.08, width + 0.04, 0.42), 0x25263a)
  band(0.25, ink, width - 0.1, end - 0.1)
  band(0.35, ink)
  band(0.41, chrome, width + 0.015, end + 0.055)
  band(0.47, body)
  band(bus ? 0.96 : 0.79, body)
  if (bus) {
    band(1.04, gold)
    band(1.1, teal)
    band(1.32, cream)
    band(1.39, ink)
    layer(2.24, -3.32, 3.19, 0.975, 0.23, glass, 0.09)
    layer(2.32, -3.32, 3.19, 0.98, 0.23, cream)
    layer(2.48, -3.29, 3.16, 0.96, 0.22, cream)
    layer(2.55, -3.31, 3.18, 0.99, 0.22, teal)
    layer(2.67, -3.16, 3.03, 0.88, 0.2, cream)
    layer(2.72, -3, 2.86, 0.69, 0.18, cream)
  } else {
    band(0.86, trim, 0.82, 1.8)
    layer(0.95, -1.64, 1.14, 0.81, 0.14, scarlet)
    layer(1.01, -1.56, 1.05, 0.8, 0.14, ink)
    layer(1.42, -1.07, 0.48, 0.68, 0.13, glass, 0.055)
    layer(1.49, -0.99, 0.4, 0.66, 0.12, trim)
    layer(1.54, -0.84, 0.29, 0.55, 0.1, scarlet)
  }
  cap(previous, bus ? cream : 0xff6c4c)

  // A revolving section about the wheel axle or the headlamp axis.
  function round(center, axial, sections) {
    const [x, y, z] = center
    const circle = (r, d) =>
      Array.from({ length: 16 }, (_, i) => {
        const u = r * Math.cos((i * Math.PI) / 8),
          v = r * Math.sin((i * Math.PI) / 8)
        return axial ? [x + d, y + u, z + v] : [x + u, y + d, z + v]
      })
    let last
    for (const [r, d, c, e] of sections) {
      const next = circle(r, d)
      if (last)
        last.forEach((a, i) => {
          const j = (i + 1) % 16
          face(
            a,
            last[j],
            next[j],
            r ? next[i] : null,
            c,
            e,
            r ? 0.85 + 0.15 * Math.sin((i * Math.PI) / 8) : 1,
          )
        })
      last = next
    }
  }
  for (const sign of [-1, 1]) {
    const y = sign * width
    const side = (l, r, z, h, c, e = 0, shift = 0, out = 0.009) => {
      const yy = (t) =>
        sign * (out + width - Math.max(0, bus ? (t - 1.39) * 0.041 : 0.06 + (t - 1.01) * 0.293))
      face([l, yy(z), z], [r, yy(z), z], [r + shift, yy(z + h), z + h], [l + shift, yy(z + h), z + h], c, e)
    }
    if (bus) {
      for (let i = 0; i < 6; i++) {
        const x = -3.05 + i * 1.015
        side(x, x + 0.91, 1.47, 0.52, i === 5 ? 0x7aa9b3 : i % 2 ? 0xffbd77 : 0xffdb98, i === 5 ? 0.08 : 0.36)
        side(x + 0.01, x + 0.18, 1.47, 0.52, i === 5 ? 0x94c2c9 : cream, 0.31, 0.26, 0.016)
        side(x, x + 0.91, 2.025, 0.15, 0xffda96, 0.52)
        side(x - 0.067, x - 0.01, 1.39, 0.85, cream)
      }
      for (const x of [0.89, 1.89])
        face(
          [x, y * 1.005, 0.5],
          [x + 0.025, y * 1.005, 0.5],
          [x + 0.025, y * 1.005, 1.32],
          [x, y * 1.005, 1.32],
          ink,
        )
      side(0.98, 1.15, 1.18, 0.044, ink)
      for (let i = 0; i < 5; i++) side(-3.05, -2.62, 0.54 + i * 0.071, 0.027, ink)
      for (const x of [-2.89, 2.88]) side(x, x + 0.14, 0.84, 0.055, gold, 0.8)
    } else {
      side(-1.41, -1.32, 1.01, 0.41, scarlet, 0, 0.48)
      side(0.79, 0.905, 1.01, 0.41, scarlet, 0, -0.55)
      side(-0.38, -0.31, 1.01, 0.41, ink)
      side(-0.27, 0.03, 1.08, 0.275, 0x638899, 0.06, -0.1)
      side(-1.02, -0.84, 1.045, 0.32, 0x638899, 0.06, 0.23)
      side(-0.28, -0.08, 0.704, 0.039, chrome)
    }
    for (const x of [-1, 1]) {
      const r = bus ? 0.4 : 0.315
      const offset = (d) => y + sign * d
      round([x * (bus ? 2.14 : 1.19), 0, r], false, [
        [r, offset(-0.2)],
        [r, offset(0.023), ink],
        [r * 0.88, offset(0.059), 0x323242],
        [r * 0.64, offset(0.061), ink],
        [r * 0.52, offset(0.07), chrome],
        [r * 0.31, offset(0.08), 0x566270],
        [0, offset(0.094), cream],
      ])
    }
    // Each end gets its own bumper, narrow grille and two recessed lamps.
    const x = sign * (end + 0.012),
      front = sign === 1
    function panel(xx, w, z, h, c, e = 0) {
      face([xx, -w, z], [xx, w, z], [xx, w, z + h], [xx, -w, z + h], c, e)
    }
    panel(x, 0.39, 0.49, 0.24, ink)
    if (front) for (let i = 0; i < 3; i++) panel(x + 0.009, 0.34, 0.53 + 0.065 * i, 0.017, chrome)
    else panel(x - 0.009, 0.31, 0.54, 0.145, 0xf2b24e, 0.19)
    // Two slanted reflections follow the rake of the windshield.
    const light = (l, w, shift, col) => {
      const lo = bus ? 1.39 : 1.01,
        hi = bus ? 2.24 : 1.42
      const a = sign * (bus ? 3.38 : front ? 1.06 : 1.57)
      const b = sign * (bus ? (front ? 3.2 : 3.33) : front ? 0.49 : 1.08)
      face([a, l, lo], [a, l + w, lo], [b, l + w + shift, hi], [b, l + shift, hi], col, 0.13)
    }
    light(-0.61, 0.14, 0.24, 0x7191a5)
    light(-0.41, 0.048, 0.24, 0x7191a5)
    if (bus) {
      light(-0.026, 0.052, 0, cream)
      panel(front ? 3.205 : -3.34, 0.5, 2.28, 0.18, ink)
      panel(front ? 3.217 : -3.35, 0.405, 2.325, 0.09, gold, 0.85)
      for (const s of [-1, 1]) {
        const yy = s * 0.71
        face(
          [x, yy - 0.058, 1.16],
          [x, yy + 0.058, 1.16],
          [x, yy + 0.058, 1.22],
          [x, yy - 0.058, 1.22],
          gold,
          0.84,
        )
      }
    }
    for (const s of [-1, 1]) {
      const ly = s * (width - 0.245),
        z = bus ? 0.77 : 0.63,
        c = front ? 0xfff6c4 : 0xff3323
      const r = bus ? 0.159 : 0.124
      round([x, ly, z], true, [
        [r, 0],
        [r, sign * 0.038, ink],
        [r * 0.78, sign * 0.058, chrome],
        [0, sign * 0.067, c, 1],
      ])
      lamps.push(x + sign * 0.09, ly, z, ...rgb(c), front ? 1.46 : 0.94)
    }
  }
  return { vertices: new Float32Array(mesh), lights: new Float32Array(lamps) }
}
