import { clamp, mix, sample } from './model.js';

// A diagram of distance and speed. Every luminous thread has the same XY
// footprint. Its elevation and brightness are functions of displayed speed.
export function lightTrail(canvas, trace, synthetic) {
  const ctx = canvas.getContext('2d'),
    bg = document.createElement('canvas'),
    ink = bg.getContext('2d');
  const journey = trace.filter((p, i) => i === 0 || p[2] - trace[i - 1][2] > 0.0001);
  const rows = journey.filter((p, i) => i % Math.max(1, Math.round(journey.length / 800)) === 0);
  const xy = (row) => (synthetic ? [row[4], 0] : [-row[3], row[4]]);
  const xs = rows.map((p) => xy(p)[0]),
    ys = rows.map((p) => xy(p)[1]);
  const mx = (Math.max(...xs) + Math.min(...xs)) / 2,
    my = (Math.max(...ys) + Math.min(...ys)) / 2;
  const topSpeed = Math.max(...rows.map((r) => r[1])) || 1;
  let w,
    h,
    s,
    angle = 0,
    vertical,
    base = [],
    zoom = 1;
  const random = (i) => Math.sin(i * 223.731 + 31.822) * 0.5 + 0.5;
  function project(p) {
    const [x, y] = xy(p);
    const dx = x - mx,
      dy = y - my;
    const a = angle + (vertical ? 1.3 : -0.26);
    return [
      w * 0.5 + s * (dx * Math.cos(a) + dy * Math.sin(a)),
      h * 0.53 + s * (dx * Math.sin(a) - dy * Math.cos(a)) * 0.84,
    ];
  }
  function line(g, ps, c, width) {
    g.strokeStyle = c;
    g.lineWidth = width;
    g.beginPath();
    for (const [x, y] of ps) g.lineTo(x, y);
    g.stroke();
  }
  function paintBase() {
    vertical = w < h * 1.05;
    ink.fillStyle = '#060a14';
    ink.fillRect(0, 0, w, h);
    s = 1;
    const coords = rows.map(project);
    s =
      zoom *
      Math.min(
        (w * 0.4) / Math.max(1, ...coords.map((p) => Math.abs(p[0] - w / 2))),
        (h * 0.285) / Math.max(1, ...coords.map((p) => Math.abs(p[1] - h * 0.53))),
      );
    const radius = Math.min(w, h);
    const glow = ink.createRadialGradient(
      w * 0.5,
      h * 0.48,
      0,
      w * 0.5,
      h * 0.48,
      0.6 * Math.max(w, h),
    );
    glow.addColorStop(0, '#15283b');
    glow.addColorStop(1, '#040610');
    ink.fillStyle = glow;
    ink.fillRect(0, 0, w, h);
    ink.fillStyle = '#9ac8fa40';
    const grid = radius / 29;
    for (let x = 0; x < w + 1; x += grid)
      for (let y = 0; y < h; y += grid) ink.fillRect(x, y, 1.3, 1.3);
    base = rows.map(project);
    // Repeated, parallel traces on either side keep the travel direction visible.
    const offsets = base.map(([x, y], i) => {
      const p = base[Math.max(0, i - 2)],
        q = base[Math.min(base.length - 1, i + 2)];
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      return [(q[1] - p[1]) / d, (p[0] - q[0]) / d];
    });
    const amplitude = radius * 0.092;
    for (let k = -34; k <= 34; k++) {
      const ps = base.map(([x, y], i) => {
        const a = (amplitude * (0.14 + (0.86 * rows[i][1]) / topSpeed) * k) / 34;
        return [x + offsets[i][0] * a, y + offsets[i][1] * a];
      });
      line(ink, ps, k % 5 === 0 ? '#669ec741' : '#6292ba18', 0.9);
      for (let i = 1; i < ps.length; i += 3) {
        const v = rows[i][1] / topSpeed;
        ink.fillStyle = 'rgba(138,208,247,' + (0.02 + random(i * 371 + k * 81) * v * 0.6) + ')';
        ink.fillRect(...ps[i], 1.25, 1.25);
      }
    }
    for (let i = 1; i < base.length; i++) {
      const a = rows[i][1] / topSpeed;
      ink.shadowColor = '#6acbff';
      ink.shadowBlur = 12 * a;
      line(ink, [base[i - 1], base[i]], 'rgba(161,225,255,' + (0.33 + 0.65 * a) + ')', 1 + 2.3 * a);
    }
    ink.shadowBlur = 0;
  }
  function size(width, height) {
    const d = Math.min(devicePixelRatio, 1.6);
    w = canvas.width = bg.width = Math.round(width * d);
    h = canvas.height = bg.height = Math.round(height * d);
    paintBase();
  }
  function render(t, time, quiet) {
    const current = sample(trace, t),
      dist = current[2],
      pt = project(current);
    ctx.drawImage(bg, 0, 0);
    const prefix = base.filter((p, i) => rows[i][2] <= dist);
    const trail = prefix.concat([pt]);
    ctx.shadowColor = '#ff6739';
    ctx.shadowBlur = 15;
    line(ctx, trail, '#ff633899', 6);
    line(ctx, trail, '#ffd192', 2);
    ctx.shadowBlur = 0;
    const u = Math.min(w, h) / 740;
    for (let i = 0; i < prefix.length; i++) {
      const speed = rows[i][1] / topSpeed;
      const beat = Math.sin(i * 0.19 - (quiet ? 0 : time * 2.6)) * 0.42 + 0.56;
      const energy = clamp(1 - (dist - rows[i][2]) / 85);
      const n = 3 + speed * 8;
      ctx.fillStyle =
        'rgba(255,' +
        Math.floor(134 + speed * 81) +
        ',124,' +
        (0.16 + 0.35 * speed + 0.39 * energy) +
        ')';
      const [x, y] = base[i];
      for (let j = 0; j < n; j++) {
        const a = (j + i) * 7.31;
        const r = (3 + 16 * speed + energy * 8) * u * random(i * 9 + j + 7) * (0.75 + beat * 0.47);
        const size = u * (0.9 + beat + energy);
        ctx.fillRect(x + Math.sin(a) * r, y + Math.cos(a) * r, size, size);
      }
    }
    for (const [point, title] of [
      [base[0], 'IN'],
      [base.at(-1), 'OUT'],
    ]) {
      ctx.strokeStyle = '#f4eadb';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(...point, 6 * u, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#fff2da';
      ctx.textAlign = 'center';
      ctx.font = '500 ' + Math.max(11, 12 * u) + 'px monospace';
      ctx.fillText(title, point[0], point[1] - 18 * u);
    }
    const g = ctx.createRadialGradient(...pt, 0, ...pt, 42 * u);
    g.addColorStop(0, '#ffb065');
    g.addColorStop(1, '#fa6f3500');
    ctx.fillStyle = g;
    ctx.fillRect(pt[0] - 43 * u, pt[1] - 43 * u, 86 * u, 86 * u);
    ctx.fillStyle = '#fffbe6';
    ctx.beginPath();
    ctx.arc(...pt, 4.8 * u, 0, Math.PI * 2);
    ctx.fill();
  }
  return {
    size,
    render,
    adjust(a, z) {
      angle = a;
      zoom = z;
      paintBase();
    },
  };
}
