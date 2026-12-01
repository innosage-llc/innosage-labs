// Coordinates on a screen perpendicular to the lamp axis. The ideal lamp has
// parallel rays. The desk lamp is a point 350 mm away at half object height.
export const BENCH = { lampDistance: 350, screenDistance: 65, lampHeight: 30 };
export const FPS = 30,
  SECONDS = 8,
  FRAMES = FPS * SECONDS;
const ease = (x) => {
  x = Math.max(0, Math.min(1, x));
  return x * x * (3 - 2 * x);
};
export function revealAngle(t) {
  return 45 * ease((t - 0.14) / 0.28) + 45 * ease((t - 0.46) / 0.3);
}
export function screenPoints(positions, degrees, light = 'parallel') {
  const phi = (degrees * Math.PI) / 180,
    c = Math.cos(phi),
    s = Math.sin(phi);
  const uv = new Float64Array((positions.length / 3) * 2);
  for (let i = 0, j = 0; i < positions.length; i += 3, j += 2) {
    const x = positions[i],
      y = positions[i + 1],
      h = positions[i + 2];
    const towards = s * x - c * y;
    const scale =
      light === 'lamp'
        ? (BENCH.lampDistance + BENCH.screenDistance) /
          (BENCH.lampDistance - towards)
        : 1;
    uv[j] = (c * x + s * y) * scale;
    uv[j + 1] = BENCH.lampHeight + (h - BENCH.lampHeight) * scale;
  }
  return uv;
}

export function shadowPath(mesh, angle, light) {
  const xy = screenPoints(mesh.positions, angle, light),
    p = new Path2D();
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.indices[i] * 2,
      b = mesh.indices[i + 1] * 2,
      c = mesh.indices[i + 2] * 2;
    const cross =
      (xy[b] - xy[a]) * (xy[c + 1] - xy[a + 1]) -
      (xy[b + 1] - xy[a + 1]) * (xy[c] - xy[a]);
    // One winding gives the union of all front-facing faces under nonzero fill,
    // including occluded triangles without cancelling an overlapping layer.
    if (cross <= 1e-10) continue;
    p.moveTo(xy[a], -xy[a + 1]);
    p.lineTo(xy[b], -xy[b + 1]);
    p.lineTo(xy[c], -xy[c + 1]);
    p.closePath();
  }
  return p;
}
