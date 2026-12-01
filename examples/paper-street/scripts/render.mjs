import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { FRAME_COUNT, FPS } from '../src/model.js';

const { values } = parseArgs({
  options: {
    photo: { type: 'string' },
    title: { type: 'string' },
    out: { type: 'string' },
    frames: { type: 'boolean' },
    poster: { type: 'boolean' },
    'proof-only': { type: 'boolean' },
  },
});
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  out = resolve(values.out || resolve(root, 'public/sample'));
await mkdir(out, { recursive: true });
const server = await createServer({
  root,
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0 },
});
let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const executablePath =
    process.env.CHROME_BIN ||
    (process.platform === 'darwin' && existsSync(mac) ? mac : undefined);
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({
    viewport: { width: 1150, height: 810 },
  });
  page.setDefaultTimeout(120000);
  page.on('pageerror', (e) => console.error(e.message));
  await page.goto('http://127.0.0.1:' + address.port);
  let file = null;
  if (values.photo) {
    const suffix = extname(values.photo).toLowerCase();
    if (!['.jpeg', '.jpg', '.webp', '.png'].includes(suffix))
      throw new Error('Expected JPEG, PNG or WebP.');
    file = {
      data: (await readFile(values.photo)).toString('base64'),
      type: suffix === '.jpg' ? 'image/jpeg' : 'image/' + suffix.slice(1),
    };
  }
  await page.evaluate(
    async ({ file, title }) => {
      const art = await import('/src/art.js');
      let model;
      if (file) {
        const bytes = Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));
        const image = await art.photoSource(
          new File([bytes], 'photo', { type: file.type }),
        );
        model = art.userArt(image);
      } else model = await art.sampleArt();
      window.renderJob = {
        art: model,
        title: art.titleText(title || '巷口早餐'),
      };
    },
    { file, title: values.title },
  );
  const b64 = async (blobFunction, arg) =>
    Buffer.from(await page.evaluate(blobFunction, arg), 'base64');
  const pattern = await b64(async () => {
    const { makePattern } = await import('/src/pattern.js');
    const r = window.renderJob;
    const blob = makePattern(r.art, r.title);
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.readAsDataURL(blob);
    });
  });
  await writeFile(resolve(out, 'paper-street.pdf'), pattern);
  if (values.poster) {
    const img = await b64(async () => {
      const { PaperStage } = await import('/src/stage.js');
      const r = window.renderJob;
      const el = document.createElement('canvas');
      const s = new PaperStage(el, false);
      s.setSize(1440, 1000);
      s.setModel(r.art, r.title);
      s.home();
      const buf = el.toDataURL('image/jpeg', 0.93).split(',')[1];
      s.dispose();
      return buf;
    });
    await writeFile(resolve(out, 'paper-street.jpg'), img);
  }
  if (!values['proof-only']) {
    if (values.frames) {
      const tempFilm = resolve(out, '.paper-street-' + process.pid + '.mp4');
      const ff = spawn(
        process.env.FFMPEG_BIN || 'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'image2pipe',
          '-framerate',
          String(FPS),
          '-i',
          'pipe:0',
          '-c:v',
          'libx264',
          '-crf',
          '16',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          tempFilm,
        ],
        { stdio: ['pipe', 'inherit', 'inherit'] },
      );
      const done = new Promise((resolveExit) => ff.once('close', resolveExit));
      ff.stdin.on('error', () => {});
      try {
        await once(ff, 'spawn');
        await page.evaluate(async () => {
          const { filmCanvas } = await import('/src/film.js');
          const r = window.renderJob;
          window.frameJob = filmCanvas(r.art, r.title);
        });
        for (let i = 0; i < FRAME_COUNT; i++) {
          const frame = await b64(
            (t) => {
              const f = window.frameJob;
              f.render(t);
              return f.canvas.toDataURL('image/jpeg', 0.97).split(',')[1];
            },
            i / (FRAME_COUNT - 1),
          );
          await new Promise((ok, bad) =>
            ff.stdin.write(frame, (error) => (error ? bad(error) : ok())),
          );
        }
        ff.stdin.end();
        if ((await done) !== 0) throw new Error('FFmpeg failed to encode.');
        await rename(tempFilm, resolve(out, 'paper-street.mp4'));
      } finally {
        if (ff.exitCode === null) ff.kill();
        await done;
        await rm(tempFilm, { force: true });
        await page.evaluate(() => window.frameJob?.dispose());
      }
    } else {
      const mp4 = await b64(async () => {
        const { makeFilm } = await import('/src/film.js');
        const r = window.renderJob;
        const blob = await makeFilm(r.art, r.title);
        return await new Promise((resolve) => {
          const f = new FileReader();
          f.onload = () => resolve(f.result.split(',')[1]);
          f.readAsDataURL(blob);
        });
      });
      await writeFile(resolve(out, 'paper-street.mp4'), mp4);
    }
  }
  console.log('Rendered Paper Street to ' + out);
} finally {
  await browser?.close();
  await server.close();
}
