import breakfastUrl from '../assets/breakfast.jpg';
import stallUrl from '../assets/storefront.jpg';
import laneUrl from '../assets/lane.jpg';
import { CARD, breakfastParts, customParts } from './model.js';

function canvas(width, height) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}
async function loadImage(src) {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}
function crop(image, w = 1440, h = 810) {
  const out = canvas(w, h),
    g = out.getContext('2d');
  const scale = Math.max(w / image.width, h / image.height);
  const dw = image.width * scale,
    dh = image.height * scale;
  g.drawImage(image, (w - dw) / 2, (h - dh) / 2, dw, dh);
  return out;
}
let cached;
export async function sampleArt() {
  cached ??= Promise.all([breakfastUrl, stallUrl, laneUrl].map(loadImage))
    .then((list) => list.map((i) => crop(i)))
    .catch((error) => {
      cached = null;
      throw error;
    });
  const [photo, middle, back] = await cached;
  return {
    photo,
    images: { near: photo, mid: middle, back, canopy: middle },
    parts: breakfastParts(),
    isSample: true,
  };
}
export async function photoSource(file) {
  if (!file || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
    throw new Error('请选择 JPEG、PNG 或 WebP 照片');
  const url = URL.createObjectURL(file);
  try {
    return crop(await loadImage(url));
  } finally {
    URL.revokeObjectURL(url);
  }
}
function luminance(photo, w, h) {
  const pix = crop(photo, w, h).getContext('2d').getImageData(0, 0, w, h).data;
  return Uint8Array.from(
    { length: w * h },
    (_, i) =>
      0.2126 * pix[4 * i] + 0.7152 * pix[4 * i + 1] + 0.0722 * pix[4 * i + 2],
  );
}
// Bleed the last visible row underneath each receding cut. This keeps the new
// paper edge clean as it rotates, without inventing a hidden side of the photo.
function bleedBelow(photo, outline) {
  const out = crop(photo, photo.width, photo.height),
    g = out.getContext('2d');
  const path = outline.slice(0, -2);
  let segment = 0;
  for (let x = 0; x < out.width; x += 2) {
    const u = x / out.width;
    while (segment < path.length - 2 && path[segment + 1][0] < u) segment++;
    const a = path[segment],
      b = path[segment + 1];
    const y = Math.max(
      1,
      Math.floor(
        (a[1] + ((b[1] - a[1]) * (u - a[0])) / (b[0] - a[0])) * out.height,
      ),
    );
    g.drawImage(photo, x, Math.max(0, y - 4), 2, 3, x, y, 2, out.height - y);
  }
  return out;
}
export function userArt(photo, near = 0.68, mid = 0.38) {
  const parts = customParts(luminance(photo, 81, 67), 81, 67, near, mid);
  return {
    photo,
    isSample: false,
    parts,
    images: {
      near: photo,
      mid: bleedBelow(photo, parts.near.outline),
      back: bleedBelow(photo, parts.mid.outline),
    },
  };
}
export function rasterPart(art, id) {
  const part = art.parts[id],
    texture = art.images[id];
  const out = canvas(texture.width, texture.height),
    g = out.getContext('2d');
  g.beginPath();
  for (const ring of [part.outline, ...part.holes]) {
    ring.forEach(([x, y], i) =>
      g[i ? 'lineTo' : 'moveTo'](x * out.width, y * out.height),
    );
    g.closePath();
  }
  g.clip('evenodd');
  g.drawImage(texture, 0, 0);
  return out;
}
const paper = '#f5e8cf',
  ink = '#303d34',
  red = '#a23d2d';
function fitText(g, text, x, y, max, initial, font) {
  let size = initial;
  do {
    g.font = font(size);
    size -= 2;
  } while (g.measureText(text).width > max && size > 9);
  g.fillText(text, x, y, max);
}
export function cardSurfaces(art, title) {
  const W = 1416,
    H = Math.round((W * CARD.leaf) / CARD.width),
    s = W / CARD.width;
  const base = canvas(W, H),
    back = canvas(W, H),
    cover = canvas(W, H);
  for (const c of [base, back, cover]) {
    const g = c.getContext('2d');
    g.fillStyle = paper;
    g.fillRect(0, 0, W, H);
  }
  const margin = ((CARD.width - CARD.artWidth) * s) / 2,
    aw = CARD.artWidth * s,
    ah = CARD.artHeight * s;
  const bg = back.getContext('2d');
  bg.drawImage(art.images.back, margin, H - ah, aw, ah);
  bg.fillStyle = ink;
  bg.font = '23px Georgia, serif';
  bg.fillText('PAPER STREET', margin, 53);
  bg.textAlign = 'right';
  bg.font = '21px Georgia, serif';
  bg.fillText('InnoSage Labs', W - margin, 53);
  bg.strokeStyle = '#ba9d78';
  bg.lineWidth = 1.5;
  bg.beginPath();
  bg.moveTo(margin, 74);
  bg.lineTo(W - margin, 74);
  bg.stroke();
  const floor = base.getContext('2d');
  const ground = art.isSample ? art.images.back : art.photo;
  floor.drawImage(
    ground,
    0,
    ground.height * 0.9,
    ground.width,
    ground.height * 0.1,
    margin,
    0,
    aw,
    36 * s,
  );
  const wash = floor.createLinearGradient(0, 23 * s, 0, 37 * s);
  wash.addColorStop(0, 'rgba(245,232,207,0)');
  wash.addColorStop(1, paper);
  floor.fillStyle = wash;
  floor.fillRect(margin, 23 * s, aw, 14 * s);
  floor.fillStyle = ink;
  fitText(
    floor,
    title,
    margin,
    58 * s,
    aw * 0.78,
    81,
    (n) => '500 ' + n + 'px "Songti SC","Noto Serif CJK SC",serif',
  );
  floor.fillStyle = red;
  floor.fillRect(margin, 62.7 * s, 4.5 * s, 3.6);
  floor.fillStyle = ink;
  floor.font = '22px Georgia,serif';
  floor.fillText('PAPER STREET', margin, 69 * s);
  // A postmark belongs to the object; its scale also makes the miniature readable.
  floor.save();
  floor.translate(W - margin - 8 * s, 57 * s);
  floor.rotate(-0.16);
  floor.strokeStyle = red;
  floor.lineWidth = 2.6;
  for (const r of [64, 59]) {
    floor.beginPath();
    floor.arc(0, 0, r, 0, 2 * Math.PI);
    floor.stroke();
  }
  floor.fillStyle = red;
  floor.font = '44px "Songti SC",serif';
  floor.textAlign = 'center';
  floor.fillText('景', 0, 10);
  floor.font = '10px Georgia,serif';
  floor.fillText('PAPER  POST', 0, 31);
  floor.restore();

  const face = cover.getContext('2d');
  face.drawImage(art.photo, margin, margin, aw, ah);
  face.fillStyle = ink;
  fitText(
    face,
    title,
    margin,
    H - 29,
    aw * 0.65,
    35,
    (n) => n + 'px "Songti SC",serif',
  );
  face.textAlign = 'right';
  face.font = '21px Georgia,serif';
  face.fillText('PAPER STREET', W - margin, H - 29);
  return { base, back, cover };
}
export function titleText(value) {
  return (
    Array.from(String(value || '').trim())
      .slice(0, 28)
      .join('') || '纸上街巷'
  );
}
