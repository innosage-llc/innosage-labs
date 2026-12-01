/** All lengths are millimetres, shared by the scene and the printed mechanism. */
export const CARD = Object.freeze({
  width: 118,
  leaf: 76,
  artWidth: 110,
  artHeight: 61.875,
  stock: 0.42,
});
export const FPS = 30;
export const SECONDS = 5;
export const FRAME_COUNT = FPS * SECONDS;
export const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
const pixelPath = (points) => points.map(([x, y]) => [x / 1672, y / 941]);
const rect = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

const stall = pixelPath([
  [0, 0],
  [1217, 0],
  [1217, 123],
  [1220, 137],
  [1218, 220],
  [1192, 232],
  [1190, 805],
  [1185, 824],
  [1185, 941],
  [0, 941],
]);
// A narrow sole keeps the stool and table connected along the fold.
const table = pixelPath([
  [0, 673],
  [41, 671],
  [41, 539],
  [50, 529],
  [88, 514],
  [129, 503],
  [139, 482],
  [158, 473],
  [182, 473],
  [199, 480],
  [213, 502],
  [247, 507],
  [289, 520],
  [316, 533],
  [317, 570],
  [307, 584],
  [311, 658],
  [306, 666],
  [440, 662],
  [472, 667],
  [482, 679],
  [477, 702],
  [468, 722],
  [470, 915],
  [495, 748],
  [478, 742],
  [476, 717],
  [485, 709],
  [625, 695],
  [663, 697],
  [720, 709],
  [732, 717],
  [735, 738],
  [720, 748],
  [741, 941],
  [0, 941],
]);
const handle = pixelPath([
  [147, 501],
  [153, 488],
  [166, 484],
  [182, 484],
  [194, 492],
  [200, 501],
  [175, 498],
]);
const stoolGap = pixelPath([
  [507, 756],
  [540, 759],
  [528, 850],
  [493, 862],
]);
const tableGap = pixelPath([
  [88, 857],
  [287, 858],
  [298, 924],
  [87, 924],
]);
const canopy = pixelPath([
  [104, 17],
  [1167, 17],
  [1220, 137],
  [1218, 215],
  [1192, 211],
  [1154, 205],
  [1122, 213],
  [1093, 216],
  [1069, 210],
  [1045, 205],
  [1015, 209],
  [982, 219],
  [943, 218],
  [919, 210],
  [881, 204],
  [852, 211],
  [828, 219],
  [790, 216],
  [751, 207],
  [724, 205],
  [692, 211],
  [666, 220],
  [636, 215],
  [607, 206],
  [572, 207],
  [542, 217],
  [512, 221],
  [477, 216],
  [448, 207],
  [415, 206],
  [386, 217],
  [352, 220],
  [318, 211],
  [284, 204],
  [253, 211],
  [226, 219],
  [192, 218],
  [166, 210],
  [138, 205],
  [106, 211],
]);

export function paperPart(id, outline, depth, stock, holes = []) {
  return { id, outline, holes, depth, stock };
}
export function breakfastParts() {
  return {
    back: paperPart('back', rect, 0, CARD.stock),
    mid: paperPart('mid', stall, 9, 0.33),
    near: paperPart('near', table, 19, 0.33, [handle, stoolGap, tableGap]),
    canopy: paperPart('canopy', canopy, 9, 0.24),
  };
}
export function contourPeak(points) {
  return CARD.artHeight * (1 - Math.min(...points.map((p) => p[1])));
}
export function bounds(poly) {
  const xs = poly.map((p) => p[0]),
    ys = poly.map((p) => p[1]);
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}
export function hinges(part, parentDepth) {
  const box = bounds(part.outline);
  const u = box.left + (box.right - box.left) * 0.18;
  // One return link is sufficient for a parallel lift; two spaced links reduce twist.
  return [u, box.left + (box.right - box.left) * 0.82].map((x) => {
    const hits = [];
    function intersections(path) {
      for (let i = 0; i < path.length; i++) {
        const a = path[i],
          b = path[(i + 1) % path.length];
        if (a[0] > x !== b[0] > x)
          hits.push(a[1] + ((x - a[0]) * (b[1] - a[1])) / (b[0] - a[0]));
      }
    }
    intersections(part.outline);
    part.holes.forEach(intersections);
    hits.sort((a, b) => a - b);
    let best = [0, 0];
    for (let i = 0; i + 1 < hits.length; i += 2) {
      if (hits[i + 1] - hits[i] > best[1] - best[0])
        best = [hits[i], hits[i + 1]];
    }
    const height =
      (1 - (best[0] + (best[1] - best[0]) * 0.59)) * CARD.artHeight;
    return {
      x: (x - 0.5) * CARD.artWidth,
      height,
      parentDepth,
      span: part.depth - parentDepth,
    };
  });
}
export function foldPoint(height, depth, degrees) {
  const radians = (degrees * Math.PI) / 180;
  return {
    y: height * Math.sin(radians),
    z: depth + height * Math.cos(radians),
  };
}
export function cubic01(x) {
  x = clamp(x, 0, 1);
  return x * x * (3 - 2 * x);
}

// Each key is angle, yaw, camera elevation, framed width, target x/y/z.
// Last key repeats the first exactly, so the end and start join even after encoding.
const opening = [8, -0.04, 1.2, 155, 0, 5, 35];
const shots = [
  [0, opening],
  [0.08, [9, -0.025, 1.14, 149, 0, 6, 34]],
  [0.35, [87, 0.39, 0.46, 148, 1, 27, 20]],
  [0.51, [90, 0.49, 0.32, 123, -1, 28, 15]],
  [0.71, [90, 0.12, 0.1, 41, -22, 36, 10]],
  [0.77, [90, 0.09, 0.11, 39, -22.5, 36, 10]],
  [0.88, [74, 0.23, 0.55, 142, 0, 24, 23]],
  [1, opening],
];
export function filmPose(t) {
  t = clamp(t, 0, 1);
  const i = shots.findIndex(([time]) => time >= t);
  if (i <= 0 || t === 1) return [...opening];
  const [ta, a] = shots[i - 1],
    [tb, b] = shots[i];
  const k = cubic01((t - ta) / (tb - ta));
  return b.map((v, j) => a[j] + (v - a[j]) * k);
}

// Find one continuous high-contrast edge near the requested cut line.
// Constrain the slope so a real pair of scissors can follow the printed pattern.
export function findRidge(gray, w, h, level) {
  const center = clamp(level, 0.15, 0.86) * (h - 1);
  const band = Math.max(3, Math.floor(h * 0.17));
  const lo = Math.max(2, Math.floor(center - band)),
    hi = Math.min(h - 3, Math.ceil(center + band));
  const link = new Int16Array(w * h);
  let last = new Float64Array(h),
    current = new Float64Array(h);
  last.fill(Infinity);
  for (let y = lo; y <= hi; y++) last[y] = 0;
  for (let x = 0; x < w; x++) {
    current.fill(Infinity);
    for (let y = lo; y <= hi; y++) {
      let prior = y,
        cost = last[y];
      for (
        let prev = Math.max(lo, y - 2);
        prev <= Math.min(hi, y + 2);
        prev++
      ) {
        const p = last[prev] + Math.abs(prev - y) * 11;
        if (p < cost) {
          cost = p;
          prior = prev;
        }
      }
      const grad = Math.abs(gray[(y + 1) * w + x] - gray[(y - 1) * w + x]);
      current[y] = cost + (y - center) ** 2 * 0.67 - grad;
      link[x * h + y] = prior;
    }
    [last, current] = [current, last];
  }
  let best = lo;
  for (let y = lo + 1; y <= hi; y++) if (last[y] < last[best]) best = y;
  const path = new Array(w);
  for (let x = w - 1; x >= 0; x--) {
    path[x] = [x / (w - 1), best / (h - 1)];
    best = link[x * h + best];
  }
  return path.filter((_, i) => i % 2 === 0 || i === w - 1);
}
export function customParts(gray, w, h, near, mid) {
  const midLine = findRidge(gray, w, h, clamp(mid, 0.15, 0.74));
  const nearLine = findRidge(gray, w, h, clamp(near, 0.27, 0.87)).map(
    ([x, y], i) => [x, Math.min(0.97, Math.max(y, midLine[i][1] + 0.09))],
  );
  const close = (line) => [...line, [1, 1], [0, 1]];
  return {
    back: paperPart('back', rect, 0, CARD.stock),
    mid: paperPart('mid', close(midLine), 9, 0.33),
    near: paperPart('near', close(nearLine), 19, 0.33),
  };
}
