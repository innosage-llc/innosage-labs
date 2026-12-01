import solid from './solid.json';
import { StudioView } from './studio-view.js';
import { shadowPath } from './optics.js';

const ink = '#342e29',
  oxide = '#a44834',
  paper = '#f4e6c5';
const serif = '"Songti SC","Noto Serif CJK SC",Georgia,serif',
  mono = '"SF Mono",Menlo,Consolas,monospace';
function grain() {
  const c = document.createElement('canvas');
  c.width = c.height = 192;
  const g = c.getContext('2d'),
    bits = g.createImageData(192, 192);
  let seed = 1928;
  for (let i = 0; i < bits.data.length; i += 4) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    bits.data[i] = 91;
    bits.data[i + 1] = 58;
    bits.data[i + 2] = 32;
    bits.data[i + 3] = (seed >>> 24) % 15;
  }
  g.putImageData(bits, 0, 0);
  return c;
}
function paperScreen(g, x, y, w, h, path, angle, light, pattern) {
  g.save();
  g.translate(x, y);
  g.beginPath();
  g.rect(0, 0, w, h);
  g.clip();
  const bg = g.createRadialGradient(
    w * 0.43,
    h * 0.42,
    2,
    w * 0.45,
    h * 0.44,
    Math.max(w, h) * 0.84,
  );
  bg.addColorStop(0, '#fff2cd');
  bg.addColorStop(0.53, '#f1dfb4');
  bg.addColorStop(1, '#cbaa80');
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  g.fillStyle = pattern;
  g.fillRect(0, 0, w, h);
  const small = Math.min(w, h),
    pad = Math.max(12, small * 0.06),
    labelSize = Math.max(9, small * 0.032);
  g.strokeStyle = 'rgba(116,89,53,.39)';
  g.lineWidth = Math.max(0.7, small * 0.0015);
  // The marginal scale stays stationary when the lamp changes or the work turns.
  const scale = Math.min((w - pad * 3) / 77, (h - pad * 3.4) / 78),
    base = h * 0.53 + 30 * scale;
  const gx = w - pad * 1.05;
  g.beginPath();
  for (let mm = 0; mm <= 60; mm += 5) {
    const v = base - mm * scale;
    const length = ((mm % 10 ? 2.2 : 4.8) * small) / 360;
    g.moveTo(gx - length, v);
    g.lineTo(gx, v);
  }
  g.stroke();
  g.fillStyle = '#765f47';
  g.textAlign = 'right';
  g.font = Math.max(7, small * 0.021) + 'px ' + mono;
  g.fillText('mm', gx, base + small * 0.04);
  g.textAlign = 'left';
  g.fillStyle = ink;
  g.font = labelSize + 'px ' + serif;
  g.fillText('投影屏', pad, pad + labelSize * 0.6);
  g.textAlign = 'right';
  g.font = labelSize + 'px ' + mono;
  g.fillStyle = oxide;
  g.fillText(
    Math.round(angle).toString().padStart(2, '0') + '°',
    w - pad,
    pad + labelSize * 0.6,
  );
  g.save();
  g.translate(w * 0.48, base);
  g.scale(scale, scale);
  // A small penumbra belongs to the same optical silhouette as the umbra.
  g.shadowColor = 'rgba(83,57,39,.31)';
  g.shadowBlur = Math.max(1, small * (light === 'lamp' ? 0.007 : 0.0028));
  g.shadowOffsetX = 0.6;
  g.shadowOffsetY = 1.0;
  g.fillStyle = light === 'lamp' ? '#494039' : '#38352e';
  g.fill(path);
  g.restore();
  g.restore();
}
export class Bench {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d', { alpha: false });
    if (!this.g) throw new Error('需要 Canvas 2D 支持。');
    this.studio = new StudioView(solid);
    this.grain = this.g.createPattern(grain(), 'repeat');
    this.cache = {};
  }
  draw(angle, light = 'parallel', options = {}) {
    const g = this.g,
      w = this.canvas.width,
      h = this.canvas.height,
      film = Boolean(options.film),
      t = options.t || 0;
    const portrait = film || w / h < 1.16;
    const cut = portrait
      ? Math.round(h * (film ? 0.54 : 0.52))
      : Math.round(w * 0.51);
    const object = portrait
      ? { x: 0, y: cut, w, h: h - cut }
      : { x: 0, y: 0, w: cut, h };
    const screen = portrait
      ? { x: 0, y: 0, w, h: cut }
      : { x: cut, y: 0, w: w - cut, h };
    const cached = this.cache;
    if (cached.angle !== angle || cached.light !== light) {
      cached.path = shadowPath(solid, angle, light);
      cached.angle = angle;
      cached.light = light;
    }
    const stage = this.studio.render(
      object.w,
      object.h,
      angle,
      film ? Math.sin(Math.PI * t) : 0,
      film,
    );
    g.drawImage(stage, object.x, object.y, object.w, object.h);
    paperScreen(
      g,
      screen.x,
      screen.y,
      screen.w,
      screen.h,
      cached.path,
      angle,
      light,
      this.grain,
    );
    const s = Math.min(object.w, object.h),
      p = s * 0.058;
    g.save();
    g.translate(object.x, object.y);
    g.fillStyle = '#f4eacf';
    g.textAlign = 'left';
    g.font = Math.max(9, s * 0.032) + 'px ' + serif;
    g.fillText('铸件', p, p + s * 0.017);
    if (film) {
      g.textBaseline = 'alphabetic';
      g.fillStyle = paper;
      g.font = '500 ' + Math.round(s * 0.083) + 'px ' + serif;
      g.fillText('山眠', p, object.h - p * 1.06);
      g.font = Math.round(s * 0.022) + 'px ' + mono;
      g.fillStyle = '#e7c598';
      g.textAlign = 'right';
      g.fillText('DOUBLE EXPOSURE', object.w - p, object.h - p * 1.06);
    }
    g.restore();
  }
  dispose() {
    this.studio.dispose();
  }
}
