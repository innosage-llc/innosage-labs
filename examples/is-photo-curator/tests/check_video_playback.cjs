// Run via check_video_playback.py, never against a personal workspace.
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const base = require('node:fs').readFileSync(0, 'utf8').trim();
const engine = process.argv[2];

async function check() {
  assert.equal(new URL(base).hostname, '127.0.0.1');
  const browser = engine === 'chrome' ? await chromium.launch({channel:'chrome'}) : await webkit.launch();
  try {
    const page = await browser.newPage({viewport:engine === 'chrome'
      ? {width:1280, height:820} : {width:390, height:840}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const dialog = page.locator('.video-dialog[open]');
    const row = page.locator('.video-row').filter({has: page.locator('.is-highlight.video-highlight-marker')});
    const screen = row.locator('.video-preview-screen');
    const label = screen.locator('.video-preview-play');
    const button = name => dialog.getByRole('button', {name, exact:true});
    const play = async marker => {
      const start = Number(await marker.getAttribute('data-at'));
      const end = Number(await marker.getAttribute('data-end'));
      assert(end > start);
      await marker.click();
      await page.waitForFunction(at => {
        const video = document.querySelector('.video-dialog[open] video');
        return video && !video.paused && !video.seeking && video.playbackRate === 1 &&
          video.currentTime > at && video.currentTime - at < .5;
      }, start);
      assert.equal(await dialog.locator('video').count(), 1);
      return end;
    };
    await page.goto(base + '?video=1');
    const end = await play(row.locator('.video-highlight-marker.is-representative'));
    await page.waitForFunction(at => {
      const v = document.querySelector('.video-dialog video');
      return v.paused && Math.abs(v.currentTime - at) < .15;
    }, end);
    await button('重播片段').click();
    await page.waitForFunction(() => !document.querySelector('.video-dialog video').paused);
    await play(dialog.locator('.video-highlight-marker.is-highlight'));
    await button('切到全片').click();
    await button('关闭').click();
    await row.locator('.video-timeline').waitFor();
    assert.equal(await label.innerText(), '▶ 播放');
    assert.equal(await page.locator('video:not(.video-skim)').count(), 0);
    await screen.click();
    await row.getByText('⏸ 暂停', {exact:true}).waitFor();
    await screen.click();
    await row.getByText('▶ 播放', {exact:true}).waitFor();
    assert.equal(await screen.locator('video').evaluate(video => video.paused), true);
    await play(row.locator('.video-highlight-marker.is-representative'));
    await page.keyboard.press('Escape');
    await row.locator('.video-timeline').waitFor();
    const first = page.locator('.video-row').first();
    await play(first.locator('.video-highlight-marker.is-representative'));
    await button('关闭').click();
    await first.locator('.video-timeline').waitFor();
    await page.keyboard.press('c');
    await row.locator('.video-highlight-marker.is-representative').click();
    await page.locator('.fb-dialog[open]').waitFor();
    assert.equal(await dialog.count(), 0);
    assert.deepEqual(errors, []);
    console.log(engine, 'PASS one-click playback, bounded stop, replay, switch, close, pause, second clip, annotation');
  } finally {
    await browser.close();
  }
}
check().catch(error => { console.error(error.stack); process.exitCode = 1; });
