// Mesh coordinates are [x, depth, height], millimetres, with height along Z.
// The same float32 triangles feed the browser, the optical bench and the STL.
export function writeSTL(mesh) {
  const { positions, indices } = mesh,
    n = indices.length / 3;
  const bytes = new Uint8Array(84 + n * 50),
    view = new DataView(bytes.buffer);
  bytes.set(
    new TextEncoder().encode(
      'INNOSAGE LABS | MOUNTAIN CAT | Z-UP | MILLIMETRES',
    ),
  );
  view.setUint32(80, n, true);
  let at = 84;
  const put = (x) => {
    view.setFloat32(at, x, true);
    at += 4;
  };
  for (let t = 0; t < indices.length; t += 3) {
    const v = [0, 1, 2].map((j) => {
      const k = 3 * indices[t + j];
      return positions.slice(k, k + 3);
    });
    const a = v[1].map((n, j) => n - v[0][j]),
      b = v[2].map((n, j) => n - v[0][j]);
    const normal = [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const length = Math.hypot(...normal);
    if (length < 1e-9) throw new Error('Degenerate triangle in STL');
    normal.forEach((k) => put(k / length));
    v.forEach((p) => p.forEach(put));
    at += 2;
  }
  return bytes;
}

export function readSTL(buffer) {
  const v = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    count = v.getUint32(80, true);
  if (84 + 50 * count !== v.byteLength)
    throw new Error('Unexpected binary STL length');
  const positions = [],
    indices = [],
    seen = new Map();
  for (let i = 0; i < count; i++)
    for (let k = 0; k < 3; k++) {
      const offset = 84 + 50 * i + 12 + k * 12;
      const p = [0, 4, 8].map((j) => v.getFloat32(offset + j, true)),
        key = p.join(',');
      if (!seen.has(key)) {
        seen.set(key, positions.length / 3);
        positions.push(...p);
      }
      indices.push(seen.get(key));
    }
  return { positions, indices };
}

export function horizontalSegments(mesh, z) {
  const segments = [];
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const p = mesh.indices
        .slice(i, i + 3)
        .map((k) => mesh.positions.slice(3 * k, 3 * k + 3)),
      hits = [];
    for (let j = 0; j < 3; j++) {
      const a = p[j],
        b = p[(j + 1) % 3];
      if (a[2] > z !== b[2] > z) {
        const t = (z - a[2]) / (b[2] - a[2]);
        hits.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    if (hits.length === 2) segments.push(hits);
  }
  return segments;
}
