import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { cat, mountain } from '../src/targets.js';
import { BENCH } from '../src/optics.js';
import { loadSolid } from './measure.mjs';
import { horizontalSegments } from '../src/mesh.js';

const mesh = await loadSolid();
// At a small height above the print bed, intersect the actual STL with a
// horizontal plane. The resulting line segments are the alignment footprint.
const x = 85,
  y = 136,
  wall = y - BENCH.screenDistance;
const line = (x1, y1, x2, y2, extra = '') =>
  '<line x1="' +
  x1 +
  '" y1="' +
  y1 +
  '" x2="' +
  x2 +
  '" y2="' +
  y2 +
  '" ' +
  extra +
  '/>';
const caption = (x, y, str, size = 3.15, color = '#2d3830') =>
  '<text x="' +
  x +
  '" y="' +
  y +
  '" font-size="' +
  size +
  '" fill="' +
  color +
  '">' +
  str +
  '</text>';
const shape = (pts, cx, by) =>
  '<polygon fill="#d6c5a1" points="' +
  pts
    .map(([px, py]) => (cx + px).toFixed(3) + ',' + (by - py).toFixed(3))
    .join(' ') +
  '"/>';
let svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 210 297"><g font-family="PingFang SC,Microsoft YaHei,sans-serif">';
svg +=
  caption(12, 17, '山眠 · 桌面投影定位纸', 6.2) +
  caption(12, 24, '一物两影　/　A4 实际尺寸 100%', 3.4) +
  caption(149, 17, 'InnoSage Labs', 3.2);
svg += caption(
  12,
  36,
  '整张纸平铺桌面。物体接触桌面的底形与浅色轮廓重合时，正面投影应为猫。',
  3.35,
);
svg += caption(
  12,
  43,
  '把描图纸或白卡竖在屏幕线上。将单点光源放在灯轴延长线上，光心高出桌面 30 mm。',
  3.35,
);
svg += caption(
  12,
  50,
  '从正上方看，把雕塑绕中心顺时针转四分之一圈，投影变为「山」。全程固定灯和屏幕。',
  3.35,
);
svg +=
  '<g stroke="#a84d35" stroke-width=".48">' +
  line(19, wall, 150, wall) +
  '</g>' +
  caption(19, wall - 3, '立屏位置', 3.2);
svg +=
  '<g fill="none" stroke="#998b73" stroke-width=".25" stroke-dasharray="1.4 1.2">' +
  line(x, wall, x, 182) +
  '<circle cx="' +
  x +
  '" cy="' +
  y +
  '" r="33"/></g>';
svg +=
  '<g fill="none" stroke="#897556" stroke-width=".47">' +
  horizontalSegments(mesh, 0.12)
    .map(([a, b]) => line(x + a[0], y - a[1], x + b[0], y - b[1]))
    .join('') +
  '</g>';
svg +=
  '<g stroke="#a84d35" stroke-width=".36">' +
  line(x - 4, y, x + 4, y) +
  line(x, y - 4, x, y + 4) +
  line(x, y + 36, x, y + 44) +
  '</g>';
svg +=
  caption(22, y + 1, '底形 · 0°', 3.5) +
  caption(x + 4, y + 40, '灯轴向前延长', 3);
svg +=
  caption(144, 96, '模型高　60 mm', 3.3) +
  caption(144, 104, '中心到屏　65 mm', 3.3) +
  caption(144, 112, '台灯到中心　350 mm', 3.2) +
  caption(144, 120, '平行光可用远处小光源', 3.1);
svg +=
  caption(144, 144, '侧量高度和距离，', 3.1) +
  caption(144, 151, '从灯这一侧看屏面。', 3.1);
svg +=
  caption(12, 193, '平行光下的一比一目标剪影', 4.6) +
  caption(
    12,
    200,
    '可把这部分另印剪下，与屏上的方向比照。近距台灯会放大影子。',
    3.15,
  );
svg +=
  shape(cat, 53, 268) +
  shape(mountain, 150, 268) +
  caption(20, 275, '0°　猫', 3.4) +
  caption(133, 275, '90°　山', 3.4);
svg +=
  '<g stroke="#454b40" stroke-width=".22">' +
  line(12, 286, 62, 286) +
  line(12, 284.5, 12, 287.5) +
  line(62, 284.5, 62, 287.5) +
  '</g>' +
  caption(66, 287, '校准线 50 mm', 3.0) +
  '</g></svg>';
const dir = fileURLToPath(new URL('../public/sample/', import.meta.url));
await mkdir(dir, { recursive: true });
const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || (existsSync(mac) ? mac : undefined),
});
try {
  const page = await browser.newPage();
  await page.setContent(
    '<meta charset="UTF-8"><style>@page{size:210mm 297mm;margin:0}*{margin:0}svg{display:block}</style>' +
      svg,
  );
  await page.pdf({
    path: dir + 'light-bench.pdf',
    preferCSSPageSize: true,
    printBackground: true,
    margin: { top: 0, bottom: 0, left: 0, right: 0 },
  });
} finally {
  await browser.close();
}
