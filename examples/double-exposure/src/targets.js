// Original outline artwork, drawn in the vertical plane. Units are mm.
export const HEIGHT = 60;

function trace(start, commands) {
  const out = [start];
  for (const cmd of commands) {
    if (cmd.length === 2) {
      out.push(cmd);
      continue;
    }
    const [a, b] = out.at(-1),
      [c, d, e, f, x, y] = cmd;
    const length =
      Math.hypot(c - a, d - b) +
      Math.hypot(e - c, f - d) +
      Math.hypot(x - e, y - f);
    const steps = Math.max(3, Math.ceil(length / 0.95));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps,
        s = 1 - t;
      out.push([
        s * s * s * a + 3 * s * s * t * c + 3 * s * t * t * e + t * t * t * x,
        s * s * s * b + 3 * s * s * t * d + 3 * s * t * t * f + t * t * t * y,
      ]);
    }
  }
  if (Math.hypot(out.at(-1)[0] - start[0], out.at(-1)[1] - start[1]) < 0.00001)
    out.pop();
  const xs = out.map((p) => p[0]),
    ys = out.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2,
    low = Math.min(...ys),
    high = Math.max(...ys);
  return out.map(([x, y]) => [x - cx, ((y - low) * HEIGHT) / (high - low)]);
}

// A seated street cat in profile: curled tail, two ears, nose and a small
// separation between paws. The soles stay coplanar for fabrication.
export const cat = trace(
  [14, 0],
  [
    [35.5, 0],
    [37.3, 1.2, 38, 1.6, 39, 1.4],
    [40.3, 1.1, 40.6, 0, 42.5, 0],
    [51.7, 0],
    [54.4, 0.1, 54.9, 1.6, 54.2, 2.9],
    [53.6, 4.4, 51.8, 5, 49.2, 5.2],
    [47.8, 9.3, 46.8, 14.8, 46.2, 20.8],
    [45.5, 25.9, 46.8, 30.9, 48.6, 34.3],
    [49.6, 36.2, 51.8, 36.8, 52.6, 38.1],
    [53.2, 39.1, 53.6, 40, 54.9, 40.8],
    [55.7, 41.6, 55.5, 42.8, 54.5, 43.2],
    [51.2, 44.6],
    [50.5, 48.8, 48.7, 51.1, 48.1, 52.1],
    [47.8, 55.3, 47.1, 60.3, 45.9, 60.8],
    [44.8, 61.1, 42.1, 56.4, 40.9, 54.8],
    [38.4, 55.2, 36.6, 55.2, 35.2, 54.6],
    [33.4, 56.9, 30.1, 61.7, 28.9, 61.5],
    [27.9, 61.2, 28.6, 55.1, 29.2, 51.4],
    [27.4, 48.6, 27.1, 45.3, 27.6, 42.2],
    [27.8, 39.5, 29.8, 37.3, 30.7, 35.4],
    [26.4, 32.1, 21.2, 29.6, 18, 24.9],
    [14.1, 19.9, 13.8, 15.4, 15.4, 9.2],
    [9.8, 8.4, 6.4, 11.2, 6.1, 15.5],
    [5.6, 20.1, 9.2, 22.4, 9.1, 25.1],
    [8.9, 27.9, 6.1, 29.2, 3.6, 27.6],
    [-0.1, 24.2, -0.7, 17.5, 0.6, 12.1],
    [2.2, 4.8, 7.6, 1.3, 14, 0],
  ],
);

// Three upright seal-carving strokes joined by a single bottom stroke.
export const mountain = trace(
  [-22.7, 0],
  [
    [19.9, 0],
    [21.5, 0.1, 22.3, 1, 22.4, 2.4],
    [23.2, 40.3],
    [22.8, 42.1],
    [17.4, 43.3],
    [16.3, 41.7],
    [15.5, 7.4],
    [3.7, 6.7],
    [3.2, 57.7],
    [2.5, 59.9],
    [-3.0, 61],
    [-4.2, 59.7],
    [-4.5, 7.1],
    [-15.3, 7.6],
    [-16.0, 36.3],
    [-17.5, 38.7],
    [-22.6, 39.9],
    [-23.5, 38.0],
    [-23.2, 2.1],
    [-22.7, 0],
  ],
);

// Tunnel axes only pierce individual ribs. Other ribs keep both silhouettes.
export const apertures = [
  { x: 3.0, depth: -19.4, z: 23.0, radius: 5.1, length: 12.6 },
  { x: 9.0, depth: 0, z: 37.0, radius: 3.2, length: 12 },
  { x: -1.5, depth: 19.1, z: 16.1, radius: 3.8, length: 12.8 },
];
