import { createServer } from 'vite';
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    'stills-only': { type: 'boolean' },
    light: { type: 'string', default: 'parallel' },
  },
});
if (!['parallel', 'lamp'].includes(values.light))
  throw new Error('Use --light parallel or --light lamp');
const root = fileURLToPath(new URL('..', import.meta.url)),
  dir = resolve(values.out || join(root, 'public/sample'));
await mkdir(dir, { recursive: true });
const server = await createServer({
  root,
  logLevel: 'error',
  server: { port: 0, host: '127.0.0.1' },
});
let browser;
try {
  await server.listen();
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({
    executablePath:
      process.env.CHROME_BIN || (existsSync(mac) ? mac : undefined),
    args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage(),
    errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (/Shader Error|program not valid/.test(m.text())) errors.push(m.text());
  });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port);
  const jpeg = await page.evaluate(async (light) => {
    const { Bench } = await import('/src/bench.js');
    const c = document.createElement('canvas');
    c.width = 1200;
    c.height = 710;
    const bench = new Bench(c);
    try {
      const imgs = [];
      for (const angle of [0, 45, 90]) {
        bench.draw(angle, light);
        imgs.push(c.toDataURL('image/jpeg', 0.94).split(',')[1]);
      }
      return imgs;
    } finally {
      bench.dispose();
    }
  }, values.light);
  if (errors.length) throw new Error(errors.join('\n'));
  for (const [i, name] of ['cat', 'turn', 'mountain'].entries())
    await writeFile(join(dir, name + '.jpg'), Buffer.from(jpeg[i], 'base64'));
  if (!values['stills-only']) {
    const film = await page.evaluate(async (light) => {
      const { makeFilm } = await import('/src/film.js');
      const blob = await makeFilm(light);
      return await new Promise((ok, bad) => {
        const reader = new FileReader();
        reader.onerror = bad;
        reader.onload = () => ok(reader.result.split(',')[1]);
        reader.readAsDataURL(blob);
      });
    }, values.light);
    if (errors.length) throw new Error(errors.join('\n'));
    await writeFile(
      join(dir, 'double-exposure.mp4'),
      Buffer.from(film, 'base64'),
    );
  }
  console.log('Rendered to ' + dir);
} finally {
  await browser?.close();
  await server.close();
}
