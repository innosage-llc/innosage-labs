import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { readSTL, horizontalSegments } from '../src/mesh.js';
import { cat, mountain } from '../src/targets.js';
import { screenPoints } from '../src/optics.js';

export async function loadSolid() {
  return readSTL(
    await readFile(
      new URL('../public/sample/mountain-cat.stl', import.meta.url),
    ),
  );
}
export function auditTopology(mesh) {
  const { positions: p, indices: f } = mesh,
    edges = new Map(),
    neighbours = Array.from({ length: f.length / 3 }, () => []);
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  let volume = 0,
    degenerate = 0;
  for (let i = 0; i < p.length; i++) {
    const k = i % 3;
    lo[k] = Math.min(lo[k], p[i]);
    hi[k] = Math.max(hi[k], p[i]);
  }
  for (let t = 0; t < f.length; t += 3) {
    const xyz = (j) => p.slice(3 * j, 3 * j + 3);
    const [a, b, c] = f.slice(t, t + 3).map(xyz);
    const cross = (a, b) => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const n = cross(
      b.map((x, k) => x - a[k]),
      c.map((x, k) => x - a[k]),
    );
    if (Math.hypot(...n) < 1e-7) degenerate++;
    volume += a.reduce((sum, v, k) => sum + v * n[k], 0) / 6;
    for (let j = 0; j < 3; j++) {
      const u = f[t + j],
        v = f[t + ((j + 1) % 3)],
        key = u < v ? u + ',' + v : v + ',' + u;
      const edge = edges.get(key) || { directions: 0, faces: [] };
      edge.directions += u < v ? 1 : -1;
      edge.faces.push(t / 3);
      edges.set(key, edge);
    }
  }
  let openEdges = 0,
    nonManifold = 0,
    windingErrors = 0;
  for (const e of edges.values()) {
    if (e.faces.length === 1) openEdges++;
    if (e.faces.length !== 2) {
      nonManifold++;
      continue;
    }
    if (e.directions !== 0) windingErrors++;
    const [x, y] = e.faces;
    neighbours[x].push(y);
    neighbours[y].push(x);
  }
  let components = 0;
  const visited = new Set();
  for (let t = 0; t < neighbours.length; t++) {
    if (visited.has(t)) continue;
    components++;
    const stack = [t];
    visited.add(t);
    while (stack.length) {
      const curr = stack.pop();
      for (const next of neighbours[curr])
        if (!visited.has(next)) {
          visited.add(next);
          stack.push(next);
        }
    }
  }
  return {
    vertices: p.length / 3,
    triangles: f.length / 3,
    components,
    openEdges,
    nonManifold,
    windingErrors,
    degenerate,
    dimensions_mm: hi.map((v, i) => +(v - lo[i]).toFixed(3)),
    volume_mm3: +volume.toFixed(3),
    min_z: lo[2],
  };
}

// Fill actual STL triangles using horizontal scan-line intersections. Target
// masks are independently scan-converted from the original two drawing paths.
const px = 6,
  W = 600,
  H = 480;
function fill(poly, mask) {
  const maxY = Math.min(
    H - 1,
    Math.ceil((Math.max(...poly.map((p) => p[1])) + 10) * px),
  );
  const minY = Math.max(
    0,
    Math.floor((Math.min(...poly.map((p) => p[1])) + 10) * px),
  );
  for (let y = minY; y <= maxY; y++) {
    const h = (y + 0.5) / px - 10,
      hits = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i],
        b = poly[(i + 1) % poly.length];
      if (a[1] > h !== b[1] > h)
        hits.push(a[0] + ((h - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    hits.sort((a, b) => a - b);
    for (let j = 0; j + 1 < hits.length; j += 2) {
      const start = Math.max(0, Math.ceil((hits[j] + 50) * px - 0.5)),
        end = Math.min(W, Math.ceil((hits[j + 1] + 50) * px - 0.5));
      if (end > start) mask.fill(1, y * W + start, y * W + end);
    }
  }
  return mask;
}
export function targetMask(poly) {
  return fill(poly, new Uint8Array(W * H));
}
export function meshMask(mesh, angle, light = 'parallel') {
  const xy = screenPoints(mesh.positions, angle, light),
    mask = new Uint8Array(W * H);
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const tri = mesh.indices
      .slice(i, i + 3)
      .map((k) => [xy[2 * k], xy[2 * k + 1]]);
    fill(tri, mask);
  }
  return mask;
}
export function compare(a, b) {
  let overlap = 0,
    union = 0,
    missing = 0,
    extra = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] && b[i]) overlap++;
    if (a[i] || b[i]) union++;
    if (a[i] && !b[i]) missing++;
    if (!a[i] && b[i]) extra++;
  }
  return { iou: +(overlap / union).toFixed(6), missing, extra };
}
// Mimic a 0.2 mm slicer: each planar intersection must be closed. A tiny
// height offset avoids assigning a coplanar triangle to both adjacent layers.
export function inspectLayers(mesh) {
  let broken = 0,
    empty = 0,
    maxLoops = 0;
  for (let i = 0; i < 300; i++) {
    const edges = horizontalSegments(mesh, (i + 0.50031) * 0.2),
      graph = new Map(),
      key = (p) => p.map((n) => n.toFixed(5)).join(',');
    for (const [a, b] of edges) {
      const u = key(a),
        v = key(b);
      if (u === v) continue;
      if (!graph.has(u)) graph.set(u, []);
      if (!graph.has(v)) graph.set(v, []);
      graph.get(u).push(v);
      graph.get(v).push(u);
    }
    if (!graph.size) empty++;
    if ([...graph.values()].some((neighbors) => neighbors.length !== 2))
      broken++;
    const seen = new Set();
    let loops = 0;
    for (const v of graph.keys())
      if (!seen.has(v)) {
        loops++;
        seen.add(v);
        const queue = [v];
        while (queue.length)
          for (const n of graph.get(queue.pop()))
            if (!seen.has(n)) {
              seen.add(n);
              queue.push(n);
            }
      }
    maxLoops = Math.max(maxLoops, loops);
  }
  return {
    layer_mm: 0.2,
    layer_count: 300,
    empty_layers: empty,
    open_contour_layers: broken,
    max_contours: maxLoops,
  };
}
export function measure(mesh) {
  const c = targetMask(cat),
    m = targetMask(mountain),
    mid = meshMask(mesh, 45);
  return {
    topology: auditTopology(mesh),
    sections: inspectLayers(mesh),
    screen: { pixels: [W, H], pixels_per_mm: px },
    cat_0: compare(c, meshMask(mesh, 0)),
    mountain_90: compare(m, meshMask(mesh, 90)),
    mid_45_vs_cat: compare(c, mid),
    mid_45_vs_mountain: compare(m, mid),
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(measure(await loadSolid()), null, 2));
