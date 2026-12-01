import { jsPDF } from 'jspdf';
import { CARD, bounds, hinges } from './model.js';
import { cardSurfaces, rasterPart } from './art.js';

const { width: W, leaf: H, artWidth: AW, artHeight: AH } = CARD;
function line(pdf, x, y, xx, yy, dashed = false) {
  pdf.setLineWidth(0.18);
  pdf.setDrawColor(dashed ? '#a3482a' : '#373e3a');
  pdf.setLineDashPattern(dashed ? [1.3, 0.9] : [], 0);
  pdf.line(x, y, xx, yy);
  pdf.setLineDashPattern([], 0);
}
function label(pdf, str, x, y, size = 8, color = '#34443d') {
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(size);
  pdf.setTextColor(color);
  pdf.text(str, x, y);
}
function chinese(pdf, text, x, y, size = 3.2, maxWidth = 100) {
  // Keep vector dimensions and cut lines independent of any locally installed CJK typeface.
  const scale = 12,
    c = document.createElement('canvas'),
    probe = c.getContext('2d');
  const font =
    Math.round(size * scale) + 'px "PingFang SC","Microsoft YaHei",sans-serif';
  probe.font = font;
  const width = Math.min(
    maxWidth,
    Math.ceil(probe.measureText(text).width / scale + 0.6),
  );
  c.width = Math.max(2, Math.ceil(width * scale));
  c.height = Math.ceil(size * scale * 1.6);
  const g = c.getContext('2d');
  g.font = font;
  g.fillStyle = '#23392f';
  g.fillText(text, 0, size * scale * 1.12, c.width);
  pdf.addImage(c, 'PNG', x, y - size * 1.12, width, c.height / scale);
}
function jpeg(canvas) {
  const w = document.createElement('canvas');
  w.width = canvas.width;
  w.height = canvas.height;
  const g = w.getContext('2d');
  g.fillStyle = 'white';
  g.fillRect(0, 0, w.width, w.height);
  g.drawImage(canvas, 0, 0);
  return w.toDataURL('image/jpeg', 0.91);
}
function ring(pdf, poly, left, top) {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length];
    line(
      pdf,
      left + a[0] * AW,
      top + a[1] * AH,
      left + b[0] * AW,
      top + b[1] * AH,
    );
  }
}
function row(pdf, cn, en, x, y) {
  chinese(pdf, cn, x, y, 3, 64);
  label(pdf, en, x, y + 4.1, 6.7);
  return y + 13;
}
function titleLine(pdf, cn, en, page) {
  chinese(pdf, cn, 10, 12, 5.5, 104);
  label(pdf, en, 10, 17, 8);
  label(pdf, page + ' / 2', 188, 12, 8);
}
export function makePattern(art, title) {
  const pdf = new jsPDF({
    unit: 'mm',
    format: 'a4',
    compress: true,
    precision: 5,
  });
  pdf.setProperties({
    title: 'Paper Street - ' + title,
    author: 'InnoSage Labs',
  });
  const skin = cardSurfaces(art, title),
    x = 10,
    y = 23,
    spine = y + H;
  titleLine(pdf, '纸上街巷 · 卡体', 'PAPER STREET  /  CARD BODY', '1');
  pdf.addImage(jpeg(skin.back), 'JPEG', x, y, W, H);
  pdf.addImage(jpeg(skin.base), 'JPEG', x, spine, W, H);
  pdf.setDrawColor('#42473f');
  pdf.setLineWidth(0.2);
  pdf.roundedRect(x, y, W, H * 2, 2, 2);
  line(pdf, x, spine, x + W, spine, true);
  for (const [id, code] of [
    ['mid', 'M'],
    ['near', 'F'],
  ]) {
    const part = art.parts[id],
      box = bounds(part.outline),
      axis = spine + part.depth;
    const bodyX = (u) => x + W / 2 + (u - 0.5) * AW;
    line(pdf, bodyX(box.left), axis, bodyX(box.right), axis, true);
    label(pdf, code, bodyX(box.right) + 0.7, axis - 0.7, 6, '#8c3524');
    if (id === 'mid')
      hinges(part, 0).forEach((a, i) => {
        const px = x + W / 2 + a.x,
          py = spine - a.height;
        pdf.setDrawColor('#913723');
        pdf.setFillColor('#fff7e6');
        pdf.circle(px, py, 0.85, 'FD');
        label(pdf, code + (i + 1), px + 1.3, py + 1, 5.8, '#7d3024');
      });
  }
  chinese(pdf, '外封面 · 印刷上缘靠主折痕，粘在背板外侧', x, 193, 3.4);
  label(
    pdf,
    'Outside cover. Glue to the outside of the BACK leaf; its printed top edge touches the spine.',
    x,
    198,
    7.2,
  );
  // On the outside the artwork reads only when the card is closed. The same
  // rotation is used on the back-face material in the browser.
  pdf.addImage(jpeg(skin.cover), 'JPEG', x, 202, W, H);
  pdf.setDrawColor('#42473f');
  pdf.roundedRect(x, 202, W, H, 2, 2);
  let cy = 31;
  for (const [cn, en] of [
    ['按原尺寸打印两张 A4', 'Print both A4 pages at 100%.'],
    ['建议使用 180–220 克卡纸', 'Use 180–220 gsm cardstock.'],
    ['实线剪开，虚线压痕', 'Cut solids. Score dashed lines.'],
    ['先折主卡，再粘立片', 'Fold the base before adding flats.'],
    ['底边对齐 M、F 虚线', 'Align foot hinges with M and F.'],
    ['短撑条装在立片背后', 'Fix the return links behind each flat.'],
    ['把同编号的点连接起来', 'Match the numbered anchor marks.'],
    ['先干合一次，再压实胶片', 'Dry-fold once before setting the glue.'],
  ])
    cy = row(pdf, cn, en, 135, cy);
  const sx = 145,
    sy = 185;
  line(pdf, sx, sy, sx, sy - 24);
  line(pdf, sx, sy, sx + 38, sy);
  for (const [d, parent, h] of [
    [9, 0, 21],
    [19, 9, 12],
  ]) {
    line(pdf, sx + d, sy, sx + d, sy - h);
    line(pdf, sx + parent, sy - h, sx + d, sy - h);
  }
  label(pdf, '90 DEG / SIDE VIEW', 135, sy + 7, 7);
  chinese(pdf, '撑条保持平行于底面', 135, sy + 15, 3.1, 66);
  label(pdf, 'Check scale before cutting.', 135, 259, 8);
  line(pdf, 137, 267, 187, 267);
  line(pdf, 137, 265, 137, 269);
  line(pdf, 187, 265, 187, 269);
  label(pdf, '50 mm', 155, 274, 8);

  pdf.addPage();
  titleLine(pdf, '纸上街巷 · 零件', 'PAPER STREET  /  MOVING PARTS', '2');
  for (const [id, code, top] of [
    ['mid', 'M', 34],
    ['near', 'F', 123],
  ]) {
    const part = art.parts[id],
      foot = bounds(part.outline.filter((p) => p[1] === 1)),
      left = 12;
    label(
      pdf,
      code + ' / ' + (id === 'mid' ? 'MIDDLE FLAT' : 'FRONT FLAT'),
      left,
      top - 4,
      8.5,
    );
    const layer = rasterPart(art, id);
    pdf.addImage(jpeg(layer), 'JPEG', left, top, AW, AH);
    const x0 = left + foot.left * AW,
      x1 = left + foot.right * AW,
      bottom = top + AH,
      tab = 4;
    // The baseline is a hinge, so omit the solid line along the integral foot.
    for (let i = 0; i < part.outline.length; i++) {
      const a = part.outline[i],
        b = part.outline[(i + 1) % part.outline.length];
      if (a[1] === 1 && b[1] === 1) continue;
      line(
        pdf,
        left + a[0] * AW,
        top + a[1] * AH,
        left + b[0] * AW,
        top + b[1] * AH,
      );
    }
    for (const hole of part.holes) ring(pdf, hole, left, top);
    line(pdf, x0, bottom, x1, bottom, true);
    line(pdf, x0, bottom, x0, bottom + tab);
    line(pdf, x0, bottom + tab, x1, bottom + tab);
    line(pdf, x1, bottom + tab, x1, bottom);
    label(pdf, code + ' FOOT', x0 + 0.7, bottom + 3, 6);
    const marks = hinges(part, id === 'near' ? art.parts.mid.depth : 0).map(
      (a, i) => ({ ...a, code: code + (i + 1) }),
    );
    if (id === 'mid')
      marks.push(
        ...hinges(art.parts.near, part.depth).map((a, i) => ({
          ...a,
          code: 'F' + (i + 1),
        })),
      );
    marks.forEach((a) => {
      const px = left + AW / 2 + a.x,
        py = bottom - a.height;
      pdf.setDrawColor('#ad4632');
      pdf.setFillColor('#fff7e6');
      pdf.circle(px, py, 0.68, 'FD');
      label(pdf, a.code, px + 1, py + 0.85, 5.8, '#7d3024');
    });
  }
  const rx = 136;
  chinese(pdf, '回折撑条', rx, 35, 4);
  label(pdf, 'RETURN LINKS / 4 pieces', rx, 41, 7.8);
  let ry = 51;
  for (const [id, code] of [
    ['mid', 'M'],
    ['near', 'F'],
  ]) {
    const span =
      art.parts[id].depth - (id === 'near' ? art.parts.mid.depth : 0);
    for (let i = 1; i <= 2; i++) {
      label(pdf, code + i, rx, ry + 3, 7.5);
      const left = rx + 8,
        end = left + span + 8;
      pdf.setDrawColor('#374438');
      pdf.setLineWidth(0.2);
      pdf.rect(left, ry, end - left, 3.8);
      for (const fx of [left + 4, left + 4 + span])
        line(pdf, fx, ry, fx, ry + 3.8, true);
      ry += 12;
    }
  }
  chinese(pdf, '两端胶舌各 4 mm', rx, 112, 3.2);
  chinese(pdf, '同编号的点等高，转印至背面', rx, 120, 3.1, 67);
  if (art.parts.canopy) {
    const part = art.parts.canopy,
      box = bounds(part.outline),
      sx = 12,
      sy = 213;
    label(pdf, 'C / FOLD-OUT AWNING', sx, sy - 8, 8.5);
    const mask = rasterPart(art, 'canopy'),
      out = document.createElement('canvas');
    out.width = mask.width;
    out.height = Math.ceil(mask.height * box.bottom) + 2;
    out.getContext('2d').drawImage(mask, 0, 0);
    pdf.addImage(
      jpeg(out),
      'JPEG',
      sx,
      sy,
      AW,
      (AH * out.height) / mask.height,
    );
    const a = part.outline[0],
      b = part.outline[1],
      ax = sx + a[0] * AW,
      bx = sx + b[0] * AW,
      yy = sy + a[1] * AH;
    for (let i = 1; i < part.outline.length; i++) {
      const p = part.outline[i],
        q = part.outline[(i + 1) % part.outline.length];
      line(pdf, sx + p[0] * AW, sy + p[1] * AH, sx + q[0] * AW, sy + q[1] * AH);
    }
    line(pdf, ax, yy, bx, yy, true);
    line(pdf, ax, yy, ax, yy - 3);
    line(pdf, ax, yy - 3, bx, yy - 3);
    line(pdf, bx, yy - 3, bx, yy);
    chinese(
      pdf,
      '雨棚上缘粘在店面相同位置。打开约 30°，收卡时压平。',
      12,
      240,
      3.2,
      152,
    );
  }
  chinese(pdf, '试拍', 12, 258, 4.5);
  chinese(
    pdf,
    '先从上方拍合拢的封面，一只手把卡打开至 90°，镜头移近前景。',
    12,
    268,
    3.2,
    181,
  );
  label(
    pdf,
    'Open the card from overhead. Lower the camera to the edge of the front flat to reveal the gap.',
    12,
    276,
    8,
  );
  return pdf.output('blob');
}
