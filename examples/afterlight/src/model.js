export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const mix = (a, b, f) => a + (b - a) * f;
export function ramp(t, a, b) {
  const u = clamp((t - a) / (b - a));
  return u * u * (3 - 2 * u);
}
export function interval(rows, t) {
  let l = 0,
    r = rows.length - 1;
  while (r - l > 1) {
    let m = (l + r) >> 1;
    if (rows[m][0] <= t) l = m;
    else r = m;
  }
  return [l, clamp((t - rows[l][0]) / (rows[r][0] - rows[l][0]))];
}
export function sample(rows, t) {
  const [n, f] = interval(rows, t);
  return rows[n].map((v, i) => mix(v, rows[n + 1][i], f));
}
export const runtime = 46;
export const beats = [0, 4, 9, 13.5, 17, 25, 32, 39, 46];
export const captions = [
  'Still at the light',
  'The road opens',
  'Looking back',
  'A second suspended',
  'Outside the frame',
  'A line of light',
  'The last crossing',
  'Back on the road',
];
export function demoTrace() {
  const rows = [];
  let y = 0;
  for (let i = 0; i <= 960; i++) {
    const t = i / 30;
    const v =
      (10.7 + 1.7 * Math.sin(t * 0.62)) *
      ramp(t, 1.5, 5) *
      (1 - ramp(t, 9, 12) + ramp(t, 14, 17)) *
      (1 - ramp(t, 27, 31));
    y += v / 30;
    rows.push([t, v * 3.6, y, 0, y]);
  }
  return rows;
}
export function story(t, spans, duration, lowMotion = false) {
  const [[start, end], [b, c]] = spans;
  const freeze = mix(start, end, 0.62),
    late = mix(b, c, 0.57);
  const moment = clamp(t, 0, runtime);
  const lead = Math.max(0, freeze - 9.5);
  let source, angle;
  if (moment < 4) {
    source = lead >= 15 ? lead - 15 + moment : 0;
    angle = -0.04 + ramp(moment, 0, 4) * 0.27;
  } else if (moment < 13.5) {
    source = lead + ((freeze - lead) * (moment - 4)) / 9.5;
    angle = 1 - ramp(moment, 4, 6.8);
    if (moment >= 7) angle = -2 * ramp(moment, 7, 10.9);
  } else if (moment < 25) {
    source = freeze;
    angle = 2;
  } else if (moment < 33) {
    source = mix(freeze, late, ramp(moment, 25, 33));
    angle = 2;
  } else {
    source = mix(late, duration - 0.05, clamp((moment - 36) / 10));
    angle = 2 - ramp(moment, 41.5, 45.5) * 2;
  }
  const shot = moment < 29 ? 0 : 1;
  const space = ramp(moment, 13.5, 16.4) * (1 - ramp(moment, 37.1, 40));
  const aerial = ramp(moment, 23.4, 26.5) * (1 - ramp(moment, 31, 34));
  let orbit = shot === 0 ? ramp(moment, 16, 22) : 1 - ramp(moment, 33, 37.8);
  const phase = beats.slice(0, -1).findLastIndex((start) => moment >= start);
  if (lowMotion) {
    angle = Math.round(angle);
    orbit = orbit > 0.45 ? 1 : 0;
  }
  return {
    source: clamp(source, 0, duration - 0.01),
    angle,
    space,
    aerial,
    orbit,
    shot,
    phase,
    azimuth: lowMotion ? 0.65 : 0.15 + 1.9 * clamp((moment - 16) / 10),
    elevation: lowMotion ? 0.45 : mix(0.2, 1.49, ramp(moment, 20, 26)) * (1 - ramp(moment, 31, 38)),
    lift: lowMotion ? 0 : ramp(moment, 21, 26) * (1 - ramp(moment, 31, 35)),
  };
}
export function unpack(b64) {
  const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (!data.length || data.length % 9) throw new Error('Invalid point payload');
  const dv = new DataView(data.buffer),
    n = data.length / 9;
  const xyz = new Float32Array(n * 3),
    rgb = new Uint8Array(n * 3);
  for (let j = 0; j < n; j++)
    for (let k = 0; k < 3; k++) {
      xyz[j * 3 + k] = dv.getInt16(j * 9 + 2 * k, true) / 100;
      rgb[j * 3 + k] = data[j * 9 + 6 + k];
    }
  return { xyz, rgb };
}
export function closestShot(spans, t) {
  return Math.abs(t - clamp(t, ...spans[0])) <= Math.abs(t - clamp(t, ...spans[1])) ? 0 : 1;
}
export const clock = (t) =>
  String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(Math.floor(t % 60)).padStart(2, '0');
