// Called by capture-photo-curator.py with the URL of its disposable fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { chromium } = require('playwright');
const { base } = JSON.parse(fs.readFileSync(0, 'utf8'));
const out = process.argv[2], viewport = { width: 1200, height: 800 };
async function capture() {
  const origin = new URL(base);
  assert.equal(origin.hostname, '127.0.0.1');
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const context = await browser.newContext({viewport, deviceScaleFactor: 1, locale:'zh-CN', reducedMotion:'reduce', serviceWorkers:'block'});
    await context.route('**/*', route => new URL(route.request().url()).origin === origin.origin
      ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(14000);
    const button = name => page.getByRole('button', {name, exact:true});
    const states = [], errors = [];
    page.on('pageerror', e => errors.push(e.message));
    async function shot(id, label, landmark, element) {
      await element.waitFor({state:'visible'});
      await page.evaluate(async () => {
        await document.fonts.ready;
        for (const img of document.images) {
          const box = img.getBoundingClientRect();
          if (img.currentSrc && box.width && box.height && box.top < innerHeight && box.bottom > 0)
            await img.decode();
        }
      });
      // Never publish the local service URL, filesystem paths or query tokens.
      assert.doesNotMatch(await page.locator('body').innerText(), /(?:\/Users\/|\/private\/var\/|[A-Z]:\\Users\\|127\.0\.0\.1:)/i);
      const png = id+'.png';
      await page.screenshot({path:path.join(out,png), animations:'disabled'});
      states.push({id,label,png,fixture:'photo-curator.two-events',landmark});
    }
    await page.goto(base+'?next=1&events=1');
    await shot('events.ready','01 · Event review','确认整理全部文件',button('确认整理全部文件'));
    await button('重新查看').first().click();
    await shot('event.photos','02 · Photo selection','保留 p0.jpg',page.getByRole('checkbox',{name:'保留 p0.jpg',exact:true}));
    await page.getByRole('button',{name:/返回.*2026/}).click();
    await button('确认整理全部文件').click();
    const dialog = page.getByRole('dialog');
    await shot('organize.confirm','03 · Confirm organization','确认整理全部文件 dialog',dialog);
    await dialog.getByRole('button',{name:'确认整理全部文件',exact:true}).click();
    await shot('organize.complete','04 · Organization complete','有 2 项精选素材可预览',page.getByText('有 2 项精选素材可预览，勾选后可导出或成片。'));
    await page.locator('main').getByRole('link',{name:'打开精选素材库',exact:true}).click();
    await page.getByText('2 个事件 · 2 项素材',{exact:true}).waitFor();
    await page.getByRole('checkbox',{name:'全选',exact:true}).first().check();
    assert(await button('导出精选集').isEnabled());
    await shot('collection.selected','05 · Selected highlights','导出精选集 enabled',button('导出精选集'));
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(out,'capture.json'),JSON.stringify({runtime:'Chrome '+browser.version(),device:'Desktop · 1200×800 CSS px',scale:1,states},null,2));
  } finally {await browser.close();}
}
capture().catch(e=>{console.error(e);process.exitCode=1});
